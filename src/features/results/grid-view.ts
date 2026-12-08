// What the results grid does to the last query: sorts it, filters it and searches it. Each runs as
// SQL around the query, so it covers the whole result, not only the rows on screen, and the result
// streams back like any other. Components read it with useSyncExternalStore.
import { isSingleRead } from "@/engine/read-only";
import { quoteIdentifier, quoteString } from "@/features/catalog/formats";
import { withoutFinalSemicolon } from "@/features/charts/chart-sql";

export type SortDirection = "asc" | "desc";
export type Sort = { column: string; direction: SortDirection };

/** One column's filter: text contains or equals a value, is blank, or is within a range. */
export type Filter =
  | { column: string; kind: "contains" | "equals"; value: string }
  | { column: string; kind: "blank" }
  /** Either end can be empty. A temporal range takes in the whole of its last day. */
  | { column: string; kind: "range"; from: string; to: string; temporal: boolean };

export type GridView = {
  /** The query as the user ran it. */
  sql: string;
  sort: Sort | null;
  /** At most one per column. */
  filters: readonly Filter[];
  search: string;
};

const empty = (sql: string): GridView => ({ sql, sort: null, filters: [], search: "" });

let view: GridView = empty("");
const listeners = new Set<() => void>();

/** The grid's sort, filters and search. Returns the same object until it changes. */
export function getGridView(): GridView {
  return view;
}

/** Calls `listener` whenever the view changes; returns a function that unsubscribes. */
export function subscribeToGridView(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setGridView(next: GridView): void {
  view = next;
  for (const listener of listeners) listener();
}

/**
 * Whether the grid may sort, filter and search the view's query. Each change runs it again, so it
 * must be a single statement that only reads: a script or a write would fail when wrapped, and
 * undoing the change would run its writes a second time.
 */
export function canRewrite({ sql }: GridView): boolean {
  return isSingleRead(sql);
}

/** Whether the view changes its query at all. */
export function isFiltered({ sort, filters, search }: GridView): boolean {
  return sort !== null || filters.length > 0 || search !== "";
}

/**
 * What runs for `sql`: the grid's view of it when it's the query the view belongs to, so a query
 * run again keeps its sort and filters. Any other query starts a view of its own.
 */
export function sqlForRun(sql: string): string {
  if (sql === viewSql(view)) return sql;
  if (sql !== view.sql) setGridView(empty(sql));
  return viewSql(view);
}

/** The view with `filter` in place of any filter its column had. */
export function withFilter(current: GridView, filter: Filter): GridView {
  const others = current.filters.filter((other) => other.column !== filter.column);
  return { ...current, filters: [...others, filter] };
}

/** The sort after clicking `column`'s header: ascending, then descending, then none. */
export function nextSort(sort: Sort | null, column: string): Sort | null {
  if (sort?.column !== column) return { column, direction: "asc" };
  return sort.direction === "asc" ? { column, direction: "desc" } : null;
}

const asText = (column: string) => `CAST(${quoteIdentifier(column)} AS VARCHAR)`;

function condition(filter: Filter): string {
  const column = quoteIdentifier(filter.column);
  switch (filter.kind) {
    case "contains":
      return `contains(lower(${asText(filter.column)}), lower(${quoteString(filter.value)}))`;
    case "equals":
      return `${asText(filter.column)} = ${quoteString(filter.value)}`;
    case "blank":
      return `(${column} IS NULL OR ${asText(filter.column)} = '')`;
    case "range": {
      // A number as a DOUBLE: as a bare string DuckDB would round it to the column's type.
      const end = (value: string) =>
        filter.temporal ? quoteString(value) : `CAST(${quoteString(value)} AS DOUBLE)`;
      const ends = [];
      if (filter.from) ends.push(`${column} >= ${end(filter.from)}`);
      if (filter.to) {
        ends.push(
          filter.temporal
            ? `${column} < CAST(${quoteString(filter.to)} AS DATE) + 1`
            : `${column} <= ${end(filter.to)}`,
        );
      }
      return ends.length > 0 ? ends.join(" AND ") : "true";
    }
  }
}

/** The view's query: the user's, wrapped to sort, filter and search it, or as it is if it doesn't. */
export function viewSql(current: GridView): string {
  if (!isFiltered(current)) return current.sql;
  const conditions = current.filters.map(condition);
  if (current.search) {
    // Every column as text, apart so a match can't span two of them, NULLs left out.
    conditions.push(
      `contains(lower(concat_ws(chr(31), *COLUMNS(*))), lower(${quoteString(current.search)}))`,
    );
  }
  // On lines of its own, so a comment on the query's last line doesn't swallow the parenthesis.
  const lines = [`SELECT * FROM (\n${withoutFinalSemicolon(current.sql)}\n) AS q`];
  if (conditions.length > 0) lines.push(`WHERE ${conditions.join("\n  AND ")}`);
  if (current.sort) {
    const direction = current.sort.direction === "asc" ? "ASC" : "DESC";
    lines.push(`ORDER BY ${quoteIdentifier(current.sort.column)} ${direction}`);
  }
  return lines.join("\n");
}

/** A short description of `filter`, for its chip. */
export function filterLabel(filter: Filter): string {
  switch (filter.kind) {
    case "contains":
      return `${filter.column} contains “${filter.value}”`;
    case "equals":
      return `${filter.column} is “${filter.value}”`;
    case "blank":
      return `${filter.column} is blank`;
    case "range":
      if (filter.from && filter.to) return `${filter.column} from ${filter.from} to ${filter.to}`;
      return filter.from
        ? `${filter.column} from ${filter.from}`
        : `${filter.column} up to ${filter.to}`;
  }
}
