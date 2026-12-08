// @vitest-environment node
import { type DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  type Filter,
  filterLabel,
  type GridView,
  getGridView,
  nextSort,
  setGridView,
  sqlForRun,
  viewSql,
  withFilter,
} from "./grid-view";

const SOURCE = `SELECT * FROM (VALUES
  (1, 'Press ''A''', DATE '2026-01-01', TIMESTAMP '2026-01-01 10:00'),
  (2, 'lathe', DATE '2026-01-02', TIMESTAMP '2026-01-02 23:59'),
  (3, NULL, DATE '2026-01-03', TIMESTAMP '2026-01-03 00:00'),
  (4, '', NULL, NULL)
) AS t(n, "machine name", day, stamp); -- the last line`;

const view = (changes: Partial<GridView> = {}): GridView => ({
  sql: SOURCE,
  sort: null,
  filters: [],
  search: "",
  ...changes,
});

let connection: DuckDBConnection;

beforeAll(async () => {
  connection = await (await DuckDBInstance.create(":memory:")).connect();
});

afterAll(() => {
  connection.closeSync();
});

async function ns(current: GridView): Promise<unknown[]> {
  const reader = await connection.runAndReadAll(viewSql(current));
  return reader.getRowObjectsJS().map((row) => row.n);
}

const filtered = (...filters: Filter[]) => ns(view({ filters }));

describe("viewSql", () => {
  it("leaves a query with no sort, filter or search as it is", () => {
    expect(viewSql(view())).toBe(SOURCE);
  });

  it("sorts by a column, ascending or descending", async () => {
    const sort = { column: "machine name", direction: "desc" } as const;
    expect(await ns(view({ sort }))).toEqual([2, 1, 4, 3]);
    expect(await ns(view({ sort: { ...sort, direction: "asc" } }))).toEqual([4, 1, 2, 3]);
  });

  it("filters text that contains a value, ignoring case", async () => {
    expect(await filtered({ column: "machine name", kind: "contains", value: "press" })).toEqual([
      1,
    ]);
  });

  it("filters on an exact value, comparing as text", async () => {
    expect(await filtered({ column: "n", kind: "equals", value: "2" })).toEqual([2]);
  });

  it("treats NULL and empty text as blank", async () => {
    expect(await filtered({ column: "machine name", kind: "blank" })).toEqual([3, 4]);
  });

  it("filters numbers and dates by range, a date range taking in its whole last day", async () => {
    const range = { kind: "range", from: "", to: "", temporal: false } as const;
    expect(await filtered({ ...range, column: "n", from: "2", to: "3" })).toEqual([2, 3]);
    expect(await filtered({ ...range, column: "n", from: "3" })).toEqual([3, 4]);
    expect(await filtered({ ...range, column: "stamp", to: "2026-01-02", temporal: true })).toEqual(
      [1, 2],
    );
    expect(await filtered({ ...range, column: "day", from: "2026-01-02", temporal: true })).toEqual(
      [2, 3],
    );
  });

  it("compares a fractional end with whole numbers without rounding it", async () => {
    const range = { column: "n", kind: "range", from: "", to: "", temporal: false } as const;
    expect(await filtered({ ...range, from: "1.5", to: "2.9" })).toEqual([2]);
    expect(await filtered({ ...range, from: "2.1" })).toEqual([3, 4]);
  });

  it("searches every column", async () => {
    expect(await ns(view({ search: "LATHE" }))).toEqual([2]);
    expect(await ns(view({ search: "2026-01-03" }))).toEqual([3]);
  });

  it("combines filters, search and sort", async () => {
    const current = view({
      filters: [{ column: "n", kind: "range", from: "1", to: "3", temporal: false }],
      search: "2026",
      sort: { column: "n", direction: "desc" },
    });
    expect(await ns(current)).toEqual([3, 2, 1]);
  });

  it("keeps quotes in values and names from breaking out of the query", async () => {
    const hostile = "x'); DROP TABLE t; --";
    expect(await filtered({ column: "machine name", kind: "equals", value: hostile })).toEqual([]);
    expect(await filtered({ column: "machine name", kind: "equals", value: "Press 'A'" })).toEqual([
      1,
    ]);
    expect(await ns(view({ search: hostile }))).toEqual([]);
    await expect(
      connection.runAndReadAll(viewSql(view({ sort: { column: 'n" --', direction: "asc" } }))),
    ).rejects.toThrow(/n" --/);
  });

  it("wraps a query whose final semicolon is followed by a block comment", async () => {
    const sql = "SELECT 2 AS n UNION ALL SELECT 1; /* the last line\n is a comment */";
    expect(await ns(view({ sql, sort: { column: "n", direction: "asc" } }))).toEqual([1, 2]);
  });
});

describe("the grid view", () => {
  beforeEach(() => setGridView(view({ sql: "" })));

  it("starts afresh for a new query and keeps its view when the same query runs again", () => {
    expect(sqlForRun(SOURCE)).toBe(SOURCE);
    const sorted = view({ sort: { column: "n", direction: "asc" } });
    setGridView(sorted);
    expect(sqlForRun(SOURCE)).toBe(viewSql(sorted));
    expect(sqlForRun(viewSql(sorted))).toBe(viewSql(sorted));
    expect(getGridView()).toBe(sorted);
    expect(sqlForRun("SELECT 1")).toBe("SELECT 1");
    expect(getGridView()).toEqual(view({ sql: "SELECT 1" }));
  });

  it("cycles a column's sort and replaces a column's filter", () => {
    expect(nextSort(null, "n")).toEqual({ column: "n", direction: "asc" });
    expect(nextSort({ column: "n", direction: "asc" }, "n")).toEqual({
      column: "n",
      direction: "desc",
    });
    expect(nextSort({ column: "n", direction: "desc" }, "n")).toBeNull();
    expect(nextSort({ column: "n", direction: "desc" }, "day")).toEqual({
      column: "day",
      direction: "asc",
    });
    const once = withFilter(view(), { column: "n", kind: "blank" });
    const twice = withFilter(once, { column: "n", kind: "equals", value: "1" });
    expect(twice.filters).toEqual([{ column: "n", kind: "equals", value: "1" }]);
  });

  it("describes filters in words", () => {
    const range = { column: "n", kind: "range", from: "1", to: "", temporal: false } as const;
    expect(filterLabel(range)).toBe("n from 1");
    expect(filterLabel({ ...range, from: "", to: "9" })).toBe("n up to 9");
    expect(filterLabel({ column: "n", kind: "contains", value: "a" })).toBe("n contains “a”");
  });
});
