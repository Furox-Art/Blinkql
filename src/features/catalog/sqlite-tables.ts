// Reads a SQLite database's tables as Arrow IPC streams, which the engine loads as tables. It runs
// in sqlite.worker.ts, on a database sql.js has opened.
import {
  Binary,
  type Data,
  Field,
  Float64,
  Int64,
  makeData,
  RecordBatch,
  Schema,
  Struct,
  Table,
  tableToIPC,
  Utf8,
} from "apache-arrow";
import type { Database, SqlValue } from "sql.js";

/** A value as sql.js reads it with `useBigInt`: every integer a bigint, so none loses precision. */
export type Value = Exclude<SqlValue, number> | number | bigint;

export type SqliteTable = { name: string; ipc: Uint8Array<ArrayBuffer> };

/** What sqlite.worker.ts is asked: the file, and the tables to read, or every table. */
export type SqliteRequest = { file: Blob; only?: readonly string[] };
export type SqliteResponse = { tables: SqliteTable[] } | { error: string };

/** The engine's type for a column. */
export type ColumnType = "BIGINT" | "DOUBLE" | "VARCHAR" | "BLOB";

/**
 * The type a column declared as `declared` and holding `values` is read as. SQLite lets any column
 * hold any value, so a column whose values don't all fit its declared type is read as text. A
 * column declared without a type, or as NUMERIC or something else, is read as its values fit.
 */
export function columnType(declared: string, values: readonly Value[]): ColumnType {
  const present = values.filter((value) => value !== null);
  const all = (test: (value: Value) => boolean) => present.every(test);
  const isInteger = (value: Value) => typeof value === "bigint";
  const isNumber = (value: Value) => typeof value === "number" || isInteger(value);
  const isBlob = (value: Value) => value instanceof Uint8Array;
  // SQLite's own rules for a declared type's affinity (sqlite.org/datatype3.html, 3.1).
  const type = declared.toUpperCase();
  if (type.includes("INT")) return all(isInteger) ? "BIGINT" : "VARCHAR";
  if (/CHAR|CLOB|TEXT/.test(type)) return "VARCHAR";
  if (type.includes("BLOB")) return all(isBlob) ? "BLOB" : "VARCHAR";
  if (/REAL|FLOA|DOUB/.test(type)) return all(isNumber) ? "DOUBLE" : "VARCHAR";
  if (present.length === 0) return "VARCHAR";
  if (all(isInteger)) return "BIGINT";
  // As doubles, integers beyond 2^53 would change.
  const exactNumber = (value: Value) =>
    typeof value === "number" || (isInteger(value) && Number.isSafeInteger(Number(value)));
  if (all(exactNumber)) return "DOUBLE";
  if (all(isBlob)) return "BLOB";
  return "VARCHAR";
}

/** A blob as text, each byte as \xNN. */
function blobText(blob: Uint8Array): string {
  return Array.from(blob, (byte) => `\\x${byte.toString(16).padStart(2, "0").toUpperCase()}`).join(
    "",
  );
}

/**
 * `values` as an Arrow column of `type`. Built by hand: Arrow's builders make their null check
 * with `new Function`, which the page's Content Security Policy forbids.
 */
function columnData(type: ColumnType, values: readonly Value[]): Data {
  const length = values.length;
  const nullBitmap = new Uint8Array(Math.ceil(length / 8));
  let nullCount = 0;
  for (const [index, value] of values.entries()) {
    if (value === null) nullCount++;
    else nullBitmap[index >> 3] = (nullBitmap[index >> 3] ?? 0) | (1 << (index & 7));
  }
  const common = { length, nullCount, nullBitmap };
  if (type === "BIGINT") {
    // A BIGINT column holds only integers, read as bigints.
    const data = BigInt64Array.from(values, (value) => (value as bigint | null) ?? 0n);
    return makeData({ type: new Int64(), data, ...common });
  }
  if (type === "DOUBLE") {
    const data = Float64Array.from(values, (value) => Number(value ?? 0));
    return makeData({ type: new Float64(), data, ...common });
  }
  const encoder = new TextEncoder();
  const bytes = values.map((value) => {
    if (value === null) return new Uint8Array();
    if (value instanceof Uint8Array)
      return type === "BLOB" ? value : encoder.encode(blobText(value));
    return encoder.encode(String(value));
  });
  const valueOffsets = new Int32Array(length + 1);
  for (const [index, value] of bytes.entries()) {
    valueOffsets[index + 1] = (valueOffsets[index] ?? 0) + value.length;
  }
  const data = new Uint8Array(valueOffsets[length] ?? 0);
  for (const [index, value] of bytes.entries()) data.set(value, valueOffsets[index]);
  const binary = { data, valueOffsets, ...common };
  return type === "BLOB"
    ? makeData({ type: new Binary(), ...binary })
    : makeData({ type: new Utf8(), ...binary });
}

/** Runs `sql` and yields its rows one at a time. */
function* rows(db: Database, sql: string): Generator<Value[]> {
  const statement = db.prepare(sql);
  // @types/sql.js lacks get()'s second argument.
  const get = statement.get.bind(statement) as (
    params: null,
    config: { useBigInt: boolean },
  ) => Value[];
  try {
    while (statement.step()) yield get(null, { useBigInt: true });
  } finally {
    statement.free();
  }
}

function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

/** Reads table `name` as an Arrow IPC stream. */
function readTable(db: Database, name: string): Uint8Array<ArrayBuffer> {
  // table_xinfo lists generated columns too, as SELECT * reads them; hidden = 1 is a virtual
  // table's hidden column.
  const columns = [
    ...rows(
      db,
      `SELECT name, type FROM pragma_table_xinfo('${name.replaceAll("'", "''")}') WHERE hidden <> 1`,
    ),
  ].map(([column, declared]) => ({ name: String(column), declared: String(declared ?? "") }));
  const values = columns.map((): Value[] => []);
  const select = `SELECT ${columns.map((column) => quote(column.name)).join(", ")} FROM ${quote(name)}`;
  for (const row of rows(db, select)) {
    for (const [index, value] of row.entries()) values[index]?.push(value);
  }
  const children = columns.map(({ declared }, index) => {
    const column = values[index] ?? [];
    return columnData(columnType(declared, column), column);
  });
  // Built by hand, not from an object of columns, which would put a column named "2" first.
  const schema = new Schema(
    children.map((child, index) => new Field(columns[index]?.name ?? "", child.type, true)),
  );
  const data = makeData({
    type: new Struct(schema.fields),
    length: values[0]?.length ?? 0,
    nullCount: 0,
    children,
  });
  // A new buffer, never a shared one.
  return tableToIPC(new Table(new RecordBatch(schema, data)), "stream") as Uint8Array<ArrayBuffer>;
}

/**
 * Reads the tables named `only`, in that order, or every table in `db`, its own internal tables
 * and virtual tables aside. Each is read in one go, so a table must fit in memory twice over.
 */
export function readTables(db: Database, only?: readonly string[]): SqliteTable[] {
  const names = [
    ...rows(
      db,
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' " +
        "AND sql NOT LIKE 'CREATE VIRTUAL %' ORDER BY name",
    ),
  ].map(([name]) => String(name));
  return (only ?? names)
    .filter((name) => names.includes(name))
    .map((name) => ({ name, ipc: readTable(db, name) }));
}
