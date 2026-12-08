import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;

const editor = (page: Page) => page.getByRole("textbox", { name: "SQL editor" });
const summary = (page: Page) => page.getByRole("region", { name: "Query" }).getByText(/ in \d/);
const tab = (page: Page, name: string) => page.getByRole("tab", { name });

async function openWorkbench(page: Page) {
  await page.goto("/app/");
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
}

test.describe("query tabs, parameters and formatting", () => {
  test("keeps each tab's query across a reload and switches with the keyboard", async ({
    page,
  }) => {
    await openWorkbench(page);
    await editor(page).click();
    await page.keyboard.type("SELECT 1 AS first");

    await page.getByRole("button", { name: "New tab" }).click();
    await expect(tab(page, "Query 2")).toHaveAttribute("aria-selected", "true");
    await editor(page).click();
    await page.keyboard.type("SELECT 2 AS second");
    await tab(page, "Query 2").dblclick();
    await page.getByRole("textbox", { name: "Name" }).fill("Second");
    await page.keyboard.press("Enter");
    await expect(tab(page, "Second")).toBeVisible();

    await page.reload();
    await expect(tab(page, "Second")).toHaveAttribute("aria-selected", "true");
    await expect(editor(page)).toHaveText("SELECT 2 AS second");

    await editor(page).click();
    await page.keyboard.press("Alt+PageUp");
    await expect(tab(page, "Query 1")).toHaveAttribute("aria-selected", "true");
    await expect(editor(page)).toHaveText("SELECT 1 AS first");
    await expect(editor(page)).toBeFocused();

    await tab(page, "Query 1").focus();
    await page.keyboard.press("ArrowRight");
    await expect(tab(page, "Second")).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(page.getByRole("tab")).toHaveCount(1);
    await expect(editor(page)).toHaveText("SELECT 1 AS first");
  });

  test("runs a query with parameter values as literals", async ({ page }) => {
    await openWorkbench(page);
    await editor(page).click();
    await page.keyboard.type("SELECT $label AS label, $n * 2 AS twice");

    await page.getByRole("textbox", { name: "$label" }).fill("it's'); DROP TABLE x; --");
    await page.getByRole("textbox", { name: "$n" }).fill("21");
    await page.getByRole("textbox", { name: "$n" }).press("Enter");

    await expect(summary(page)).toHaveText(/^1 row in /);
    await expect(page.getByRole("gridcell", { name: "it's'); DROP TABLE x; --" })).toBeVisible();
    await expect(page.getByRole("gridcell", { name: "42" })).toBeVisible();
  });

  test("formats the SQL with Shift+Alt+F, undone in one step", async ({ page }) => {
    await page.goto("/app/");
    await editor(page).click();
    await page.keyboard.type("select a,b from t");

    await page.keyboard.press("Shift+Alt+F");
    await expect(page.locator(".cm-line")).toHaveText(["select", "  a,", "  b", "from", "  t"]);
    await page.keyboard.press("ControlOrMeta+Z");
    await expect(editor(page)).toHaveText("select a,b from t");
  });

  test("has no accessibility violations with tabs and parameters", async ({
    page,
    makeAxeBuilder,
  }) => {
    await openWorkbench(page);
    await editor(page).click();
    await page.keyboard.type("SELECT $plant");
    await page.getByRole("button", { name: "New tab" }).click();

    const { violations } = await makeAxeBuilder().analyze();
    expect(violations).toEqual([]);
  });
});
