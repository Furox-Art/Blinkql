// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { mrrChurn } from "./mrr-churn";

// A small subscriptions table shaped like the sample. A and B start in January; C starts and is
// cancelled in February, and D starts then too; B is cancelled in March.
const SAMPLE = `CREATE TABLE subscriptions AS SELECT * FROM (VALUES
  ('A', 'Starter', 10.00::DECIMAL(10, 2), DATE '2026-01-10', NULL::DATE),
  ('B', 'Team', 20.00::DECIMAL(10, 2), DATE '2026-01-15', DATE '2026-03-05'),
  ('C', 'Team', 30.00::DECIMAL(10, 2), DATE '2026-02-01', DATE '2026-02-20'),
  ('D', 'Business', 40.00::DECIMAL(10, 2), DATE '2026-02-10', NULL::DATE)
) AS t(subscription_id, plan, monthly_price, started_on, cancelled_on)`;

const expected = [
  {
    month: new Date("2026-01-01"),
    active: 2n,
    mrr: 30,
    new: 2n,
    churned: 0n,
    churn_rate_pct: null,
  },
  { month: new Date("2026-02-01"), active: 3n, mrr: 70, new: 2n, churned: 1n, churn_rate_pct: 0 },
  {
    month: new Date("2026-03-01"),
    active: 2n,
    mrr: 50,
    new: 0n,
    churned: 1n,
    churn_rate_pct: 33.3,
  },
];

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  await connection.run(SAMPLE);
});

afterAll(() => {
  connection.closeSync();
});

describe("Monthly recurring revenue and churn", () => {
  it("runs on the sample, leaving same-month cancellations out of the rate", async () => {
    const { rows } = await runTemplate(connection, mrrChurn);
    expect(rows).toEqual(expected);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "subscriptions", {
      started_on: "Start Date",
      cancelled_on: "Cancellation Date",
      monthly_price: "MRR",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(mrrChurn, mine);
    expect(mapping).toEqual({
      subscriptions: {
        table: name,
        columns: {
          started_on: "Start Date",
          cancelled_on: "Cancellation Date",
          monthly_price: "MRR",
        },
      },
    });
    const { rows } = await runTemplate(connection, mrrChurn, { mapping });
    expect(rows).toEqual(expected);
  });

  it("runs on a file where nothing has been cancelled yet", async () => {
    await connection.run(
      "CREATE TABLE new_subscriptions AS SELECT * FROM subscriptions WHERE cancelled_on IS NULL",
    );
    const { rows } = await runTemplate(connection, mrrChurn, {
      mapping: {
        subscriptions: {
          table: "new_subscriptions",
          columns: {
            started_on: "started_on",
            cancelled_on: "cancelled_on",
            monthly_price: "monthly_price",
          },
        },
      },
    });
    expect(rows.map(({ month, active, mrr }) => ({ month, active, mrr }))).toEqual([
      { month: new Date("2026-01-01"), active: 1n, mrr: 10 },
      { month: new Date("2026-02-01"), active: 2n, mrr: 50 },
    ]);
  });

  it("charts columns of its result", async () => {
    const { columns } = await runTemplate(connection, mrrChurn);
    expect(columns).toContain(mrrChurn.chart?.x);
    expect(columns).toContain(mrrChurn.chart?.y);
  });
});

describe("Monthly recurring revenue and churn on the sample data", () => {
  it("grows revenue over two years while losing a few percent of subscriptions a month", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "subscriptions");
      const { rows } = await runTemplate(db, mrrChurn);
      expect(rows).toHaveLength(24);
      expect(rows[0]?.month).toEqual(new Date("2024-12-01"));
      expect(rows.at(-1)?.month).toEqual(new Date("2026-11-01"));
      expect(rows.at(-1)?.mrr as number).toBeGreaterThan(3 * (rows[2]?.mrr as number));
      for (const row of rows.slice(2)) {
        expect(row.churn_rate_pct as number).toBeGreaterThan(0);
        expect(row.churn_rate_pct as number).toBeLessThan(15);
      }
    } finally {
      db.closeSync();
    }
  });
});
