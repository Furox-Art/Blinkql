import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shortcutGroups } from "@/features/commands/ShortcutsDialog";
import { exportFormats } from "@/features/results/ExportButtons";
import { templates } from "@/features/templates/registry";

/** A docs page's HTML. */
function pageHtml(slug: string): string {
  // Relative to the repository root, where Vitest runs.
  return readFileSync(`docs/${slug}/index.html`, "utf8");
}

/** HTML as a reader sees it, without tags. */
function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ");
}

/** A docs page's text as a reader sees it, without tags. */
function pageText(slug: string): string {
  return plainText(pageHtml(slug));
}

/** The command palette table's [command, available] rows, in page order. */
function paletteRows(): [string, string][] {
  const html = pageHtml("keyboard-shortcuts");
  const [, rows] =
    html.match(
      /<th scope="col">Command<\/th><th scope="col">Available<\/th>.*?<tbody>(.*?)<\/tbody>/s,
    ) ?? [];
  if (!rows) throw new Error("keyboard-shortcuts has no command palette table");
  return [...rows.matchAll(/<tr><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/g)].map((row) => [
    plainText(row[1] ?? ""),
    plainText(row[2] ?? ""),
  ]);
}

describe("docs pages that list what the workbench has", () => {
  it("lists every keyboard shortcut the workbench's shortcut reference shows", () => {
    const text = pageText("keyboard-shortcuts");
    for (const { title, shortcuts } of shortcutGroups) {
      for (const [action] of shortcuts) expect(text, title).toContain(action);
    }
  });

  it("lists every analysis template by its title", () => {
    const text = pageText("templates");
    for (const template of templates) expect(text).toContain(template.title);
  });

  it("lists every export format in palette order, once a query succeeds with at least one row", () => {
    const rows = paletteRows();
    const labels = exportFormats.map(({ label }) => `Export as ${label}`);
    const start = rows.findIndex(([command]) => command === labels[0]);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(rows.slice(start, start + labels.length)).toEqual(
      labels.map((command) => [command, "After a query succeeds with at least one row"]),
    );
    expect(rows[start + labels.length]).toEqual(["Share query", "After a query succeeds"]);
  });

  it("lists the other command palette commands added beside the exports, in palette order", () => {
    const rows = paletteRows();
    const commands = rows.map(([command]) => command);
    let previous = -1;
    for (const command of [
      "Browse templates",
      "Group and summarise",
      "Combine tables",
      "Import files",
      "Paste table",
    ]) {
      const index = commands.indexOf(command);
      expect(index, command).toBeGreaterThan(previous);
      previous = index;
    }
    for (const command of ["Group and summarise", "Combine tables", "Paste table"]) {
      expect(
        rows.find(([label]) => label === command),
        command,
      ).toEqual([command, "Always"]);
    }
  });
});
