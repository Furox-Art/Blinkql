import { act, fireEvent, render, screen } from "@testing-library/react";
import { Int32, Table, vectorFromArray } from "apache-arrow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorContents, replaceEditorContents } from "@/features/editor/insert";
import { GridBar, SEARCH_DELAY_MS } from "./GridBar";
import { getGridView, setGridView } from "./grid-view";
import { resetQueryRun, runGridView, runQuery } from "./query-run";
import { streamOf } from "./test-utils";

const engine = vi.hoisted(() => ({ streamQuery: vi.fn() }));
vi.mock("@/engine/engine", () => engine);

const SQL = "SELECT * FROM machines";
const table = new Table({ id: vectorFromArray([1, 2], new Int32()) });
const lastSql = () => engine.streamQuery.mock.lastCall?.[0];

describe("GridBar", () => {
  beforeEach(async () => {
    engine.streamQuery.mockImplementation(async () => streamOf(table));
    render(<GridBar />);
    await act(() => runQuery(SQL));
  });

  afterEach(() => {
    act(() => resetQueryRun());
    setGridView({ sql: "", sort: null, filters: [], search: "" });
    replaceEditorContents("");
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("shows the sort and filters as chips, each removable, and clears them all", async () => {
    expect(screen.queryByRole("list", { name: "Sort and filters" })).not.toBeInTheDocument();
    await act(async () =>
      runGridView({
        ...getGridView(),
        sort: { column: "id", direction: "desc" },
        filters: [{ column: "id", kind: "blank" }],
      }),
    );
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Sorted by id, descending",
      "id is blank",
    ]);

    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Remove Sorted by id, descending" })),
    );
    expect(getGridView().sort).toBeNull();
    expect(lastSql()).toMatch(/WHERE \("id" IS NULL/);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Clear all" })));
    expect(getGridView().filters).toEqual([]);
    expect(lastSql()).toBe(SQL);
  });

  it("searches every column once typing pauses", async () => {
    vi.useFakeTimers();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the results" }), {
      target: { value: "pre" },
    });
    expect(lastSql()).toBe(SQL);
    await act(async () => vi.advanceTimersByTime(SEARCH_DELAY_MS));
    expect(lastSql()).toContain("lower('pre')");
    expect(screen.getByRole("listitem")).toHaveTextContent("Search “pre”");
  });

  it("drops a search still being typed when another query runs", async () => {
    vi.useFakeTimers();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the results" }), {
      target: { value: "pre" },
    });
    await act(() => runQuery("SELECT 2"));
    await act(async () => vi.advanceTimersByTime(SEARCH_DELAY_MS));
    expect(lastSql()).toBe("SELECT 2");
    expect(screen.getByRole("searchbox", { name: "Search the results" })).toHaveValue("");
  });

  it("offers no search for a result it would have to run a write again for", async () => {
    await act(() => runQuery("INSERT INTO machines VALUES (3); SELECT * FROM machines"));
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("puts the query as the grid runs it in the editor", async () => {
    await act(async () =>
      runGridView({ ...getGridView(), sort: { column: "id", direction: "asc" } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy as SQL" }));
    expect(editorContents()).toBe(lastSql());
    expect(editorContents()).toMatch(/^SELECT \* FROM \(\nSELECT \* FROM machines\n\) AS q/);
  });
});
