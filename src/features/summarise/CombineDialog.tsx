// "Combine files": joins two tables on pairs of matching columns. Before the join runs, a count of
// the rows that match and don't is worked out in the engine, so the choice of join is informed.
import { Combine, Plus, X } from "lucide-react";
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
import { query } from "@/engine/engine";
import { getCatalog, type ImportedTable, subscribeToCatalog } from "@/features/catalog/catalog";
import { replaceEditorContents } from "@/features/editor/insert";
import { runQuery } from "@/features/results/query-run";
import { fieldClass } from "@/features/templates/TemplatesDialog";
import {
  combinePreviewSql,
  combineSql,
  type JoinKind,
  joinKinds,
  type KeyPair,
  type MatchCounts,
  resultRows,
} from "./combine-sql";

type Row = KeyPair & { id: number };

const count = new Intl.NumberFormat();

function rows(n: number): string {
  return `${count.format(n)} ${n === 1 ? "row" : "rows"}`;
}

/** A first guess at the key: the first column both tables have, ignoring case. */
function sharedColumn(first: ImportedTable, second: ImportedTable): KeyPair | null {
  for (const a of first.columns) {
    const b = second.columns.find(({ name }) => name.toLowerCase() === a.name.toLowerCase());
    if (b) return { first: a.name, second: b.name };
  }
  return null;
}

type Preview =
  | { state: "checking" }
  | { state: "done"; counts: MatchCounts }
  | { state: "failed"; message: string };

function usePreview(sql: string | null): Preview | null {
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (sql === null) {
      setPreview(null);
      return;
    }
    let current = true;
    setPreview({ state: "checking" });
    query(sql).then(
      (result) => {
        const row = result.toArray()[0];
        if (!current) return;
        setPreview({
          state: "done",
          counts: {
            matched: Number(row?.matched),
            onlyFirst: Number(row?.only_first),
            onlySecond: Number(row?.only_second),
          },
        });
      },
      (error: unknown) => {
        if (current) {
          setPreview({
            state: "failed",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [sql]);
  return preview;
}

function describePreview(preview: Preview | null, kind: JoinKind): string {
  if (preview === null) return "";
  if (preview.state === "checking") return "Counting matches…";
  if (preview.state === "failed") return `Couldn't count matches: ${preview.message}`;
  const { matched, onlyFirst, onlySecond } = preview.counts;
  return (
    `${rows(matched)} matched. Without a match: ${rows(onlyFirst)} of the first table and ` +
    `${rows(onlySecond)} of the second. The result will have ${rows(resultRows(preview.counts, kind))}.`
  );
}

function CombineForm({ onRun }: { onRun: () => void }) {
  const id = useId();
  const catalog = useSyncExternalStore(subscribeToCatalog, getCatalog);
  const [firstName, setFirstName] = useState(catalog.tables[0]?.name ?? "");
  const [secondName, setSecondName] = useState(catalog.tables[1]?.name ?? "");
  const nextId = useRef(1);
  const guess = (a: string, b: string): Row[] => {
    const first = catalog.tables.find(({ name }) => name === a);
    const second = catalog.tables.find(({ name }) => name === b);
    const shared = first && second && sharedColumn(first, second);
    return [{ id: nextId.current++, ...(shared ?? { first: "", second: "" }) }];
  };
  const [keys, setKeys] = useState<Row[]>(() => guess(firstName, secondName));
  const [kind, setKind] = useState<JoinKind>("inner");
  const addPair = useRef<HTMLButtonElement>(null);
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  useEffect(() => {
    if (focusTarget) document.getElementById(focusTarget)?.focus();
  }, [focusTarget]);

  const first = catalog.tables.find(({ name }) => name === firstName);
  const second = catalog.tables.find(({ name }) => name === secondName);
  const combination = { first: firstName, second: secondName, keys, kind };
  let sql: string | null = null;
  let previewSql: string | null = null;
  let reason: string | null = null;
  try {
    if (!first || !second) throw new Error("Choose two tables.");
    sql = combineSql(combination, first, second);
    previewSql = combinePreviewSql(combination, first, second);
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  const preview = usePreview(previewSql);

  const updateKey = (rowId: number, change: Partial<KeyPair>) =>
    setKeys((current) => current.map((row) => (row.id === rowId ? { ...row, ...change } : row)));

  const run = (event: FormEvent) => {
    event.preventDefault();
    if (sql === null) return;
    replaceEditorContents(sql);
    void runQuery(sql);
    onRun();
  };

  const tableSelect = (
    which: "first" | "second",
    value: string,
    onChange: (name: string) => void,
  ) => (
    <>
      <label htmlFor={`${id}-${which}`}>{which === "first" ? "First table" : "Second table"}</label>
      <select
        id={`${id}-${which}`}
        className={fieldClass}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Choose a table</option>
        {catalog.tables.map(({ name }) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </>
  );

  return (
    <>
      <DialogTitle>Combine tables</DialogTitle>
      <DialogDescription>
        Put two tables side by side, matching rows on columns they share, such as an order number.
        The SQL goes into the editor and runs.
      </DialogDescription>
      <form noValidate className="flex flex-col gap-3" onSubmit={run}>
        <div className="grid grid-cols-[8rem_1fr] items-center gap-2">
          {tableSelect("first", firstName, (name) => {
            setFirstName(name);
            setKeys(guess(name, secondName));
          })}
          {tableSelect("second", secondName, (name) => {
            setSecondName(name);
            setKeys(guess(firstName, name));
          })}
        </div>

        <fieldset
          className="flex min-w-0 flex-col gap-2 rounded-md border p-3"
          disabled={!first || !second}
        >
          <legend className="px-1 font-medium">Match rows where</legend>
          <ul className="flex flex-col gap-1">
            {keys.map((pair, index) => {
              const n = index + 1;
              return (
                <li key={pair.id} className="flex items-center gap-2">
                  <select
                    id={`${id}-pair-${pair.id}`}
                    aria-label={`Pair ${n}: column of the first table`}
                    className={`${fieldClass} min-w-0 flex-1`}
                    value={pair.first}
                    onChange={(event) => updateKey(pair.id, { first: event.target.value })}
                  >
                    <option value="">Choose a column</option>
                    {first?.columns.map(({ name, type }) => (
                      <option key={name} value={name}>
                        {name} ({type})
                      </option>
                    ))}
                  </select>
                  <span aria-hidden>equals</span>
                  <select
                    aria-label={`Pair ${n}: column of the second table`}
                    className={`${fieldClass} min-w-0 flex-1`}
                    value={pair.second}
                    onChange={(event) => updateKey(pair.id, { second: event.target.value })}
                  >
                    <option value="">Choose a column</option>
                    {second?.columns.map(({ name, type }) => (
                      <option key={name} value={name}>
                        {name} ({type})
                      </option>
                    ))}
                  </select>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove pair ${n}`}
                    onClick={() => {
                      setKeys((current) => current.filter((row) => row.id !== pair.id));
                      addPair.current?.focus();
                    }}
                  >
                    <X aria-hidden />
                  </Button>
                </li>
              );
            })}
          </ul>
          <Button
            ref={addPair}
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => {
              const rowId = nextId.current++;
              setKeys((current) => [...current, { id: rowId, first: "", second: "" }]);
              setFocusTarget(`${id}-pair-${rowId}`);
            }}
          >
            <Plus data-icon="inline-start" aria-hidden />
            Add a pair
          </Button>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-1 rounded-md border p-3">
          <legend className="px-1 font-medium">Keep</legend>
          {joinKinds.map((option) => (
            <div key={option.kind} className="flex items-start gap-2">
              <input
                id={`${id}-kind-${option.kind}`}
                type="radio"
                name={`${id}-kind`}
                className="mt-0.5"
                value={option.kind}
                checked={kind === option.kind}
                aria-describedby={`${id}-kind-${option.kind}-description`}
                onChange={() => setKind(option.kind)}
              />
              <div className="flex flex-col">
                <label htmlFor={`${id}-kind-${option.kind}`}>{option.label}</label>
                <p id={`${id}-kind-${option.kind}-description`} className="text-muted-foreground">
                  {option.description}
                </p>
              </div>
            </div>
          ))}
        </fieldset>

        <p
          role="status"
          className={preview?.state === "failed" ? "text-destructive" : "text-muted-foreground"}
        >
          {describePreview(preview, kind)}
        </p>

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
            Combine
          </Button>
        </div>
      </form>
    </>
  );
}

export type CombineHandle = {
  /** Opens the dialog, as the button does. */
  open(): void;
};

/** The "Combine" button and the dialog it opens. */
export function CombineDialog({ ref }: { ref?: Ref<CombineHandle> }) {
  const [open, setOpen] = useState(false);
  // A new form each time it opens, so it starts afresh.
  const [opened, setOpened] = useState(0);
  const show = () => {
    setOpened((current) => current + 1);
    setOpen(true);
  };
  useImperativeHandle(ref, () => ({ open: show }));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {/* Phones have no room for it in the top bar; the command palette opens it there. */}
      <Button variant="outline" size="sm" className="max-sm:hidden" onClick={show}>
        <Combine data-icon="inline-start" aria-hidden />
        Combine
      </Button>
      <DialogContent className="max-h-[85dvh] max-w-xl overflow-y-auto">
        <CombineForm key={opened} onRun={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
