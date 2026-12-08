import { describe, expect, it } from "vitest";
import { type Combination, combinePreviewSql, combineSql, resultRows } from "./combine-sql";

const orders = {
  name: "orders",
  columns: [
    { name: "order_id", type: "VARCHAR" },
    { name: "site", type: "VARCHAR" },
    { name: "qty", type: "INTEGER" },
  ],
};
const shipments = {
  name: "shipments",
  columns: [
    { name: "order_no", type: "BIGINT" },
    { name: "site", type: "VARCHAR" },
    { name: "qty", type: "INTEGER" },
    { name: "orders_qty", type: "INTEGER" },
  ],
};

const combination = (change: Partial<Combination> = {}): Combination => ({
  first: "orders",
  second: "shipments",
  keys: [{ first: "site", second: "site" }],
  kind: "inner",
  ...change,
});

describe("combineSql", () => {
  it("joins on the chosen keys and renames the second table's clashing columns", () => {
    expect(combineSql(combination(), orders, shipments)).toBe(
      `SELECT
  a.*,
  b.order_no,
  b.site AS shipments_site,
  b.qty AS shipments_qty,
  b.orders_qty
FROM orders AS a
JOIN shipments AS b
  ON a.site = b.site
`,
    );
  });

  it("writes each kind of join", () => {
    expect(combineSql(combination({ kind: "left" }), orders, shipments)).toContain(
      "LEFT JOIN shipments AS b",
    );
    expect(combineSql(combination({ kind: "full" }), orders, shipments)).toContain(
      "FULL JOIN shipments AS b",
    );
  });

  it("compares keys of different types as text, and joins on every pair", () => {
    expect(
      combineSql(
        combination({
          keys: [
            { first: "order_id", second: "order_no" },
            { first: "site", second: "site" },
          ],
        }),
        orders,
        shipments,
      ),
    ).toContain(
      "  ON CAST(a.order_id AS VARCHAR) = CAST(b.order_no AS VARCHAR)\n  AND a.site = b.site\n",
    );
  });

  it("keeps renamed columns apart from the first table's", () => {
    const first = {
      name: "orders",
      columns: [...orders.columns, { name: "shipments_qty", type: "INTEGER" }],
    };
    expect(combineSql(combination(), first, shipments)).toContain("b.qty AS shipments_qty_2");
  });

  it("quotes names, so neither names nor values can add SQL", () => {
    const first = { name: 'a"; DROP TABLE x; --', columns: [{ name: "Key Col", type: "VARCHAR" }] };
    const second = { name: "select", columns: [{ name: "Key Col", type: "VARCHAR" }] };
    expect(
      combineSql(
        combination({
          first: first.name,
          second: second.name,
          keys: [{ first: "Key Col", second: "Key Col" }],
        }),
        first,
        second,
      ),
    ).toBe(
      `SELECT
  a.*,
  b."Key Col" AS select_key_col
FROM "a""; DROP TABLE x; --" AS a
JOIN "select" AS b
  ON a."Key Col" = b."Key Col"
`,
    );
  });

  it("explains what's missing or wrong", () => {
    expect(() => combineSql(combination({ first: "" }), orders, shipments)).toThrow(
      "Choose two tables.",
    );
    expect(() => combineSql(combination({ keys: [] }), orders, shipments)).toThrow(
      "Choose at least one pair of columns to match on.",
    );
    expect(() =>
      combineSql(combination({ keys: [{ first: "site", second: "" }] }), orders, shipments),
    ).toThrow("Choose a column from each table for every pair.");
    expect(() =>
      combineSql(combination({ keys: [{ first: "nope", second: "site" }] }), orders, shipments),
    ).toThrow("orders has no column named nope.");
  });
});

describe("combinePreviewSql", () => {
  it("counts matched rows and the rows of each table without a match", () => {
    expect(
      combinePreviewSql(
        combination({ keys: [{ first: "order_id", second: "order_no" }] }),
        orders,
        shipments,
      ),
    ).toBe(
      `SELECT
  CAST(coalesce(sum(a.n * b.n), 0) AS BIGINT) AS matched,
  CAST(coalesce(sum(a.n) FILTER (WHERE b.n IS NULL), 0) AS BIGINT) AS only_first,
  CAST(coalesce(sum(b.n) FILTER (WHERE a.n IS NULL), 0) AS BIGINT) AS only_second
FROM (SELECT CAST(order_id AS VARCHAR) AS key_1, count(*) AS n FROM orders GROUP BY ALL) AS a
FULL JOIN (SELECT CAST(order_no AS VARCHAR) AS key_1, count(*) AS n FROM shipments GROUP BY ALL) AS b
  ON a.key_1 = b.key_1
`,
    );
  });
});

describe("resultRows", () => {
  const counts = { matched: 10, onlyFirst: 3, onlySecond: 2 };
  it("adds up the rows each kind of join keeps", () => {
    expect(resultRows(counts, "inner")).toBe(10);
    expect(resultRows(counts, "left")).toBe(13);
    expect(resultRows(counts, "full")).toBe(15);
  });
});
