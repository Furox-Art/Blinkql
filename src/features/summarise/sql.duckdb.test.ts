// @vitest-environment node
// Runs the generated SQL in Node's DuckDB, to show that it works and gives the right numbers.
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { catalogTables } from "@/features/templates/test-utils";
import { type Combination, combinePreviewSql, combineSql } from "./combine-sql";
import { summariseSql } from "./summarise-sql";

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(`CREATE TABLE sales AS SELECT * FROM (VALUES
    ('North', 'Bolt', 10.5, DATE '2026-01-03'), ('North', 'Bolt', 4.5, DATE '2026-02-01'),
    ('North', 'Nut', 3.0, DATE '2026-01-09'), ('South', 'Bolt', 30.0, DATE '2026-03-01'),
    ('South', NULL, 1.0, DATE '2025-12-30')
  ) AS t(region, product, amount, sold_on)`);
  await connection.run(`CREATE TABLE targets AS SELECT * FROM (VALUES
    ('North', 'Bolt', 20), ('South', 'Bolt', 25), ('West', 'Bolt', 5)
  ) AS t(region, product, target)`);
});

afterAll(() => {
  connection.closeSync();
});

async function rows(sql: string) {
  return (await connection.runAndReadAll(sql)).getRowObjectsJS();
}

async function columnsOf(name: string) {
  const table = (await catalogTables(connection)).find((candidate) => candidate.name === name);
  if (!table) throw new Error(`No table ${name}`);
  return table;
}

describe("generated SQL", () => {
  it("summarises with filters, largest total first", async () => {
    const sql = summariseSql(
      {
        table: "sales",
        groupBy: ["region"],
        measures: [
          { kind: "sum", column: "amount" },
          { kind: "count" },
          { kind: "count_distinct", column: "product" },
          { kind: "median", column: "amount" },
        ],
        filters: [
          { column: "sold_on", operator: ">=", value: "2026-01-01" },
          { column: "product", operator: "contains", value: "BOL" },
        ],
      },
      (await columnsOf("sales")).columns,
    );
    expect(await rows(sql)).toEqual([
      { region: "South", sum_amount: 30, row_count: 1n, distinct_product: 1n, median_amount: 30 },
      { region: "North", sum_amount: 15, row_count: 2n, distinct_product: 1n, median_amount: 7.5 },
    ]);
  });

  it("previews and joins two tables on two keys", async () => {
    const sales = await columnsOf("sales");
    const targets = await columnsOf("targets");
    const combination: Combination = {
      first: "sales",
      second: "targets",
      keys: [
        { first: "region", second: "region" },
        { first: "product", second: "product" },
      ],
      kind: "full",
    };
    expect(await rows(combinePreviewSql(combination, sales, targets))).toEqual([
      { matched: 3n, only_first: 2n, only_second: 1n },
    ]);
    const joined = await rows(combineSql(combination, sales, targets));
    expect(joined).toHaveLength(6);
    expect(Object.keys(joined[0] ?? {})).toEqual([
      "region",
      "product",
      "amount",
      "sold_on",
      "targets_region",
      "targets_product",
      "target",
    ]);
  });
});
