import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;
// Two million rows arrive in about 1,000 batches; WebKit on Windows takes a timer tick per batch.
const BIG_RESULT_TIMEOUT = 60_000;

const READINGS =
  "SELECT range AS id, 'M' || (range % 4) AS machine, DATE '2026-01-01' + CAST(range AS INTEGER) AS day FROM range(20)";

const grid = (page: Page) => page.getByRole("grid", { name: "Results" });
const header = (page: Page, name: string) => grid(page).getByRole("columnheader", { name });
const chips = (page: Page) =>
  page.getByRole("list", { name: "Sort and filters" }).getByRole("listitem");
const firstRow = (page: Page) => grid(page).getByRole("row").nth(1);

async function runSql(page: Page, sql: string) {
  await page.goto("/app/");
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
  await page.getByRole("textbox", { name: "SQL editor" }).click();
  await page.keyboard.type(sql);
  await page.keyboard.press("ControlOrMeta+Enter");
}

test.describe("Sorting, filtering and searching results", () => {
  test("sorts by a header, filters and searches the whole result, then clears", async ({
    page,
  }) => {
    await runSql(page, READINGS);
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "21");

    await header(page, "id").getByText("id").click();
    await header(page, "id").getByText("id").click();
    await expect(header(page, "id")).toHaveAttribute("aria-sort", "descending");
    await expect(firstRow(page)).toHaveText(/^19M3/);
    await expect(chips(page)).toHaveText(["Sorted by id, descending"]);

    // By keyboard: the menu of the active column, from its header.
    // Beside its name, which would sort it.
    await header(page, "machine").click({ position: { x: 2, y: 2 } });
    await page.keyboard.press("Alt+ArrowDown");
    await page.getByRole("menuitem", { name: "Filter…" }).click();
    const filter = page.getByRole("dialog", { name: "Filter machine" });
    await filter.getByRole("combobox").selectOption("equals");
    await filter.getByRole("textbox", { name: "Value" }).fill("M2");
    await filter.getByRole("button", { name: "Apply" }).click();
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "6");
    await expect(firstRow(page)).toHaveText(/^18M2/);

    await page.getByRole("searchbox", { name: "Search the results" }).fill("2026-01-03");
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "2");
    await expect(chips(page)).toHaveCount(3);

    // Running the same query again keeps them.
    await page.getByRole("textbox", { name: "SQL editor" }).click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByRole("region", { name: "Query" }).getByText(/^1 row in /)).toBeVisible();
    await expect(chips(page)).toHaveCount(3);

    await page.getByRole("button", { name: "Copy as SQL" }).click();
    await expect(page.getByRole("textbox", { name: "SQL editor" })).toContainText(
      `ORDER BY "id" DESC`,
    );

    await page.getByRole("button", { name: "Clear all" }).click();
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "21");
    await expect(chips(page)).toHaveCount(0);
    await expect(header(page, "id")).not.toHaveAttribute("aria-sort");
  });

  test("shows a column's statistics and filters on a common value", async ({ page }) => {
    await runSql(page, READINGS);
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "21");
    await header(page, "machine").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Column statistics" }).click();
    const stats = page.getByRole("dialog", { name: "Statistics for machine" });
    await expect(stats.getByRole("definition")).toHaveText(["20", "0", "4"]);
    await stats.getByRole("button", { name: /^Filter on M1\W+5 rows$/ }).click();
    await expect(stats).toBeHidden();
    await expect(chips(page)).toHaveText(["machine is “M1”"]);
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "6");

    await header(page, "day").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Column statistics" }).click();
    const days = page.getByRole("dialog", { name: "Statistics for day" });
    await expect(days.getByRole("definition")).toHaveText([
      "5",
      "0",
      "5",
      "2026-01-02",
      "2026-01-18",
    ]);
    await expect(days.getByRole("table", { name: "Histogram of day" })).toBeAttached();
  });

  test("sorts two million rows without blocking the page", async ({
    page,
    longWorkDuringQueries,
  }) => {
    await runSql(page, "SELECT range AS n FROM range(2000000)");
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "2000001", {
      timeout: BIG_RESULT_TIMEOUT,
    });
    await header(page, "n").getByText("n", { exact: true }).click();
    await header(page, "n").getByText("n", { exact: true }).click();
    await expect(firstRow(page)).toHaveText("1,999,999", { timeout: BIG_RESULT_TIMEOUT });
    await expect(grid(page)).toHaveAttribute("aria-rowcount", "2000001", {
      timeout: BIG_RESULT_TIMEOUT,
    });
    expect(await longWorkDuringQueries()).toEqual([]);
  });
});
