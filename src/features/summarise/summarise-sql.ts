// "Group and summarise": the SQL for totals per group of rows, written the way a person would, so
// it can be read and changed in the editor afterwards.
import type { TableColumn } from "@/features/catalog/catalog";
import { quoteString, sqlName } from "@/features/catalog/formats";
import { columnTypeOf } from "@/features/templates/template";

export type MeasureKind = "count" | "sum" | "avg" | "min" | "max" | "count_distinct" | "median";

/** A total to calculate per group: a count of rows, or a function of one column. */
export type Measure = { kind: MeasureKind; column?: string };

export const measureKinds: readonly {
  kind: MeasureKind;
  label: string;
  /** Whether it needs a number column, rather than any column. */
  numeric?: boolean;
}[] = [
  { kind: "count", label: "Count rows" },
  { kind: "sum", label: "Sum", numeric: true },
  { kind: "avg", label: "Average", numeric: true },
  { kind: "min", label: "Smallest" },
  { kind: "max", label: "Largest" },
  { kind: "count_distinct", label: "Count different values" },
  { kind: "median", label: "Median", numeric: true },
];

export type FilterOperator =
  | "="
  | "<>"
  | ">"
  | ">="
  | "<"
  | "<="
  | "contains"
  | "is empty"
  | "is not empty";

export const filterOperators: readonly { operator: FilterOperator; label: string }[] = [
  { operator: "=", label: "is" },
  { operator: "<>", label: "is not" },
  { operator: ">", label: "is more than" },
  { operator: ">=", label: "is at least" },
  { operator: "<", label: "is less than" },
  { operator: "<=", label: "is at most" },
  { operator: "contains", label: "contains" },
  { operator: "is empty", label: "is empty" },
  { operator: "is not empty", label: "is not empty" },
];

/** Whether a filter with `operator` compares with a typed value. */
export function takesValue(operator: FilterOperator): boolean {
  return operator !== "is empty" && operator !== "is not empty";
}

/** Keeps the rows whose `column` passes `operator` with `value`, typed as text. */
export type Filter = { column: string; operator: FilterOperator; value: string };

export type Summary = {
  table: string;
  groupBy: readonly string[];
  measures: readonly Measure[];
  filters: readonly Filter[];
};

const sqlFunctions: Record<Exclude<MeasureKind, "count" | "count_distinct">, string> = {
  sum: "sum",
  avg: "avg",
  min: "min",
  max: "max",
  median: "median",
};

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;

/** `name` as part of an alias: lowercase letters, digits and underscores, e.g. unit_price. */
export function aliasPart(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "value"
  );
}

/** The condition `filter` stands for, with its value as a literal of the column's kind. */
function condition(filter: Filter, columns: readonly TableColumn[], table: string): string {
  if (!filter.column) throw new Error("Choose a column for each filter.");
  const column = findColumn(columns, filter.column, table);
  const name = sqlName(column.name);
  const kind = columnTypeOf(column.type);
  if (filter.operator === "is empty") return `${name} IS NULL`;
  if (filter.operator === "is not empty") return `${name} IS NOT NULL`;
  const value = filter.value.trim();
  if (!value) throw new Error(`Type a value for the filter on ${column.name}.`);
  if (filter.operator === "contains") {
    // Case doesn't matter to someone searching for a word, and a number can be searched as text.
    return kind === "text"
      ? `contains(lower(${name}), ${quoteString(value.toLowerCase())})`
      : `contains(CAST(${name} AS VARCHAR), ${quoteString(value)})`;
  }
  if (kind === "number") {
    if (!NUMBER.test(value)) {
      throw new Error(`${column.name} is a number column, so its filter needs a number.`);
    }
    return `${name} ${filter.operator} ${value}`;
  }
  // A text literal: DuckDB casts it to the column's type, so dates and times compare as such.
  return `${name} ${filter.operator} ${quoteString(value)}`;
}

function findColumn(columns: readonly TableColumn[], name: string, table: string): TableColumn {
  const column = columns.find((candidate) => candidate.name === name);
  if (!column) throw new Error(`${table} has no column named ${name}.`);
  return column;
}

/**
 * The query for `summary` over a table with `columns`: one row per group, each measure under a
 * plain name such as sum_amount, largest first by the first measure. Throws a message for the
 * user when something is missing or doesn't fit.
 */
export function summariseSql(summary: Summary, columns: readonly TableColumn[]): string {
  const { table, groupBy, measures, filters } = summary;
  if (!table) throw new Error("Choose a table.");
  if (measures.length === 0) throw new Error("Add at least one total.");
  const groups = groupBy.map((name) => sqlName(findColumn(columns, name, table).name));
  const taken = new Set(groupBy.map(aliasPart));
  const totals = measures.map(({ kind, column: columnName }) => {
    const { label, numeric } = measureKinds.find((candidate) => candidate.kind === kind) ?? {};
    let expression = "count(*)";
    let alias = "row_count";
    if (kind !== "count") {
      if (!columnName) throw new Error(`Choose a column for ${label}.`);
      const column = findColumn(columns, columnName, table);
      if (numeric && columnTypeOf(column.type) !== "number") {
        throw new Error(`${label} needs a number column; ${column.name} is ${column.type}.`);
      }
      const name = sqlName(column.name);
      expression =
        kind === "count_distinct" ? `count(DISTINCT ${name})` : `${sqlFunctions[kind]}(${name})`;
      alias = `${kind === "count_distinct" ? "distinct" : kind}_${aliasPart(column.name)}`;
    }
    let unique = alias;
    for (let n = 2; taken.has(unique); n++) unique = `${alias}_${n}`;
    taken.add(unique);
    return { expression, alias: sqlName(unique) };
  });
  const conditions = filters.map((filter) => condition(filter, columns, table));

  const lines = [
    "SELECT",
    [...groups, ...totals.map(({ expression, alias }) => `${expression} AS ${alias}`)]
      .map((item) => `  ${item}`)
      .join(",\n"),
    `FROM ${sqlName(table)}`,
  ];
  if (conditions.length > 0) lines.push(`WHERE ${conditions.join("\n  AND ")}`);
  if (groups.length > 0) {
    lines.push(`GROUP BY ${groups.join(", ")}`, `ORDER BY ${totals[0]?.alias} DESC`);
  }
  return `${lines.join("\n")}\n`;
}
