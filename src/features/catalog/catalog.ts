// The catalog: tables imported from local files or read from the web, and tables and views made in
// SQL. Each file is registered with the engine, by handle or by URL, and gets a view named after
// it, so SQL reads the file directly (see the Architecture page). A database file is attached
// read-only instead, and each of its tables gets a view. A SQLite database's tables are read in a
// worker of their own (sqlite.ts) and copied into the engine as tables. A copy of each local file
// is kept in the browser (stored-datasets.ts), so its table comes back after a reload. Tables made
// in SQL live only in the engine's memory; the catalog asks the engine for them after each query
// that may have made or dropped one.
import {
  exportQuery,
  insertArrowIpc,
  query,
  registerFile,
  registerUrl,
  unregisterFile,
} from "@/engine/engine";
import { isSingleRead } from "@/engine/read-only";
import { parseEngineError } from "@/features/results/engine-error";
import { getQueryRun, subscribeToQueryRun } from "@/features/results/query-run";
import { measureSince, measures } from "@/lib/user-timing";
import {
  detectFormat,
  type FileFormat,
  isSqlite,
  quoteIdentifier,
  quoteString,
  readerFor,
  tableNameFor,
  unsupportedFormatMessage,
} from "./formats";
import { deviceMemoryGiB, memoryWarning } from "./memory";
import { probeRemoteFile, remoteFileName, remoteReadMessage } from "./remote";
import { readSqliteTables } from "./sqlite";
import { listDatasets, loadDataset, removeDataset, saveDataset } from "./stored-datasets";

export type ImportedTable = {
  /** The view's name, used in SQL. */
  name: string;
  /** The file's name, or a remote file's full URL. */
  fileName: string;
  format: FileFormat;
  columns: readonly TableColumn[];
  /** The file itself, or its URL, kept so it can be imported again into a restarted engine. */
  source: File | URL;
  /** For a table of a database file, the name the database is attached under. */
  database?: string;
  /** For a table of a database file, its schema and name in the database. */
  from?: readonly [schema: string, table: string];
};

/** A table or view made in SQL, such as with CREATE TABLE … AS SELECT. */
export type CreatedTable = {
  name: string;
  /** The database and schema it's in, so it can be named in full. */
  catalog: string;
  schema: string;
  kind: "table" | "view";
  columns: readonly TableColumn[];
};

export type TableColumn = {
  name: string;
  /** DuckDB's name for the column's type, such as VARCHAR. */
  type: string;
};

export type ImportFailure = {
  fileName: string;
  message: string;
  /** Set when the file was imported but its table couldn't be converted to Parquet. */
  during?: "conversion";
};

export type Catalog = {
  tables: readonly ImportedTable[];
  /** Tables and views made in SQL, by name. The engine's memory holds them, so a reload loses them. */
  created: readonly CreatedTable[];
  /** Names of files still being imported. */
  importing: readonly string[];
  /** Names of tables still being converted to Parquet. */
  converting: readonly string[];
  /** Files from the most recent import or conversion that couldn't be imported or converted. */
  failures: readonly ImportFailure[];
  /** Files from the most recent import that were imported but may not fit in memory or be slow. */
  warnings: readonly ImportFailure[];
  /** True once a file couldn't be kept in the browser, so its table will be gone after a reload. */
  storageUnavailable: boolean;
};

/**
 * A file or URL to import and, for one imported before, the name and format its table had, and
 * for a database, the tables it had.
 */
type Source = { source: File | URL; name?: string; format?: FileFormat; tables?: ImportedTable[] };

const empty: Catalog = {
  tables: [],
  created: [],
  importing: [],
  converting: [],
  failures: [],
  warnings: [],
  storageUnavailable: false,
};
let catalog = empty;
let restoring: Promise<void> | null = null;
/** Table names in use or claimed by an import in progress, so concurrent imports can't clash. */
const takenNames = new Set<string>();
/** Names database files are attached under; DuckDB has or reserves these. */
const RESERVED_DATABASES = ["main", "memory", "system", "temp"];
const databases = new Set<string>();
const listeners = new Set<() => void>();

function update(change: (current: Catalog) => Catalog): void {
  catalog = change(catalog);
  for (const listener of listeners) listener();
}

/** The current catalog. Returns the same object until something changes. */
export function getCatalog(): Catalog {
  return catalog;
}

/** Calls `listener` whenever the catalog changes; returns a function that unsubscribes. */
export function subscribeToCatalog(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** `name` as DuckDB compares names: ignoring the case of A to Z, but not of other letters. */
function nameKey(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function displayName(source: File | URL): string {
  return source instanceof URL ? source.href : source.name;
}

/** Table names that are taken, by imports or by tables made in SQL. */
function taken(): Set<string> {
  // DuckDB ignores the case of A to Z in names, so a table made in SQL as Orders takes "orders".
  return new Set([...takenNames, ...catalog.created.map((table) => nameKey(table.name))]);
}

async function importFile({ source, ...previous }: Source): Promise<ImportedTable[]> {
  const fileName = source instanceof URL ? remoteFileName(source) : source.name;
  const format = previous.format ?? detectFormat(fileName);
  if (!format) throw new Error(unsupportedFormatMessage(fileName));
  if (source instanceof URL) {
    const warning = await probeRemoteFile(source);
    // A SQLite database is read whole anyway.
    if (warning && format !== "sqlite") {
      const warned = { fileName: source.href, message: warning };
      update((current) => ({ ...current, warnings: [...current.warnings, warned] }));
    }
  }
  // A .db file may be a SQLite database instead.
  if (
    format === "sqlite" ||
    (format === "duckdb" && source instanceof File && (await isSqliteFile(source)))
  ) {
    return importSqlite(source, previous.name ?? fileName, previous.tables);
  }
  if (format === "duckdb") {
    return importDatabase(source, previous.name ?? fileName, previous.tables);
  }

  const name = tableNameFor(previous.name ?? fileName, taken());
  takenNames.add(name);
  const path = filePath({ name, format });
  const started = performance.now();
  try {
    if (source instanceof URL) await registerUrl(path, source.href);
    else await registerFile(path, source);
    // Creating the view reads the schema, so an unreadable file fails here rather than later.
    await query(`CREATE VIEW ${quoteIdentifier(name)} AS SELECT * FROM ${readerFor(format, path)}`);
    const columns = await describeTable(name);
    measureSince(measures.import, started);
    return [{ name, fileName: displayName(source), format, columns, source }];
  } catch (error) {
    await query(`DROP VIEW IF EXISTS ${quoteIdentifier(name)}`).catch(() => {});
    await unregisterFile(path).catch(() => {});
    takenNames.delete(name);
    if (format === "xlsx" && error instanceof Error && UNREADABLE_WORKBOOK.test(error.message)) {
      throw new Error(UNREADABLE_WORKBOOK_MESSAGE);
    }
    throw error;
  }
}

// An .xlsx file is a zip archive. Password-protected workbooks are encrypted containers instead,
// and an .xls file renamed .xlsx is the old binary format, so DuckDB can't open either as a zip.
const UNREADABLE_WORKBOOK = /Failed to open zip/;
const UNREADABLE_WORKBOOK_MESSAGE =
  "The workbook can't be read. It may be password-protected or an older .xls file: " +
  "remove the password or save it as .xlsx in Excel, then import it again.";

// A database's tables and views, user-made ones only.
const DATABASE_TABLES_SQL = (database: string) =>
  `SELECT schema_name, table_name FROM duckdb_tables() WHERE database_name = ${quoteString(database)} ` +
  `UNION ALL SELECT schema_name, view_name FROM duckdb_views() WHERE database_name = ${quoteString(database)} AND NOT internal ` +
  "ORDER BY schema_name, table_name";

const UNREADABLE_DATABASE_MESSAGE =
  "The database can't be read. It may be encrypted, damaged or made by a newer version of " +
  "DuckDB. Remove the encryption or export it again, then import it again.";

/**
 * Attaches the DuckDB database file `source` read-only, under a name made from `fileName`, and
 * gives each of its tables a view named after it.
 */
async function importDatabase(
  source: File | URL,
  fileName: string,
  previous?: readonly ImportedTable[],
): Promise<ImportedTable[]> {
  const format = "duckdb";
  const database = tableNameFor(fileName, new Set([...RESERVED_DATABASES, ...databases]));
  databases.add(database);
  const path = filePath({ name: database, format });
  const views: string[] = [];
  const started = performance.now();
  try {
    if (source instanceof URL) await registerUrl(path, source.href);
    else await registerFile(path, source);
    try {
      await query(`ATTACH ${quoteString(path)} AS ${quoteIdentifier(database)} (READ_ONLY)`);
    } catch {
      throw new Error(UNREADABLE_DATABASE_MESSAGE);
    }
    // Imported before, its tables come back under their names, and forgotten ones stay forgotten.
    const wanted =
      previous?.flatMap(({ name, from }) => (from ? [{ name, from }] : [])) ??
      (await query(DATABASE_TABLES_SQL(database))).toArray().map((row) => {
        const from = [String(row.schema_name), String(row.table_name)] as const;
        return { name: from[1], from };
      });
    const tables: ImportedTable[] = [];
    for (const { from, ...table } of wanted) {
      const name = tableNameFor(table.name, taken());
      takenNames.add(name);
      views.push(name);
      await query(
        `CREATE VIEW ${quoteIdentifier(name)} AS SELECT * FROM ${[database, ...from].map(quoteIdentifier).join(".")}`,
      );
      const columns = await describeTable(name);
      tables.push({ name, fileName: displayName(source), format, columns, source, database, from });
    }
    if (tables.length === 0) throw new Error("The database has no tables.");
    measureSince(measures.import, started);
    return tables;
  } catch (error) {
    for (const name of views) {
      await query(`DROP VIEW IF EXISTS ${quoteIdentifier(name)}`).catch(() => {});
      takenNames.delete(name);
    }
    await detach(database, path);
    throw error;
  }
}

async function isSqliteFile(file: Blob): Promise<boolean> {
  return isSqlite(new Uint8Array(await file.slice(0, 16).arrayBuffer()));
}

/** Downloads the whole file at `url`. */
async function download(url: URL): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The server answered ${response.status}.`);
  return response.blob();
}

const UNREADABLE_SQLITE_MESSAGE =
  "The database can't be read. It may be encrypted or damaged. Remove the encryption or export " +
  "it again, then import it again.";

/**
 * Reads each table of the SQLite database `source`, or the tables `previous` had, and copies it
 * into the engine as a table named after it. The tables are grouped under a name made from
 * `fileName`, as a DuckDB database's are, though nothing is attached.
 */
async function importSqlite(
  source: File | URL,
  fileName: string,
  previous?: readonly ImportedTable[],
): Promise<ImportedTable[]> {
  const format = "sqlite";
  const database = tableNameFor(fileName, new Set([...RESERVED_DATABASES, ...databases]));
  databases.add(database);
  const created: string[] = [];
  const started = performance.now();
  try {
    const file = source instanceof URL ? await download(source) : source;
    let read: Awaited<ReturnType<typeof readSqliteTables>>;
    try {
      if (!(await isSqliteFile(file))) throw new Error("Not a SQLite database");
      read = await readSqliteTables(
        file,
        previous?.flatMap(({ from }) => (from ? [from[1]] : [])),
      );
    } catch {
      throw new Error(UNREADABLE_SQLITE_MESSAGE);
    }
    const tables: ImportedTable[] = [];
    for (const { name: table, ipc } of read) {
      // Imported before, its tables come back under their names.
      const old = previous?.find(({ from }) => from?.[1] === table)?.name;
      const name = tableNameFor(old ?? table, taken());
      takenNames.add(name);
      created.push(name);
      await insertArrowIpc(name, ipc);
      const columns = await describeTable(name);
      const from = ["main", table] as const;
      tables.push({ name, fileName: displayName(source), format, columns, source, database, from });
    }
    if (tables.length === 0) throw new Error("The database has no tables.");
    measureSince(measures.import, started);
    return tables;
  } catch (error) {
    for (const name of created) {
      await query(`DROP TABLE IF EXISTS ${quoteIdentifier(name)}`).catch(() => {});
      takenNames.delete(name);
    }
    databases.delete(database);
    throw error;
  }
}

async function detach(database: string, path: string): Promise<void> {
  await query(`DETACH DATABASE IF EXISTS ${quoteIdentifier(database)}`).catch(() => {});
  await unregisterFile(path).catch(() => {});
  databases.delete(database);
}

/**
 * The name `table`'s file is registered under, which SQL can read it by too, e.g. "plants.xlsx".
 * It's the table's name, so two files called data.csv in different folders can't clash.
 */
export function filePath({ name, format }: Pick<ImportedTable, "name" | "format">): string {
  return `${name}.${format}`;
}

async function describeTable(table: string): Promise<TableColumn[]> {
  return (await query(`DESCRIBE ${quoteIdentifier(table)}`))
    .toArray()
    .map((row) => ({ name: String(row.column_name), type: String(row.column_type) }));
}

/** One row per column of `table`: its type, min and max, distinct count, quartiles and null %. */
export function profileSql(table: string): string {
  return `SUMMARIZE ${quoteIdentifier(table)}`;
}

/** The query that shows every row of `table`. */
export function rowsSql(table: string): string {
  return `SELECT * FROM ${quoteIdentifier(table)}`;
}

/** Copies being saved, by table name, so forgetting a table can wait for its copy first. */
const saving = new Map<string, Promise<void>>();

/**
 * Keeps a copy of `table`'s file in the browser, in the background. Remote files aren't kept. A
 * database's copy is kept under its file's name, e.g. "shop.duckdb", which no table can have.
 */
function keep({ fileName, format, source, ...table }: ImportedTable): void {
  if (source instanceof URL) return;
  const name = table.database ? filePath({ name: table.database, format }) : table.name;
  const meta = { name, fileName, format, size: source.size, savedAt: Date.now() };
  const saved = saveDataset(meta, source)
    .catch(() => update((current) => ({ ...current, storageUnavailable: true })))
    .finally(() => saving.delete(name));
  saving.set(name, saved);
}

/**
 * Imports each file, local or on the web, as a table, one at a time and in order, and keeps a copy
 * of each local file in the background.
 */
export function importFiles(files: readonly (File | URL)[]): Promise<void> {
  return importSources(
    files.map((source) => ({ source })),
    true,
  );
}

function messageFor(error: unknown): string {
  return error instanceof Error
    ? remoteReadMessage(parseEngineError(error, "", { preservePlainText: true }).message)
    : String(error);
}

async function importSources(sources: readonly Source[], keepCopies: boolean): Promise<void> {
  if (sources.length === 0) return;
  update((current) => ({
    ...current,
    importing: [...current.importing, ...sources.map(({ source }) => displayName(source))],
    failures: [],
    warnings: [],
  }));

  for (const toImport of sources) {
    const { source } = toImport;
    const fileName = displayName(source);
    try {
      const imported = await importFile(toImport);
      const warning =
        source instanceof URL
          ? null
          : memoryWarning(source.size, { deviceMemoryGiB: deviceMemoryGiB() });
      update((current) => ({
        ...current,
        tables: [...current.tables, ...imported],
        warnings: warning
          ? [...current.warnings, { fileName, message: warning }]
          : current.warnings,
      }));
      // A database's tables share its file, so it's kept once.
      if (keepCopies && imported[0]) keep(imported[0]);
    } catch (error) {
      update((current) => ({
        ...current,
        failures: [...current.failures, { fileName, message: messageFor(error) }],
      }));
    } finally {
      update((current) => {
        const index = current.importing.indexOf(fileName);
        return { ...current, importing: current.importing.toSpliced(index, 1) };
      });
    }
  }
}

/** Whether `text`, e.g. from the clipboard, is a table copied from a spreadsheet: tab-separated. */
export function isPastedTable(text: string): boolean {
  return text.includes("\t");
}

/**
 * Imports tab-separated `text`, such as cells copied from a spreadsheet, as a table named pasted_1,
 * pasted_2 and so on, its first row the header. A copy is kept like an imported file's.
 */
export function importPastedTable(text: string): Promise<void> {
  let number = 1;
  while (takenNames.has(`pasted_${number}`)) number++;
  const name = `pasted_${number}`;
  const source = new File([text], `${name}.tsv`, { type: "text/tab-separated-values" });
  return importSources([{ source, name, format: "tsv" }], true);
}

/** Imports the table on the clipboard, or reports why it can't with the import failures. */
export async function pasteTable(): Promise<void> {
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    return reportPasteFailure(
      "This browser didn't allow reading it. Press Ctrl+V or ⌘V on the page instead.",
    );
  }
  if (isPastedTable(text)) return importPastedTable(text);
  reportPasteFailure("It doesn't hold a table. Copy cells from a spreadsheet, then try again.");
}

function reportPasteFailure(message: string): void {
  const failure = { fileName: "the clipboard", message };
  update((current) => ({ ...current, failures: [failure], warnings: [] }));
}

/** Reads the file at `url` as a table. The engine fetches only the parts of it a query needs. */
export function importUrl(url: URL): Promise<void> {
  return importFiles([url]);
}

/**
 * Imports every table's file again, e.g. into a restarted engine, which starts with none. Files are
 * imported in the same order, so each table gets its old name back.
 */
export async function reimportTables(): Promise<void> {
  const sources: Source[] = [];
  for (const table of catalog.tables) {
    const { source, name, format, database } = table;
    // A database's tables come back together, when it's imported again.
    const imported = database && sources.find((other) => other.source === source);
    if (!database) sources.push({ source, name, format });
    else if (imported) imported.tables?.push(table);
    else {
      sources.push({ source, name: filePath({ name: database, format }), format, tables: [table] });
    }
  }
  takenNames.clear();
  databases.clear();
  // A restarted engine has lost the tables made in SQL.
  refreshes++;
  update((current) => ({ ...current, tables: [], created: [], failures: [], warnings: [] }));
  await importSources(sources, false);
}

/**
 * Imports the files kept from earlier visits, each under its old table name. Calling it again does
 * nothing until resetCatalog().
 */
export function restoreDatasets(): Promise<void> {
  restoring ??= (async () => {
    const sources: Source[] = [];
    for (const dataset of await listDatasets()) {
      try {
        const stored = await loadDataset(dataset.name);
        // Named as the user's file was, so the table still shows where it came from.
        const file = new File([stored], dataset.fileName, { lastModified: stored.lastModified });
        sources.push({ source: file, name: dataset.name, format: dataset.format });
      } catch {
        // The browser lost the file, so forget the dataset too.
        await removeDataset(dataset.name).catch(() => {});
      }
    }
    await importSources(sources, false);
  })();
  return restoring;
}

/** Whether `table` can be converted to Parquet: it reads a local CSV or TSV file. */
export function isConvertible(table: ImportedTable): boolean {
  return table.format === "csv" && table.source instanceof File;
}

/**
 * Converts table `name`, a local CSV file, to Parquet: the engine writes the Parquet file in its
 * worker, the view is pointed at it and it replaces the kept copy, so later queries, and the table
 * after a reload, read Parquet instead of parsing the CSV again (P-09). If it fails, the table
 * keeps reading the CSV and the failure is reported with the import failures.
 */
export async function convertTable(name: string): Promise<void> {
  const table = catalog.tables.find((other) => other.name === name);
  if (!table || !isConvertible(table) || catalog.converting.includes(name)) return;
  update((current) => ({ ...current, converting: [...current.converting, name], failures: [] }));
  const csvPath = `${name}.csv`;
  const path = `${name}.parquet`;
  const pointViewAt = (format: "csv" | "parquet", at: string) =>
    query(
      `CREATE OR REPLACE VIEW ${quoteIdentifier(name)} AS SELECT * FROM ${readerFor(format, at)}`,
    );
  let registered = false;
  try {
    const bytes = await exportQuery(`SELECT * FROM ${readerFor("csv", csvPath)}`, "parquet");
    // Forgotten, or the engine restarted, while it was being converted.
    if (!catalog.tables.includes(table)) return;
    // Named as the user's file was, like a restored table's, so it still shows where it came from.
    const file = new File([bytes], table.fileName);
    await registerFile(path, file);
    registered = true;
    await pointViewAt("parquet", path);
    const converted: ImportedTable = {
      ...table,
      format: "parquet",
      columns: await describeTable(name),
      source: file,
    };
    await unregisterFile(csvPath).catch(() => {});
    update((current) => ({
      ...current,
      tables: current.tables.map((other) => (other === table ? converted : other)),
    }));
    // The CSV's copy may still be being written; the Parquet one replaces it once it has been.
    await saving.get(name);
    keep(converted);
  } catch (error) {
    if (registered) {
      await pointViewAt("csv", csvPath).catch(() => {});
      await unregisterFile(path).catch(() => {});
    }
    update((current) => ({
      ...current,
      failures: [
        ...current.failures,
        { fileName: table.fileName, message: messageFor(error), during: "conversion" },
      ],
    }));
  } finally {
    update((current) => ({
      ...current,
      converting: current.converting.filter((other) => other !== name),
    }));
  }
}

/** Drops table `name` from the engine and the catalog, and deletes its kept copy. */
export async function forgetTable(name: string): Promise<void> {
  const table = catalog.tables.find((other) => other.name === name);
  if (!table) return;
  update((current) => ({ ...current, tables: current.tables.filter((other) => other !== table) }));
  // A SQLite database's tables are copies in the engine; other files' tables are views.
  const kind = table.format === "sqlite" ? "TABLE" : "VIEW";
  await query(`DROP ${kind} IF EXISTS ${quoteIdentifier(name)}`).catch(() => {});
  takenNames.delete(name);
  const { database } = table;
  // A database stays attached, and kept, until the last of its tables is forgotten.
  if (database && catalog.tables.some((other) => other.database === database)) return;
  const path = database ? filePath({ name: database, format: table.format }) : filePath(table);
  if (table.format === "sqlite") databases.delete(database ?? "");
  else if (database) await detach(database, path);
  else await unregisterFile(path).catch(() => {});
  const kept = database ? path : name;
  await saving.get(kept);
  await removeDataset(kept).catch(() => {});
}

// The main schema's tables and views, and the temporary ones CREATE TEMP TABLE makes, with their
// columns in order. Imported files' views are among them; they're left out by name. A temporary
// table comes before one of the same name it hides, as SQL finds it first. DuckDB ignores the
// case of A to Z in names, so "Orders" and "orders" are the same name.
const CREATED_TABLES_SQL =
  "SELECT table_catalog, table_schema, table_name, table_type, column_name, data_type " +
  "FROM information_schema.tables JOIN information_schema.columns " +
  "USING (table_catalog, table_schema, table_name) " +
  "WHERE (table_catalog = current_database() AND table_schema = current_schema()) " +
  "OR table_catalog = 'temp' " +
  "ORDER BY lower(table_name), table_catalog = 'temp' DESC, ordinal_position";

/** Counts the times the tables made in SQL were asked for, so only the latest answer is kept. */
let refreshes = 0;

/** Asks the engine which tables and views have been made in SQL, and lists them. */
async function refreshCreatedTables(): Promise<void> {
  const refresh = ++refreshes;
  let rows: Record<string, unknown>[];
  try {
    rows = (await query(CREATED_TABLES_SQL)).toArray();
  } catch {
    // The engine stopped; it says so in the status bar.
    return;
  }
  if (refresh !== refreshes) return;
  const created = new Map<string, CreatedTable & { columns: TableColumn[] }>();
  for (const row of rows) {
    const name = String(row.table_name);
    const key = nameKey(name);
    if (takenNames.has(key)) continue;
    let table = created.get(key);
    // Hidden by a temporary table of the same name, so SQL can't read it by its name.
    if (table && (table.catalog !== row.table_catalog || table.schema !== row.table_schema)) {
      continue;
    }
    if (!table) {
      table = {
        name,
        catalog: String(row.table_catalog),
        schema: String(row.table_schema),
        kind: row.table_type === "VIEW" ? "view" : "table",
        columns: [],
      };
      created.set(key, table);
    }
    table.columns.push({ name: String(row.column_name), type: String(row.data_type) });
  }
  // Listed afresh even when nothing seems to have changed: an INSERT changes no names, but the
  // column statistics read for a table before it are out of date.
  update((current) => ({ ...current, created: [...created.values()] }));
}

/**
 * Lists the tables and views made in SQL again after each query that may have made, changed or
 * dropped one, which is any query but a single read. Returns a function that stops.
 */
export function followQueries(): () => void {
  let last = getQueryRun();
  /**
   * Set when a query that isn't a single read was replaced while running. It reports no end, but
   * the engine still finishes it, before the next query, so the next query's end lists it.
   */
  let replaced = false;
  return subscribeToQueryRun(() => {
    const run = getQueryRun();
    if (run === last) return;
    const previous = last;
    last = run;
    // A restarted engine has lost the replaced query's tables, and goes back to idle.
    if (run.state === "idle") {
      replaced = false;
      return;
    }
    if (run.state === "running") {
      if (previous.state === "running" && !isSingleRead(previous.sql)) replaced = true;
      return;
    }
    // A failed or cancelled run may have made a table before it stopped.
    if (!replaced && isSingleRead(run.sql)) return;
    replaced = false;
    void refreshCreatedTables();
  });
}

/** Drops table or view `name`, made in SQL, from the engine and the catalog. */
export async function dropTable(name: string): Promise<void> {
  const table = catalog.created.find((other) => other.name === name);
  if (!table) return;
  const kind = table.kind === "view" ? "VIEW" : "TABLE";
  // Named in full: a temporary table of the same name would be found first otherwise.
  const target = [table.catalog, table.schema, name].map(quoteIdentifier).join(".");
  await query(`DROP ${kind} IF EXISTS ${target}`).catch(() => {});
  await refreshCreatedTables();
}

/** Empties the catalog. For tests; it doesn't drop anything from the engine. */
export function resetCatalog(): void {
  takenNames.clear();
  databases.clear();
  restoring = null;
  refreshes++;
  update(() => empty);
}
