// "Combine files": the SQL that joins two tables on pairs of key columns, and a query that counts
// how many rows match before the join is run.
import type { ImportedTable } from "@/features/catalog/catalog";
import { sqlName } from "@/features/catalog/formats";
import { aliasPart } from "./summarise-sql";

export type JoinKind = "inner" | "left" | "full";

export const joinKinds: readonly { kind: JoinKind; label: string; description: string }[] = [
  { kind: "inner", label: "Rows in both", description: "Only rows that have a match." },
  {
    kind: "left",
    label: "All rows from the first",
    description: "Every row of the first table, with the second's values where they match.",
  },
  {
    kind: "full",
    label: "All rows from either",
    description: "Every row of both tables, side by side where they match.",
  },
];

const joinKeywords: Record<JoinKind, string> = {
  inner: "JOIN",
  left: "LEFT JOIN",
  full: "FULL JOIN",
};

export type KeyPair = { first: string; second: string };

export type Combination = {
  first: string;
  second: string;
  keys: readonly KeyPair[];
  kind: JoinKind;
};

type Table = Pick<ImportedTable, "name" | "columns">;

/** How the rows of two tables pair up on their keys. */
export type MatchCounts = { matched: number; onlyFirst: number; onlySecond: number };

/**
 * Each key pair, checked, as a function giving the column to compare from `which` table, read
 * through `prefix` (a. or b.). Keys of different types compare as text, so 1001 matches '1001'.
 */
function keyColumns(
  { first: firstName, second: secondName, keys }: Combination,
  first: Table,
  second: Table,
): ((which: "first" | "second", prefix?: string) => string)[] {
  if (!firstName || !secondName) throw new Error("Choose two tables.");
  if (keys.length === 0) throw new Error("Choose at least one pair of columns to match on.");
  return keys.map((pair) => {
    if (!pair.first || !pair.second) {
      throw new Error("Choose a column from each table for every pair.");
    }
    const a = first.columns.find(({ name }) => name === pair.first);
    if (!a) throw new Error(`${first.name} has no column named ${pair.first}.`);
    const b = second.columns.find(({ name }) => name === pair.second);
    if (!b) throw new Error(`${second.name} has no column named ${pair.second}.`);
    return (which, prefix = "") => {
      const name = `${prefix}${sqlName(which === "first" ? a.name : b.name)}`;
      return a.type === b.type ? name : `CAST(${name} AS VARCHAR)`;
    };
  });
}

/**
 * The join of `first` and `second` that `combination` describes: every column of the first, then
 * every column of the second, those whose names the first already has renamed after the second
 * table, e.g. shipments_qty. Throws a message for the user when something is missing.
 */
export function combineSql(combination: Combination, first: Table, second: Table): string {
  const keys = keyColumns(combination, first, second);
  // DuckDB's names ignore case, so Qty and qty clash.
  const taken = new Set(
    [...first.columns, ...second.columns].map(({ name }) => name.toLowerCase()),
  );
  const firstNames = new Set(first.columns.map(({ name }) => name.toLowerCase()));
  const secondColumns = second.columns.map(({ name }) => {
    if (!firstNames.has(name.toLowerCase())) return `b.${sqlName(name)}`;
    const alias = `${aliasPart(second.name)}_${aliasPart(name)}`;
    let unique = alias;
    for (let n = 2; taken.has(unique); n++) unique = `${alias}_${n}`;
    taken.add(unique);
    return `b.${sqlName(name)} AS ${sqlName(unique)}`;
  });
  return `SELECT
${["a.*", ...secondColumns].map((item) => `  ${item}`).join(",\n")}
FROM ${sqlName(first.name)} AS a
${joinKeywords[combination.kind]} ${sqlName(second.name)} AS b
  ON ${keys.map((key) => `${key("first", "a.")} = ${key("second", "b.")}`).join("\n  AND ")}
`;
}

/**
 * A query with one row of MatchCounts columns (matched, only_first, only_second): the rows the
 * join pairs up, and the rows of each table that nothing matches. It reads only the key columns.
 */
export function combinePreviewSql(combination: Combination, first: Table, second: Table): string {
  const keys = keyColumns(combination, first, second);
  const side = (table: Table, which: "first" | "second") =>
    `(SELECT ${keys.map((key, index) => `${key(which)} AS key_${index + 1}`).join(", ")}, ` +
    `true AS in_${which} FROM ${sqlName(table.name)})`;
  return `SELECT
  count(*) FILTER (WHERE a.in_first AND b.in_second) AS matched,
  count(*) FILTER (WHERE b.in_second IS NULL) AS only_first,
  count(*) FILTER (WHERE a.in_first IS NULL) AS only_second
FROM ${side(first, "first")} AS a
FULL JOIN ${side(second, "second")} AS b
  ON ${keys.map((_, index) => `a.key_${index + 1} = b.key_${index + 1}`).join("\n  AND ")}
`;
}

/** How many rows a join of `kind` gives, from its match counts. */
export function resultRows(
  { matched, onlyFirst, onlySecond }: MatchCounts,
  kind: JoinKind,
): number {
  return matched + (kind === "inner" ? 0 : onlyFirst) + (kind === "full" ? onlySecond : 0);
}
