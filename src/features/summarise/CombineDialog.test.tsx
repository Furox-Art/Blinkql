import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Catalog } from "@/features/catalog/catalog";
import { setEditorContents } from "@/features/editor/insert";
import { CombineDialog } from "./CombineDialog";

const catalog = vi.hoisted(() => {
  const current = {
    tables: [
      {
        name: "orders",
        columns: [
          { name: "Order_ID", type: "VARCHAR" },
          { name: "qty", type: "INTEGER" },
        ],
      },
      {
        name: "shipments",
        columns: [
          { name: "order_id", type: "VARCHAR" },
          { name: "shipped", type: "DATE" },
        ],
      },
    ],
  } as unknown as Catalog;
  return { getCatalog: () => current, subscribeToCatalog: () => () => {} };
});
vi.mock("@/features/catalog/catalog", () => catalog);
const engine = vi.hoisted(() => ({
  query: vi.fn(async (_sql: string) => ({
    toArray: () => [{ matched: 8n, only_first: 2n, only_second: 1n }],
  })),
}));
vi.mock("@/engine/engine", () => engine);
const queryRun = vi.hoisted(() => ({ runQuery: vi.fn(async (_sql: string) => {}) }));
vi.mock("@/features/results/query-run", () => queryRun);

describe("CombineDialog", () => {
  const replace = vi.fn();
  beforeEach(() => setEditorContents({ get: () => "", replace }));
  afterEach(() => {
    setEditorContents(null);
    vi.clearAllMocks();
  });

  it("matches on a shared column, previews the counts and runs the join", async () => {
    const user = userEvent.setup();
    render(<CombineDialog />);
    await user.click(screen.getByRole("button", { name: "Combine" }));

    expect(screen.getByLabelText("First table")).toHaveValue("orders");
    expect(screen.getByLabelText("Second table")).toHaveValue("shipments");
    expect(screen.getByLabelText("Pair 1: column of the first table")).toHaveValue("Order_ID");
    expect(screen.getByLabelText("Pair 1: column of the second table")).toHaveValue("order_id");

    expect(await screen.findByRole("status")).toHaveTextContent(
      "8 rows matched. Without a match: 2 rows of the first table and 1 row of the second. " +
        "The result will have 8 rows.",
    );
    expect(engine.query.mock.calls[0]?.[0]).toContain("FULL JOIN");

    await user.click(screen.getByRole("radio", { name: "All rows from either" }));
    expect(screen.getByRole("status")).toHaveTextContent("The result will have 11 rows.");

    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Combine" }));
    const sql = replace.mock.calls[0]?.[0] as string;
    expect(sql).toContain('FULL JOIN shipments AS b\n  ON a."Order_ID" = b.order_id');
    expect(queryRun.runQuery).toHaveBeenCalledWith(sql);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("adds and removes key pairs from the keyboard and says what's missing", async () => {
    const user = userEvent.setup();
    render(<CombineDialog />);
    await user.click(screen.getByRole("button", { name: "Combine" }));

    await user.click(screen.getByRole("button", { name: "Add a pair" }));
    expect(screen.getByLabelText("Pair 2: column of the first table")).toHaveFocus();
    const run = within(screen.getByRole("dialog")).getByRole("button", { name: "Combine" });
    expect(run).toBeDisabled();
    expect(run).toHaveAccessibleDescription("Choose a column from each table for every pair.");

    await user.click(screen.getByRole("button", { name: "Remove pair 2" }));
    expect(screen.getByRole("button", { name: "Add a pair" })).toHaveFocus();
    expect(run).toBeEnabled();
  });
});
