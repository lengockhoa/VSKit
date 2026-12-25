// src/ui/exportTarget.ts — which table do the rows of a SELECT belong to?
//
// Export as INSERT/UPDATE needs a certain answer: a wrong one writes to the
// wrong rows. So this accepts only `SELECT <plain columns | *> FROM <one
// table> [WHERE/ORDER BY/LIMIT/OFFSET …]` and refuses whatever it cannot read
// for sure. It is looser than `assertBrowseShape` (aliases, TOP, functions
// and subqueries inside WHERE), which also has to rewrite the statement.
//
// Pure: no DOM, no vscode.
import type { LiteralDialect } from "../core/sqlLiteral";

export interface ExportTarget {
  schema?: string;
  table: string;
}

interface Token {
  kind: "name" | "quoted" | "text" | "number" | "symbol";
  /** Names: the name the server sees. Everything else: the source text. */
  text: string;
}

const COMMON = String.raw`\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"`;
const REST = String.raw`[\p{L}_@][\p{L}\p{N}_$@]*|\d[\p{L}\p{N}_.]*|\s+|[\s\S]`;
const LEXER = {
  mysql: new RegExp(`--(?=\\s|$)[^\\n]*|${COMMON}|\`(?:[^\`]|\`\`)*\`|${REST}`, "gu"),
  mssql: new RegExp(`--[^\\n]*|${COMMON}|\\[(?:[^\\]]|\\]\\])*\\]|${REST}`, "gu"),
  other: new RegExp(`--[^\\n]*|${COMMON}|${REST}`, "gu"),
};

function tokenize(sql: string, dialect: LiteralDialect): Token[] | null {
  // Escapes, `#` comments and dollar quotes move the end of a string or a
  // comment depending on server and settings. Not worth guessing.
  if (/[\\#]|\$\w*\$/.test(sql)) return null;
  const lexer = dialect === "mysql" || dialect === "mssql" ? LEXER[dialect] : LEXER.other;
  const out: Token[] = [];
  for (const raw of sql.match(lexer) ?? []) {
    const c = raw[0]!;
    if (/^\s/.test(raw) || (raw.startsWith("--") && raw.length > 1)) continue;
    if (raw.startsWith("/*")) {
      // Nested comments differ per server; MySQL runs `/*! … */`.
      if (raw.length < 4 || raw.indexOf("/*", 2) !== -1 || /^\/\*[!M+]/.test(raw)) return null;
      continue;
    }
    if (raw.length === 1 && /['"`]/.test(c)) return null; // never closed
    if (c === "'" || (c === '"' && dialect === "mysql")) {
      out.push({ kind: "text", text: raw });
    } else if (raw.length > 1 && /["`[]/.test(c)) {
      const close = c === "[" ? "]" : c;
      out.push({ kind: "quoted", text: raw.slice(1, -1).split(close + close).join(close) });
    } else if (/[\p{L}_@]/u.test(c)) {
      const folded =
        dialect === "postgres" ? raw.replace(/[A-Z]/g, (l) => l.toLowerCase()) : raw;
      out.push({ kind: "name", text: folded });
    } else {
      out.push({ kind: /\d/.test(c) ? "number" : "symbol", text: raw });
    }
  }
  return out;
}

const TAIL_START = new Set(["where", "order", "limit", "offset"]);
const NOT_PLAIN = new Set([
  "union", "intersect", "except", "minus", "group", "having", "window", "qualify",
  "join", "from", "into", "select",
]);
/** Bare words that are values, not columns, on at least one server. */
const NOT_A_COLUMN = /^(current_\w+|session_user|system_user|localtime|localtimestamp|null|true|false|default)$/;

export function findExportTarget(sql: string, dialect: LiteralDialect): ExportTarget | null {
  const tokens = tokenize(sql, dialect);
  if (!tokens) return null;
  let at = 0;
  const word = (i = at): string =>
    tokens[i]?.kind === "name" ? tokens[i]!.text.toLowerCase() : "";
  const symbol = (s: string, i = at): boolean =>
    tokens[i]?.kind === "symbol" && tokens[i]!.text === s;
  const isName = (i = at): boolean =>
    tokens[i]?.kind === "name" || tokens[i]?.kind === "quoted";

  if (word() !== "select") return null;
  at++;
  if (dialect === "mssql" && word() === "top") {
    if (tokens[at + 1]?.kind === "number") at += 2;
    else if (symbol("(", at + 1) && tokens[at + 2]?.kind === "number" && symbol(")", at + 3)) at += 4;
    else return null;
  }

  // Projection: `*`, `t.*`, `col`, `t.col`, comma separated. An alias or an
  // expression would put a value under a name that is not its column.
  for (;;) {
    if (symbol("*")) at++;
    else {
      let parts = 0;
      for (;;) {
        if (parts > 0 && symbol("*")) {
          at++;
          break;
        }
        if (!isName() || word() === "from") return null;
        if (parts === 0 && !symbol(".", at + 1)) {
          if (NOT_A_COLUMN.test(word())) return null;
          if (word() === "user" && dialect !== "mysql") return null;
        }
        at++;
        parts++;
        if (!symbol(".")) break;
        at++;
      }
    }
    if (!symbol(",")) break;
    at++;
  }
  if (word() !== "from") return null;
  at++;

  if (!isName()) return null;
  let table = tokens[at++]!.text;
  let schema: string | undefined;
  if (symbol(".")) {
    at++;
    if (!isName()) return null;
    schema = table;
    table = tokens[at++]!.text;
  }

  // Optional alias, then only clauses that keep one row per table row.
  if (word() === "as") {
    at++;
    if (!isName()) return null;
    at++;
  } else if (isName() && !TAIL_START.has(word())) at++;
  if (at < tokens.length && !symbol(";") && !TAIL_START.has(word())) return null;

  let depth = 0;
  for (; at < tokens.length; at++) {
    if (symbol("(")) depth++;
    else if (symbol(")")) {
      if (--depth < 0) return null;
    } else if (symbol(";")) {
      if (at !== tokens.length - 1) return null;
    } else if (depth === 0 && NOT_PLAIN.has(word())) return null;
  }
  if (depth !== 0) return null;
  return schema === undefined ? { table } : { schema, table };
}
