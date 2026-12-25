// SQL copy/export written by the host, and the guard that keeps work on a
// result with the connection it came from.
import { beforeEach, describe, expect, it, vi } from "vitest";

interface FakePanel {
  handler?: (msg: unknown) => void;
  posted: Array<Record<string, unknown>>;
}
const state = vi.hoisted(() => ({ panel: undefined as FakePanel | undefined }));

vi.mock("vscode", () => ({
  Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({ fsPath: "" }) },
  ViewColumn: { Beside: 1, Active: 2 },
  window: {
    createWebviewPanel: () => {
      const panel: FakePanel = { posted: [] };
      state.panel = panel;
      return {
        visible: true,
        reveal: () => undefined,
        onDidDispose: () => ({ dispose: () => undefined }),
        onDidChangeViewState: () => ({ dispose: () => undefined }),
        dispose: () => undefined,
        webview: {
          html: "", options: {}, cspSource: "", asWebviewUri: (u: unknown) => u,
          postMessage: async (m: Record<string, unknown>) => { panel.posted.push(m); return true; },
          onDidReceiveMessage: (h: (m: unknown) => void) => { panel.handler = h; return { dispose: () => undefined }; },
        },
      };
    },
    showErrorMessage: vi.fn(async () => undefined),
  },
  commands: { executeCommand: vi.fn(async () => undefined) },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    onDidChangeConfiguration: () => ({ dispose: () => undefined }),
  },
  env: { clipboard: { writeText: vi.fn(async () => undefined) } },
}));
import * as vscode from "vscode";
import type { ColumnInfo } from "../../adapters/types";
import type { QueryRunner, ResultOrigin } from "../../core/queryRunner";
import { ResultsPanel, type SaveContext } from "../resultsPanel";

type Driver = "postgres" | "mysql" | "mssql";
const col = (name: string, dataType: string, extra: Partial<ColumnInfo> = {}): ColumnInfo =>
  ({ name, dataType, nullable: true, isPrimaryKey: false, ...extra }) as ColumnInfo;
const pk = (name: string, dataType = "integer", extra: Partial<ColumnInfo> = {}) =>
  col(name, dataType, { isPrimaryKey: true, ...extra });

const runSql = vi.fn(async () => ({ columns: [], rows: [], rowCount: 0, durationMs: 0 }));
beforeEach(() => vi.clearAllMocks());

function open(opts: {
  sql: string;
  columns: string[];
  rows?: unknown[][];
  driver?: Driver | null;
  table?: ColumnInfo[];
  schema?: string;
  /** Connection (and pinned schema) the result came from, and the one now. */
  from?: Partial<ResultOrigin>;
  now?: Partial<ResultOrigin>;
  describe?: SaveContext["describeTable"];
}) {
  const driver = opts.driver === undefined ? "postgres" : opts.driver;
  const describeTable = vi.fn(opts.describe ?? (async () => opts.table ?? []));
  const origin = (o: Partial<ResultOrigin> = {}): ResultOrigin | undefined =>
    driver ? { connectionId: "A", driver, ...(opts.schema ? { schema: opts.schema } : {}), ...o } : undefined;
  const panel = new ResultsPanel({
    runner: { runSql, cancel: async () => undefined } as unknown as QueryRunner,
    saveContext: {
      getDriver: () => driver,
      listPkColumns: async () => ["id"],
      getOrigin: () => origin(opts.now),
      describeTable,
    } as SaveContext,
  });
  panel.render(
    [{
      index: 0, sql: opts.sql, status: "done", durationMs: 0,
      ...(opts.from ? { origin: origin(opts.from) } : {}),
      result: { columns: opts.columns, rows: opts.rows ?? [], rowCount: 0, durationMs: 0 },
    }],
    "hdr",
  );
  const send = async (msg: Record<string, unknown>) => {
    state.panel!.handler!(msg);
    await new Promise((r) => setTimeout(r, 0));
  };
  const copied = () => vi.mocked(vscode.env.clipboard.writeText).mock.calls.map((c) => c[0]);
  const copy = async (rows: unknown[][], extra: Record<string, unknown> = {}) => {
    await send({
      type: "exportRows", to: "clipboard", index: 0, format: "sql-updates",
      columns: opts.columns, rows, hiddenIndices: [], ...extra,
    });
    return copied().at(-1);
  };
  return { panel, send, copy, copied, describeTable };
}

describe("exportRows — real UPDATE and INSERT statements", () => {
  it("names the table, uses its key for WHERE and skips generated columns", async () => {
    const { copy, describeTable } = open({
      sql: 'SELECT * FROM "Sales"."Order"',
      columns: ["id", "name", "total"],
      table: [pk("id"), col("name", "text"), col("total", "numeric", { generated: "computed" })],
    });
    const rows = [[1, "it's", "9"], [2, null, "8"]];
    expect(await copy(rows)).toBe(
      "-- not updated: total (filled in by the database)\n" +
      `UPDATE "Sales"."Order" SET name='it''s' WHERE id=1;\n` +
      `UPDATE "Sales"."Order" SET name=NULL WHERE id=2;`,
    );
    expect(describeTable).toHaveBeenCalledWith("Order", "Sales", "A");
    expect(await copy(rows.slice(0, 1), { format: "sql-inserts" })).toBe(
      `INSERT INTO "Sales"."Order" (id, name) VALUES (1, 'it''s');`,
    );
  });

  it("copied cells: SET holds only them, WHERE holds the key as it is in the database", async () => {
    const { copy } = open({
      sql: "SELECT id, name, note FROM t",
      columns: ["id", "name", "note"],
      schema: "app",
      table: [pk("id"), col("name", "text"), col("note", "text")],
    });
    expect(await copy([[99, "new", "n"], [3, "x", "y"]], {
      hiddenIndices: [0, 2],
      originalRows: [[1, "old", "n"], null],
    })).toBe("UPDATE app.t SET name='new' WHERE id=1;\n-- row 2 skipped: new row, not saved yet");
  });

  it("MySQL: escapes backslashes, writes bytes as bytes, matches names in any case", async () => {
    const { copy } = open({
      driver: "mysql",
      sql: "SELECT ID, NAME, bin FROM t",
      columns: ["ID", "NAME", "bin"],
      table: [pk("id"), col("name", "varchar(9)"), col("bin", "varbinary(9)")],
    });
    expect(await copy([[1, "\\' OR 1=1 -- ", "0x00ff"]])).toBe(
      "UPDATE t SET NAME='\\\\'' OR 1=1 -- ', bin=0x00ff WHERE ID=1;",
    );
  });

  it.each([
    ["SELECT id, name FROM a JOIN b USING (id)", undefined, "not a plain SELECT"],
    ["SELECT id, name FROM t", [col("id", "int"), col("name", "text")], "no primary key"],
    ["SELECT id, name FROM t", [], "was not found"],
    ["SELECT name, id FROM t", [pk("code"), col("id", "int")], "primary key column code is not in the result"],
  ])("says why instead of guessing: %s", async (sql, table, reason) => {
    const { copy, describeTable } = open({ sql, columns: ["id", "name"], table });
    const text = await copy([[1, "a"]]);
    expect(text).toMatch(/^-- no UPDATE statements: /);
    expect(text).toContain(reason);
    if (!table) expect(describeTable).not.toHaveBeenCalled();
  });

  it("without a connection INSERT still works on a placeholder name", async () => {
    const { copy } = open({ driver: null, sql: "SELECT id FROM t", columns: ["id"] });
    expect(await copy([[1]], { format: "sql-inserts" })).toBe("INSERT INTO results (id) VALUES (1);");
    expect(await copy([[1]])).toContain("no UPDATE statements");
  });

  it("a table that cannot be read is a reason in the text, a clipboard failure an error", async () => {
    const { copy } = open({
      sql: "SELECT id FROM t", columns: ["id"],
      describe: async () => { throw new Error("permission denied"); },
    });
    expect(await copy([[1]])).toContain("permission denied");
    vi.mocked(vscode.env.clipboard.writeText).mockRejectedValueOnce(new Error("no clipboard"));
    await copy([[1]]);
    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0]![0]).toContain("no clipboard");
  });

  it("asks the connection and schema the result came from, and speaks its dialect", async () => {
    const { copy, describeTable } = open({
      driver: "postgres",
      from: { connectionId: "M", driver: "mysql", schema: "shop" },
      now: { connectionId: "P", schema: "public" },
      sql: "SELECT id, v FROM `Order`", columns: ["id", "v"],
      table: [pk("id"), col("v", "text")],
    });
    expect(await copy([[1, "a\\b"]])).toBe("UPDATE shop.`Order` SET v='a\\\\b' WHERE id=1;");
    expect(describeTable).toHaveBeenCalledWith("Order", "shop", "M");
  });

  it("drops an export for a result that was replaced meanwhile", async () => {
    const { send, copied } = open({ sql: "SELECT id FROM t", columns: ["id"], table: [pk("id")] });
    await send({ type: "exportRows", to: "clipboard", index: 0, format: "sql-updates", columns: ["other"], rows: [[1]], hiddenIndices: [] });
    expect(copied()).toEqual([]);
  });

  it("sql-where describes the copied cells", async () => {
    const { copy } = open({
      driver: "mysql", sql: "SELECT * FROM t", columns: ["id", "order"],
      table: [pk("id"), col("order", "text")],
    });
    expect(await copy([[1, "x"]], { format: "sql-where" })).toBe("WHERE (id=1 AND `order`='x')");
    expect(await copy([[1, null]], { format: "sql-where", hiddenIndices: [0] })).toBe("WHERE (`order` IS NULL)");
  });
});

describe("a result stays with its connection", () => {
  const base = { sql: "SELECT id, name FROM t", columns: ["id", "name"], rows: [[1, "a"]], table: [pk("id"), col("name", "text")] };
  const edits = { type: "saveEdits", index: 0, dirtyCells: [{ rowId: 0, field: "name", oldValue: "a", newValue: "b" }], deletedRowIds: [], newRows: [], commit: true };

  it.each([
    ["connection", { connectionId: "A" }, { connectionId: "B" }],
    ["schema", { schema: "one" }, { schema: "two" }],
  ])("Save, filter and distinct values refuse in another %s and run no SQL", async (_what, from, now) => {
    const { send } = open({ ...base, from, now });
    await send(edits);
    await send({ type: "requery", index: 0, where: "id=1", orderBy: "" });
    await send({ type: "requestDistinctValues", index: 0, column: "name", requestId: 1 });
    expect(runSql).not.toHaveBeenCalled();
    const posted = state.panel!.posted;
    expect(posted.find((m) => m.type === "saveResult")).toMatchObject({ ok: false });
    expect(posted.filter((m) => JSON.stringify(m).includes("came from another connection"))).toHaveLength(2);
    expect(vi.mocked(vscode.window.showErrorMessage).mock.calls[0]![0]).toContain("another connection");
  });

  it.each([
    ["the same place", base.sql, {}, {}],
    ["another pinned schema when the table names its own", "SELECT id, name FROM app.t", { schema: "one" }, { schema: "two" }],
  ])("works in %s, and the refreshed result keeps its origin", async (_what, sql, from, now) => {
    const { send, panel } = open({ ...base, sql, from, now });
    await send({ type: "requery", index: 0, where: "id=1", orderBy: "" });
    expect(runSql).toHaveBeenCalled();
    const kept = (panel as unknown as { lastResults: Array<{ origin?: ResultOrigin }> }).lastResults[0]!;
    expect(kept.origin?.connectionId).toBe("A");
  });
});
