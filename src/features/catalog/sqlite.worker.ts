// Opens a SQLite database with sql.js, off the main thread, and posts back its tables as Arrow
// IPC streams (sqlite-tables.ts). The database is a copy in the worker's memory, so the user's file
// is never written to.
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import { readTables, type SqliteRequest, type SqliteResponse } from "./sqlite-tables";

self.onmessage = async ({ data }: MessageEvent<SqliteRequest>) => {
  let response: SqliteResponse;
  try {
    const SQL = await initSqlJs({ locateFile: () => wasmUrl });
    const db = new SQL.Database(new Uint8Array(await data.file.arrayBuffer()));
    try {
      response = { tables: readTables(db, data.only) };
    } finally {
      db.close();
    }
  } catch (error) {
    // sql.js throws some errors as strings.
    response = { error: error instanceof Error ? error.message : String(error) };
  }
  const transfer = "tables" in response ? response.tables.map(({ ipc }) => ipc.buffer) : [];
  self.postMessage(response, { transfer });
};
