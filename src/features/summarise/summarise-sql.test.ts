import { describe, expect, it } from "vitest";
import { type Summary, summariseSql } from "./summarise-sql";

const columns = [
  { name: "region", type: "VARCHAR" },
  { name: "product", type: "VARCHAR" },
  { name: "amount", type: "DECIMAL(18,3)" },
  { name: "sold_on", type: "DATE" },
  { name: "Unit Price", type: "DOUBLE" },
  { name: 'say "hi"', type: "VARCHAR" },
  { name: "order", type: "INTEGER" },
];

const summary = (change: Partial<Summary> = {}): Summary => ({
  table: "sales",
  groupBy: [],
  measures: [{ kind: "count" }],
  filters: [],
  ...change,
});

describe("summariseSql", () => {
  it("groups, totals and orders by the first measure, largest first", () => {
    expect(
      summariseSql(
        summary({
          groupBy: ["region", "product"],
          measures: [{ kind: "sum", column: "amount" }, { kind: "count" }],
        }),
        columns,
      ),
    ).toBe(
      `SELECT
  region,
  product,
  sum(amount) AS sum_amount,
  count(*) AS row_count
FROM sales
GROUP BY region, product
ORDER BY sum_amount DESC
`,
    );
  });

  it("writes every kind of measure with a readable name", () => {
    const sql = summariseSql(
      summary({
        measures: [
          { kind: "count" },
          { kind: "sum", column: "amount" },
          { kind: "avg", column: "amount" },
          { kind: "min", column: "sold_on" },
          { kind: "max", column: "sold_on" },
          { kind: "count_distinct", column: "product" },
          { kind: "median", column: "amount" },
        ],
      }),
      columns,
    );
    expect(sql).toContain("count(*) AS row_count");
    expect(sql).toContain("sum(amount) AS sum_amount");
    expect(sql).toContain("avg(amount) AS avg_amount");
    expect(sql).toContain("min(sold_on) AS min_sold_on");
    expect(sql).toContain("max(sold_on) AS max_sold_on");
    expect(sql).toContain("count(DISTINCT product) AS distinct_product");
    expect(sql).toContain("median(amount) AS median_amount");
  });

  it("leaves out GROUP BY and ORDER BY without columns to group by", () => {
    expect(summariseSql(summary(), columns)).toBe("SELECT\n  count(*) AS row_count\nFROM sales\n");
  });

  it("quotes names that need it and makes plain aliases from them", () => {
    const sql = summariseSql(
      summary({
        table: 'my "sales" file',
        groupBy: ['say "hi"', "order"],
        measures: [{ kind: "sum", column: "Unit Price" }],
      }),
      columns,
    );
    expect(sql).toContain('FROM "my ""sales"" file"');
    expect(sql).toContain('  "say ""hi""",\n  "order",');
    expect(sql).toContain('sum("Unit Price") AS sum_unit_price');
    expect(sql).toContain('GROUP BY "say ""hi""", "order"');
  });

  it("keeps aliases apart from each other and from grouped columns", () => {
    const sql = summariseSql(
      summary({
        groupBy: ["region"],
        measures: [{ kind: "count" }, { kind: "count" }, { kind: "sum", column: "amount" }],
      }),
      [...columns, { name: "row_count", type: "INTEGER" }],
    );
    expect(sql).toContain("count(*) AS row_count,\n  count(*) AS row_count_2,");
    const grouped = summariseSql(
      summary({ groupBy: ["row_count"], measures: [{ kind: "count" }] }),
      [...columns, { name: "row_count", type: "INTEGER" }],
    );
    expect(grouped).toContain("count(*) AS row_count_2");
    expect(grouped).toContain("ORDER BY row_count_2 DESC");
  });

  it("writes filters with numbers as numbers and everything else as escaped text", () => {
    const sql = summariseSql(
      summary({
        filters: [
          { column: "amount", operator: ">=", value: " 100.5 " },
          { column: "region", operator: "=", value: "O'Brien" },
          { column: "sold_on", operator: "<", value: "2026-01-01" },
          { column: "product", operator: "<>", value: "x" },
          { column: "product", operator: "contains", value: "Bolt" },
          { column: "amount", operator: "contains", value: "5" },
          { column: "region", operator: "is empty", value: "ignored" },
          { column: "region", operator: "is not empty", value: "" },
        ],
      }),
      columns,
    );
    expect(sql).toContain(
      `WHERE amount >= 100.5
  AND region = 'O''Brien'
  AND sold_on < '2026-01-01'
  AND product <> 'x'
  AND contains(lower(product), 'bolt')
  AND contains(CAST(amount AS VARCHAR), '5')
  AND region IS NULL
  AND region IS NOT NULL
`,
    );
  });

  it("can't be made to run other SQL through a value or a name", () => {
    const sql = summariseSql(
      summary({
        table: 'x"; DROP TABLE y; --',
        filters: [{ column: "region", operator: "=", value: "'; DROP TABLE y; --" }],
      }),
      columns,
    );
    expect(sql).toContain(`FROM "x""; DROP TABLE y; --"`);
    expect(sql).toContain(`WHERE region = '''; DROP TABLE y; --'`);
  });

  it("explains what's missing or wrong", () => {
    expect(() => summariseSql(summary({ table: "" }), columns)).toThrow("Choose a table.");
    expect(() => summariseSql(summary({ measures: [] }), columns)).toThrow(
      "Add at least one total.",
    );
    expect(() => summariseSql(summary({ measures: [{ kind: "sum" }] }), columns)).toThrow(
      "Choose a column for Sum.",
    );
    expect(() =>
      summariseSql(summary({ measures: [{ kind: "sum", column: "region" }] }), columns),
    ).toThrow("Sum needs a number column; region is VARCHAR.");
    expect(() => summariseSql(summary({ groupBy: ["nope"] }), columns)).toThrow(
      "sales has no column named nope.",
    );
    expect(() =>
      summariseSql(summary({ filters: [{ column: "", operator: "=", value: "1" }] }), columns),
    ).toThrow("Choose a column for each filter.");
    expect(() =>
      summariseSql(
        summary({ filters: [{ column: "amount", operator: ">", value: "lots" }] }),
        columns,
      ),
    ).toThrow("amount is a number column, so its filter needs a number.");
    expect(() =>
      summariseSql(summary({ filters: [{ column: "region", operator: "=", value: "" }] }), columns),
    ).toThrow("Type a value for the filter on region.");
  });
});
