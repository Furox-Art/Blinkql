import { describe, expect, it } from "vitest";
import { paramNames, sqlLiteral, substituteParams } from "./params";

describe("paramNames", () => {
  it("finds each $name once, in order", () => {
    expect(paramNames("SELECT * FROM t WHERE a = $plant AND b > $min OR c = $plant")).toEqual([
      "plant",
      "min",
    ]);
  });

  it("accepts underscores and digits after the first letter", () => {
    expect(paramNames("SELECT $_x, $shift_2")).toEqual(["_x", "shift_2"]);
  });

  it("ignores DuckDB's numbered parameters", () => {
    expect(paramNames("SELECT $1, $2 + $name")).toEqual(["name"]);
  });

  it("ignores names inside strings, quoted identifiers and comments", () => {
    const sql = `SELECT '$a', 'it''s $b', E'\\'$c', "$d", "x""$e" -- $f
      /* $g /* nested $h */ $i */ FROM t WHERE x = $real`;
    expect(paramNames(sql)).toEqual(["real"]);
  });

  it("ignores dollar-quoted text, with or without a tag", () => {
    expect(paramNames("SELECT $$ $a $$, $tag$ $b $$ $tag$, $c")).toEqual(["c"]);
  });

  it("ignores a $ inside a name, such as a column called price$usd", () => {
    expect(paramNames("SELECT price$usd FROM t")).toEqual([]);
  });

  it("handles unterminated strings and comments without finding names in them", () => {
    expect(paramNames("SELECT $a, 'open $b")).toEqual(["a"]);
    expect(paramNames("SELECT $a /* open $b")).toEqual(["a"]);
    expect(paramNames("SELECT $a, $$ open $b")).toEqual(["a"]);
  });

  it("finds nothing in SQL without parameters", () => {
    expect(paramNames("")).toEqual([]);
    expect(paramNames("SELECT 1")).toEqual([]);
  });
});

describe("sqlLiteral", () => {
  it("keeps numbers as numbers", () => {
    expect(sqlLiteral("42")).toBe("42");
    expect(sqlLiteral("-3.5")).toBe("-3.5");
    expect(sqlLiteral("1e6")).toBe("1e6");
    expect(sqlLiteral(" 7 ")).toBe("7");
    expect(sqlLiteral("0")).toBe("0");
    expect(sqlLiteral("0.25")).toBe("0.25");
  });

  it("quotes everything else, doubling single quotes", () => {
    expect(sqlLiteral("Pune")).toBe("'Pune'");
    expect(sqlLiteral("O'Brien")).toBe("'O''Brien'");
    expect(sqlLiteral("")).toBe("''");
    expect(sqlLiteral("2026-01-01")).toBe("'2026-01-01'");
  });

  it("keeps leading zeros, as in codes, by quoting them", () => {
    expect(sqlLiteral("007")).toBe("'007'");
  });

  it("can't be used to break out of the literal", () => {
    expect(sqlLiteral("x'; DROP TABLE t; --")).toBe("'x''; DROP TABLE t; --'");
    expect(sqlLiteral("1; DROP TABLE t")).toBe("'1; DROP TABLE t'");
    expect(sqlLiteral("1 OR 1=1")).toBe("'1 OR 1=1'");
    expect(sqlLiteral("\\'")).toBe("'\\'''");
    expect(sqlLiteral("$$ $tag$")).toBe("'$$ $tag$'");
  });
});

describe("substituteParams", () => {
  it("replaces every use of each name with its value", () => {
    expect(
      substituteParams("SELECT * FROM t WHERE a = $plant AND b > $min OR c = $plant", {
        plant: "Pune",
        min: "10",
      }),
    ).toBe("SELECT * FROM t WHERE a = 'Pune' AND b > 10 OR c = 'Pune'");
  });

  it("uses an empty string for a name without a value", () => {
    expect(substituteParams("SELECT $a", {})).toBe("SELECT ''");
  });

  it("leaves strings, comments, dollar quotes and numbered parameters alone", () => {
    const sql = "SELECT '$a', $$ $a $$, $1 -- $a\n, $a";
    expect(substituteParams(sql, { a: "x" })).toBe("SELECT '$a', $$ $a $$, $1 -- $a\n, 'x'");
  });

  it("doesn't substitute names that appear inside a value", () => {
    expect(substituteParams("SELECT $a, $b", { a: "$b", b: "y" })).toBe("SELECT '$b', 'y'");
  });

  it("doesn't turn a minus and a negative number into a comment", () => {
    expect(substituteParams("SELECT 10-$n AS x, 1", { n: "-3" })).toBe("SELECT 10- -3 AS x, 1");
  });

  it("uses an empty string for names that Object.prototype has, such as $constructor", () => {
    expect(substituteParams("SELECT $constructor, $toString", {})).toBe("SELECT '', ''");
  });

  it("returns SQL without parameters unchanged", () => {
    expect(substituteParams("SELECT 1", { a: "x" })).toBe("SELECT 1");
  });
});
