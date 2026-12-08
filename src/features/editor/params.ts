// Query parameters: a `$name` in the SQL, outside strings, quoted names and comments, gets an
// input box, and its value is written into the SQL as a literal when it runs. DuckDB's numbered
// `$1` parameters, and dollar-quoted text such as `$$…$$` or `$tag$…$tag$`, are left alone.

type Use = { name: string; from: number; to: number };

const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;
const NAME_CHAR = /[A-Za-z0-9_$]/;

/** Where each `$name` is in `sql`, in order. */
function uses(sql: string): Use[] {
  const found: Use[] = [];
  let i = 0;
  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];
    if (char === "'" || char === '"') {
      // Backslash escapes only in E'…' strings.
      const escapes =
        char === "'" && /[eE]/.test(sql[i - 1] ?? "") && !NAME_CHAR.test(sql[i - 2] ?? "");
      i++;
      while (i < sql.length) {
        if (escapes && sql[i] === "\\") i += 2;
        else if (sql[i] === char && sql[i + 1] === char) i += 2;
        else if (sql[i] === char) break;
        else i++;
      }
      i++;
    } else if (char === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
    } else if (char === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        const pair = sql.slice(i, i + 2);
        if (pair === "/*" || pair === "*/") {
          depth += pair === "/*" ? 1 : -1;
          i += 2;
        } else {
          i++;
        }
      }
    } else if (char === "$" && !NAME_CHAR.test(sql[i - 1] ?? "")) {
      NAME.lastIndex = i + 1;
      const name = NAME.exec(sql)?.[0] ?? "";
      const after = i + 1 + name.length;
      if (sql[after] === "$") {
        // Dollar-quoted text runs to the same tag.
        const tag = sql.slice(i, after + 1);
        const end = sql.indexOf(tag, after + 1);
        i = end === -1 ? sql.length : end + tag.length;
      } else {
        if (name) found.push({ name, from: i, to: after });
        i = after;
      }
    } else {
      i++;
    }
  }
  return found;
}

/** The names of the parameters in `sql`, each once, in the order they first appear. */
export function paramNames(sql: string): string[] {
  return [...new Set(uses(sql).map(({ name }) => name))];
}

const NUMBER = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/;

/** `value` as a SQL literal: a number stays a number, anything else becomes a quoted string. */
export function sqlLiteral(value: string): string {
  const trimmed = value.trim();
  return NUMBER.test(trimmed) ? trimmed : `'${value.replaceAll("'", "''")}'`;
}

/** `sql` with each parameter replaced by its value as a literal; a missing value is ''. */
export function substituteParams(sql: string, values: Record<string, string>): string {
  let out = "";
  let last = 0;
  for (const { name, from, to } of uses(sql)) {
    out += sql.slice(last, from);
    const literal = sqlLiteral(Object.hasOwn(values, name) ? (values[name] as string) : "");
    // A minus right before a negative number would make `--`, which starts a comment.
    out += out.endsWith("-") && literal.startsWith("-") ? ` ${literal}` : literal;
    last = to;
  }
  return out + sql.slice(last);
}
