// src/ui/sqlCompletionProvider.ts
// TASK-008 — CompletionItemProvider cho SQL, fed bởi SchemaCache.
//
// `completeAt(text, offset)` is the one source of suggestions; VS Code's SQL
// files get it through provideCompletionItems, the SQL Console through the
// panel's `requestCompletions` message.
//   - `<name>.` / `<name>.par` → the alias or table of the current statement
//     (then any known table) → its columns + FK-target tables (gated by
//     Postgres + catalog capability); otherwise <name> is a schema → tables.
//     `<schema>.<table>.` → columns of exactly that table.
//   - `<prefix>` → columns of the statement's tables (not where a table name
//     belongs) + schemas + tables + SQL keywords + catalog rows (views,
//     routines, sequences), filtered by prefix.
//   - No active connection, or the adapter fails → [] (never-crash).
import * as vscode from "vscode";
import type { TableInfo } from "../adapters/types";
import { resolveTableName, tableContextAt, type SqlTableRef } from "../core/sqlTableRefs";
import type { ConsoleCompletionItem } from "./consolePanelMessages";
import type { SchemaCache } from "./schemaCache";
import type {
  CatalogForeignKeyRow,
  CatalogResolver,
  CatalogRootRow,
} from "./sqlCatalog";

/** SQL keywords offering ở root context (filtered by prefix). */
export const SQL_KEYWORDS: readonly string[] = [
  "SELECT", "FROM", "WHERE", "AND", "OR", "NOT", "NULL", "IS", "IN", "AS",
  "ON", "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS",
  "GROUP", "BY", "ORDER", "HAVING", "LIMIT", "OFFSET", "INSERT", "INTO",
  "VALUES", "UPDATE", "SET", "DELETE", "TRUNCATE", "CREATE", "TABLE",
  "VIEW", "INDEX", "ALTER", "DROP", "ADD", "COLUMN", "PRIMARY", "KEY",
  "FOREIGN", "REFERENCES", "DEFAULT", "DISTINCT", "UNION", "ALL",
  "EXISTS", "BETWEEN", "LIKE", "ILIKE", "ASC", "DESC", "COUNT", "SUM",
  "AVG", "MIN", "MAX", "CASE", "WHEN", "THEN", "ELSE", "END", "BEGIN",
  "COMMIT", "ROLLBACK", "WITH", "RETURNING", "CAST", "COALESCE",
  "EXPLAIN", "ANALYZE", "VACUUM", "GRANT", "REVOKE",
];

export interface SqlCompletionProviderDeps {
  /** Cache (TTL) wrapping adapter introspection. */
  cache: SchemaCache;
  /** Catalog resolver — views/routines/sequences + table-scoped FKs. */
  catalog: CatalogResolver;
  /** True iff the active driver is Postgres; defaults to true. */
  isPostgres?: () => boolean;
  /** False khi không có active connection → provider im lặng ([]). */
  hasConnection?: () => boolean;
  /** Schema pinned for the active connection — where unqualified names run. */
  activeSchema?: () => string | undefined;
}

/** Schema treated as "default" — single source of truth for unqualified inserts. */
const DEFAULT_SCHEMA = "public";

/** Characters before the caret that can hold `schema.table.partial`. Bounded:
 *  the regexes below are quadratic on a long literal and block the host. */
const MAX_NAME_PATH = 512;

/** Tables whose columns are offered without a qualifier — bounds the number
 *  of introspection queries one keystroke can cause. */
const MAX_COLUMN_TABLES = 8;

const NAME = "(?:\"[^\"]+\"|`[^`]+`|\\[[^\\]]+\\]|[\\p{L}_][\\p{L}\\p{N}_$]*)";
/** `[schema.]name.partial` right before the caret. */
const AFTER_DOT_RE = new RegExp(
  `(?:(${NAME})\\s*\\.\\s*)?(${NAME})\\s*\\.\\s*[\\p{L}\\p{N}_$]*$`, "u",
);
const PREFIX_RE = /([\p{L}_][\p{L}\p{N}_$]*)$/u;

function unquote(name: string): string {
  return /^["`[]/.test(name) ? name.slice(1, -1) : name;
}

function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * `insertText` for a catalog item: schema-qualified when the schema differs
 * from the active default; bare name otherwise.
 */
function catalogInsertText(name: string, schema: string): string {
  return schema === DEFAULT_SCHEMA ? name : `${schema}.${name}`;
}

const VSCODE_KIND: Record<ConsoleCompletionItem["kind"], keyof typeof vscode.CompletionItemKind> = {
  column: "Property",
  table: "Class",
  schema: "Module",
  function: "Function",
  constant: "Constant",
  keyword: "Keyword",
};

export class SqlCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly deps: SqlCompletionProviderDeps) {}

  /**
   * (document, position) là 2 tham số thực sự dùng — token/context không
   * cần cho completion tĩnh từ cache (VS Code truyền thêm cũng bỏ qua).
   */
  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<vscode.CompletionItem[]> {
    const items = await this.completeAt(document.getText(), document.offsetAt(position));
    return items.map((entry) => {
      const item = new vscode.CompletionItem(
        entry.label,
        vscode.CompletionItemKind[VSCODE_KIND[entry.kind]],
      );
      if (entry.detail !== undefined) item.detail = entry.detail;
      if (entry.insertText !== undefined) item.insertText = entry.insertText;
      return item;
    });
  }

  /** Suggestions for the caret at `offset` in `text`; [] on any failure. */
  async completeAt(text: string, offset: number): Promise<ConsoleCompletionItem[]> {
    try {
      if (this.deps.hasConnection && !this.deps.hasConnection()) return [];
      const start = Math.max(0, offset - MAX_NAME_PATH);
      const nearby = text.slice(start, offset);
      const lineBefore = nearby.slice(nearby.lastIndexOf("\n") + 1);
      const dot = AFTER_DOT_RE.exec(lineBefore);
      if (dot) {
        return await this.completionsAfterDot(
          dot[1] === undefined ? undefined : unquote(dot[1]),
          unquote(dot[2]!),
          text,
          offset,
        );
      }
      return await this.rootCompletions(PREFIX_RE.exec(lineBefore)?.[1] ?? "", text, offset);
    } catch {
      // Completion phải never-crash — mọi lỗi → im lặng.
      return [];
    }
  }

  // ---- Private ---------------------------------------------------------------

  /**
   * True iff catalog rows should be surfaced. Gated by the active driver
   * (Postgres only) and the resolver's own capability check — the resolver
   * silently returns `[]` on non-catalog adapters, but the gate here also
   * avoids paying the resolver's `await` round-trip on every keystroke.
   */
  private get catalogEnabled(): boolean {
    return this.deps.isPostgres?.() ?? true;
  }

  private async completionsAfterDot(
    schema: string | undefined,
    word: string,
    text: string,
    offset: number,
  ): Promise<ConsoleCompletionItem[]> {
    const tables = await this.deps.cache.getTables();
    const target: SqlTableRef | { schema?: string; table: string } = schema !== undefined
      ? { schema, table: word }
      : resolveTableName(tableContextAt(text, offset).refs, word, offset) ?? { table: word };
    const hit = this.findTable(tables, target);
    if (hit) {
      const [columns, fkRows] = await Promise.all([
        this.columnItems(hit.name, hit.schema),
        this.catalogEnabled
          ? this.deps.catalog.listForeignKeys(hit.schema, hit.name)
          : Promise.resolve<readonly CatalogForeignKeyRow[]>([]),
      ]);
      return [...columns, ...fkRows.map(fkTargetItem)];
    }
    // Named in the statement but not a table: a view has columns too.
    if ("start" in target || schema !== undefined) {
      const columns = await this.columnItems(target.table, target.schema).catch(() => []);
      if (columns.length > 0 || schema !== undefined) return columns;
    }
    return (await this.deps.cache.getTables(word)).map((t) => ({
      label: t.name, kind: "table" as const, detail: t.schema,
    }));
  }

  private async columnItems(table: string, schema?: string): Promise<ConsoleCompletionItem[]> {
    const columns = await this.deps.cache.getColumns(table, schema);
    return columns.map((c) => ({ label: c.name, kind: "column" as const, detail: c.dataType }));
  }

  /** Root context — columns + schemas + tables + keywords + catalog rows. */
  private async rootCompletions(
    prefix: string,
    text: string,
    offset: number,
  ): Promise<ConsoleCompletionItem[]> {
    const [schemas, tables, rootRows] = await Promise.all([
      this.deps.cache.getSchemas(),
      this.deps.cache.getTables(),
      this.catalogEnabled
        ? this.deps.catalog.listRootRows()
        : Promise.resolve<readonly CatalogRootRow[]>([]),
    ]);
    const items = [
      ...(await this.statementColumns(tables, rootRows, text, offset)),
      ...schemas.map((s) => ({ label: s.name, kind: "schema" as const })),
      ...tables.map((t) => ({ label: t.name, kind: "table" as const, detail: t.schema })),
      ...SQL_KEYWORDS.map((label) => ({ label, kind: "keyword" as const })),
      ...rootRows.flatMap(catalogRootItem),
    ];
    const lowerPrefix = prefix.toLowerCase();
    return items.filter((item) => item.label.toLowerCase().startsWith(lowerPrefix));
  }

  /** Columns of every table the current statement uses, each name once. */
  private async statementColumns(
    tables: readonly TableInfo[],
    rootRows: readonly CatalogRootRow[],
    text: string,
    offset: number,
  ): Promise<ConsoleCompletionItem[]> {
    const { refs, expectsTable } = tableContextAt(text, offset);
    if (expectsTable) return [];
    const views = rootRows.filter((row) => row.kind === "view");
    const used = new Map<string, TableInfo>();
    for (const ref of refs) {
      const hit = this.findTable(tables, ref) ?? this.findTable(views, ref);
      if (hit && used.size < MAX_COLUMN_TABLES) used.set(`${hit.schema}.${hit.name}`, hit);
    }
    const lists = await Promise.all(
      // One unreadable table must not empty the whole list.
      [...used.values()].map((t) => this.columnItems(t.name, t.schema).catch(() => [])),
    );
    return [...new Map(lists.flat().map((item) => [item.label, item])).values()];
  }

  /** The table a name stands for. Without a schema, the one the query would
   *  read: the pinned schema first, then the default one, then any. */
  private findTable<T extends { name: string; schema: string }>(
    tables: readonly T[],
    target: { schema?: string; table: string },
  ): T | undefined {
    const matches = tables.filter((t) => sameName(t.name, target.table));
    const inSchema = (schema: string | undefined): T | undefined =>
      schema === undefined ? undefined : matches.find((t) => sameName(t.schema, schema));
    if (target.schema !== undefined) return inSchema(target.schema);
    return inSchema(this.deps.activeSchema?.()) ?? inSchema(DEFAULT_SCHEMA) ?? matches[0];
  }
}

/** FK target-table item: schema-qualified insert when needed. */
function fkTargetItem(fk: CatalogForeignKeyRow): ConsoleCompletionItem {
  const schema = fk.target.schema ?? DEFAULT_SCHEMA;
  return {
    label: fk.target.table,
    kind: "table",
    detail: schema,
    insertText: catalogInsertText(fk.target.table, schema),
  };
}

/** Catalog root-row item — kind-aware; unknown kinds are skipped. */
function catalogRootItem(row: CatalogRootRow): ConsoleCompletionItem[] {
  const base = { label: row.name, insertText: catalogInsertText(row.name, row.schema) };
  switch (row.kind) {
    case "view":
      return [{ ...base, kind: "table", detail: `view · ${row.schema}` }];
    case "routine":
      return [{ ...base, kind: "function", detail: `${row.routineKind} · ${row.schema}` }];
    case "sequence":
      return [{ ...base, kind: "constant", detail: `${row.dataType} · ${row.schema}` }];
    default:
      return [];
  }
}
