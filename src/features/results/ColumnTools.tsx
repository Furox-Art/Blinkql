// A results column's menu (sort, filter, statistics) and the dialogs it opens. Everything it does
// runs as SQL over the whole result (grid-view.ts, column-stats.ts).
import { Menu } from "@base-ui/react/menu";
import type { DataType } from "apache-arrow";
import { type FormEvent, type RefObject, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  loadResultColumnStats,
  type ResultColumnStats,
  statsKind,
} from "@/features/catalog/column-stats";
import { formatValue } from "@/features/charts/chart-summary";
import { type Filter, getGridView, type SortDirection, viewSql, withFilter } from "./grid-view";
import { runGridView } from "./query-run";

type Column = { name: string; type: DataType };

const inputClass =
  "h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30";
const itemClass =
  "flex cursor-default items-center rounded-sm px-2 py-1 text-xs outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground";

const count = new Intl.NumberFormat();

/** Sorts the last query by `column`, or stops sorting it with null. */
export function sortBy(column: string, direction: SortDirection | null): void {
  const view = getGridView();
  runGridView({ ...view, sort: direction ? { column, direction } : null });
}

function applyFilter(filter: Filter): void {
  runGridView(withFilter(getGridView(), filter));
}

function removeFilter(column: string): void {
  const view = getGridView();
  runGridView({ ...view, filters: view.filters.filter((filter) => filter.column !== column) });
}

type Props = {
  /** The column whose menu is open and the header it opens from, or null. */
  menu: { column: Column; anchor: () => Element | null } | null;
  onMenuClose: () => void;
  /** Where the focus goes back to when the menu or a dialog closes. */
  returnFocus: RefObject<HTMLElement | null>;
};

export function ColumnTools({ menu, onMenuClose, returnFocus }: Props) {
  const [dialog, setDialog] = useState<{ kind: "filter" | "stats"; column: Column } | null>(null);
  const sorted = menu && getGridView().sort?.column === menu.column.name;
  const open = (kind: "filter" | "stats") => menu && setDialog({ kind, column: menu.column });
  const close = () => setDialog(null);
  return (
    <>
      <Menu.Root open={menu !== null} onOpenChange={(next) => next || onMenuClose()}>
        <Menu.Portal>
          <Menu.Positioner anchor={menu?.anchor} align="start" sideOffset={2} className="z-50">
            <Menu.Popup
              aria-label={menu ? `${menu.column.name} column` : undefined}
              finalFocus={returnFocus}
              className="min-w-40 rounded-md border bg-popover p-1 text-popover-foreground shadow-md outline-none"
            >
              {menu && (
                <>
                  <Menu.Item className={itemClass} onClick={() => sortBy(menu.column.name, "asc")}>
                    Sort ascending
                  </Menu.Item>
                  <Menu.Item className={itemClass} onClick={() => sortBy(menu.column.name, "desc")}>
                    Sort descending
                  </Menu.Item>
                  {sorted && (
                    <Menu.Item className={itemClass} onClick={() => sortBy(menu.column.name, null)}>
                      Clear sort
                    </Menu.Item>
                  )}
                  <Menu.Separator className="my-1 h-px bg-border" />
                  <Menu.Item className={itemClass} onClick={() => open("filter")}>
                    Filter…
                  </Menu.Item>
                  <Menu.Item className={itemClass} onClick={() => open("stats")}>
                    Column statistics
                  </Menu.Item>
                </>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <Dialog open={dialog !== null} onOpenChange={(next) => next || close()}>
        <DialogContent finalFocus={returnFocus}>
          {dialog?.kind === "filter" && <FilterForm column={dialog.column} onDone={close} />}
          {dialog?.kind === "stats" && <ColumnStats column={dialog.column} onDone={close} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

type TextKind = "contains" | "equals" | "blank";

function FilterForm({ column, onDone }: { column: Column; onDone: () => void }) {
  const id = useId();
  const kind = statsKind(column.type);
  const ranged = kind === "number" || kind === "temporal";
  const existing = getGridView().filters.find((filter) => filter.column === column.name);
  const [textKind, setTextKind] = useState<TextKind>(
    existing && existing.kind !== "range" ? existing.kind : ranged ? "blank" : "contains",
  );
  const [mode, setMode] = useState<"range" | "blank">(
    existing?.kind === "blank" ? "blank" : "range",
  );
  const [value, setValue] = useState(existing && "value" in existing ? existing.value : "");
  const [from, setFrom] = useState(existing?.kind === "range" ? existing.from : "");
  const [to, setTo] = useState(existing?.kind === "range" ? existing.to : "");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ranged && mode === "range" && !from && !to) removeFilter(column.name);
    else if (ranged) {
      applyFilter(
        mode === "blank"
          ? { column: column.name, kind: "blank" }
          : { column: column.name, kind: "range", from, to, temporal: kind === "temporal" },
      );
    } else {
      applyFilter(
        textKind === "blank"
          ? { column: column.name, kind: "blank" }
          : { column: column.name, kind: textKind, value },
      );
    }
    onDone();
  };

  const inputType = kind === "number" ? "number" : "date";
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <DialogTitle>Filter {column.name}</DialogTitle>
      <DialogDescription>
        Shows only the rows that match, across the whole result.
      </DialogDescription>
      <div className="flex items-center gap-2">
        <label htmlFor={`${id}-kind`}>Show rows where it</label>
        <select
          id={`${id}-kind`}
          className={inputClass}
          value={ranged ? mode : textKind}
          onChange={(event) =>
            ranged
              ? setMode(event.target.value as "range" | "blank")
              : setTextKind(event.target.value as TextKind)
          }
        >
          {ranged ? (
            <option value="range">is between</option>
          ) : (
            <>
              <option value="contains">contains</option>
              <option value="equals">is exactly</option>
            </>
          )}
          <option value="blank">is blank</option>
        </select>
      </div>
      {!ranged && textKind !== "blank" && (
        <input
          aria-label="Value"
          // biome-ignore lint/a11y/noAutofocus: the user just asked to filter
          autoFocus
          required
          className={inputClass}
          value={value}
          onChange={(event) => setValue(event.currentTarget.value)}
        />
      )}
      {ranged && mode === "range" && (
        <div className="flex items-center gap-2">
          <input
            type={inputType}
            step="any"
            aria-label="From"
            className={inputClass}
            value={from}
            onChange={(event) => setFrom(event.currentTarget.value)}
          />
          <span aria-hidden>to</span>
          <input
            type={inputType}
            step="any"
            aria-label="To"
            className={inputClass}
            value={to}
            onChange={(event) => setTo(event.currentTarget.value)}
          />
        </div>
      )}
      <div className="flex justify-end gap-2">
        {existing && (
          <Button
            type="button"
            variant="ghost"
            className="mr-auto"
            onClick={() => {
              removeFilter(column.name);
              onDone();
            }}
          >
            Remove filter
          </Button>
        )}
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button type="submit">Apply</Button>
      </div>
    </form>
  );
}

function ColumnStats({ column, onDone }: { column: Column; onDone: () => void }) {
  const [state, setState] = useState<{ stats: ResultColumnStats } | { error: string } | "loading">(
    "loading",
  );
  useEffect(() => {
    let current = true;
    loadResultColumnStats(viewSql(getGridView()), column.name, column.type).then(
      (stats) => current && setState({ stats }),
      (error: unknown) => current && setState({ error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [column]);

  return (
    <>
      <DialogTitle>Statistics for {column.name}</DialogTitle>
      <p aria-live="polite" className="text-muted-foreground">
        {state === "loading" && "Working out statistics…"}
        {typeof state === "object" &&
          "error" in state &&
          `Couldn't work out statistics: ${state.error.split("\n")[0]}`}
      </p>
      {typeof state === "object" && "stats" in state && (
        <StatsView column={column.name} stats={state.stats} onDone={onDone} />
      )}
      <div className="flex justify-end">
        <DialogClose render={<Button variant="outline" />}>Close</DialogClose>
      </div>
    </>
  );
}

function StatsView({
  column,
  stats,
  onDone,
}: {
  column: string;
  stats: ResultColumnStats;
  onDone: () => void;
}) {
  const kind = stats.kind === "temporal" ? "temporal" : "number";
  const facts: [string, string][] = [
    ["Rows", count.format(stats.count)],
    ["Blanks", count.format(stats.blanks)],
  ];
  if (stats.distinct !== null) facts.push(["Distinct values", count.format(stats.distinct)]);
  if (stats.min !== null) facts.push(["Smallest", stats.min]);
  if (stats.max !== null) facts.push(["Largest", stats.max]);
  const highest = Math.max(1, ...stats.histogram.map((bin) => bin.count));
  const filterOn = (value: string | null) => {
    applyFilter(value === null ? { column, kind: "blank" } : { column, kind: "equals", value });
    onDone();
  };
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 tabular-nums">
        {facts.map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-muted-foreground">{term}</dt>
            <dd className="truncate font-mono">{value}</dd>
          </div>
        ))}
      </dl>
      {stats.histogram.length > 0 && (
        <figure className="flex flex-col gap-1">
          <div aria-hidden className="flex h-16 items-end gap-px border-b">
            {stats.histogram.map((bin) => (
              <div
                key={bin.from}
                className="flex-1 bg-chart-1"
                style={{ height: `${(100 * bin.count) / highest}%` }}
              />
            ))}
          </div>
          <table className="sr-only">
            <caption>Histogram of {column}</caption>
            <thead>
              <tr>
                <th scope="col">Range</th>
                <th scope="col">Rows</th>
              </tr>
            </thead>
            <tbody>
              {stats.histogram.map((bin) => (
                <tr key={bin.from}>
                  <td>
                    {formatValue(bin.from, kind)}–{formatValue(bin.to, kind)}
                  </td>
                  <td>{bin.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </figure>
      )}
      {stats.top.length > 0 && (
        <section aria-label="Most common values" className="flex flex-col gap-1">
          <h3 className="font-medium">Most common values</h3>
          <p className="text-muted-foreground">Choose one to filter on it.</p>
          <ul className="flex flex-col">
            {stats.top.map(({ value, count: rows }) => (
              <li key={value ?? "\0null"}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-between font-mono"
                  onClick={() => filterOn(value)}
                >
                  <span className="truncate">
                    <span className="sr-only">Filter on </span>
                    {value ?? <span className="text-muted-foreground">NULL</span>}
                  </span>
                  <span className="tabular-nums">
                    <span className="sr-only">, </span>
                    {count.format(rows)}
                    <span className="sr-only"> rows</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
