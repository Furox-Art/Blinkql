import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/**
 * Formats the selected SQL, or all of it without a selection, as one change that a single undo
 * reverts. The formatter loads the first time it's used. Returns false, changing nothing, if the
 * SQL can't be formatted, for example because a bracket isn't closed.
 */
export async function formatSql(view: EditorView): Promise<boolean> {
  const { format } = await import("sql-formatter");
  const { state } = view;
  const { main } = state.selection;
  const from = main.empty ? 0 : main.from;
  const to = main.empty ? state.doc.length : main.to;
  const text = state.sliceDoc(from, to);
  if (!text.trim()) return true;
  let formatted: string;
  try {
    formatted = format(text, { language: "duckdb" });
  } catch {
    return false;
  }
  if (formatted !== text) {
    view.dispatch({
      changes: { from, to, insert: formatted },
      selection: main.empty
        ? EditorSelection.cursor(Math.min(main.head, formatted.length))
        : EditorSelection.range(from, from + formatted.length),
      userEvent: "format",
    });
  }
  return true;
}
