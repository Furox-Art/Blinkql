// Column statistics for the schema browser and the results grid, read on demand because they
// scan the whole file or result.
import { DataType } from "apache-arrow";
import { query } from "@/engine/engine";
import { chartSql, columnKind, withoutFinalSemicolon } from "@/features/charts/chart-sql";
import type { ImportedTable } from "./catalog";
import { quoteIdentifier } from "./formats";

export type ColumnStats = {
  nullPercentage: number;
  /** Exact when `exact`; otherwise estimated by DuckDB, so it can be a little off. */
  distinctCount: number;
  exact: boolean;
};

/**
 * Columns estimated to have at most this many distinct values are counted exactly: an answer like
 * "how many machines" must be right, and a small count needs only a small hash table.
 */
const EXACT_DISTINCT_LIMIT = 1000;

/** A table imported or made in SQL; its statistics need only its name. */
type Table = Pick<ImportedTable, "name">;

// Keyed by the table itself, so a table imported again (e.g. after a restart) is read again.
const cache = new WeakMap<Table, Promise<ReadonlyMap<string, ColumnStats>>>();

async function readColumnStats(table: Table): Promise<ReadonlyMap<string, ColumnStats>> {
  const result = await query(
    "SELECT column_name, null_percentage::DOUBLE AS null_percentage, " +
      "approx_unique::DOUBLE AS distinct_count " +
      `FROM (SUMMARIZE ${quoteIdentifier(table.name)})`,
  );
  const stats = new Map<string, ColumnStats>(
    result.toArray().map((row) => [
      String(row.column_name),
      {
        nullPercentage: Number(row.null_percentage),
        distinctCount: Number(row.distinct_count),
        exact: false,
      },
    ]),
  );
  const small = [...stats].filter(([, { distinctCount }]) => distinctCount <= EXACT_DISTINCT_LIMIT);
  if (small.length === 0) return stats;
  const counts = await query(
    `SELECT ${small
      .map(([name]) => `count(DISTINCT ${quoteIdentifier(name)}) AS ${quoteIdentifier(name)}`)
      .join(", ")} FROM ${quoteIdentifier(table.name)}`,
  );
  const row = counts.toArray()[0];
  for (const [name, column] of small) {
    stats.set(name, { ...column, distinctCount: Number(row?.[name]), exact: true });
  }
  return stats;
}

/** Each column's statistics by column name, read once per table. A failed read is retried. */
export function loadColumnStats(table: Table): Promise<ReadonlyMap<string, ColumnStats>> {
  let stats = cache.get(table);
  if (!stats) {
    stats = readColumnStats(table);
    stats.catch(() => cache.delete(table));
    cache.set(table, stats);
  }
  return stats;
}

/** What the statistics of a result's column cover: everything for these, count and blanks else. */
export type StatsKind = "number" | "temporal" | "text" | "boolean" | "other";

export function statsKind(type: DataType): StatsKind {
  const kind = columnKind(type);
  if (kind !== "other") return kind;
  if (DataType.isUtf8(type) || DataType.isLargeUtf8(type)) return "text";
  return DataType.isBool(type) ? "boolean" : "other";
}

export type ResultColumnStats = {
  kind: StatsKind;
  count: number;
  blanks: number;
  /** Null for a kind that isn't counted. */
  distinct: number | null;
  /** As text; null for a column that isn't a number or date, or has no values. */
  min: string | null;
  max: string | null;
  /** Equal-width bins of a number or date column; dates as milliseconds since 1970. */
  histogram: { from: number; to: number; count: number }[];
  /** The most common values, NULL included, with how many rows have each. */
  top: { value: string | null; count: number }[];
};

export const TOP_VALUES = 10;

/** The queries behind a result column's statistics, over the result of `source`. */
export function resultColumnStatsSql(source: string, name: string, kind: StatsKind) {
  const column = quoteIdentifier(name);
  const binned = kind === "number" || kind === "temporal" ? kind : null;
  const from = `FROM (\n${withoutFinalSemicolon(source)}\n) AS source`;
  const measures = ["count(*) AS count", `count(*) - count(${column}) AS blanks`];
  if (kind !== "other") measures.push(`count(DISTINCT ${column}) AS distinct_count`);
  if (binned) {
    measures.push(
      `CAST(min(${column}) AS VARCHAR) AS min_value`,
      `CAST(max(${column}) AS VARCHAR) AS max_value`,
    );
  }
  return {
    summary: `SELECT ${measures.join(", ")} ${from}`,
    top:
      kind === "other"
        ? null
        : `SELECT CAST(${column} AS VARCHAR) AS value, count(*) AS count ${from}
GROUP BY 1 ORDER BY 2 DESC, 1 NULLS LAST LIMIT ${TOP_VALUES}`,
    histogram: binned
      ? chartSql(source, {
          type: "histogram",
          x: { name, kind: binned },
          y: null,
          aggregate: "count",
        })
      : null,
  };
}

/** The statistics of the column `name`, of type `type`, in the result of `source`. */
export async function loadResultColumnStats(
  source: string,
  name: string,
  type: DataType,
): Promise<ResultColumnStats> {
  const kind = statsKind(type);
  const sql = resultColumnStatsSql(source, name, kind);
  // One after another: the engine runs one query at a time anyway.
  const summary = (await query(sql.summary)).toArray()[0];
  const top = sql.top ? (await query(sql.top)).toArray() : [];
  const histogram = sql.histogram ? (await query(sql.histogram)).toArray() : [];
  const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
  return {
    kind,
    count: Number(summary?.count ?? 0),
    blanks: Number(summary?.blanks ?? 0),
    distinct: kind === "other" ? null : Number(summary?.distinct_count ?? 0),
    min: text(summary?.min_value),
    max: text(summary?.max_value),
    histogram: histogram.map((bin) => ({
      from: Number(bin.x),
      to: Number(bin.x_end),
      count: Number(bin.y),
    })),
    top: top.map((row) => ({ value: text(row.value), count: Number(row.count) })),
  };
}
