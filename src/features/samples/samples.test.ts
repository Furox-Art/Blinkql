// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { samples } from "./samples";

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
  for (const sample of samples) {
    await connection.run(`CREATE TABLE ${sample.name} AS ${sample.sql}`);
  }
});

afterAll(() => {
  connection.closeSync();
});

async function rows(sql: string): Promise<Record<string, unknown>[]> {
  return (await connection.runAndReadAll(sql)).getRowObjectsJS();
}

async function value(sql: string): Promise<unknown> {
  return (await connection.runAndReadAll(sql)).getRowsJS()[0]?.[0];
}

const columns: Record<string, Record<string, string>> = {
  orders: {
    order_id: "INTEGER",
    customer_id: "VARCHAR",
    ordered_at: "DATE",
    region: "VARCHAR",
    total: "DECIMAL(10,2)",
    returned: "BOOLEAN",
  },
  web_events: {
    session_id: "VARCHAR",
    user_id: "VARCHAR",
    event_time: "TIMESTAMP",
    event: "VARCHAR",
    page: "VARCHAR",
    device: "VARCHAR",
    country: "VARCHAR",
  },
  subscriptions: {
    subscription_id: "VARCHAR",
    customer: "VARCHAR",
    plan: "VARCHAR",
    monthly_price: "DECIMAL(10,2)",
    started_on: "DATE",
    cancelled_on: "DATE",
  },
  machine_telemetry: {
    machine_id: "VARCHAR",
    minute_at: "TIMESTAMP",
    planned: "BOOLEAN",
    running: "BOOLEAN",
    ideal_cycle_s: "DOUBLE",
    total_count: "INTEGER",
    good_count: "INTEGER",
  },
  breakdowns: {
    breakdown_id: "INTEGER",
    machine_id: "VARCHAR",
    reason: "VARCHAR",
    started_at: "TIMESTAMP",
    ended_at: "TIMESTAMP",
  },
  shift_output: {
    machine_id: "VARCHAR",
    operator_id: "VARCHAR",
    event_at: "TIMESTAMP",
    units: "INTEGER",
  },
  attendance: {
    operator_id: "VARCHAR",
    shift: "VARCHAR",
    clock_in: "TIMESTAMP",
    clock_out: "TIMESTAMP",
  },
  quality_checks: {
    check_id: "INTEGER",
    machine_id: "VARCHAR",
    checked_at: "TIMESTAMP",
    inspected: "INTEGER",
    rejected: "INTEGER",
    defect_type: "VARCHAR",
  },
  erp_orders: {
    order_id: "VARCHAR",
    item_code: "VARCHAR",
    planned_qty: "INTEGER",
    reported_qty: "INTEGER",
  },
  mes_orders: { work_order: "VARCHAR", part_number: "VARCHAR", good_qty: "INTEGER" },
  item_import: {
    item_code: "VARCHAR",
    description: "VARCHAR",
    uom: "VARCHAR",
    plant_code: "VARCHAR",
  },
  plants: { plant_code: "VARCHAR", plant_name: "VARCHAR" },
  shipments: {
    shipment_id: "VARCHAR",
    carrier: "VARCHAR",
    origin: "VARCHAR",
    destination: "VARCHAR",
    ship_date: "DATE",
    promised_date: "DATE",
    delivered_date: "DATE",
    weight_kg: "DOUBLE",
    freight_cost: "DOUBLE",
  },
};

describe("samples", () => {
  it("are the tables templates are written against", () => {
    expect(samples.map((sample) => sample.name)).toEqual(Object.keys(columns));
    for (const sample of samples) {
      expect(sample.title).not.toBe("");
      expect(sample.description).not.toBe("");
    }
  });

  it.each(samples.map((sample) => sample.name))(
    "%s has the agreed columns and types",
    async (name) => {
      const described = await rows(`DESCRIBE ${name}`);
      expect(
        Object.fromEntries(described.map((row) => [row.column_name, row.column_type])),
      ).toEqual(columns[name]);
      expect(Number(await value(`SELECT count(*) FROM ${name}`))).toBeGreaterThan(0);
    },
  );

  it("are the same on every run", async () => {
    // Each table holds the first run; rows are compared in the engine, as there are many.
    for (const { name, sql } of samples) {
      expect(
        await value(
          `SELECT count(*) FROM (SELECT * FROM (${sql}) EXCEPT ALL SELECT * FROM ${name})`,
        ),
      ).toBe(0n);
      expect(await value(`SELECT count(*) FROM (${sql})`)).toBe(
        await value(`SELECT count(*) FROM ${name}`),
      );
    }
  });

  it("sell for a year to repeat customers, with growth, returns and a few missing regions", async () => {
    const [shape] = await rows(`SELECT
        count(*) AS orders,
        count(DISTINCT order_id) AS ids,
        count(DISTINCT customer_id) AS customers,
        count(DISTINCT customer_id) FILTER (n > 1) AS repeat_customers,
        min(ordered_at) AS first_ordered,
        max(ordered_at) AS last_ordered,
        count(DISTINCT date_trunc('month', ordered_at)) AS months,
        avg(CASE WHEN region IS NULL THEN 1 ELSE 0 END) AS no_region,
        avg(CASE WHEN returned THEN 1 ELSE 0 END) AS return_rate,
        count(*) FILTER (total <= 0) AS impossible
      FROM (SELECT *, count(*) OVER (PARTITION BY customer_id) AS n FROM orders)`);
    expect(shape).toMatchObject({ orders: 20000n, ids: 20000n, months: 12n, impossible: 0n });
    expect(shape?.first_ordered).toEqual(new Date("2025-01-01"));
    expect(shape?.last_ordered).toEqual(new Date("2025-12-31"));
    expect(Number(shape?.customers)).toBeGreaterThan(2000);
    expect(Number(shape?.repeat_customers)).toBeGreaterThan(Number(shape?.customers) / 2);
    expect(Number(shape?.no_region)).toBeGreaterThan(0.01);
    expect(Number(shape?.no_region)).toBeLessThan(0.03);
    expect(Number(shape?.return_rate)).toBeGreaterThan(0.03);
    expect(Number(shape?.return_rate)).toBeLessThan(0.15);
    const months = await rows(`SELECT count(*) AS n FROM orders
      WHERE month(ordered_at) IN (1, 12) GROUP BY month(ordered_at) ORDER BY month(ordered_at)`);
    expect(Number(months[1]?.n)).toBeGreaterThan(1.5 * Number(months[0]?.n));
    expect(
      await value(`SELECT count(*) FROM (SELECT customer_id FROM orders WHERE region IS NOT NULL
        GROUP BY customer_id HAVING count(DISTINCT region) > 1)`),
    ).toBe(0n);
  });

  it("lose website sessions at each step from page view to purchase", async () => {
    const funnel = await rows(`SELECT event, count(DISTINCT session_id) AS sessions
      FROM web_events GROUP BY event ORDER BY sessions DESC`);
    expect(funnel.map((step) => step.event)).toEqual([
      "page_view",
      "add_to_cart",
      "checkout",
      "purchase",
    ]);
    const [visits, , , purchases] = funnel.map((step) => Number(step.sessions));
    expect(visits).toBe(10000);
    expect(purchases).toBeGreaterThan(500);
    expect(purchases).toBeLessThan(2000);
    // Every session that buys went through each step before it, in order.
    expect(
      await value(`SELECT count(*) FROM (
        SELECT session_id,
          min(event_time) FILTER (event = 'add_to_cart') AS cart,
          min(event_time) FILTER (event = 'checkout') AS checkout,
          min(event_time) FILTER (event = 'purchase') AS purchase
        FROM web_events GROUP BY session_id)
      WHERE purchase IS NOT NULL AND NOT (cart < checkout AND checkout < purchase)`),
    ).toBe(0n);
    const devices = await rows(`SELECT device,
        count(DISTINCT session_id) FILTER (event = 'purchase') / count(DISTINCT session_id) AS rate
      FROM web_events GROUP BY device ORDER BY rate`);
    expect(devices.map((device) => device.device)).toEqual(["mobile", "tablet", "desktop"]);
    expect(Number(await value("SELECT count(*) FROM web_events"))).toBeGreaterThan(20000);
  });

  it("start and cancel subscriptions over two years, cheaper plans churning more", async () => {
    const [shape] = await rows(`SELECT
        count(*) AS subscriptions,
        min(started_on) AS first_started,
        max(started_on) AS last_started,
        max(cancelled_on) AS last_cancelled,
        count(*) FILTER (cancelled_on IS NULL) AS active,
        count(*) FILTER (cancelled_on <= started_on OR monthly_price <= 0) AS impossible
      FROM subscriptions`);
    expect(shape).toMatchObject({ subscriptions: 2000n, impossible: 0n });
    expect(shape?.first_started).toEqual(new Date("2024-12-01"));
    expect(shape?.last_started).toEqual(new Date("2026-11-30"));
    expect(Number(shape?.active)).toBeGreaterThan(1000);
    expect(Number(shape?.active)).toBeLessThan(1800);
    const plans = await rows(`SELECT plan, avg(CASE WHEN cancelled_on IS NULL THEN 0 ELSE 1 END)
        AS cancelled FROM subscriptions GROUP BY plan ORDER BY cancelled`);
    expect(plans.map((plan) => plan.plan)).toEqual(["Business", "Team", "Starter"]);
  });

  it("give each machine a plausible OEE, ranked differently", async () => {
    const oee = await rows(`SELECT machine_id,
        count(*) FILTER (running) / count(*) FILTER (planned) AS availability,
        sum(ideal_cycle_s * total_count) / 60 / count(*) FILTER (running) AS performance,
        sum(good_count) / sum(total_count) AS quality,
        availability * performance * quality AS oee
      FROM machine_telemetry GROUP BY ALL ORDER BY oee`);
    expect(oee).toHaveLength(8);
    for (const machine of oee) {
      expect(Number(machine.oee)).toBeGreaterThan(0.5);
      expect(Number(machine.oee)).toBeLessThan(0.9);
    }
    expect(Number(oee.at(-1)?.oee) - Number(oee[0]?.oee)).toBeGreaterThan(0.15);
  });

  it("count parts only while running, and never more good parts than parts", async () => {
    expect(
      await value(`SELECT count(*) FROM machine_telemetry
        WHERE good_count > total_count OR good_count < 0 OR (NOT running AND total_count > 0)
          OR (running AND NOT planned)`),
    ).toBe(0n);
    expect(await value("SELECT count(*) FILTER (NOT planned) > 0 FROM machine_telemetry")).toBe(
      true,
    );
  });

  it("log breakdowns that end after they start, where the machine stops running", async () => {
    expect(await value("SELECT count(*) FROM breakdowns WHERE ended_at <= started_at")).toBe(0n);
    expect(Number(await value("SELECT count(*) FROM breakdowns"))).toBeGreaterThan(150);
    expect(Number(await value("SELECT count(DISTINCT reason) FROM breakdowns"))).toBe(8);
    expect(
      await value(`SELECT count(*) FROM breakdowns b JOIN machine_telemetry t
        ON t.machine_id = b.machine_id AND t.minute_at >= b.started_at AND t.minute_at < b.ended_at
        WHERE t.running`),
    ).toBe(0n);
  });

  it("include night shifts that end the next day, and output either side of midnight", async () => {
    const nights = await rows(`SELECT clock_out::DATE > clock_in::DATE AS next_day, count(*) AS n
      FROM attendance WHERE shift = 'C' GROUP BY ALL`);
    expect(nights).toEqual([{ next_day: true, n: expect.any(BigInt) }]);
    expect(
      await value(`SELECT count(*) FROM attendance
        WHERE clock_out <= clock_in OR (shift != 'C' AND clock_out::DATE != clock_in::DATE)`),
    ).toBe(0n);
    const late = await rows(`SELECT hour(event_at) >= 22 AS before_midnight, count(*) AS n
      FROM shift_output WHERE hour(event_at) >= 22 OR hour(event_at) < 6 GROUP BY ALL
      ORDER BY before_midnight`);
    expect(late.map((row) => row.before_midnight)).toEqual([false, true]);
  });

  it("never reject more parts than were inspected, and name a defect only when rejecting", async () => {
    expect(
      await value(`SELECT count(*) FROM quality_checks
        WHERE rejected > inspected OR rejected < 0 OR (rejected = 0) != (defect_type IS NULL)`),
    ).toBe(0n);
    expect(
      Number(await value("SELECT count(*) FROM quality_checks WHERE rejected > 0")),
    ).toBeGreaterThan(0);
  });

  it("disagree between ERP and MES in every way a reconciliation looks for", async () => {
    const [mismatch] = await rows(`SELECT
        count(*) FILTER (work_order IS NULL) AS only_erp,
        count(*) FILTER (order_id IS NULL) AS only_mes,
        count(*) FILTER (reported_qty != good_qty) AS different,
        count(DISTINCT reported_qty - good_qty) FILTER (reported_qty != good_qty) AS amounts
      FROM erp_orders FULL JOIN mes_orders ON order_id = work_order`);
    expect(Number(mismatch?.only_erp)).toBeGreaterThan(0);
    expect(Number(mismatch?.only_mes)).toBeGreaterThan(0);
    expect(Number(mismatch?.different)).toBeGreaterThan(5);
    expect(Number(mismatch?.amounts)).toBeGreaterThan(5);
  });

  it("put faults in the item import for data-quality checks to find", async () => {
    const [faults] = await rows(`SELECT
        count(*) - count(DISTINCT item_code) AS duplicates,
        count(*) FILTER (description IS NULL) AS no_description,
        count(*) FILTER (description = '') AS empty_description,
        count(*) FILTER (uom IS NULL) AS no_uom,
        count(*) FILTER (i.plant_code NOT IN (SELECT plant_code FROM plants)) AS unknown_plant
      FROM item_import i`);
    for (const fault of Object.values(faults ?? {})) expect(Number(fault)).toBeGreaterThan(0);
  });

  it("ship a quarter's freight on 8 lanes with 5 carriers, a few still in transit", async () => {
    const [shape] = await rows(`SELECT
        count(*) AS shipments,
        count(DISTINCT shipment_id) AS ids,
        count(DISTINCT carrier) AS carriers,
        count(DISTINCT (origin, destination)) AS lanes,
        min(ship_date) AS first_shipped,
        max(ship_date) AS last_shipped,
        count(*) FILTER (delivered_date IS NULL) AS in_transit,
        count(*) FILTER (delivered_date < ship_date OR promised_date <= ship_date
          OR weight_kg <= 0 OR freight_cost <= 0) AS impossible
      FROM shipments`);
    expect(shape).toMatchObject({ carriers: 5n, lanes: 8n, impossible: 0n });
    expect(shape?.ids).toBe(shape?.shipments);
    expect(Number(shape?.shipments)).toBeGreaterThan(800);
    expect(shape?.first_shipped).toEqual(new Date("2026-07-01"));
    expect(shape?.last_shipped).toEqual(new Date("2026-09-30"));
    expect(Number(shape?.in_transit)).toBeGreaterThan(0);
    expect(Number(shape?.in_transit)).toBeLessThan(Number(shape?.shipments) / 20);
  });

  it("set carriers apart on punctuality and price, and lanes on transit time", async () => {
    const carriers = await rows(`SELECT carrier,
        avg(CASE WHEN delivered_date <= promised_date THEN 1 ELSE 0 END)
          FILTER (delivered_date IS NOT NULL) AS on_time,
        sum(freight_cost) / sum(weight_kg) AS per_kg
      FROM shipments GROUP BY ALL ORDER BY on_time`);
    const onTime = carriers.map((carrier) => Number(carrier.on_time));
    expect(onTime.every((rate) => rate > 0.5 && rate < 1)).toBe(true);
    expect(Math.max(...onTime) - Math.min(...onTime)).toBeGreaterThan(0.2);
    const perKg = carriers.map((carrier) => Number(carrier.per_kg));
    expect(Math.max(...perKg) / Math.min(...perKg)).toBeGreaterThan(1.3);
    const lanes = await rows(`SELECT origin, destination,
        median(delivered_date - ship_date) AS median_days
      FROM shipments GROUP BY ALL`);
    const days = lanes.map((lane) => Number(lane.median_days));
    expect(Math.max(...days) - Math.min(...days)).toBeGreaterThanOrEqual(5);
  });
});
