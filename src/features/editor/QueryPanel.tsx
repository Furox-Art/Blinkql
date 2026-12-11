import { Play, Square } from "lucide-react";
import {
  lazy,
  type Ref,
  Suspense,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "@/components/ui/button";
import { ErrorPanel } from "@/features/results/ErrorPanel";
import { errorSpan, parseEngineError } from "@/features/results/engine-error";
import { formatDuration, formatRows } from "@/features/results/format";
import {
  cancelQuery,
  getQueryRun,
  type QueryRun,
  runQuery,
  subscribeToQueryRun,
} from "@/features/results/query-run";
import { runUnlessDeclined } from "@/features/share/shared-sql";
import { paramNames, substituteParams } from "./params";
import { QueryTabs, type QueryTabsHandle } from "./QueryTabs";
import type { SqlEditorHandle, SqlRange } from "./SqlEditor";
import { runShortcut } from "./shortcut";
import { activeTab, getTabs, setTabParam, subscribeToTabs } from "./tabs";

// CodeMirror is almost half of the workbench's script, so it loads after the first paint instead of
// holding it up. Until it arrives, the editor's space stays empty and nothing around it moves.
const SqlEditor = lazy(() =>
  import("./SqlEditor").then(({ SqlEditor }) => ({ default: SqlEditor })),
);

/** Milliseconds since `startedAt`, updated ten times a second while `active`. */
function useElapsed(startedAt: number | null): number {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (startedAt === null) return;
    setNow(performance.now());
    const timer = setInterval(() => setNow(performance.now()), 100);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === null ? 0 : Math.max(0, now - startedAt);
}

function Summary({ run }: { run: QueryRun }) {
  switch (run.state) {
    case "idle":
      return <span>Press {runShortcut.label} to run the query.</span>;
    case "running":
      return <span>Running…</span>;
    case "done":
      return (
        <span>
          {formatRows(run.rowCount)} in {formatDuration(run.durationMs)}
        </span>
      );
    case "cancelled":
      return <span>Cancelled after {formatDuration(run.durationMs)}</span>;
    case "failed":
      return <span>Failed after {formatDuration(run.durationMs)}</span>;
  }
}

export type QueryPanelHandle = {
  /** Runs what Run would: the selection, or the whole editor. */
  run(): void;
  /** Formats the selection, or all the SQL. */
  format(): void;
  /** Asks for a new name for the active tab. */
  renameTab(): void;
};

type Props = {
  ref?: Ref<QueryPanelHandle>;
  /** Restarts the engine, offered when it crashed. */
  onRestart?: () => void;
};

/**
 * The query tabs and the SQL editor with its toolbar (Run), then the active tab's parameters and
 * the results bar. The results are always the latest run's, whichever tab it ran from.
 */
export function QueryPanel({ ref, onRestart }: Props) {
  const run = useSyncExternalStore(subscribeToQueryRun, getQueryRun);
  useSyncExternalStore(subscribeToTabs, getTabs);
  const tab = activeTab();
  const params = useMemo(() => paramNames(tab.sql), [tab.sql]);
  const editor = useRef<SqlEditorHandle>(null);
  const tabs = useRef<QueryTabsHandle>(null);
  const panelId = useId();
  // A format failure is news only until the next run or another tab.
  const [formatFailed, setFormatFailed] = useState<{ run: QueryRun; tabId: string } | null>(null);
  const notice =
    formatFailed?.run === run && formatFailed.tabId === tab.id
      ? "Couldn't format the SQL. Check it for a mistake, such as a missing bracket."
      : null;
  const running = run.state === "running";
  const elapsed = useElapsed(running ? run.startedAt : null);

  const failure = useMemo(() => {
    if (run.state !== "failed") return null;
    const error = parseEngineError(run.error, run.sql);
    const range: SqlRange | null =
      error.position === undefined
        ? null
        : { sql: run.sql, from: run.editorOffset, ...errorSpan(run.sql, error.position) };
    return { error, range };
  }, [run]);

  // Underline the error in the editor; whether "Go to error" can work depends on it.
  const [marked, setMarked] = useState(false);
  useEffect(() => {
    const range = failure?.range;
    setMarked(range ? (editor.current?.markError(range) ?? false) : false);
    if (!range) editor.current?.clearError();
  }, [failure]);

  // Escape cancels from anywhere on the page, unless something else (e.g. autocomplete) used it.
  useEffect(() => {
    if (!running) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) cancelQuery();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [running]);

  const runSql = ({ sql, from }: { sql: string; from: number }) =>
    runUnlessDeclined(sql, () => void runQuery(substituteParams(sql, activeTab().params), from));
  const runEditor = () => editor.current && runSql(editor.current.sqlToRun());
  const onFormat = (formatted: boolean) =>
    setFormatFailed(formatted ? null : { run: getQueryRun(), tabId: activeTab().id });
  useImperativeHandle(ref, () => ({
    run: runEditor,
    format: () => editor.current?.format(),
    renameTab: () => tabs.current?.rename(),
  }));

  return (
    <section aria-label="Query" className="flex min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b bg-chrome pr-2">
        <QueryTabs ref={tabs} panelId={panelId} />
        {running && (
          <Button variant="outline" aria-keyshortcuts="Escape" onClick={cancelQuery}>
            <Square data-icon="inline-start" aria-hidden />
            Cancel
            <kbd aria-hidden className="ml-1 rounded-sm border px-1 font-sans font-normal">
              Esc
            </kbd>
          </Button>
        )}
        <Button
          // Stays focusable while running, so keyboard focus isn't lost mid-query.
          focusableWhenDisabled
          disabled={running}
          aria-keyshortcuts={runShortcut.aria}
          onClick={runEditor}
        >
          <Play data-icon="inline-start" aria-hidden />
          {running ? (
            <>
              Running <span className="tabular-nums">{formatDuration(elapsed)}</span>
            </>
          ) : (
            <>
              Run
              <kbd
                aria-hidden
                className="ml-1 rounded-sm border border-primary-foreground/40 px-1 font-sans font-normal max-sm:hidden"
              >
                {runShortcut.keys}
              </kbd>
            </>
          )}
        </Button>
      </div>

      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={`query-tab-${tab.id}`}
        className="flex h-[clamp(8rem,22vh,18rem)] min-h-0 flex-col"
      >
        <Suspense fallback={<div className="min-h-0 flex-1" />}>
          <SqlEditor ref={editor} onRun={runSql} onFormat={onFormat} />
        </Suspense>
      </div>

      {params.length > 0 && (
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-chrome px-3 py-1.5 text-xs">
          <legend className="sr-only">Query parameters</legend>
          {params.map((name) => (
            <label key={name} className="flex items-center gap-1.5">
              <span className="font-mono">${name}</span>
              <input
                value={tab.params[name] ?? ""}
                onChange={(event) => setTabParam(tab.id, name, event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") runEditor();
                }}
                className="h-6 w-36 rounded-md border bg-background px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
              />
            </label>
          ))}
        </fieldset>
      )}

      <div className="flex h-10 shrink-0 items-center gap-2 border-t bg-chrome px-3 text-xs">
        <p aria-live="polite" className="text-muted-foreground tabular-nums">
          <Summary run={run} />
        </p>
        <p aria-live="polite" className="ml-auto text-destructive">
          {notice}
        </p>
      </div>

      {run.state === "failed" && failure && (
        <ErrorPanel
          error={failure.error}
          sql={run.sql}
          onGoTo={
            marked && failure.range
              ? () => failure.range && editor.current?.goTo(failure.range)
              : undefined
          }
          onRestart={onRestart}
        />
      )}
    </section>
  );
}
