// Reads a SQLite database's tables in a worker of its own (sqlite.worker.ts), so sql.js loads only
// when a SQLite file is opened and reading a large one doesn't hold up the page.
import type { SqliteRequest, SqliteResponse, SqliteTable } from "./sqlite-tables";

/** Reads the tables named `only`, or every table, of the SQLite database `file`. */
export function readSqliteTables(file: Blob, only?: readonly string[]): Promise<SqliteTable[]> {
  const worker = new Worker(new URL("./sqlite.worker.ts", import.meta.url), { type: "module" });
  return new Promise<SqliteTable[]>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<SqliteResponse>) =>
      "error" in data ? reject(new Error(data.error)) : resolve(data.tables);
    worker.onerror = (event) => reject(new Error(event.message || "The SQLite reader stopped"));
    worker.postMessage({ file, only } satisfies SqliteRequest);
  }).finally(() => worker.terminate());
}
