// A query from a share link was written by someone else. Run as it stands, SQL can read files and
// web addresses, and can build those addresses from the loaded tables, which would send their
// data to another host. So a shared query that does more than read tables asks first.
import { query } from "@/engine/engine";

let shared: string | null = null;

/** Records the query a share link opened, until it has been agreed to run. */
export function rememberSharedSql(sql: string): void {
  shared = sql;
}

/**
 * Whether a query, as DuckDB's `json_serialize_sql` describes it, only reads tables. False for a
 * statement other than SELECT (SET, ATTACH, COPY and so on, which can't be serialised), a table
 * function such as `read_csv` or `query`, and a file path or URL in place of a table name.
 */
export function readsOnlyLoadedTables(serialized: string): boolean {
  const parsed = JSON.parse(serialized) as { error: boolean };
  const onlyTables = (node: unknown): boolean => {
    if (typeof node !== "object" || node === null) return true;
    const { type, table_name } = node as { type?: unknown; table_name?: unknown };
    if (type === "TABLE_FUNCTION") return false;
    if (type === "BASE_TABLE" && /[:/]/.test(String(table_name))) return false;
    return Object.values(node).every(onlyTables);
  };
  return !parsed.error && onlyTables(parsed);
}

/**
 * Calls `run` for `sql`, straight away unless `sql` is part of the query a share link opened and
 * does more than read tables. Then it asks first, and once agreed to, that query doesn't ask again.
 */
export function runUnlessDeclined(sql: string, run: () => void): void {
  if (!shared?.includes(sql.trim())) {
    run();
    return;
  }
  void agreedToRun(sql).then((agreed) => {
    if (agreed) run();
  });
}

async function agreedToRun(sql: string): Promise<boolean> {
  const table = await query(
    `SELECT json_serialize_sql('${sql.replaceAll("'", "''")}') AS sql`,
  ).catch(() => null);
  const serialized = table?.getChild("sql")?.get(0);
  if (typeof serialized === "string" && readsOnlyLoadedTables(serialized)) return true;
  const agreed = window.confirm(
    "This query came from a share link. It reads files or web addresses, or changes settings, so it could send data from your tables to another website. Run it anyway?",
  );
  if (agreed) shared = null;
  return agreed;
}
