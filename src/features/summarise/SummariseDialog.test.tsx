import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act, createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "@/features/catalog/catalog";
import { setEditorContents } from "@/features/editor/insert";
import { SummariseDialog, type SummariseHandle } from "./SummariseDialog";

const catalog = vi.hoisted(() => {
  const current = {
    tables: [
      { name: "machines", columns: [{ name: "id", type: "INTEGER" }] },
      {
        name: "sales",
        columns: [
          { name: "region", type: "VARCHAR" },
          { name: "amount", type: "DOUBLE" },
        ],
      },
    ],
  } as unknown as Catalog;
  return { getCatalog: () => current, subscribeToCatalog: () => () => {} };
});
vi.mock("@/features/catalog/catalog", () => catalog);
const queryRun = vi.hoisted(() => ({ runQuery: vi.fn(async (_sql: string) => {}) }));
vi.mock("@/features/results/query-run", () => queryRun);

describe("SummariseDialog", () => {
  const replace = vi.fn();
  beforeEach(() => setEditorContents({ get: () => "", replace }));
  afterEach(() => {
    setEditorContents(null);
    vi.clearAllMocks();
  });

  it("builds a summary from the keyboard, puts its SQL in the editor and runs it", async () => {
    const user = userEvent.setup();
    const dialog = createRef<SummariseHandle>();
    render(<SummariseDialog ref={dialog} />);
    act(() => dialog.current?.open("sales"));

    expect(screen.getByLabelText("Table")).toHaveValue("sales");
    await user.click(screen.getByRole("checkbox", { name: /region/ }));

    await user.click(screen.getByRole("button", { name: "Add a total" }));
    expect(screen.getByLabelText("Total 2")).toHaveFocus();
    expect(screen.getByLabelText("Total 2")).toHaveValue("sum");
    const run = screen.getByRole("button", { name: "Run" });
    expect(run).toBeDisabled();
    expect(run).toHaveAccessibleDescription("Choose a column for Sum.");
    const column = screen.getByLabelText("Column for total 2");
    // Sum offers number columns only.
    expect(within(column).queryByRole("option", { name: /region/ })).toBeNull();
    await user.selectOptions(column, "amount");

    await user.click(screen.getByRole("button", { name: "Remove total 1" }));
    expect(screen.getByRole("button", { name: "Add a total" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Add a filter" }));
    expect(screen.getByLabelText("Column for filter 1")).toHaveFocus();
    await user.selectOptions(screen.getByLabelText("Column for filter 1"), "amount");
    await user.selectOptions(screen.getByLabelText("Condition for filter 1"), "is more than");
    await user.type(screen.getByLabelText("Value for filter 1"), "10");

    await user.click(run);
    const sql = replace.mock.calls[0]?.[0] as string;
    expect(sql).toBe(
      "SELECT\n  region,\n  sum(amount) AS sum_amount\nFROM sales\nWHERE amount > 10\n" +
        "GROUP BY region\nORDER BY sum_amount DESC\n",
    );
    expect(queryRun.runQuery).toHaveBeenCalledWith(sql);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens from its button with the first table and a row count ready to run", async () => {
    const user = userEvent.setup();
    render(<SummariseDialog />);
    await user.click(screen.getByRole("button", { name: "Summarise" }));

    expect(screen.getByRole("dialog", { name: "Group and summarise" })).toBeVisible();
    expect(screen.getByLabelText("Table")).toHaveValue("machines");
    expect(screen.getByLabelText("Total 1")).toHaveValue("count");
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(queryRun.runQuery).toHaveBeenCalledWith(
      "SELECT\n  count(*) AS row_count\nFROM machines\n",
    );
  });
});
