// src/core/sqlTableRefs.ts — which tables (and aliases) does the statement
// around the caret use? Feeds alias-aware completion. Pure and tolerant: the
// statement is usually half-written, so this is a token walk, not a parser.

export interface SqlTableRef {
  schema?: string;
  table: string;
  alias?: string;
  /** Offsets of the table name (schema included) in the given text. */
  start: number;
  end: number;
}

export interface SqlTableContext {
  refs: SqlTableRef[];
  /** The caret sits where a table name belongs (after FROM, JOIN, INTO, …). */
  expectsTable: boolean;
}

interface Token {
  text: string;
  quoted: boolean;
  /** Identifier or keyword, as opposed to punctuation. */
  word: boolean;
  start: number;
  end: number;
}

/** Statements are looked up around the caret; a huge script is not re-read
 *  in full on every keystroke. */
const WINDOW = 100_000;

const TOKEN_RE =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'[^']*(?:'|$)|\$\w*\$|"((?:[^"]|"")*)"|`([^`]*)`|\[([^\]\n]*)\]|([\p{L}_][\p{L}\p{N}_$]*)|\S/gu;

/** Keywords followed by a table name. */
const TABLE_KEYWORDS = new Set(["from", "join", "update", "into"]);
/** Keywords that may stand between those and the name. */
const TABLE_MODIFIERS = new Set(["only", "lateral"]);
/** Keywords after which a comma no longer separates tables. */
const LIST_ENDERS = new Set([
  "select", "where", "group", "order", "having", "limit", "offset", "fetch", "window",
  "union", "except", "intersect", "set", "values", "returning", "for",
]);
/** Words that can follow a table name but are never its alias. */
const NOT_AN_ALIAS = new Set([
  ...LIST_ENDERS, ...TABLE_KEYWORDS, ...TABLE_MODIFIERS,
  "on", "using", "inner", "left", "right", "full", "outer", "cross", "natural", "as",
  "default", "tablesample", "with", "when", "and", "or", "not", "insert", "delete", "create", "alter", "drop",
  "straight_join", "force", "use", "ignore", "partition", "output",
]);

function tokenize(text: string, base: number): Token[] {
  const tokens: Token[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const raw = m[0];
    if (raw.startsWith("--") || raw.startsWith("/*") || /^\$\w*\$$/.test(raw)) continue;
    const quoted = m[1]?.replace(/""/g, '"') ?? m[2] ?? m[3];
    tokens.push({
      text: quoted ?? raw,
      quoted: quoted !== undefined,
      word: quoted !== undefined || m[4] !== undefined,
      start: base + m.index,
      end: base + m.index + raw.length,
    });
  }
  return tokens;
}

/** Table references of the `;`-delimited statement containing `offset`. */
export function tableContextAt(sql: string, offset: number): SqlTableContext {
  const from = Math.max(0, offset - WINDOW);
  const all = tokenize(sql.slice(from, offset + WINDOW), from);
  const isEnd = (t: Token): boolean => t.text === ";" && !t.quoted;
  let first = 0;
  let last = all.length;
  for (let i = 0; i < all.length; i += 1) {
    if (!isEnd(all[i]!)) continue;
    if (all[i]!.end <= offset) first = i + 1;
    else {
      last = i;
      break;
    }
  }
  const tokens = all.slice(first, last);

  const refs: SqlTableRef[] = [];
  const outer: boolean[] = [];
  let expecting = false;
  let inList = false;
  let intoTarget = false;
  let expectsTable = false;
  const keyword = (t: Token | undefined): string => (t?.word && !t.quoted ? t.text.toLowerCase() : "");

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    const word = keyword(t);
    if (t.text === "(" && !t.quoted) {
      outer.push(inList);
      inList = expecting = false;
    } else if (t.text === ")" && !t.quoted) {
      inList = outer.pop() ?? false;
      expecting = false;
    } else if (t.text === "," && !t.quoted) {
      expecting = inList;
    } else if (TABLE_KEYWORDS.has(word)) {
      expecting = true;
      intoTarget = word === "into";
      inList = !intoTarget;
    } else if (expecting && TABLE_MODIFIERS.has(word)) {
      // still waiting for the name
    } else if (expecting && t.word && !NOT_AN_ALIAS.has(word)) {
      expecting = false;
      const path = [t];
      while (tokens[i + 1]?.text === "." && tokens[i + 2]?.word) {
        path.push(tokens[i + 2]!);
        i += 2;
      }
      const end = path[path.length - 1]!.end;
      const next = tokens[i + 1];
      // `schema.` is still being typed; `name(` is a function — except for
      // INSERT INTO t (columns).
      if (next?.text !== "." && (next?.text !== "(" || intoTarget)) {
        const aliasAt = keyword(next) === "as" ? i + 2 : i + 1;
        const alias = tokens[aliasAt];
        const hasAlias = !!alias?.word && !NOT_AN_ALIAS.has(keyword(alias));
        refs.push({
          schema: path.length > 1 ? path[path.length - 2]!.text : undefined,
          table: path[path.length - 1]!.text,
          alias: hasAlias ? alias.text : undefined,
          start: t.start,
          end,
        });
        if (hasAlias) i = aliasAt;
      }
    } else {
      expecting = false;
      if (LIST_ENDERS.has(word)) inList = false;
    }
    // The word being typed at the caret does not count as already read.
    const readUpTo = tokens[i]!;
    if (readUpTo.end < offset || (readUpTo.end === offset && !readUpTo.word)) expectsTable = expecting;
  }
  return { refs, expectsTable };
}

/** The reference `name` stands for at `offset`: an alias first, then a table
 *  used under its own name; the closest one wins when a name is reused. */
export function resolveTableName(
  refs: readonly SqlTableRef[],
  name: string,
  offset: number,
): SqlTableRef | undefined {
  const wanted = name.toLowerCase();
  const closest = (matches: SqlTableRef[]): SqlTableRef | undefined =>
    matches.sort((a, b) => Math.abs(a.start - offset) - Math.abs(b.start - offset))[0];
  return (
    closest(refs.filter((r) => r.alias?.toLowerCase() === wanted)) ??
    closest(refs.filter((r) => r.table.toLowerCase() === wanted))
  );
}
