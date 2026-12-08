import { tableFromArrays } from "apache-arrow";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getGridView, setGridView, viewSql } from "./grid-view";
import {
  cancelQuery,
  getQueryRun,
  resetQueryRun,
  runQuery,
  subscribeToQueryRun,
} from "./query-run";
import { getResult } from "./result-store";
import { streamOf } from "./test-utils";

const engine = vi.hoisted(() => ({
  streamQuery: vi.fn(
    async (_sql: string, _signal?: AbortSignal): Promise<unknown> => streamOf(range40),
  ),
}));
vi.mock("@/engine/engine", () => engine);

const range40 = tableFromArrays({ n: Int32Array.from({ length: 40 }, (_, i) => i) });

describe("query run", () => {
  afterEach(() => {
    resetQueryRun();
    vi.clearAllMocks();
  });

  it("goes from running to done with the row count and how long it took", async () => {
    const states: string[] = [];
    const unsubscribe = subscribeToQueryRun(() => states.push(getQueryRun().state));

    await runQuery("SELECT * FROM range(40)");
    unsubscribe();

    expect(engine.streamQuery).toHaveBeenCalledWith(
      "SELECT * FROM range(40)",
      expect.any(AbortSignal),
    );
    expect(states).toEqual(["running", "done"]);
    expect(getQueryRun()).toEqual({
      state: "done",
      sql: "SELECT * FROM range(40)",
      rowCount: 40,
      durationMs: expect.any(Number),
    });
  });

  it("shows the result, and keeps the previous one on screen while the next query runs", async () => {
    await runQuery("SELECT * FROM range(40)");
    const shown = getResult();
    expect(shown).toMatchObject({ rowCount: 40, columns: [{ name: "n" }] });

    const next = runQuery("SELECT 1");
    expect(getQueryRun().state).toBe("running");
    expect(getResult()).toBe(shown);
    await next;
    expect(getResult()).not.toBe(shown);
  });

  it("runs a query again with the grid's sort, until another query runs", async () => {
    await runQuery("SELECT * FROM range(40)");
    const sorted = { ...getGridView(), sort: { column: "n", direction: "desc" } } as const;
    setGridView(sorted);

    await runQuery("SELECT * FROM range(40)");
    expect(engine.streamQuery).toHaveBeenLastCalledWith(viewSql(sorted), expect.any(AbortSignal));
    expect(getQueryRun()).toMatchObject({ sql: viewSql(sorted) });

    await runQuery("SELECT 1");
    expect(engine.streamQuery).toHaveBeenLastCalledWith("SELECT 1", expect.any(AbortSignal));
    expect(getGridView().sort).toBeNull();
  });

  it("records a failure with the engine's message, and clears the result", async () => {
    await runQuery("SELECT * FROM range(40)");
    engine.streamQuery.mockRejectedValueOnce(
      new Error("Parser Error: syntax error at or near SELEC"),
    );

    await runQuery("SELEC 1");

    expect(getQueryRun()).toMatchObject({
      state: "failed",
      error: { message: "Parser Error: syntax error at or near SELEC" },
    });
    expect(getResult()).toBeNull();
  });

  it("shows the rows that have arrived while the rest are still coming", async () => {
    let more!: () => void;
    const held = new Promise<void>((resolve) => (more = resolve));
    const [first] = range40.slice(0, 10).batches;
    const [rest] = range40.slice(10).batches;
    engine.streamQuery.mockResolvedValueOnce({
      schema: range40.schema,
      batches: (async function* () {
        yield first;
        await held;
        yield rest;
      })(),
    });

    const running = runQuery("SELECT * FROM range(40)");
    await vi.waitFor(() => expect(getResult()).toMatchObject({ rowCount: 10, finishedAt: null }));
    expect(getQueryRun().state).toBe("running");

    more();
    await running;
    expect(getResult()).toMatchObject({ rowCount: 40, finishedAt: expect.any(Number) });
    expect(getQueryRun()).toMatchObject({ state: "done", rowCount: 40 });
  });

  it("clears the rows already shown when the query fails part-way", async () => {
    const [first] = range40.slice(0, 10).batches;
    engine.streamQuery.mockResolvedValueOnce({
      schema: range40.schema,
      batches: (async function* () {
        yield first;
        throw new Error("Conversion Error: Could not convert string 'x' to INT32");
      })(),
    });

    await runQuery("SELECT CAST(s AS INT) FROM t");

    expect(getQueryRun()).toMatchObject({
      state: "failed",
      error: { message: expect.stringContaining("Conversion Error") },
    });
    expect(getResult()).toBeNull();
  });

  it("stops showing a query's rows once the run is reset, e.g. by an engine restart", async () => {
    let more!: () => void;
    const held = new Promise<void>((resolve) => (more = resolve));
    const [first] = range40.slice(0, 10).batches;
    engine.streamQuery.mockResolvedValueOnce({
      schema: range40.schema,
      batches: (async function* () {
        yield first;
        await held;
        yield first;
      })(),
    });

    const running = runQuery("SELECT * FROM range(40)");
    await vi.waitFor(() => expect(getResult()).not.toBeNull());
    resetQueryRun();
    more();
    await running;

    expect(getQueryRun()).toEqual({ state: "idle" });
    expect(getResult()).toBeNull();
  });

  it("clears the result when reset", async () => {
    await runQuery("SELECT * FROM range(40)");
    resetQueryRun();

    expect(getQueryRun()).toEqual({ state: "idle" });
    expect(getResult()).toBeNull();
  });

  it("ignores empty SQL", async () => {
    await runQuery("  \n ");

    expect(engine.streamQuery).not.toHaveBeenCalled();
    expect(getQueryRun()).toEqual({ state: "idle" });
  });

  it("cancels a running query and shows none of its rows", async () => {
    const [first] = range40.slice(0, 10).batches;
    let signal!: AbortSignal;
    engine.streamQuery.mockImplementationOnce(async (_sql, given) => {
      signal = given as AbortSignal;
      return {
        schema: range40.schema,
        batches: (async function* () {
          yield first;
          await new Promise((_, reject) =>
            signal.addEventListener("abort", () => reject(new Error("query was canceled"))),
          );
        })(),
      };
    });

    const running = runQuery("SELECT * FROM range(40)");
    await vi.waitFor(() => expect(getResult()).toMatchObject({ rowCount: 10 }));
    cancelQuery();
    await running;

    expect(signal.aborted).toBe(true);
    expect(getQueryRun()).toEqual({
      state: "cancelled",
      sql: "SELECT * FROM range(40)",
      durationMs: expect.any(Number),
    });
    expect(getResult()).toBeNull();
  });

  it("does nothing when asked to cancel with no query running", async () => {
    await runQuery("SELECT * FROM range(40)");
    cancelQuery();

    expect(getQueryRun()).toMatchObject({ state: "done" });
    expect(getResult()).toMatchObject({ rowCount: 40 });
  });

  it("cancels the running query when another is run, and never shows its rows", async () => {
    let more!: () => void;
    const held = new Promise<void>((resolve) => (more = resolve));
    let firstSignal!: AbortSignal;
    engine.streamQuery.mockImplementationOnce(async (_sql, given) => {
      firstSignal = given as AbortSignal;
      return {
        schema: range40.schema,
        batches: (async function* () {
          await held;
          yield* range40.batches;
        })(),
      };
    });

    const first = runQuery("SELECT * FROM range(40)");
    await vi.waitFor(() => expect(engine.streamQuery).toHaveBeenCalledTimes(1));
    engine.streamQuery.mockResolvedValueOnce(streamOf(tableFromArrays({ one: Int32Array.of(1) })));
    const second = runQuery("SELECT 1 AS one");
    expect(firstSignal.aborted).toBe(true);
    more();
    await Promise.all([first, second]);

    expect(engine.streamQuery).toHaveBeenCalledTimes(2);
    expect(getQueryRun()).toMatchObject({ state: "done", sql: "SELECT 1 AS one" });
    expect(getResult()).toMatchObject({ rowCount: 1, columns: [{ name: "one" }] });
  });
});
