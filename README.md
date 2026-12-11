<h1>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/logo/blinkql-wordmark-dark-animated.svg">
  <img src="brand/logo/blinkql-wordmark-light-animated.svg" alt="Blinkql" height="56">
</picture>
</h1>

**Queries in the blink of an eye.**

[![CI](https://github.com/Karthik-beta/Blinkql/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Karthik-beta/Blinkql/actions/workflows/ci.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/Karthik-beta/Blinkql/badge)](https://scorecard.dev/viewer/?uri=github.com/Karthik-beta/Blinkql)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/18006/badge)](https://www.bestpractices.dev/projects/18006)
[![OpenSSF Baseline](https://www.bestpractices.dev/projects/18006/baseline)](https://www.bestpractices.dev/projects/18006)
[![REUSE status](https://api.reuse.software/badge/github.com/Karthik-beta/Blinkql)](https://api.reuse.software/info/github.com/Karthik-beta/Blinkql)
[![Latest release](https://img.shields.io/github/v/release/Karthik-beta/Blinkql)](https://github.com/Karthik-beta/Blinkql/releases/latest)
[![MIT License](https://img.shields.io/github/license/Karthik-beta/Blinkql)](LICENSE)

Blinkql is a SQL workbench that runs in your browser. Open a CSV, Excel, Parquet, JSON, DuckDB or SQLite file, write a query and get your results in milliseconds. The engine runs inside the tab, so your files never leave your computer: no account, no server, no upload.

It's built for the exports teams live with, such as online-shop orders, website analytics, finance and CRM reports, application logs and sensor dumps of 1–2 million rows. It comes with ready-made analyses for revenue, conversion funnels, subscriptions, reconciliation, logistics and factory reporting.

**[Try it at blinkql.karthik.nz](https://blinkql.karthik.nz/app/)**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/workbench-dark.png">
  <img src="docs/screenshots/workbench-light.png" alt="The Blinkql workbench: a million-row orders file in the sidebar, a query for orders and revenue by region and month in the editor, and its 70 result rows in the grid below">
</picture>

## What you can do

- **Import files** in CSV, TSV, Excel (.xlsx: the first sheet as a table, the others with `read_xlsx` in SQL), Parquet, JSON, NDJSON, DuckDB databases (each of their tables, read-only) or SQLite databases (each of their tables, copied): drop them on the page, pick them, give an HTTPS address, or paste cells copied from a spreadsheet. Remote Parquet is read in ranges, so only the parts a query needs are downloaded.
- **Keep your files** between visits, where the browser allows it, in storage only Blinkql can read. Convert a CSV table to Parquet in one click to make it smaller and faster to query.
- **Browse and profile tables**: see every column and its type, and profile a table without writing SQL.
- **Summarise and combine without SQL**: total a table by the columns you choose, with filters, or join two files on matching columns after a preview of how many rows match. The SQL is written into the editor, ready to change.
- **Write SQL** with autocomplete for DuckDB's keywords and functions and your own tables and columns. Ctrl+Enter runs the query, or just the selected part, and Escape cancels it. Shift+Alt+F formats it.
- **Keep several queries open** in tabs, which are still there after a reload.
- **Adjust a query without editing it**: a `$name` in the SQL gets an input box, and its value goes into the query when it runs.
- **Scroll through millions of rows** in a results grid that stays responsive.
- **Sort, filter and search results** from the grid, and see each column's statistics, over the whole result.
- **Chart a result** as a bar, line, scatter, histogram or Pareto chart. Every chart has a text description and can be viewed as a table.
- **Export** results as CSV, Parquet, Excel (.xlsx), JSON or NDJSON, and charts as PNG.
- **Find past work** in the query history, and keep the queries you come back to as saved queries.
- **Run analysis templates**: revenue by month, conversion funnel, and monthly recurring revenue and churn; two-file reconciliation and data-quality checks for any export; on-time delivery, lead time and cost per kg for logistics; and OEE, downtime Pareto, MTTR and MTBF, output by shift and reject rate for factory data. Each maps itself to your columns, and you can adjust the mapping. See [Use Cases](https://github.com/Karthik-beta/Blinkql/wiki/Use-Cases) for examples.
- **Learn on sample data**: an online shop's orders, website events and software subscriptions, plus shipments and a factory's week, all made up and generated in the browser, and a three-step tour that takes you from sample data to a chart.
- **Work from the keyboard** with the command palette (Ctrl+K, or ⌘K on a Mac) and a keyboard shortcut reference.
- **Share a query** as a link that carries the SQL and chart settings, never the data.
- **Work offline** once the app has loaded.
- **Use it by keyboard or screen reader**: the workbench targets WCAG 2.2 AA, with automated accessibility checks in light and dark themes, and the theme follows your system's setting.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/chart-dark.png">
  <img src="docs/screenshots/chart-light.png" alt="The same result as a bar chart of revenue by region, with the chart type, X, aggregate and Y controls above it">
</picture>

## Privacy

Your files are read by your browser and never leave your device. Blinkql has no backend and no accounts, and it collects nothing about your files, queries or results. A share link holds the query text and chart settings, never data; if your SQL contains literal values, such as an employee ID in a `WHERE` clause, those values are part of the link, and Blinkql points them out before you share. Read more in [Privacy & Security](https://github.com/Karthik-beta/Blinkql/wiki/Privacy-and-Security).

## Quick start

### Use it

1. Open [blinkql.karthik.nz/app](https://blinkql.karthik.nz/app/). There is nothing to install.
2. Click **Take the tour** to load sample data, query it and chart it in three steps, or drop a CSV, Excel, Parquet or JSON file onto the page.
3. Write SQL in the editor and press Ctrl+Enter (⌘+Enter on a Mac) to run it.

The [docs](https://blinkql.karthik.nz/docs/) show you how to open files, write queries, explore and chart the results, and share what you find.

### Develop it

You need Node.js 26 and pnpm.

```bash
git clone https://github.com/Karthik-beta/Blinkql.git
cd Blinkql
pnpm install
pnpm dev
```

The workbench opens at http://localhost:5173/app/. The [contributing guide](CONTRIBUTING.md) covers installing pnpm, the tests and checks, benchmarks and the pull request workflow.

## Browser support

The latest two versions of Chrome, Edge, Firefox and Safari on desktop; see [Browser Support & Limitations](https://github.com/Karthik-beta/Blinkql/wiki/Browser-Support-and-Limitations) for memory limits, remote files and storage.

## Help build it

You don't need to write code to make a difference. Run the benchmarks on your hardware, share synthetic datasets or analysis templates from your industry, review the design and accessibility, or pick up a [good first issue](https://github.com/Karthik-beta/Blinkql/issues?q=is%3Aopen+label%3A%22good+first+issue%22).

- [Contributing guide](CONTRIBUTING.md): setup, workflow and pull request checklist
- [Discussions](https://github.com/Karthik-beta/Blinkql/discussions): questions, use cases and ideas
- [Wiki](https://github.com/Karthik-beta/Blinkql/wiki): vision, architecture, design language and benchmarks
- [Roadmap](https://github.com/Karthik-beta/Blinkql/wiki/Roadmap-and-Milestones): what's done and what's next
- [Code of conduct](CODE_OF_CONDUCT.md) and [security policy](SECURITY.md)

## Licence

[MIT](LICENSE)

<sub>Blinkql is an independent open-source project. It is not affiliated with or endorsed by DuckDB Labs or the DuckDB Foundation. "DuckDB" is a trademark of the DuckDB Foundation.</sub>
