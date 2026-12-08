import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Loading the engine means fetching and compiling ~35 MB of WebAssembly.
const ENGINE_TIMEOUT = 60_000;

type Fixture = { name: string; mimeType: string; buffer: Buffer };
let shopDatabase: Fixture;
let plantDatabase: Fixture;
let encryptedDatabase: Fixture;

test.beforeAll(async () => {
  // Real DuckDB databases, written by native DuckDB.
  const dir = await mkdtemp(join(tmpdir(), "blinkql-e2e-"));
  const path = (name: string) => join(dir, name).replaceAll("\\", "/");
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  await connection.run(`ATTACH '${path("shop.duckdb")}' AS shop`);
  await connection.run("CREATE TABLE shop.customers (id INTEGER, name VARCHAR)");
  await connection.run("INSERT INTO shop.customers VALUES (1, 'Asha'), (2, 'Ben')");
  await connection.run(
    'CREATE TABLE shop."Order Items" AS SELECT * FROM (VALUES (10, 1, 12.5), (11, 1, 4.0), (12, 2, 9.25)) AS t(order_id, customer_id, amount)',
  );
  await connection.run(
    'CREATE VIEW shop.big_orders AS SELECT * FROM shop."Order Items" WHERE amount > 5',
  );
  await connection.run(`ATTACH '${path("plant.duckdb")}' AS plant`);
  await connection.run(
    "CREATE TABLE plant.machines AS SELECT range AS id, 'M-0' || range AS name FROM range(1, 4)",
  );
  // Native DuckDB writes encrypted files only with httpfs, which it would download; this test
  // file's encryption needn't be secure, only real.
  await connection.run("SET force_mbedtls_unsafe = 'true'");
  await connection.run(`ATTACH '${path("secret.duckdb")}' AS secret (ENCRYPTION_KEY 'k3y')`);
  await connection.run("CREATE TABLE secret.t AS SELECT 1 AS a");
  for (const database of ["shop", "plant", "secret"]) await connection.run(`DETACH ${database}`);
  connection.closeSync();
  instance.closeSync();
  const read = async (file: string, name = file) => ({
    name,
    mimeType: "application/octet-stream",
    buffer: await readFile(path(file)),
  });
  shopDatabase = await read("shop.duckdb");
  // Named .db, which could be SQLite too, so the file's first bytes have to tell.
  plantDatabase = await read("plant.duckdb", "plant.db");
  encryptedDatabase = await read("secret.duckdb");
  await rm(dir, { recursive: true });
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

test.describe("database files", () => {
  test("imports every table of a DuckDB database, read-only", async ({ page }) => {
    await openWorkbench(page);

    await page.getByLabel("Import files").setInputFiles(shopDatabase);

    await expect(tables(page)).toHaveText([
      /^order_items DuckDB · 3 columns · [\d.]+ KB · shop\.duckdb$/,
      /^big_orders DuckDB · 3 columns/,
      /^customers DuckDB · 2 columns/,
    ]);
    await expect(page.getByRole("alert")).toHaveCount(0);

    await runSql(
      page,
      "SELECT name, sum(amount) AS total FROM customers JOIN order_items ON id = customer_id GROUP BY name ORDER BY name",
    );
    await expect(cells(page)).toHaveText(["Asha", "16.50", "Ben", "9.25"]);

    await runSql(page, "INSERT INTO shop.customers VALUES (3, 'Cleo')");
    await expect(page.getByText(/read-only/i).first()).toBeVisible();
  });

  test("keeps a DuckDB database between visits", async ({ page, browserName }) => {
    test.skip(
      browserName === "webkit",
      "Playwright's WebKit can't open the Origin Private File System; see persistence.spec.ts.",
    );
    // It starts the engine twice.
    test.slow();
    await openWorkbench(page);
    await page.getByLabel("Import files").setInputFiles(shopDatabase);
    await expect(tables(page)).toHaveCount(3);
    // The copy is kept in the background.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const root = await navigator.storage.getDirectory();
          const datasets = await root.getDirectoryHandle("datasets", { create: true });
          return datasets.getFileHandle("manifest.json").then(
            async (handle) => (await handle.getFile()).text(),
            () => "",
          );
        }),
      )
      .toContain('"name":"shop.duckdb"');

    await page.reload();
    await expect(tables(page)).toHaveText(
      [/^order_items DuckDB/, /^big_orders DuckDB/, /^customers DuckDB/],
      { timeout: ENGINE_TIMEOUT },
    );
  });

  test("imports a DuckDB database named .db", async ({ page }) => {
    await openWorkbench(page);

    await page.getByLabel("Import files").setInputFiles(plantDatabase);

    await expect(tables(page)).toHaveText([
      /^machines DuckDB · 2 columns · [\d.]+ KB · plant\.db$/,
    ]);
    await runSql(page, "SELECT name FROM machines ORDER BY id");
    await expect(cells(page)).toHaveText(["M-01", "M-02", "M-03"]);
  });

  test("explains which databases it can't read", async ({ page }) => {
    await openWorkbench(page);
    const file = (name: string, text: string) => ({
      name,
      mimeType: "application/octet-stream",
      buffer: Buffer.from(text),
    });

    await page
      .getByLabel("Import files")
      .setInputFiles([
        encryptedDatabase,
        file("broken.duckdb", "hello"),
        file("old.db", "SQLite format 3\0"),
        file("shop.sqlite", "SQLite format 3\0"),
      ]);

    const alert = page.getByRole("alert");
    for (const name of ["secret.duckdb", "broken.duckdb"]) {
      await expect(alert).toContainText(
        `Couldn't import ${name}: The database can't be read. It may be encrypted`,
      );
    }
    for (const name of ["old.db", "shop.sqlite"]) {
      await expect(alert).toContainText(
        `Couldn't import ${name}: SQLite databases can't be opened yet.`,
      );
    }
    await expect(page.getByRole("tree", { name: "Tables" })).toHaveCount(0);
  });
});
