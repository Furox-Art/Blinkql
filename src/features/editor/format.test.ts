import { history, undo } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { formatSql } from "./format";

let view: EditorView | null = null;

function editor(doc: string, selection?: { anchor: number; head: number }) {
  view = new EditorView({
    state: EditorState.create({
      doc,
      selection: selection && EditorSelection.single(selection.anchor, selection.head),
      extensions: [history()],
    }),
  });
  return view;
}

describe("formatSql", () => {
  // The formatter is large; loading it the first time can take longer than a test may.
  beforeAll(() => import("sql-formatter"), 30_000);
  afterEach(() => view?.destroy());

  it("formats the whole editor with DuckDB's syntax", async () => {
    const target = editor("select a,b from t where x=$plant and y = 'it''s'");
    expect(await formatSql(target)).toBe(true);
    expect(target.state.doc.toString()).toBe(
      "select\n  a,\n  b\nfrom\n  t\nwhere\n  x = $plant\n  and y = 'it''s'",
    );
  });

  it("formats only the selection", async () => {
    const doc = "SELECT 1;\nselect a,b from t;";
    const target = editor(doc, { anchor: 10, head: doc.length });
    await formatSql(target);
    expect(target.state.doc.toString()).toBe("SELECT 1;\nselect\n  a,\n  b\nfrom\n  t;");
    expect(
      target.state.sliceDoc(target.state.selection.main.from, target.state.selection.main.to),
    ).toBe("select\n  a,\n  b\nfrom\n  t;");
  });

  it("is undone in one step", async () => {
    const target = editor("select a,b from t");
    await formatSql(target);
    undo(target);
    expect(target.state.doc.toString()).toBe("select a,b from t");
  });

  it("leaves SQL it can't format unchanged and says so", async () => {
    const target = editor("select (a from t");
    expect(await formatSql(target)).toBe(false);
    expect(target.state.doc.toString()).toBe("select (a from t");
  });

  it("does nothing to an empty editor", async () => {
    const target = editor("  ");
    expect(await formatSql(target)).toBe(true);
    expect(target.state.doc.toString()).toBe("  ");
  });
});
