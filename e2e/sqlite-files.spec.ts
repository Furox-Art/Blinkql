import type { Page } from "@playwright/test";
import initSqlJs from "sql.js";
import { expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;

type Fixture = { name: string; mimeType: string; buffer: Buffer };
let shopDatabase: Fixture;
let emptyDatabase: Fixture;

test.beforeAll(async () => {
  // Real SQLite databases, written by sql.js.
  const SQL = await initSqlJs();
  const shop = new SQL.Database();
  shop.run(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT, photo BLOB);
    INSERT INTO customers VALUES (1, 'Asha', x'cafe'), (2, 'Bén 日本', NULL);
    CREATE TABLE "Order Items" (order_id INTEGER, customer_id INTEGER, amount REAL, code);
    INSERT INTO "Order Items" VALUES
      (9007199254740993, 1, 12.5, 7), (11, 1, 4.0, 'A-1'), (12, 2, 9.25, NULL);
    CREATE TABLE readings (machine INTEGER, value INTEGER);
    INSERT INTO readings VALUES (1, 10), (2, 'n/a');
    CREATE VIEW big_orders AS SELECT * FROM "Order Items" WHERE amount > 5;
  `);
  const file = (name: string, bytes: Uint8Array) => ({
    name,
    mimeType: "application/octet-stream",
    buffer: Buffer.from(bytes),
  });
  shopDatabase = file("shop.sqlite", shop.export());
  shop.close();
  const empty = new SQL.Database();
  // A file needs a page to hold anything, even no tables.
  empty.run("CREATE TABLE t (a); DROP TABLE t;");
  emptyDatabase = file("empty.sqlite3", empty.export());
  empty.close();
});

async function openWorkbench(page: Page) {
  await page.goto("/app/");
  await expect(page.getByRole("status")).toHaveText(/^Engine ready/, { timeout: ENGINE_TIMEOUT });
}

function tables(page: Page) {
  return page.getByRole("tree", { name: "Tables" }).getByRole("treeitem");
}

async function runSql(page: Page, sql: string) {
  await page.getByRole("textbox", { name: "SQL editor" }).click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(sql);
  await page.keyboard.press("ControlOrMeta+Enter");
}

const cells = (page: Page) =>
  page.getByRole("grid", { name: "Results" }).getByRole("row").getByRole("gridcell");

test.describe("SQLite files", () => {
  test("imports every table of a SQLite database, values exact", async ({ page }) => {
    await openWorkbench(page);

    await page.getByLabel("Import files").setInputFiles(shopDatabase);

    await expect(tables(page)).toHaveText([
      /^order_items SQLite · 4 columns · [\d.]+ KB · shop\.sqlite$/,
      /^customers SQLite · 3 columns/,
      /^readings SQLite · 2 columns/,
    ]);
    await expect(page.getByRole("alert")).toHaveCount(0);

    await runSql(
      page,
      "SELECT order_id::VARCHAR, typeof(order_id), amount, typeof(amount), code, typeof(code) FROM order_items ORDER BY customer_id, amount DESC",
    );
    await expect(cells(page)).toHaveText([
      "9007199254740993",
      "BIGINT",
      "12.5",
      "DOUBLE",
      "7",
      "VARCHAR",
      "11",
      "BIGINT",
      "4",
      "DOUBLE",
      "A-1",
      "VARCHAR",
      "12",
      "BIGINT",
      "9.25",
      "DOUBLE",
      "NULL",
      "VARCHAR",
    ]);

    // Text in an INTEGER column is read as text, and blobs stay blobs.
    await runSql(
      page,
      "SELECT value, typeof(value), hex(photo), typeof(photo) FROM readings JOIN customers ON machine = id ORDER BY id",
    );
    await expect(cells(page)).toHaveText([
      "10",
      "VARCHAR",
      "CAFE",
      "BLOB",
      "n/a",
      "VARCHAR",
      "NULL",
      "BLOB",
    ]);

    await runSql(
      page,
      "SELECT name, sum(amount) AS total FROM customers JOIN order_items ON id = customer_id GROUP BY name ORDER BY name",
    );
    await expect(cells(page)).toHaveText(["Asha", "16.5", "Bén 日本", "9.25"]);
  });

  test("keeps a SQLite database between visits, until its last table is forgotten", async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName === "webkit",
      "Playwright's WebKit can't open the Origin Private File System; see persistence.spec.ts.",
    );
    // It starts the engine twice.
    test.slow();
    await openWorkbench(page);
    await page.getByLabel("Import files").setInputFiles(shopDatabase);
    await expect(tables(page)).toHaveCount(3);
    // The manifest, or null while it's being written and can't be read.
    const manifest = () =>
      page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const datasets = await root.getDirectoryHandle("datasets", { create: true });
        return datasets.getFileHandle("manifest.json").then(
          async (handle) => (await handle.getFile()).text().catch(() => null),
          () => "",
        );
      });
    // The copy is kept in the background.
    await expect.poll(manifest).toContain('"name":"shop.sqlite"');

    await page.reload();
    await expect(tables(page)).toHaveText(
      [/^order_items SQLite/, /^customers SQLite/, /^readings SQLite/],
      { timeout: ENGINE_TIMEOUT },
    );
    await runSql(page, "SELECT name FROM customers ORDER BY id");
    await expect(cells(page)).toHaveText(["Asha", "Bén 日本"]);

    for (const name of ["order_items", "customers", "readings"]) {
      await tables(page)
        .filter({ hasText: new RegExp(`^${name} `) })
        .click();
      await page.keyboard.press("Delete");
    }
    await expect(page.getByRole("tree", { name: "Tables" })).toHaveCount(0);
    await expect.poll(async () => (await manifest())?.includes("shop.sqlite")).toBe(false);
  });

  test("imports a SQLite database named .db", async ({ page }) => {
    await openWorkbench(page);

    await page.getByLabel("Import files").setInputFiles({ ...shopDatabase, name: "shop.db" });

    await expect(tables(page)).toHaveText([
      /^order_items SQLite · 4 columns · [\d.]+ KB · shop\.db$/,
      /^customers SQLite/,
      /^readings SQLite/,
    ]);
  });

  test("explains which SQLite databases it can't read", async ({ page }) => {
    await openWorkbench(page);
    const damaged = Buffer.from(shopDatabase.buffer);
    damaged.fill(0xff, 100);

    await page
      .getByLabel("Import files")
      .setInputFiles([
        { ...shopDatabase, name: "broken.sqlite", buffer: damaged },
        { ...shopDatabase, name: "hello.sqlite", buffer: Buffer.from("hello") },
        emptyDatabase,
      ]);

    const alert = page.getByRole("alert");
    for (const name of ["broken.sqlite", "hello.sqlite"]) {
      await expect(alert).toContainText(
        `Couldn't import ${name}: The database can't be read. It may be encrypted or damaged.`,
      );
    }
    await expect(alert).toContainText("Couldn't import empty.sqlite3: The database has no tables.");
    await expect(page.getByRole("tree", { name: "Tables" })).toHaveCount(0);
  });
});
