// The query tabs: each has its own SQL and parameter values. The editor shows the active one.
// They're kept in local storage, so they're still there after a reload.

export type QueryTab = {
  id: string;
  name: string;
  sql: string;
  /** The values typed for the query's parameters (params.ts), by name. */
  params: Record<string, string>;
};

export type Tabs = { tabs: QueryTab[]; activeId: string };

const KEY = "blinkql-tabs";

let state: Tabs = fresh();
const listeners = new Set<() => void>();

function newTab(name: string, sql = ""): QueryTab {
  return { id: crypto.randomUUID(), name, sql, params: {} };
}

function fresh(): Tabs {
  const tab = newTab("Query 1");
  return { tabs: [tab], activeId: tab.id };
}

function isTab(value: unknown): value is QueryTab {
  const tab = value as QueryTab;
  return (
    typeof tab?.id === "string" &&
    typeof tab.name === "string" &&
    typeof tab.sql === "string" &&
    typeof tab.params === "object" &&
    tab.params !== null &&
    Object.values(tab.params).every((param) => typeof param === "string")
  );
}

function read(): Tabs {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Tabs> | null;
    const tabs = stored?.tabs;
    if (!Array.isArray(tabs) || tabs.length === 0 || !tabs.every(isTab)) return fresh();
    const activeId = tabs.some(({ id }) => id === stored?.activeId)
      ? stored?.activeId
      : tabs[0]?.id;
    return { tabs, activeId: activeId as string };
  } catch {
    // Storage blocked, or not ours to read.
    return fresh();
  }
}

// Saving on every keystroke would copy all the SQL each time, so it waits for a pause in typing.
const SAVE_DELAY_MS = 300;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function save(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the tabs still work until the page closes.
  }
}

/** Saves now if a save is waiting, such as when the page is closed or hidden. */
function saveNow(): void {
  if (saveTimer !== undefined) save();
}

function set(next: Tabs): void {
  state = next;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_DELAY_MS);
  for (const listener of listeners) listener();
}

function update(id: string, change: Partial<QueryTab>): void {
  set({ ...state, tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...change } : tab)) });
}

/** Reads the tabs from storage; called once at startup. */
export function loadTabs(): void {
  state = read();
  for (const listener of listeners) listener();
}

/** Back to one empty tab, with nothing stored. For tests. */
export function resetTabs(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  localStorage.removeItem(KEY);
  loadTabs();
}

/** The tabs. Returns the same object until they change. */
export function getTabs(): Tabs {
  return state;
}

/** Calls `listener` whenever the tabs change; returns a function that unsubscribes. */
export function subscribeToTabs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function activeTab(): QueryTab {
  return state.tabs.find(({ id }) => id === state.activeId) ?? (state.tabs[0] as QueryTab);
}

/** Adds a tab after the others, named one past the highest "Query n", and switches to it. */
export function addTab(sql = ""): void {
  const numbers = state.tabs.map(({ name }) => Number(/^Query (\d+)$/.exec(name)?.[1] ?? 0));
  const tab = newTab(`Query ${Math.max(0, ...numbers) + 1}`, sql);
  set({ tabs: [...state.tabs, tab], activeId: tab.id });
}

/** Closes a tab, unless it's the only one. Closing the active tab selects the one after it. */
export function closeTab(id: string): void {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index === -1 || state.tabs.length === 1) return;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  const activeId =
    id === state.activeId ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? "") : state.activeId;
  set({ tabs, activeId });
}

export function selectTab(id: string): void {
  if (id !== state.activeId && state.tabs.some((tab) => tab.id === id))
    set({ ...state, activeId: id });
}

/** Selects the tab `offset` places from the active one, wrapping around at either end. */
export function moveTab(offset: number): void {
  const { tabs } = state;
  const index = tabs.findIndex(({ id }) => id === state.activeId);
  selectTab(tabs[(index + offset + tabs.length) % tabs.length]?.id ?? "");
}

/** Renames a tab; a blank name is ignored. */
export function renameTab(id: string, name: string): void {
  if (name.trim()) update(id, { name: name.trim() });
}

export function setTabSql(id: string, sql: string): void {
  if (state.tabs.find((tab) => tab.id === id)?.sql !== sql) update(id, { sql });
}

export function setTabParam(id: string, name: string, value: string): void {
  const tab = state.tabs.find((tab) => tab.id === id);
  if (tab) update(id, { params: { ...tab.params, [name]: value } });
}

loadTabs();
window.addEventListener("pagehide", saveNow);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") saveNow();
});
