import { afterEach, describe, expect, it, vi } from "vitest";
import {
  activeTab,
  addTab,
  closeTab,
  getTabs,
  loadTabs,
  moveTab,
  renameTab,
  resetTabs,
  selectTab,
  setTabParam,
  setTabSql,
  subscribeToTabs,
} from "./tabs";

const KEY = "blinkql-tabs";

describe("query tabs", () => {
  afterEach(() => resetTabs());

  it("starts with one empty tab", () => {
    expect(getTabs().tabs).toEqual([
      { id: expect.any(String), name: "Query 1", sql: "", params: {} },
    ]);
    expect(activeTab()).toBe(getTabs().tabs[0]);
  });

  it("adds a numbered tab and switches to it", () => {
    addTab();
    expect(getTabs().tabs.map(({ name }) => name)).toEqual(["Query 1", "Query 2"]);
    expect(activeTab().name).toBe("Query 2");
  });

  it("numbers a new tab after the highest number in use", () => {
    addTab();
    addTab();
    closeTab(getTabs().tabs[1]?.id ?? "");
    addTab();
    expect(getTabs().tabs.map(({ name }) => name)).toEqual(["Query 1", "Query 3", "Query 4"]);
  });

  it("keeps each tab's SQL and parameter values", () => {
    const first = activeTab().id;
    setTabSql(first, "SELECT $a");
    setTabParam(first, "a", "1");
    addTab();
    setTabSql(activeTab().id, "SELECT 2");
    selectTab(first);
    expect(activeTab()).toMatchObject({ sql: "SELECT $a", params: { a: "1" } });
  });

  it("closes a tab and selects its neighbour, but never the last one", () => {
    const first = activeTab().id;
    addTab();
    const second = activeTab().id;
    addTab();
    selectTab(second);
    closeTab(second);
    expect(getTabs().tabs).toHaveLength(2);
    expect(activeTab().name).toBe("Query 3");
    closeTab(activeTab().id);
    expect(activeTab().id).toBe(first);
    closeTab(first);
    expect(getTabs().tabs).toHaveLength(1);
  });

  it("moves to the next and previous tab, wrapping around", () => {
    addTab();
    addTab();
    moveTab(1);
    expect(activeTab().name).toBe("Query 1");
    moveTab(-1);
    expect(activeTab().name).toBe("Query 3");
    moveTab(-1);
    expect(activeTab().name).toBe("Query 2");
  });

  it("renames a tab, ignoring a blank name", () => {
    const { id } = activeTab();
    renameTab(id, "  Downtime  ");
    expect(activeTab().name).toBe("Downtime");
    renameTab(id, "   ");
    expect(activeTab().name).toBe("Downtime");
  });

  it("tells subscribers about changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToTabs(listener);
    addTab();
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    addTab();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps the tabs in local storage and reads them back", () => {
    vi.useFakeTimers();
    setTabSql(activeTab().id, "SELECT 1");
    addTab();
    const saved = getTabs();
    vi.advanceTimersByTime(300);
    vi.useRealTimers();
    loadTabs();
    expect(getTabs()).toEqual(saved);
    expect(JSON.parse(localStorage.getItem(KEY) ?? "")).toEqual(saved);
  });

  it("saves after a short pause in typing, not on every change", () => {
    vi.useFakeTimers();
    setTabSql(activeTab().id, "S");
    vi.advanceTimersByTime(200);
    setTabSql(activeTab().id, "SE");
    vi.advanceTimersByTime(200);
    expect(localStorage.getItem(KEY)).toBeNull();
    vi.advanceTimersByTime(100);
    expect(JSON.parse(localStorage.getItem(KEY) ?? "").tabs[0].sql).toBe("SE");
    vi.useRealTimers();
  });

  it.each([
    [
      "the page is hidden",
      () => {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
      },
    ],
    ["the page is left", () => window.dispatchEvent(new Event("pagehide"))],
  ])("saves at once when %s", (_, leave) => {
    setTabSql(activeTab().id, "SELECT 2");
    leave();
    expect(JSON.parse(localStorage.getItem(KEY) ?? "").tabs[0].sql).toBe("SELECT 2");
    vi.restoreAllMocks();
  });

  it("starts afresh when what's stored can't be read", () => {
    for (const stored of ["not json", "{}", '{"tabs":[],"activeId":"x"}', '{"tabs":[{"id":1}]}']) {
      localStorage.setItem(KEY, stored);
      loadTabs();
      expect(getTabs().tabs).toEqual([
        { id: expect.any(String), name: "Query 1", sql: "", params: {} },
      ]);
    }
  });

  it("selects the first tab if the stored active tab is missing", () => {
    addTab();
    const { tabs } = getTabs();
    localStorage.setItem(KEY, JSON.stringify({ tabs, activeId: "gone" }));
    loadTabs();
    expect(activeTab().id).toBe(tabs[0]?.id);
  });
});
