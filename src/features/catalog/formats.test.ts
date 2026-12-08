import { describe, expect, it } from "vitest";
import {
  acceptedExtensions,
  detectFormat,
  isSqlite,
  quoteIdentifier,
  readerFor,
  sqlName,
  tableNameFor,
  unsupportedFormatMessage,
} from "./formats";

describe("detectFormat", () => {
  it.each([
    ["orders.csv", "csv"],
    ["tabs.TSV", "csv"],
    ["events.parquet", "parquet"],
    ["shifts.json", "json"],
    ["alarms.jsonl", "jsonl"],
    ["alarms.ndjson", "jsonl"],
    ["Plant.XLSX", "xlsx"],
    ["shop.db", "duckdb"],
    ["Warehouse.DuckDB", "duckdb"],
    ["shop.sqlite", "sqlite"],
    ["Shop.SQLITE3", "sqlite"],
    ["shop.db3", "sqlite"],
    ["Shop.S3DB", "sqlite"],
    ["shop.sl3", "sqlite"],
  ])("reads %s as %s", (fileName, format) => {
    expect(detectFormat(fileName)).toBe(format);
  });

  it.each(["notes.txt", "README", ".csv", "archive.csv.gz", "old.xls"])(
    "rejects %s",
    (fileName) => {
      expect(detectFormat(fileName)).toBeNull();
    },
  );

  it("lists every accepted extension for the file picker", () => {
    expect(acceptedExtensions).toBe(
      ".csv,.tsv,.parquet,.json,.jsonl,.ndjson,.xlsx,.duckdb,.db,.sqlite,.sqlite3,.db3,.s3db,.sl3",
    );
  });
});

describe("isSqlite", () => {
  it("tells a SQLite database by its first bytes", () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    expect(isSqlite(encode("SQLite format 3\0"))).toBe(true);
    expect(isSqlite(encode("\0\0\0\0\0\0\0\0DUCK"))).toBe(false);
  });

  it("lists SQLite among the formats it can read", () => {
    expect(unsupportedFormatMessage("notes.txt")).toBe(
      "Not a CSV, TSV, Excel (.xlsx), Parquet, JSON, JSON Lines, DuckDB or SQLite file",
    );
  });
});

describe("tableNameFor", () => {
  const none = new Set<string>();

  it.each([
    ["orders.csv", "orders"],
    ["Machine Events (March).csv", "machine_events_march"],
    ["2024-sales.parquet", "t_2024_sales"],
    ["données.json", "donn_es"],
    ["---.csv", "table"],
    ["a.b.csv", "a_b"],
  ])("names %s %s", (fileName, name) => {
    expect(tableNameFor(fileName, none)).toBe(name);
  });

  it("adds a suffix when the name is taken", () => {
    expect(tableNameFor("orders.csv", new Set(["orders"]))).toBe("orders_2");
    expect(tableNameFor("orders.csv", new Set(["orders", "orders_2"]))).toBe("orders_3");
  });
});

describe("SQL", () => {
  it("quotes identifiers", () => {
    expect(quoteIdentifier('say "hi"')).toBe('"say ""hi"""');
  });

  it("quotes names only when SQL needs it", () => {
    expect(sqlName("machine_id")).toBe("machine_id");
    expect(sqlName("_t2")).toBe("_t2");
    expect(sqlName("Machine ID")).toBe('"Machine ID"');
    expect(sqlName("Amount")).toBe('"Amount"');
    expect(sqlName("2024")).toBe('"2024"');
    expect(sqlName("order")).toBe('"order"');
  });

  it("reads each format with the matching table function", () => {
    expect(readerFor("csv", "orders.csv")).toBe("read_csv('orders.csv')");
    expect(readerFor("parquet", "o.parquet")).toBe("read_parquet('o.parquet')");
    expect(readerFor("json", "s.json")).toBe("read_json('s.json')");
    expect(readerFor("jsonl", "a.jsonl")).toBe(
      "read_json('a.jsonl', format = 'newline_delimited')",
    );
    expect(readerFor("xlsx", "m.xlsx")).toBe("read_xlsx('m.xlsx')");
    expect(readerFor("tsv", "pasted_1.tsv")).toBe(
      "read_csv('pasted_1.tsv', delim = '\\t', header = true)",
    );
    expect(readerFor("csv", "it's.csv")).toBe("read_csv('it''s.csv')");
  });
});
