// Buttons that download the last finished query's result as a data file or an HTML report.
import { Download } from "lucide-react";
import { type Ref, useImperativeHandle, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { parseEngineError } from "./engine-error";
import { type ExportFormat, exportReport, exportResult } from "./export";
import { getQueryRun, subscribeToQueryRun } from "./query-run";

/** What a result can be exported as: a file format, or a report with its query and chart. */
export type ExportKind = ExportFormat | "report";

/** The kinds of export, in the order their buttons show. */
export const exportFormats: readonly { format: ExportKind; label: string }[] = [
  { format: "csv", label: "CSV" },
  { format: "parquet", label: "Parquet" },
  { format: "xlsx", label: "Excel" },
  { format: "json", label: "JSON" },
  { format: "ndjson", label: "NDJSON" },
  { format: "report", label: "HTML report" },
];

/** The most rows an Excel sheet holds, its header row included. */
const EXCEL_MAX_ROWS = 1_048_576;

const count = new Intl.NumberFormat();

type Outcome = { message: string; failed: boolean };

export type ExportHandle = {
  /** Exports the last result, as its button does. */
  exportAs(format: ExportKind): void;
};

export function ExportButtons({ ref }: { ref?: Ref<ExportHandle> }) {
  const run = useSyncExternalStore(subscribeToQueryRun, getQueryRun);
  const [exporting, setExporting] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [tooManyRows, setTooManyRows] = useState(false);
  const sql = run.state === "done" && run.rowCount > 0 ? run.sql : null;
  const rowCount = run.state === "done" ? run.rowCount : 0;

  const exportAs = async (format: ExportKind) => {
    // Ignored rather than disabled while exporting, so the button keeps keyboard focus.
    if (!sql || exporting) return;
    setTooManyRows(false);
    if (format === "xlsx" && rowCount >= EXCEL_MAX_ROWS) {
      setTooManyRows(true);
      return;
    }
    setExporting(true);
    setOutcome({ message: "Exporting…", failed: false });
    try {
      const name = format === "report" ? await exportReport(sql) : await exportResult(sql, format);
      setOutcome({ message: `Downloaded ${name}`, failed: false });
    } catch (error) {
      const { message } = parseEngineError(
        error instanceof Error ? error : new Error(String(error)),
        sql,
      );
      setOutcome({ message: `Couldn't export: ${message.split("\n")[0]}`, failed: true });
    } finally {
      setExporting(false);
    }
  };

  useImperativeHandle(ref, () => ({ exportAs: (format) => void exportAs(format) }));

  return (
    <div className="ml-auto flex min-w-0 flex-1 items-center gap-1">
      <span
        aria-live="polite"
        className={`min-w-0 truncate text-xs ${outcome?.failed ? "text-destructive" : "text-muted-foreground"}`}
      >
        {outcome?.message}
      </span>
      <fieldset aria-label="Export" className="flex min-w-0 flex-wrap items-center gap-1">
        <Download aria-hidden className="size-3.5 text-muted-foreground" />
        {exportFormats.map(({ format, label }) => (
          <Button
            key={format}
            variant="ghost"
            size="sm"
            aria-label={`Export as ${label}`}
            disabled={!sql}
            aria-busy={exporting}
            onClick={() => void exportAs(format)}
          >
            {label}
          </Button>
        ))}
      </fieldset>
      <Dialog open={tooManyRows} onOpenChange={setTooManyRows}>
        <DialogContent>
          <DialogTitle>Too many rows for Excel</DialogTitle>
          <DialogDescription>
            This result has {count.format(rowCount)} rows, but an Excel sheet holds at most{" "}
            {count.format(EXCEL_MAX_ROWS - 1)} below its header. CSV and Parquet keep every row.
          </DialogDescription>
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button variant="outline" size="sm" onClick={() => void exportAs("parquet")}>
              Export as Parquet instead
            </Button>
            <Button size="sm" onClick={() => void exportAs("csv")}>
              Export as CSV instead
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
