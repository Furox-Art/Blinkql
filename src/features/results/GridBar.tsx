// The bar above the results grid: a search across every column, the sort and filters in use, each
// removable, and a way to see them as SQL in the editor.
import { Search, X } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { focusEditor, replaceEditorContents } from "@/features/editor/insert";
import {
  canRewrite,
  filterLabel,
  getGridView,
  isFiltered,
  subscribeToGridView,
  viewSql,
} from "./grid-view";
import { runGridView } from "./query-run";
import { getResult, subscribeToResult } from "./result-store";

/** How long typing pauses before the search runs, in ms. */
export const SEARCH_DELAY_MS = 300;

const hasResult = () => getResult() !== null;

export function GridBar() {
  const view = useSyncExternalStore(subscribeToGridView, getGridView);
  const shown = useSyncExternalStore(subscribeToResult, hasResult);
  const [search, setSearch] = useState(view.search);

  // Cleared or replaced from elsewhere, such as Clear all or a new query.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new query also drops a search still waiting to run.
  useEffect(() => setSearch(view.search), [view.search, view.sql]);

  useEffect(() => {
    if (search === getGridView().search) return;
    const timer = setTimeout(() => runGridView({ ...getGridView(), search }), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  if (!canRewrite(view) || (!shown && !isFiltered(view))) return null;

  const chips = [
    ...(view.sort
      ? [
          {
            key: "sort",
            label: `Sorted by ${view.sort.column}, ${view.sort.direction === "asc" ? "ascending" : "descending"}`,
            remove: () => runGridView({ ...view, sort: null }),
          },
        ]
      : []),
    ...view.filters.map((filter) => ({
      key: `filter-${filter.column}`,
      label: filterLabel(filter),
      remove: () =>
        runGridView({ ...view, filters: view.filters.filter((other) => other !== filter) }),
    })),
    ...(view.search
      ? [
          {
            key: "search",
            label: `Search “${view.search}”`,
            remove: () => runGridView({ ...view, search: "" }),
          },
        ]
      : []),
  ];

  return (
    <div className="flex min-h-9 flex-wrap items-center gap-2 border-t px-3 py-1">
      <div className="relative flex items-center">
        <Search aria-hidden className="absolute left-2 size-3.5 text-muted-foreground" />
        <input
          type="search"
          aria-label="Search the results"
          placeholder="Search all columns"
          className="h-6 w-52 rounded-md border bg-background pr-2 pl-7 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
      </div>
      {chips.length > 0 && (
        <>
          <ul aria-label="Sort and filters" className="flex flex-wrap items-center gap-1">
            {chips.map(({ key, label, remove }) => (
              <li
                key={key}
                className="flex h-6 items-center gap-1 rounded-md border bg-secondary pl-2 text-secondary-foreground text-xs"
              >
                <span className="max-w-64 truncate" title={label}>
                  {label}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${label}`}
                  onClick={remove}
                >
                  <X aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => runGridView({ ...view, sort: null, filters: [], search: "" })}
          >
            Clear all
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => {
              replaceEditorContents(viewSql(view));
              focusEditor();
            }}
          >
            Copy as SQL
          </Button>
        </>
      )}
    </div>
  );
}
