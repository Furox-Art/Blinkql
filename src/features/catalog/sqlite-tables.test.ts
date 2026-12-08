// @vitest-environment node
import { tableFromIPC } from "apache-arrow";
import initSqlJs, { type Database } from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { columnType, readTables } from "./sqlite-tables";

let SQL: Awaited<ReturnType<typeof initSqlJs>>;
beforeAll(async () => {
  SQL = await initSqlJs();
});

function database(sql: string): Database {
  const db = new SQL.Database();
  db.run(sql);
  return db;
}

/** Each table `readTables` reads, as its Arrow columns' types and its rows. */
function read(db: Database, only?: string[]) {
  return readTables(db, only).map(({ name, ipc }) => {
    const table = tableFromIPC(ipc);
    return {
      name,
      types: table.schema.fields.map((field) => [field.name, String(field.type)]),
      rows: table.toArray().map((row) => Object.values(row.toJSON())),
    };
  });
}

describe("columnType", () => {
  it.each([
    ["INTEGER", [1n, null, -2n], "BIGINT"],
    ["BIGINT", [], "BIGINT"],
    ["INTEGER", [1n, "one"], "VARCHAR"],
    ["INTEGER", [1n, 1.5], "VARCHAR"],
    ["REAL", [1.5, 2n, null], "DOUBLE"],
    ["DOUBLE PRECISION", [1.5, "n/a"], "VARCHAR"],
    ["VARCHAR(20)", [1n, "a"], "VARCHAR"],
    ["TEXT", [], "VARCHAR"],
    ["BLOB", [new Uint8Array([1])], "BLOB"],
    ["BLOB", [new Uint8Array([1]), "a"], "VARCHAR"],
    ["NUMERIC", [1n, 2n], "BIGINT"],
    ["DECIMAL(10,2)", [1n, 2.5], "DOUBLE"],
    ["", [1n, 2.5, null], "DOUBLE"],
    ["", [2n ** 60n, 2.5], "VARCHAR"],
    ["", [new Uint8Array([1]), null], "BLOB"],
    ["", ["a", 1n], "VARCHAR"],
    ["", [null, null], "VARCHAR"],
    ["DATETIME", ["2024-01-01 10:00:00"], "VARCHAR"],
  ] as const)("reads case %# (declared %s) as its values fit", (declared, values, type) => {
    expect(columnType(declared, values)).toBe(type);
  });
});

describe("readTables", () => {
  it("reads each table, values exact and NULLs kept, its columns typed by what they hold", () => {
    const db = database(`
      CREATE TABLE orders (id INTEGER PRIMARY KEY, amount REAL, note TEXT, code, picture BLOB);
      INSERT INTO orders VALUES (1, 12.5, 'first', 7, x'00ff'), (2, NULL, NULL, 'B2', NULL);
      CREATE TABLE big (n INTEGER, mixed);
      INSERT INTO big VALUES (9007199254740993, 1), (-9223372036854775808, 'x');
    `);

    expect(read(db)).toEqual([
      {
        name: "big",
        types: [
          ["n", "Int64"],
          ["mixed", "Utf8"],
        ],
        rows: [
          [9007199254740993n, "1"],
          [-9223372036854775808n, "x"],
        ],
      },
      {
        name: "orders",
        types: [
          ["id", "Int64"],
          ["amount", "Float64"],
          ["note", "Utf8"],
          ["code", "Utf8"],
          ["picture", "Binary"],
        ],
        rows: [
          [1n, 12.5, "first", "7", new Uint8Array([0, 255])],
          [2n, null, null, "B2", null],
        ],
      },
    ]);
  });

  it("reads text in an INTEGER column as text rather than failing", () => {
    const db = database(`
      CREATE TABLE t (n INTEGER, b BLOB);
      INSERT INTO t VALUES (1, x'41'), ('two', 'text');
    `);

    expect(read(db)[0]?.rows).toEqual([
      ["1", "\\x41"],
      ["two", "text"],
    ]);
  });

  it("keeps unicode and quoted table and column names, in column order", () => {
    const db = database(`
      CREATE TABLE "Ordres ""spéciaux"" 日本" ("2" TEXT, "a ""b""" INTEGER, "ü" REAL);
      INSERT INTO "Ordres ""spéciaux"" 日本" VALUES ('x', 1, 0.5);
    `);

    expect(read(db)).toEqual([
      {
        name: 'Ordres "spéciaux" 日本',
        types: [
          ["2", "Utf8"],
          ['a "b"', "Int64"],
          ["ü", "Float64"],
        ],
        rows: [["x", 1n, 0.5]],
      },
    ]);
  });

  it("reads an empty table, and leaves out SQLite's own tables", () => {
    const db = database(`
      CREATE TABLE empty (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
    `);

    expect(read(db)).toEqual([
      {
        name: "empty",
        types: [
          ["id", "Int64"],
          ["name", "Utf8"],
        ],
        rows: [],
      },
    ]);
  });

  it("reads only the tables asked for, in the order asked", () => {
    const db = database("CREATE TABLE a (x); CREATE TABLE b (x); CREATE TABLE c (x);");

    expect(read(db, ["c", "a"]).map(({ name }) => name)).toEqual(["c", "a"]);
  });

  it("reads a database with no tables as none", () => {
    expect(readTables(database("SELECT 1"))).toEqual([]);
  });

  it("fails on a file that isn't a SQLite database", () => {
    const db = new SQL.Database(new TextEncoder().encode(`SQLite format 3\0${"x".repeat(200)}`));

    expect(() => readTables(db)).toThrow();
  });
});
