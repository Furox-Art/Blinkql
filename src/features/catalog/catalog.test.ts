import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  convertTable,
  dropTable,
  followQueries,
  forgetTable,
  getCatalog,
  importFiles,
  importPastedTable,
  importUrl,
  pasteTable,
  profileSql,
  reimportTables,
  resetCatalog,
  restoreDatasets,
} from "./catalog";
import { NO_CORS_MESSAGE, NO_RANGE_WARNING } from "./remote";
import type { StoredDataset } from "./stored-datasets";

// The engine is replaced by a fake that "describes" every view as having three columns,
// "converts" every file to four bytes of Parquet and lists `engine.tables`' columns as its own.
const engine = vi.hoisted(() => ({
  databaseTables: [] as { schema_name: string; table_name: string }[],
  tables: [] as {
    table_catalog: string;
    table_schema: string;
    table_name: string;
    table_type: string;
    column_name: string;
    data_type: string;
  }[],
  query: vi.fn(async (sql: string): Promise<unknown> => {
    if (sql.startsWith("DESCRIBE")) {
      return {
        toArray: () =>
          ["a", "b", "c"].map((column_name) => ({ column_name, column_type: "BIGINT" })),
      };
    }
    if (sql.includes("information_schema")) return { toArray: () => engine.tables };
    if (sql.includes("duckdb_tables()")) return { toArray: () => engine.databaseTables };
    return {};
  }),
  registerFile: vi.fn(async (_name: string, _file: File) => {}),
  registerUrl: vi.fn(async (_name: string, _url: string) => {}),
  unregisterFile: vi.fn(async (_name: string) => {}),
  exportQuery: vi.fn(async (_sql: string, _format: string) => new Uint8Array(4)),
  insertArrowIpc: vi.fn(async (_table: string, _bytes: Uint8Array) => {}),
}));
vi.mock("@/engine/engine", () => engine);

// SQLite files are "read" as `sqlite.tables`, or only the tables asked for.
const sqlite = vi.hoisted(() => ({
  tables: [] as string[],
  readSqliteTables: vi.fn(async (_file: Blob, only?: readonly string[]) =>
    (only ?? sqlite.tables).map((name) => ({ name, ipc: new Uint8Array([1]) })),
  ),
}));
vi.mock("./sqlite", () => sqlite);

// A query "runs" when a test finishes it.
const queryRun = vi.hoisted(() => {
  let run: { state: string; sql?: string } = { state: "idle" };
  const listeners = new Set<() => void>();
  const set = (next: typeof run) => {
    run = next;
    for (const listener of listeners) listener();
  };
  return {
    getQueryRun: () => run,
    subscribeToQueryRun: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    finish(sql: string, state = "done") {
      set({ state: "running", sql });
      if (state !== "running") set({ state, sql });
    },
    reset: () => set({ state: "idle" }),
  };
});
vi.mock("@/features/results/query-run", () => queryRun);

// Remote servers answer the first-byte check with a range unless a test says otherwise.
const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("P", { status: 206 }));
vi.stubGlobal("fetch", fetch);

// The browser's file storage is replaced by one held in memory.
const storage = vi.hoisted(() => {
  const files = new Map<string, File>();
  const datasets = new Map<string, StoredDataset>();
  return {
    files,
    datasets,
    saveDataset: vi.fn(async (meta: StoredDataset, file: File) => {
      datasets.set(meta.name, meta);
      files.set(meta.name, new File([file], meta.name));
    }),
    listDatasets: vi.fn(async () => [...datasets.values()]),
    loadDataset: vi.fn(async (name: string) => {
      const file = files.get(name);
      if (!file) throw new DOMException(name, "NotFoundError");
      return file;
    }),
    removeDataset: vi.fn(async (name: string) => {
      datasets.delete(name);
      files.delete(name);
    }),
  };
});
vi.mock("./stored-datasets", () => storage);

const csv = (name: string) => new File(["a,b,c\n1,2,3\n"], name);
const duckdbFile = (name: string) => new File(["DuckDB database"], name);
const sqliteFile = (name: string) => new File(["SQLite format 3\0…"], name);
/** A table or view as the engine lists it: one row per column. */
const madeInSql = (
  name: string,
  type: "BASE TABLE" | "LOCAL TEMPORARY" | "VIEW",
  ...columns: [string, string][]
) =>
  columns.map(([column_name, data_type]) => ({
    table_catalog: "memory",
    table_schema: "main",
    table_name: name,
    table_type: type,
    column_name,
    data_type,
  }));
/** The same rows in DuckDB's temporary database, where CREATE TEMP TABLE puts a table. */
const inTemp = (rows: ReturnType<typeof madeInSql>) =>
  rows.map((row) => ({ ...row, table_catalog: "temp" }));
const timesAskedForTables = () =>
  engine.query.mock.calls.filter(([sql]) => sql.includes("information_schema")).length;
const remote = new URL("https://example.com/data/Orders.parquet?token=abc");

describe("catalog", () => {
  afterEach(() => {
    resetCatalog();
    engine.tables = [];
    engine.databaseTables = [];
    sqlite.tables = [];
    storage.files.clear();
    storage.datasets.clear();
    vi.clearAllMocks();
  });

  it("imports each table of a DuckDB database as a view, attaching the file read-only", async () => {
    await importFiles([csv("orders.csv")]);
    engine.databaseTables = [
      { schema_name: "main", table_name: "Customers" },
      { schema_name: "main", table_name: "orders" },
    ];
    const file = duckdbFile("Shop.duckdb");

    await importFiles([file]);

    expect(engine.registerFile).toHaveBeenLastCalledWith("shop.duckdb", file);
    expect(engine.query).toHaveBeenCalledWith(`ATTACH 'shop.duckdb' AS "shop" (READ_ONLY)`);
    expect(engine.query).toHaveBeenCalledWith(
      `CREATE VIEW "customers" AS SELECT * FROM "shop"."main"."Customers"`,
    );
    expect(engine.query).toHaveBeenCalledWith(
      `CREATE VIEW "orders_2" AS SELECT * FROM "shop"."main"."orders"`,
    );
    expect(
      getCatalog().tables.map(({ name, format, database }) => [name, format, database]),
    ).toEqual([
      ["orders", "csv", undefined],
      ["customers", "duckdb", "shop"],
      ["orders_2", "duckdb", "shop"],
    ]);
    // Kept once, under the file's name, which no table can have.
    await vi.waitFor(() => expect([...storage.datasets.keys()]).toEqual(["orders", "shop.duckdb"]));
  });

  it("reads a .db file as a DuckDB or a SQLite database, as its first bytes say", async () => {
    engine.databaseTables = [{ schema_name: "main", table_name: "plants" }];

    await importFiles([duckdbFile("factory.db")]);
    expect(engine.query).toHaveBeenCalledWith(`ATTACH 'factory.duckdb' AS "factory" (READ_ONLY)`);
    expect(getCatalog().tables.map(({ name, format }) => [name, format])).toEqual([
      ["plants", "duckdb"],
    ]);

    engine.registerFile.mockClear();
    sqlite.tables = ["machines"];
    await importFiles([sqliteFile("old.db")]);
    expect(engine.registerFile).not.toHaveBeenCalled();
    expect(getCatalog().tables.map(({ name, format }) => [name, format])).toEqual([
      ["plants", "duckdb"],
      ["machines", "sqlite"],
    ]);
    await vi.waitFor(() => expect(storage.datasets.get("old.sqlite")?.format).toBe("sqlite"));
  });

  describe("SQLite databases", () => {
    it("loads each table into the engine, named like a database's tables, and keeps the file once", async () => {
      await importFiles([csv("orders.csv")]);
      sqlite.tables = ["Customers", "orders"];
      const file = sqliteFile("Shop.sqlite");

      await importFiles([file]);

      expect(sqlite.readSqliteTables).toHaveBeenCalledWith(file, undefined);
      expect(engine.insertArrowIpc.mock.calls).toEqual([
        ["customers", new Uint8Array([1])],
        ["orders_2", new Uint8Array([1])],
      ]);
      expect(
        getCatalog().tables.map(({ name, format, database, from }) => [
          name,
          format,
          database,
          from,
        ]),
      ).toEqual([
        ["orders", "csv", undefined, undefined],
        ["customers", "sqlite", "shop", ["main", "Customers"]],
        ["orders_2", "sqlite", "shop", ["main", "orders"]],
      ]);
      expect(getCatalog().tables[1]?.columns).toHaveLength(3);
      await vi.waitFor(() =>
        expect([...storage.datasets.keys()]).toEqual(["orders", "shop.sqlite"]),
      );
    });

    it("says an encrypted or damaged database can't be read, and leaves nothing behind", async () => {
      sqlite.tables = ["a", "b"];
      engine.insertArrowIpc.mockResolvedValueOnce();
      engine.insertArrowIpc.mockRejectedValueOnce(new Error("Out of memory"));
      await importFiles([sqliteFile("big.sqlite")]);
      expect(getCatalog().failures).toEqual([{ fileName: "big.sqlite", message: "Out of memory" }]);
      expect(engine.query).toHaveBeenCalledWith(`DROP TABLE IF EXISTS "a"`);

      sqlite.readSqliteTables.mockRejectedValueOnce(new Error("file is not a database"));
      await importFiles([sqliteFile("secret.sqlite"), new File(["hello"], "broken.sqlite3")]);

      const unreadable =
        /^The database can't be read\. It may be encrypted or damaged\. Remove the encryption/;
      expect(getCatalog().failures).toEqual([
        { fileName: "secret.sqlite", message: expect.stringMatching(unreadable) },
        { fileName: "broken.sqlite3", message: expect.stringMatching(unreadable) },
      ]);
      expect(sqlite.readSqliteTables).toHaveBeenCalledTimes(2);
      expect(getCatalog().tables).toEqual([]);
      // Their names are free again.
      sqlite.tables = ["a"];
      await importFiles([sqliteFile("big.sqlite")]);
      expect(getCatalog().tables.map(({ name, database }) => [name, database])).toEqual([
        ["a", "big"],
      ]);
    });

    it("reports a database with no tables", async () => {
      await importFiles([sqliteFile("empty.sqlite")]);

      expect(getCatalog().failures).toEqual([
        { fileName: "empty.sqlite", message: "The database has no tables." },
      ]);
    });

    it("drops each table as it's forgotten, and the kept file with the last", async () => {
      sqlite.tables = ["a", "b"];
      await importFiles([sqliteFile("shop.sqlite")]);
      await vi.waitFor(() => expect(storage.datasets.has("shop.sqlite")).toBe(true));

      await forgetTable("a");
      expect(engine.query).toHaveBeenCalledWith(`DROP TABLE IF EXISTS "a"`);
      expect(storage.datasets.has("shop.sqlite")).toBe(true);

      await forgetTable("b");
      expect(engine.query).toHaveBeenCalledWith(`DROP TABLE IF EXISTS "b"`);
      expect(engine.query).not.toHaveBeenCalledWith(expect.stringMatching(/^DROP VIEW|^DETACH/));
      expect(storage.datasets.has("shop.sqlite")).toBe(false);
    });

    it("brings a kept database's tables back, and only those not forgotten in a restarted engine", async () => {
      sqlite.tables = ["a", "b"];
      await importFiles([sqliteFile("shop.sqlite")]);
      await vi.waitFor(() => expect(storage.datasets.has("shop.sqlite")).toBe(true));
      resetCatalog();

      await restoreDatasets();
      expect(getCatalog().tables.map(({ name, format }) => [name, format])).toEqual([
        ["a", "sqlite"],
        ["b", "sqlite"],
      ]);

      await forgetTable("a");
      sqlite.readSqliteTables.mockClear();
      await reimportTables();
      expect(sqlite.readSqliteTables).toHaveBeenCalledExactlyOnceWith(expect.any(File), ["b"]);
      expect(getCatalog().tables.map(({ name }) => name)).toEqual(["b"]);
    });

    it("reads a SQLite database on the web whole", async () => {
      sqlite.tables = ["a"];
      fetch.mockResolvedValueOnce(new Response("S", { status: 200 }));
      fetch.mockResolvedValueOnce(new Response("SQLite format 3\0…"));

      await importUrl(new URL("https://example.com/shop.sqlite"));

      expect(fetch).toHaveBeenLastCalledWith(new URL("https://example.com/shop.sqlite"));
      expect(sqlite.readSqliteTables).toHaveBeenCalledWith(expect.any(Blob), undefined);
      expect(getCatalog().tables.map(({ name, format }) => [name, format])).toEqual([
        ["a", "sqlite"],
      ]);
      // It's read whole anyway, so a server that can't send part of it is no matter.
      expect(getCatalog().warnings).toEqual([]);
    });
  });

  it("says a database it can't attach may be encrypted, and leaves nothing behind", async () => {
    engine.query.mockRejectedValueOnce(new Error("IO Error: Failed to read database header"));

    await importFiles([duckdbFile("secret.duckdb")]);

    expect(getCatalog().failures).toEqual([
      {
        fileName: "secret.duckdb",
        message: expect.stringMatching(/^The database can't be read\. It may be encrypted/),
      },
    ]);
    expect(engine.unregisterFile).toHaveBeenCalledWith("secret.duckdb");
    expect(getCatalog().tables).toEqual([]);
  });

  it("reports a database with no tables", async () => {
    await importFiles([duckdbFile("empty.duckdb")]);

    expect(getCatalog().failures).toEqual([
      { fileName: "empty.duckdb", message: "The database has no tables." },
    ]);
    expect(engine.query).toHaveBeenCalledWith(`DETACH DATABASE IF EXISTS "empty"`);
  });

  it("keeps a database attached and kept until its last table is forgotten", async () => {
    engine.databaseTables = [
      { schema_name: "main", table_name: "a" },
      { schema_name: "main", table_name: "b" },
    ];
    await importFiles([duckdbFile("shop.duckdb")]);
    await vi.waitFor(() => expect(storage.datasets.has("shop.duckdb")).toBe(true));

    await forgetTable("a");
    expect(engine.query).not.toHaveBeenCalledWith(`DETACH DATABASE IF EXISTS "shop"`);
    expect(storage.datasets.has("shop.duckdb")).toBe(true);

    await forgetTable("b");
    expect(engine.query).toHaveBeenCalledWith(`DETACH DATABASE IF EXISTS "shop"`);
    expect(engine.unregisterFile).toHaveBeenCalledWith("shop.duckdb");
    expect(storage.datasets.has("shop.duckdb")).toBe(false);
  });

  it("brings a kept database's tables back, and imports it once into a restarted engine", async () => {
    engine.databaseTables = [
      { schema_name: "main", table_name: "a" },
      { schema_name: "main", table_name: "b" },
    ];
    await importFiles([duckdbFile("shop.duckdb")]);
    await vi.waitFor(() => expect(storage.datasets.has("shop.duckdb")).toBe(true));
    resetCatalog();

    await restoreDatasets();
    expect(getCatalog().tables.map(({ name, database }) => [name, database])).toEqual([
      ["a", "shop"],
      ["b", "shop"],
    ]);

    engine.query.mockClear();
    await reimportTables();
    expect(engine.query.mock.calls.filter(([sql]) => sql.startsWith("ATTACH"))).toEqual([
      [`ATTACH 'shop.duckdb' AS "shop" (READ_ONLY)`],
    ]);
    expect(getCatalog().tables.map(({ name }) => name)).toEqual(["a", "b"]);
  });

  it("keeps a forgotten database table forgotten, and every table's name, in a restarted engine", async () => {
    engine.databaseTables = [
      { schema_name: "main", table_name: "a" },
      { schema_name: "main", table_name: "b" },
    ];
    await importFiles([duckdbFile("shop.duckdb")]);
    await forgetTable("a");
    await importFiles([csv("a.csv")]);

    engine.query.mockClear();
    await reimportTables();

    expect(engine.query).not.toHaveBeenCalledWith(
      `CREATE VIEW "a" AS SELECT * FROM "shop"."main"."a"`,
    );
    expect(getCatalog().tables.map(({ name, format }) => [name, format])).toEqual([
      ["b", "duckdb"],
      ["a", "csv"],
    ]);
  });

  it("attaches a database file called main under another name, as main is reserved", async () => {
    engine.databaseTables = [{ schema_name: "main", table_name: "a" }];

    await importFiles([duckdbFile("main.duckdb")]);

    expect(engine.query).toHaveBeenCalledWith(`ATTACH 'main_2.duckdb' AS "main_2" (READ_ONLY)`);
  });

  it("says why a database on the web can't be read before attaching it", async () => {
    fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await importUrl(new URL("https://example.com/shop.duckdb"));

    expect(engine.registerUrl).not.toHaveBeenCalled();
    expect(getCatalog().failures).toEqual([
      { fileName: "https://example.com/shop.duckdb", message: NO_CORS_MESSAGE },
    ]);
  });

  it("registers each file and creates a view named after it", async () => {
    const file = csv("Orders.csv");
    await importFiles([file]);

    expect(engine.registerFile).toHaveBeenCalledWith("orders.csv", file);
    expect(engine.query).toHaveBeenCalledWith(
      `CREATE VIEW "orders" AS SELECT * FROM read_csv('orders.csv')`,
    );
    expect(getCatalog().tables).toEqual([
      {
        name: "orders",
        fileName: "Orders.csv",
        format: "csv",
        columns: [
          { name: "a", type: "BIGINT" },
          { name: "b", type: "BIGINT" },
          { name: "c", type: "BIGINT" },
        ],
        source: file,
      },
    ]);
    expect(getCatalog().importing).toEqual([]);
  });

  it("imports pasted tab-separated text as pasted_1, pasted_2 and so on, and keeps a copy", async () => {
    await importPastedTable("id\tname\n1\tpress\n");
    await importPastedTable("a\tb\n");

    expect(engine.query).toHaveBeenCalledWith(
      `CREATE VIEW "pasted_1" AS SELECT * FROM read_csv('pasted_1.tsv', delim = '\\t', header = true)`,
    );
    const file = engine.registerFile.mock.calls[0]?.[1];
    expect(await file?.text()).toBe("id\tname\n1\tpress\n");
    expect(getCatalog().tables.map(({ name, format }) => [name, format])).toEqual([
      ["pasted_1", "tsv"],
      ["pasted_2", "tsv"],
    ]);
    await vi.waitFor(() => expect(storage.datasets.has("pasted_2")).toBe(true));
  });

  it("pastes a table from the clipboard, or says why it can't", async () => {
    const readText = vi.fn(async () => "a\tb\n1\t2\n");
    Object.defineProperty(navigator, "clipboard", { value: { readText }, configurable: true });

    await pasteTable();
    expect(getCatalog().tables.map(({ name }) => name)).toEqual(["pasted_1"]);

    readText.mockResolvedValueOnce("just some words");
    await pasteTable();
    expect(getCatalog().failures).toEqual([
      { fileName: "the clipboard", message: expect.stringMatching(/^It doesn't hold a table/) },
    ]);

    readText.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    await pasteTable();
    expect(getCatalog().failures).toEqual([
      { fileName: "the clipboard", message: expect.stringMatching(/Ctrl\+V/) },
    ]);
    expect(getCatalog().tables).toHaveLength(1);
  });

  it("gives files with the same name separate tables, even when imported at once", async () => {
    await Promise.all([importFiles([csv("data.csv")]), importFiles([csv("data.csv")])]);

    expect(
      getCatalog()
        .tables.map((table) => table.name)
        .sort(),
    ).toEqual(["data", "data_2"]);
  });

  it("shows which files are being imported", async () => {
    const importing = importFiles([csv("a.csv"), csv("b.csv")]);

    expect(getCatalog().importing).toEqual(["a.csv", "b.csv"]);
    await importing;
    expect(getCatalog().importing).toEqual([]);
  });

  it("reports unsupported files without touching the engine", async () => {
    await importFiles([new File(["hi"], "notes.txt")]);

    expect(engine.registerFile).not.toHaveBeenCalled();
    expect(getCatalog().failures).toEqual([
      {
        fileName: "notes.txt",
        message: "Not a CSV, TSV, Excel (.xlsx), Parquet, JSON, JSON Lines, DuckDB or SQLite file",
      },
    ]);
  });

  it("imports the first sheet of an Excel workbook", async () => {
    await importFiles([new File(["x"], "Plant.xlsx")]);

    expect(engine.registerFile).toHaveBeenCalledWith("plant.xlsx", expect.any(File));
    expect(engine.query).toHaveBeenCalledWith(
      `CREATE VIEW "plant" AS SELECT * FROM read_xlsx('plant.xlsx')`,
    );
    expect(getCatalog().tables.map((table) => table.format)).toEqual(["xlsx"]);
  });

  it("asks for an old .xls workbook to be saved as .xlsx", async () => {
    await importFiles([new File(["x"], "Plant.xls")]);

    expect(engine.registerFile).not.toHaveBeenCalled();
    expect(getCatalog().failures).toEqual([
      {
        fileName: "Plant.xls",
        message: "Excel 97–2003 workbooks (.xls) can't be read. Save it as .xlsx in Excel first.",
      },
    ]);
  });

  it("explains a workbook that isn't a readable .xlsx, such as a password-protected one", async () => {
    engine.query.mockRejectedValueOnce(
      new Error(
        JSON.stringify({
          exception_type: "IO",
          exception_message: "Failed to open zip for reading",
        }),
      ),
    );

    await importFiles([new File(["x"], "locked.xlsx")]);

    expect(getCatalog().failures).toEqual([
      {
        fileName: "locked.xlsx",
        message:
          "The workbook can't be read. It may be password-protected or an older .xls file: " +
          "remove the password or save it as .xlsx in Excel, then import it again.",
      },
    ]);
  });

  it.each([
    [
      JSON.stringify({
        exception_type: "Invalid Input",
        exception_message: "File 'broken.parquet' too small to be a Parquet file",
        position: "38",
      }),
      "File 'broken.parquet' too small to be a Parquet file",
    ],
    ["not a Parquet file", "not a Parquet file"],
    ["Invalid Input Error: not a Parquet file", "Invalid Input Error: not a Parquet file"],
  ])("reports a readable import failure for %s", async (message, expected) => {
    engine.query.mockRejectedValueOnce(new Error(message));

    await importFiles([new File(["nope"], "broken.parquet")]);

    expect(getCatalog().failures).toEqual([{ fileName: "broken.parquet", message: expected }]);
    expect(getCatalog().importing).toEqual([]);
    expect(getCatalog().tables).toEqual([]);
  });

  it("preserves failures that aren't Error objects", async () => {
    engine.registerFile.mockRejectedValueOnce("storage unavailable");

    await importFiles([csv("data.csv")]);

    expect(getCatalog().failures).toEqual([
      { fileName: "data.csv", message: "storage unavailable" },
    ]);
  });

  it("cleans up after a file the engine can't read, and frees its name", async () => {
    engine.query.mockRejectedValueOnce(new Error("Invalid Input Error: not a Parquet file"));

    await importFiles([new File(["nope"], "broken.parquet"), csv("broken.csv")]);

    expect(engine.query).toHaveBeenCalledWith('DROP VIEW IF EXISTS "broken"');
    expect(engine.unregisterFile).toHaveBeenCalledWith("broken.parquet");
    expect(getCatalog().failures).toEqual([
      { fileName: "broken.parquet", message: "Invalid Input Error: not a Parquet file" },
    ]);
    // The failed file's name went back into the pool.
    expect(getCatalog().tables.map((table) => table.name)).toEqual(["broken"]);
  });

  it("clears old failures when a new import starts", async () => {
    await importFiles([new File(["hi"], "notes.txt")]);
    await importFiles([csv("ok.csv")]);

    expect(getCatalog().failures).toEqual([]);
  });

  it("imports every file again, in order, so tables keep their names", async () => {
    const first = csv("data.csv");
    const second = csv("data.csv");
    await importFiles([first, second]);
    engine.registerFile.mockClear();

    await reimportTables();

    expect(engine.registerFile.mock.calls).toEqual([
      ["data.csv", first],
      ["data_2.csv", second],
    ]);
    expect(getCatalog().tables.map((table) => table.name)).toEqual(["data", "data_2"]);
  });

  it("reads a remote file by URL into a view named after it", async () => {
    await importUrl(remote);

    expect(fetch).toHaveBeenCalledWith(remote, { headers: { Range: "bytes=0-0" } });
    expect(engine.registerUrl).toHaveBeenCalledWith("orders.parquet", remote.href);
    expect(engine.query).toHaveBeenCalledWith(
      `CREATE VIEW "orders" AS SELECT * FROM read_parquet('orders.parquet')`,
    );
    expect(getCatalog().tables).toEqual([
      expect.objectContaining({
        name: "orders",
        fileName: remote.href,
        format: "parquet",
        source: remote,
      }),
    ]);
    expect(getCatalog().failures).toEqual([]);
    expect(getCatalog().warnings).toEqual([]);
  });

  it("warns when a remote server can't send part of a file", async () => {
    fetch.mockResolvedValueOnce(new Response("the whole file", { status: 200 }));

    await importUrl(remote);

    expect(getCatalog().tables.map((table) => table.name)).toEqual(["orders"]);
    expect(getCatalog().warnings).toEqual([{ fileName: remote.href, message: NO_RANGE_WARNING }]);
  });

  it("explains a remote file it can't read, without touching the engine", async () => {
    fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await importUrl(remote);

    expect(engine.registerUrl).not.toHaveBeenCalled();
    expect(getCatalog().failures).toEqual([{ fileName: remote.href, message: NO_CORS_MESSAGE }]);
    expect(getCatalog().tables).toEqual([]);
  });

  it("explains the engine's failed range requests in plain words", async () => {
    engine.query.mockRejectedValueOnce(
      new Error(
        JSON.stringify({
          exception_type: "IO",
          exception_message: `Range request for ${remote.href} did returned non-success status: 403`,
        }),
      ),
    );

    await importUrl(remote);

    expect(getCatalog().failures).toEqual([
      { fileName: remote.href, message: "The server answered 403." },
    ]);
  });

  it("reports a remote file in a format it can't read", async () => {
    await importUrl(new URL("https://example.com/report.pdf"));

    expect(fetch).not.toHaveBeenCalled();
    expect(getCatalog().failures).toEqual([
      {
        fileName: "https://example.com/report.pdf",
        message: "Not a CSV, TSV, Excel (.xlsx), Parquet, JSON, JSON Lines, DuckDB or SQLite file",
      },
    ]);
  });

  it("reads local and remote files again, in order", async () => {
    const file = csv("orders.csv");
    await importFiles([file]);
    await importUrl(remote);
    engine.registerFile.mockClear();
    engine.registerUrl.mockClear();

    await reimportTables();

    expect(engine.registerFile.mock.calls).toEqual([["orders.csv", file]]);
    expect(engine.registerUrl.mock.calls).toEqual([["orders_2.parquet", remote.href]]);
    expect(getCatalog().tables.map((table) => table.name)).toEqual(["orders", "orders_2"]);
  });

  it("keeps a copy of each imported file, but not of a remote one", async () => {
    const file = csv("Orders.csv");
    await importFiles([file]);
    await vi.waitFor(() => expect(storage.saveDataset).toHaveBeenCalledOnce());

    expect(storage.saveDataset).toHaveBeenCalledWith(
      {
        name: "orders",
        fileName: "Orders.csv",
        format: "csv",
        size: file.size,
        savedAt: expect.any(Number),
      },
      file,
    );
    expect(getCatalog().storageUnavailable).toBe(false);

    await importUrl(remote);
    expect(getCatalog().tables).toHaveLength(2);
    expect(storage.saveDataset).toHaveBeenCalledOnce();
  });

  it("still shows the table when its file can't be kept, and says so", async () => {
    storage.saveDataset.mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));

    await importFiles([csv("orders.csv")]);

    expect(getCatalog().tables.map((table) => table.name)).toEqual(["orders"]);
    await vi.waitFor(() => expect(getCatalog().storageUnavailable).toBe(true));
    expect(getCatalog().failures).toEqual([]);
  });

  it("doesn't keep another copy when importing again into a restarted engine", async () => {
    await importFiles([csv("orders.csv")]);
    await vi.waitFor(() => expect(storage.saveDataset).toHaveBeenCalledOnce());

    await reimportTables();

    expect(storage.saveDataset).toHaveBeenCalledOnce();
  });

  it("restores kept files under their old names, once", async () => {
    await importFiles([csv("data.csv"), csv("data.csv"), csv("other.csv")]);
    await vi.waitFor(() => expect(storage.saveDataset).toHaveBeenCalledTimes(3));
    await storage.removeDataset("data");
    resetCatalog();
    engine.registerFile.mockClear();

    await Promise.all([restoreDatasets(), restoreDatasets()]);

    expect(getCatalog().tables.map((table) => [table.name, table.fileName])).toEqual([
      ["data_2", "data.csv"],
      ["other", "other.csv"],
    ]);
    expect(engine.registerFile.mock.calls.map(([path]) => path)).toEqual([
      "data_2.csv",
      "other.csv",
    ]);
    expect(storage.saveDataset).toHaveBeenCalledTimes(3);
  });

  it("restores a kept file in its stored format, whatever its original name", async () => {
    storage.datasets.set("orders", {
      name: "orders",
      fileName: "orders.csv",
      format: "parquet",
      size: 1,
      savedAt: 1,
    });
    storage.files.set("orders", new File(["x"], "orders"));

    await restoreDatasets();

    expect(engine.registerFile).toHaveBeenCalledWith("orders.parquet", expect.any(File));
    expect(getCatalog().tables.map((table) => table.format)).toEqual(["parquet"]);
  });

  it("forgets a kept dataset whose file has gone", async () => {
    storage.datasets.set("gone", {
      name: "gone",
      fileName: "gone.csv",
      format: "csv",
      size: 1,
      savedAt: 1,
    });

    await restoreDatasets();

    expect(getCatalog().tables).toEqual([]);
    expect(storage.removeDataset).toHaveBeenCalledWith("gone");
  });

  it("forgets a table: drops its view and file and deletes its copy", async () => {
    await importFiles([csv("orders.csv"), csv("other.csv")]);

    await forgetTable("orders");

    expect(getCatalog().tables.map((table) => table.name)).toEqual(["other"]);
    expect(engine.query).toHaveBeenCalledWith('DROP VIEW IF EXISTS "orders"');
    expect(engine.unregisterFile).toHaveBeenCalledWith("orders.csv");
    expect(storage.removeDataset).toHaveBeenCalledWith("orders");
    // Its name is free again.
    await importFiles([csv("orders.csv")]);
    expect(getCatalog().tables.map((table) => table.name)).toEqual(["other", "orders"]);
  });

  it("doesn't keep a table forgotten while its copy was still being saved", async () => {
    let finishSaving = () => {};
    storage.saveDataset.mockImplementationOnce(async (meta, file) => {
      await new Promise<void>((resolve) => {
        finishSaving = resolve;
      });
      storage.datasets.set(meta.name, meta);
      storage.files.set(meta.name, file);
    });
    await importFiles([csv("orders.csv")]);

    const forgetting = forgetTable("orders");
    await new Promise((resolve) => setTimeout(resolve));
    finishSaving();
    await forgetting;

    expect(storage.datasets.has("orders")).toBe(false);
  });

  it("converts a CSV table to Parquet, read from then on and kept instead of the CSV", async () => {
    await importFiles([csv("Orders.csv")]);
    await vi.waitFor(() => expect(storage.saveDataset).toHaveBeenCalledOnce());

    const converting = convertTable("orders");
    expect(getCatalog().converting).toEqual(["orders"]);
    await converting;

    expect(engine.exportQuery).toHaveBeenCalledWith(
      "SELECT * FROM read_csv('orders.csv')",
      "parquet",
    );
    expect(engine.registerFile).toHaveBeenLastCalledWith("orders.parquet", expect.any(File));
    expect(engine.query).toHaveBeenCalledWith(
      `CREATE OR REPLACE VIEW "orders" AS SELECT * FROM read_parquet('orders.parquet')`,
    );
    expect(engine.unregisterFile).toHaveBeenCalledWith("orders.csv");
    expect(getCatalog().converting).toEqual([]);
    const [table] = getCatalog().tables;
    expect(table).toMatchObject({ name: "orders", fileName: "Orders.csv", format: "parquet" });
    expect(table?.columns).toHaveLength(3);
    expect(table?.source).toBeInstanceOf(File);
    expect(table?.source).toHaveProperty("size", 4);
    await vi.waitFor(() => expect(storage.saveDataset).toHaveBeenCalledTimes(2));
    expect(storage.saveDataset).toHaveBeenLastCalledWith(
      {
        name: "orders",
        fileName: "Orders.csv",
        format: "parquet",
        size: 4,
        savedAt: expect.any(Number),
      },
      table?.source,
    );

    // After a reload, the table comes back from the Parquet copy.
    resetCatalog();
    engine.registerFile.mockClear();
    await restoreDatasets();
    expect(engine.registerFile).toHaveBeenCalledWith("orders.parquet", expect.any(File));
    expect(getCatalog().tables.map((other) => other.format)).toEqual(["parquet"]);
  });

  it("leaves the CSV table as it was when it can't be converted", async () => {
    await importFiles([csv("Orders.csv")]);
    await vi.waitFor(() => expect(storage.saveDataset).toHaveBeenCalledOnce());
    const [table] = getCatalog().tables;
    engine.exportQuery.mockRejectedValueOnce(new Error("Out of Memory Error: could not allocate"));

    await convertTable("orders");

    expect(getCatalog().tables).toEqual([table]);
    expect(getCatalog().converting).toEqual([]);
    expect(getCatalog().failures).toEqual([
      {
        fileName: "Orders.csv",
        message: "Out of Memory Error: could not allocate",
        during: "conversion",
      },
    ]);
    expect(engine.registerFile).not.toHaveBeenCalledWith("orders.parquet", expect.anything());
    expect(engine.unregisterFile).not.toHaveBeenCalled();
    expect(storage.saveDataset).toHaveBeenCalledOnce();
  });

  it("keeps reading the CSV when the Parquet file can't be read", async () => {
    await importFiles([csv("orders.csv")]);
    const [table] = getCatalog().tables;
    engine.query.mockImplementationOnce(async () => {
      throw new Error("Invalid Input Error: not a Parquet file");
    });

    await convertTable("orders");

    expect(engine.unregisterFile.mock.calls).toEqual([["orders.parquet"]]);
    expect(getCatalog().tables).toEqual([table]);
    expect(getCatalog().failures).toEqual([
      {
        fileName: "orders.csv",
        message: "Invalid Input Error: not a Parquet file",
        during: "conversion",
      },
    ]);
  });

  it("only converts local CSV tables", async () => {
    await importFiles([new File(["x"], "orders.parquet")]);
    await importUrl(new URL("https://example.com/events.csv"));

    await convertTable("orders");
    await convertTable("events");

    expect(engine.exportQuery).not.toHaveBeenCalled();
    expect(getCatalog().tables.map((table) => table.format)).toEqual(["parquet", "csv"]);
  });

  it("profiles a table with SUMMARIZE, quoting its name", () => {
    expect(profileSql("orders")).toBe('SUMMARIZE "orders"');
    expect(profileSql('odd "name"')).toBe('SUMMARIZE "odd ""name"""');
  });

  describe("tables made in SQL", () => {
    let unfollow = () => {};
    beforeEach(() => {
      queryRun.reset();
      unfollow = followQueries();
    });
    afterEach(() => unfollow());

    it("lists tables and views made in SQL after the query that makes them", async () => {
      await importFiles([csv("orders.csv")]);
      engine.tables = [
        ...madeInSql("big_orders", "BASE TABLE", ["id", "BIGINT"], ["amount", "DECIMAL(18,3)"]),
        ...madeInSql("orders", "VIEW", ["a", "BIGINT"], ["b", "BIGINT"], ["c", "BIGINT"]),
        ...madeInSql("recent", "VIEW", ["id", "BIGINT"]),
      ];

      queryRun.finish(
        "CREATE TABLE big_orders AS SELECT 1 AS id, 2.5 AS amount; CREATE VIEW recent AS SELECT 1 AS id",
      );

      await vi.waitFor(() =>
        expect(getCatalog().created).toEqual([
          {
            name: "big_orders",
            catalog: "memory",
            schema: "main",
            kind: "table",
            columns: [
              { name: "id", type: "BIGINT" },
              { name: "amount", type: "DECIMAL(18,3)" },
            ],
          },
          {
            name: "recent",
            catalog: "memory",
            schema: "main",
            kind: "view",
            columns: [{ name: "id", type: "BIGINT" }],
          },
        ]),
      );
      // The imported file's view is listed once, as the imported table it is.
      expect(getCatalog().tables.map((table) => table.name)).toEqual(["orders"]);
    });

    it("lists temporary tables too, in place of a table of the same name they hide", async () => {
      // The engine lists a temporary table before the one it hides, as SQL finds it first.
      engine.tables = [
        ...inTemp(madeInSql("t", "LOCAL TEMPORARY", ["temp_one", "INTEGER"])),
        ...madeInSql("t", "BASE TABLE", ["main_one", "INTEGER"]),
        ...inTemp(madeInSql("v", "VIEW", ["x", "INTEGER"])),
      ];

      queryRun.finish("CREATE TEMP TABLE t AS SELECT 2 AS temp_one");

      await vi.waitFor(() =>
        expect(getCatalog().created).toEqual([
          {
            name: "t",
            catalog: "temp",
            schema: "main",
            kind: "table",
            columns: [{ name: "temp_one", type: "INTEGER" }],
          },
          {
            name: "v",
            catalog: "temp",
            schema: "main",
            kind: "view",
            columns: [{ name: "x", type: "INTEGER" }],
          },
        ]),
      );
      const listing = engine.query.mock.calls.find(([sql]) => sql.includes("information_schema"));
      expect(listing?.[0]).toContain("table_catalog = 'temp'");
    });

    it("lists a temporary table in place of one it hides that's spelled in other case", async () => {
      // DuckDB's names ignore case, so the engine sorts them that way, temporary first.
      engine.tables = [
        ...inTemp(madeInSql("orders", "LOCAL TEMPORARY", ["temp_one", "INTEGER"])),
        ...madeInSql("Orders", "BASE TABLE", ["main_one", "INTEGER"]),
      ];

      queryRun.finish("CREATE TEMP TABLE orders AS SELECT 2 AS temp_one");

      await vi.waitFor(() =>
        expect(getCatalog().created.map(({ name, catalog }) => [name, catalog])).toEqual([
          ["orders", "temp"],
        ]),
      );
      const listing = engine.query.mock.calls.find(([sql]) => sql.includes("information_schema"));
      expect(listing?.[0]).toContain("ORDER BY lower(table_name), ");
    });

    it("keeps names apart that differ in the case of letters other than A to Z", async () => {
      // DuckDB ignores the case of A to Z only, so Ä and ä are two tables.
      engine.tables = [
        ...madeInSql("Ä", "BASE TABLE", ["upper_one", "INTEGER"]),
        ...madeInSql("ä", "BASE TABLE", ["lower_one", "INTEGER"]),
      ];

      queryRun.finish('CREATE TABLE "Ä" AS SELECT 1 AS upper_one');

      await vi.waitFor(() =>
        expect(getCatalog().created.map(({ name, columns }) => [name, columns.length])).toEqual([
          ["Ä", 1],
          ["ä", 1],
        ]),
      );
    });

    it("takes a table off the list after the query that drops it, even a failed one", async () => {
      engine.tables = madeInSql("scratch", "BASE TABLE", ["id", "INTEGER"]);
      queryRun.finish("CREATE TABLE scratch (id INTEGER)");
      await vi.waitFor(() => expect(getCatalog().created).toHaveLength(1));

      engine.tables = [];
      queryRun.finish("DROP TABLE scratch; SELEC 1", "failed");

      await vi.waitFor(() => expect(getCatalog().created).toEqual([]));
    });

    it("doesn't ask the engine again after a query that only reads, or before one finishes", async () => {
      queryRun.finish("SELECT * FROM range(3)");
      queryRun.finish("CREATE TABLE t AS SELECT 1", "running");

      await Promise.resolve();
      expect(timesAskedForTables()).toBe(0);
    });

    it("lists tables made by a query that another query replaced, once that one finishes", async () => {
      engine.tables = madeInSql("t", "BASE TABLE", ["one", "INTEGER"]);
      // Several statements can't be stopped, so the engine finishes them before the next query.
      queryRun.finish("CREATE TABLE t AS SELECT 1 AS one; SELECT * FROM t", "running");
      queryRun.finish("SELECT 1");

      await vi.waitFor(() =>
        expect(getCatalog().created.map((table) => table.name)).toEqual(["t"]),
      );
      queryRun.finish("SELECT 2");
      await Promise.resolve();
      expect(timesAskedForTables()).toBe(1);
    });

    it("forgets a replaced query once the engine restarts, which goes back to idle", async () => {
      queryRun.finish("CREATE TABLE t AS SELECT 1 AS one; SELECT * FROM t", "running");
      queryRun.reset();
      queryRun.finish("SELECT 1");

      await Promise.resolve();
      expect(timesAskedForTables()).toBe(0);
    });

    it("keeps only the latest answer when queries finish one after another", async () => {
      let answerFirst = (_result: unknown) => {};
      engine.query.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerFirst = resolve;
          }),
      );
      queryRun.finish("CREATE TABLE t AS SELECT 1 AS one");
      queryRun.finish("DROP TABLE t");
      await vi.waitFor(() => expect(timesAskedForTables()).toBe(2));

      answerFirst({ toArray: () => madeInSql("t", "BASE TABLE", ["one", "INTEGER"]) });

      await new Promise((resolve) => setTimeout(resolve));
      expect(getCatalog().created).toEqual([]);
    });

    it("drops a table or view made in SQL, then lists the engine's tables again", async () => {
      const view = madeInSql('odd "view"', "VIEW", ["one", "INTEGER"]);
      engine.tables = [...madeInSql("t", "BASE TABLE", ["one", "INTEGER"]), ...view];
      queryRun.finish("CREATE TABLE t AS SELECT 1 AS one");
      await vi.waitFor(() => expect(getCatalog().created).toHaveLength(2));

      engine.tables = view;
      await dropTable("t");
      expect(getCatalog().created.map((table) => table.name)).toEqual(['odd "view"']);
      engine.tables = [];
      await dropTable('odd "view"');

      // Named in full, so a temporary table of the same name, found first, isn't dropped instead.
      expect(engine.query).toHaveBeenCalledWith('DROP TABLE IF EXISTS "memory"."main"."t"');
      expect(engine.query).toHaveBeenCalledWith(
        'DROP VIEW IF EXISTS "memory"."main"."odd ""view"""',
      );
      expect(getCatalog().created).toEqual([]);
    });

    it("names an imported file's table apart from the tables made in SQL", async () => {
      engine.tables = madeInSql("Orders", "BASE TABLE", ["id", "INTEGER"]);
      queryRun.finish("CREATE TABLE Orders (id INTEGER)");
      await vi.waitFor(() => expect(getCatalog().created).toHaveLength(1));

      await importFiles([csv("orders.csv")]);

      expect(getCatalog().tables.map((table) => table.name)).toEqual(["orders_2"]);
    });

    it("forgets the tables made in SQL when the engine restarts, which loses them", async () => {
      engine.tables = madeInSql("t", "BASE TABLE", ["one", "INTEGER"]);
      queryRun.finish("CREATE TABLE t AS SELECT 1 AS one");
      await vi.waitFor(() => expect(getCatalog().created).toHaveLength(1));

      await reimportTables();

      expect(getCatalog().created).toEqual([]);
    });
  });
});
