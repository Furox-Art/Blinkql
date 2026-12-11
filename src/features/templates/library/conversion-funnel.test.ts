// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { autoMap } from "../template";
import { catalogTables, createSamples, renamedCopy, runTemplate } from "../test-utils";
import { conversionFunnel } from "./conversion-funnel";

// A small events table shaped like the sample. S1 buys; S2 views twice and reaches checkout; S3
// adds to the cart; S4 only views. S5 checks out without a page view and S6 skips the cart, so
// neither gets past the step before the one it missed.
const SAMPLE = `CREATE TABLE web_events AS SELECT * FROM (VALUES
  ('S1', 'U1', 'page_view'), ('S1', 'U1', 'add_to_cart'), ('S1', 'U1', 'checkout'),
  ('S1', 'U1', 'purchase'),
  ('S2', 'U2', 'page_view'), ('S2', 'U2', 'page_view'), ('S2', 'U2', 'add_to_cart'),
  ('S2', 'U2', 'checkout'),
  ('S3', 'U1', 'page_view'), ('S3', 'U1', 'add_to_cart'),
  ('S4', 'U3', 'page_view'),
  ('S5', 'U4', 'add_to_cart'), ('S5', 'U4', 'checkout'),
  ('S6', 'U5', 'page_view'), ('S6', 'U5', 'checkout')
) AS t(session_id, user_id, event)`;

const expected = [
  {
    step_no: 1n,
    step: "page_view",
    sessions: 5n,
    step_conversion_pct: null,
    overall_conversion_pct: 100,
  },
  {
    step_no: 2n,
    step: "add_to_cart",
    sessions: 3n,
    step_conversion_pct: 60,
    overall_conversion_pct: 60,
  },
  {
    step_no: 3n,
    step: "checkout",
    sessions: 2n,
    step_conversion_pct: 66.7,
    overall_conversion_pct: 40,
  },
  {
    step_no: 4n,
    step: "purchase",
    sessions: 1n,
    step_conversion_pct: 50,
    overall_conversion_pct: 20,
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

describe("Conversion funnel", () => {
  it("runs on the sample, counting a session only once it has every earlier step", async () => {
    const { rows } = await runTemplate(connection, conversionFunnel);
    expect(rows).toEqual(expected);
  });

  it("runs on a user's file with other column names, mapped automatically", async () => {
    const name = await renamedCopy(connection, "web_events", {
      session_id: "Visit ID",
      event: "Event Name",
    });
    const mine = (await catalogTables(connection)).filter((table) => table.name === name);
    const mapping = autoMap(conversionFunnel, mine);
    expect(mapping).toEqual({
      events: { table: name, columns: { session: "Visit ID", event: "Event Name" } },
    });
    const { rows } = await runTemplate(connection, conversionFunnel, { mapping });
    expect(rows).toEqual(expected);
  });

  it("follows the steps it's given and leaves out empty ones", async () => {
    const { rows } = await runTemplate(connection, conversionFunnel, {
      params: { step_2: "checkout", step_3: "", step_4: "purchase" },
    });
    expect(rows.map(({ step_no, step, sessions }) => ({ step_no, step, sessions }))).toEqual([
      { step_no: 1n, step: "page_view", sessions: 5n },
      { step_no: 2n, step: "checkout", sessions: 3n },
      { step_no: 3n, step: "purchase", sessions: 1n },
    ]);
  });

  it("charts columns of its result", async () => {
    const { columns } = await runTemplate(connection, conversionFunnel);
    expect(columns).toContain(conversionFunnel.chart?.x);
    expect(columns).toContain(conversionFunnel.chart?.y);
  });
});

describe("Conversion funnel on the sample data", () => {
  it("loses sessions at every step, from every session to a few in a hundred", async () => {
    const db = await (await DuckDBInstance.create(":memory:")).connect();
    try {
      await createSamples(db, "web_events");
      const { rows } = await runTemplate(db, conversionFunnel);
      expect(rows.map((row) => row.step)).toEqual([
        "page_view",
        "add_to_cart",
        "checkout",
        "purchase",
      ]);
      const sessions = rows.map((row) => Number(row.sessions));
      expect(sessions[0]).toBe(10000);
      for (let step = 1; step < sessions.length; step++) {
        expect(sessions[step]).toBeLessThan(sessions[step - 1] as number);
      }
      const overall = rows.at(-1)?.overall_conversion_pct as number;
      expect(overall).toBeGreaterThan(5);
      expect(overall).toBeLessThan(20);
    } finally {
      db.closeSync();
    }
  });
});
