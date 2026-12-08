// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { Bool, DateDay, Field, Float64, List, Utf8 } from "apache-arrow";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resultColumnStatsSql, type StatsKind, statsKind } from "./column-stats";

// 100 rows: n 0–99, every tenth machine missing, a day each.
const SOURCE = `SELECT
  range AS n,
  CASE WHEN range % 10 = 0 THEN NULL ELSE 'm' || (range % 3) END AS "machine name",
  DATE '2026-01-01' + CAST(range AS INTEGER) AS day,
  [range] AS list
FROM range(100);`;

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
});

afterAll(() => {
  connection.closeSync();
});

async function stats(name: string, kind: StatsKind) {
  const sql = resultColumnStatsSql(SOURCE, name, kind);
  const read = async (query: string | null) =>
    query ? (await connection.runAndReadAll(query)).getRowObjectsJS() : null;
  return {
    summary: (await read(sql.summary))?.[0],
    top: await read(sql.top),
    histogram: await read(sql.histogram),
  };
}

describe("result column statistics", () => {
  it("knows which columns get which statistics", () => {
    expect(statsKind(new Float64())).toBe("number");
    expect(statsKind(new DateDay())).toBe("temporal");
    expect(statsKind(new Utf8())).toBe("text");
    expect(statsKind(new Bool())).toBe("boolean");
    expect(statsKind(new List(new Field("item", new Utf8())))).toBe("other");
  });

  it("counts a text column's rows, blanks and distinct values, and its most common values", async () => {
    const { summary, top, histogram } = await stats("machine name", "text");
    expect(summary).toEqual({ count: 100n, blanks: 10n, distinct_count: 3n });
    expect(top).toEqual([
      { value: "m0", count: 30n },
      { value: "m1", count: 30n },
      { value: "m2", count: 30n },
      { value: null, count: 10n },
    ]);
    expect(histogram).toBeNull();
  });

  it("adds the smallest and largest value and a histogram for numbers and dates", async () => {
    const number = await stats("n", "number");
    expect(number.summary).toMatchObject({ min_value: "0", max_value: "99", distinct_count: 100n });
    expect(number.top).toHaveLength(10);
    expect(number.histogram?.reduce((sum, bin) => sum + Number(bin.y), 0)).toBe(100);

    const day = await stats("day", "temporal");
    expect(day.summary).toMatchObject({ min_value: "2026-01-01", max_value: "2026-04-10" });
    expect(day.histogram?.[0]?.x).toBe(Date.UTC(2026, 0, 1));
  });

  it("counts only rows and blanks for other columns", async () => {
    const { summary, top, histogram } = await stats("list", "other");
    expect(summary).toEqual({ count: 100n, blanks: 0n });
    expect(top).toBeNull();
    expect(histogram).toBeNull();
  });
});
