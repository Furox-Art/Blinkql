// "Group and summarise": totals per group of rows, chosen from lists. The SQL it writes goes into
// the editor and runs there, so it can be read, changed and rerun like any other query.
import { Plus, Sigma, X } from "lucide-react";
import {
  type FormEvent,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { getCatalog, subscribeToCatalog } from "@/features/catalog/catalog";
import { replaceEditorContents } from "@/features/editor/insert";
import { runQuery } from "@/features/results/query-run";
import { fieldClass } from "@/features/templates/TemplatesDialog";
import { columnTypeOf } from "@/features/templates/template";
import {
  type Filter,
  type FilterOperator,
  filterOperators,
  type Measure,
  type MeasureKind,
  measureKinds,
  summariseSql,
  takesValue,
} from "./summarise-sql";

type Row<T> = T & { id: number };

function SummariseForm({ initialTable, onRun }: { initialTable?: string; onRun: () => void }) {
  const id = useId();
  const catalog = useSyncExternalStore(subscribeToCatalog, getCatalog);
  const [tableName, setTableName] = useState(initialTable ?? catalog.tables[0]?.name ?? "");
  const [groupBy, setGroupBy] = useState<readonly string[]>([]);
  const [measures, setMeasures] = useState<Row<Measure>[]>([{ id: 0, kind: "count" }]);
  const [filters, setFilters] = useState<Row<Filter>[]>([]);
  const nextId = useRef(1);
  const addMeasure = useRef<HTMLButtonElement>(null);
  const addFilter = useRef<HTMLButtonElement>(null);
  // The new row's first field, to focus once it's on the page.
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  useEffect(() => {
    if (focusTarget) document.getElementById(focusTarget)?.focus();
  }, [focusTarget]);

  const table = catalog.tables.find(({ name }) => name === tableName);
  const columns = table?.columns ?? [];

  let sql: string | null = null;
  let reason: string | null = null;
  try {
    sql = summariseSql({ table: table?.name ?? "", groupBy, measures, filters }, columns);
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }

  const chooseTable = (name: string) => {
    setTableName(name);
    setGroupBy([]);
    setMeasures([{ id: nextId.current++, kind: "count" }]);
    setFilters([]);
  };
  const updateMeasure = (rowId: number, change: Partial<Measure>) =>
    setMeasures((current) =>
      current.map((row) => (row.id === rowId ? { ...row, ...change } : row)),
    );
  const updateFilter = (rowId: number, change: Partial<Filter>) =>
    setFilters((current) => current.map((row) => (row.id === rowId ? { ...row, ...change } : row)));

  const run = (event: FormEvent) => {
    event.preventDefault();
    if (sql === null) return;
    replaceEditorContents(sql);
    void runQuery(sql);
    onRun();
  };

  return (
    <>
      <DialogTitle>Group and summarise</DialogTitle>
      <DialogDescription>
        Totals for each group of rows, such as the sum of amount per region. The SQL goes into the
        editor and runs.
      </DialogDescription>
      <form noValidate className="flex flex-col gap-3" onSubmit={run}>
        <div className="grid grid-cols-[8rem_1fr] items-center gap-2">
          <label htmlFor={`${id}-table`}>Table</label>
          <select
            id={`${id}-table`}
            className={fieldClass}
            value={tableName}
            onChange={(event) => chooseTable(event.target.value)}
          >
            <option value="">Choose a table</option>
            {catalog.tables.map(({ name }) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>

        <fieldset className="flex min-w-0 flex-col gap-1 rounded-md border p-3" disabled={!table}>
          <legend className="px-1 font-medium">Group by</legend>
          {columns.length === 0 ? (
            <p className="text-muted-foreground">Choose a table first.</p>
          ) : (
            <ul className="flex max-h-36 flex-col overflow-y-auto">
              {columns.map(({ name, type }) => (
                <li key={name}>
                  <label className="flex min-h-6 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={groupBy.includes(name)}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setGroupBy((current) =>
                          checked ? [...current, name] : current.filter((other) => other !== name),
                        );
                      }}
                    />
                    <span className="font-mono">{name}</span>
                    <span className="text-muted-foreground">{type}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-2 rounded-md border p-3" disabled={!table}>
          <legend className="px-1 font-medium">Totals</legend>
          <ul className="flex flex-col gap-1">
            {measures.map((measure, index) => {
              const n = index + 1;
              const numeric = measureKinds.find(({ kind }) => kind === measure.kind)?.numeric;
              const fitting = numeric
                ? columns.filter(({ type }) => columnTypeOf(type) === "number")
                : columns;
              return (
                <li key={measure.id} className="flex items-center gap-2">
                  <select
                    id={`${id}-measure-${measure.id}`}
                    aria-label={`Total ${n}`}
                    className={`${fieldClass} min-w-0 flex-1`}
                    value={measure.kind}
                    onChange={(event) => {
                      const kind = event.target.value as MeasureKind;
                      const wantsNumber = measureKinds.find(
                        (other) => other.kind === kind,
                      )?.numeric;
                      const column = columns.find(({ name }) => name === measure.column);
                      const keep =
                        column && (!wantsNumber || columnTypeOf(column.type) === "number");
                      updateMeasure(measure.id, { kind, column: keep ? column.name : undefined });
                    }}
                  >
                    {measureKinds.map(({ kind, label }) => (
                      <option key={kind} value={kind}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {measure.kind !== "count" && (
                    <select
                      aria-label={`Column for total ${n}`}
                      className={`${fieldClass} min-w-0 flex-1`}
                      value={measure.column ?? ""}
                      onChange={(event) =>
                        updateMeasure(measure.id, { column: event.target.value || undefined })
                      }
                    >
                      <option value="">
                        {numeric ? "Choose a number column" : "Choose a column"}
                      </option>
                      {fitting.map(({ name, type }) => (
                        <option key={name} value={name}>
                          {name} ({type})
                        </option>
                      ))}
                    </select>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove total ${n}`}
                    onClick={() => {
                      setMeasures((current) => current.filter((row) => row.id !== measure.id));
                      addMeasure.current?.focus();
                    }}
                  >
                    <X aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
          <Button
            ref={addMeasure}
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => {
              const rowId = nextId.current++;
              setMeasures((current) => [...current, { id: rowId, kind: "sum" }]);
              setFocusTarget(`${id}-measure-${rowId}`);
            }}
          >
            <Plus data-icon="inline-start" aria-hidden />
            Add a total
          </Button>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-2 rounded-md border p-3" disabled={!table}>
          <legend className="px-1 font-medium">
            Keep rows where <span className="font-normal text-muted-foreground">(optional)</span>
          </legend>
          {filters.length > 0 && (
            <ul className="flex flex-col gap-1">
              {filters.map((filter, index) => {
                const n = index + 1;
                return (
                  <li key={filter.id} className="flex items-center gap-2">
                    <select
                      id={`${id}-filter-${filter.id}`}
                      aria-label={`Column for filter ${n}`}
                      className={`${fieldClass} min-w-0 flex-1`}
                      value={filter.column}
                      onChange={(event) => updateFilter(filter.id, { column: event.target.value })}
                    >
                      <option value="">Choose a column</option>
                      {columns.map(({ name }) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label={`Condition for filter ${n}`}
                      className={fieldClass}
                      value={filter.operator}
                      onChange={(event) =>
                        updateFilter(filter.id, { operator: event.target.value as FilterOperator })
                      }
                    >
                      {filterOperators.map(({ operator, label }) => (
                        <option key={operator} value={operator}>
                          {label}
                        </option>
                      ))}
                    </select>
                    {takesValue(filter.operator) && (
                      <input
                        aria-label={`Value for filter ${n}`}
                        className={`${fieldClass} min-w-0 flex-1`}
                        value={filter.value}
                        onChange={(event) =>
                          updateFilter(filter.id, { value: event.currentTarget.value })
                        }
                      />
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove filter ${n}`}
                      onClick={() => {
                        setFilters((current) => current.filter((row) => row.id !== filter.id));
                        addFilter.current?.focus();
                      }}
                    >
                      <X aria-hidden />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
          <Button
            ref={addFilter}
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => {
              const rowId = nextId.current++;
              setFilters((current) => [
                ...current,
                { id: rowId, column: "", operator: "=", value: "" },
              ]);
              setFocusTarget(`${id}-filter-${rowId}`);
            }}
          >
            <Plus data-icon="inline-start" aria-hidden />
            Add a filter
          </Button>
        </fieldset>

        <div className="flex items-center justify-end gap-2">
          {reason !== null && (
            <p id={`${id}-reason`} className="mr-auto text-muted-foreground">
              {reason}
            </p>
          )}
          <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
          <Button
            type="submit"
            size="sm"
            disabled={sql === null}
            aria-describedby={reason === null ? undefined : `${id}-reason`}
          >
            Run
          </Button>
        </div>
      </form>
    </>
  );
}

export type SummariseHandle = {
  /** Opens the dialog, with `table` chosen if it's given. */
  open(table?: string): void;
};

/** The "Summarise" button and the dialog it opens. */
export function SummariseDialog({ ref }: { ref?: Ref<SummariseHandle> }) {
  const [open, setOpen] = useState(false);
  const [initialTable, setInitialTable] = useState<string | undefined>();
  // A new form each time it opens, so it starts afresh.
  const [opened, setOpened] = useState(0);
  const show = (table?: string) => {
    setInitialTable(table);
    setOpened((count) => count + 1);
    setOpen(true);
  };
  useImperativeHandle(ref, () => ({ open: show }));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Phones have no room for it in the top bar; the command palette opens it there. */}
      <Button variant="outline" size="sm" className="max-sm:hidden" onClick={() => show()}>
        <Sigma data-icon="inline-start" aria-hidden />
        Summarise
      </Button>
      <DialogContent className="max-h-[85dvh] max-w-xl overflow-y-auto">
        <SummariseForm key={opened} initialTable={initialTable} onRun={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
