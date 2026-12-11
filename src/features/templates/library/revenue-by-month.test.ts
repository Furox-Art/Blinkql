// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { revenueByMonth } from "./revenue-by-month";

// A small orders table shaped like the sample: two months, three orders in January across two
// regions (one on the month's last day) and one in February.
const SAMPLE = `CREATE TABLE orders AS SELECT * FROM (VALUES
  (1, 'C-1', DATE '2026-01-05', 'Europe', 10.00::DECIMAL(10, 2), false),
  (2, 'C-2', DATE '2026-01-20', 'Asia Pacific', 40.00::DECIMAL(10, 2), false),
  (3, 'C-1', DATE '2026-01-31', 'Europe', 20.00::DECIMAL(10, 2), true),
  (4, 'C-3', DATE '2026-02-01', 'Europe', 5.50::DECIMAL(10, 2), false)
) AS t(order_id, customer_id, ordered_at, region, total, returned)`;

const expected = [
  {
    month: new Date("2026-01-01"),
    segment: "Asia Pacific",
    orders: 1n,
    revenue: 40,
    avg_order: 40,
  },
  { month: new Date("2026-01-01"), segment: "Europe", orders: 2n, revenue: 30, avg_order: 15 },
  { month: new Date("2026-02-01"), segment: "Europe", orders: 1n, revenue: 5.5, avg_order: 5.5 },
];

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(SAMPLE);
});

afterAll(() => {
  connection.closeSync();
});

describe("Revenue by month", () => {
  it("runs on the sample, split by region", async () => {
    const { rows } = await runTemplate(connection, revenueByMonth);
    expect(rows).toEqual(expected);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "orders", {
      ordered_at: "Order Date",
      total: "Amount",
      region: "Channel",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(revenueByMonth, mine);
    expect(mapping).toEqual({
      orders: {
        table: name,
        columns: { ordered_at: "Order Date", total: "Amount", segment: "Channel" },
      },
    });
    const { rows } = await runTemplate(connection, revenueByMonth, { mapping });
    expect(rows).toEqual(expected);
  });

  it("runs without the optional group column, one row a month", async () => {
    const { rows } = await runTemplate(connection, revenueByMonth, {
      mapping: {
        orders: { table: "orders", columns: { ordered_at: "ordered_at", total: "total" } },
      },
    });
    expect(rows).toEqual([
      { month: new Date("2026-01-01"), segment: null, orders: 3n, revenue: 70, avg_order: 23.33 },
      { month: new Date("2026-02-01"), segment: null, orders: 1n, revenue: 5.5, avg_order: 5.5 },
    ]);
  });

  it("charts columns of its result", async () => {
    const { columns } = await runTemplate(connection, revenueByMonth);
    expect(columns).toContain(revenueByMonth.chart?.x);
    expect(columns).toContain(revenueByMonth.chart?.y);
  });
});

describe("Revenue by month on the sample data", () => {
  it("covers twelve months in every region, adding up to all the orders", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "orders");
      const { rows } = await runTemplate(db, revenueByMonth);
      expect(new Set(rows.map((row) => (row.month as Date).getTime())).size).toBe(12);
      // Six regions and the orders with none.
      expect(rows).toHaveLength(12 * 7);
      expect(rows.reduce((sum, row) => sum + Number(row.orders), 0)).toBe(20000);
      expect(rows.every((row) => (row.revenue as number) > 0)).toBe(true);
    } finally {
      db.closeSync();
    }
  });
});
