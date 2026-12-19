// src/ui/__tests__/resultsPanelEditorTabIntegration.test.ts
// Regression net for the SQL Results placement: results open as an EDITOR
// TAB (one `VSKit.results` webview panel in the active editor group), never
// the bottom panel, and the `VSKit.resultsPlacement` setting stays gone.
//
//   * case 1 - source scan: resultsPanel.ts (comments stripped) creates the
//     panel via createWebviewPanel and carries no bottom-panel / legacy
//     placement machinery.
//   * case 2 - manifest scan: no `VSKit-results` container/view, no
//     `onView:VSKit.results`, no resultsPlacement; context menu intact.
//   * case 3 - show() creates exactly ONE createWebviewPanel (viewType
//     VSKit.results, ViewColumn.Active); ready handshake delivers state.
//   * case 4 - reuse = reveal, no second create.
//   * case 5 - close (onDidDispose) then render recreates the tab.
//   * case 6 - two renders then ready still deliver the LATEST state once.
//   * case 7 - tab title = browsed table name, else "VSKit Results".
//   * case 8 - active-schema seed is posted on ready (not at creation), again per new tab.
//   * case 9 - hiding the tab keeps the manual transaction and the panel.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type MessageHandler = (msg: unknown) => void;
type DisposeHandler = () => void;

class FakeWebview {
  html = "";
  cspSource = "vscode-webview://test";
  postMessage = vi.fn(async (_msg: unknown) => undefined);
  onDidReceiveMessage = (h: MessageHandler) => {
    this.handler = h;
    return { dispose: () => undefined };
  };
  asWebviewUri = (u: unknown) => u;
  /** Test-only: dispatch a message into the host handler. */
  dispatch(msg: unknown) {
    if (this.handler) this.handler(msg);
  }
  private handler: MessageHandler | null = null;
}

class FakeWebviewPanel {
  webview = new FakeWebview();
  title: string;
  viewType: string;
  visible = true;
  reveal = vi.fn();
  private didDisposeHandlers: DisposeHandler[] = [];
  constructor(viewType: string, title: string) {
    this.viewType = viewType;
    this.title = title;
  }
  onDidDispose(h: DisposeHandler) {
    this.didDisposeHandlers.push(h);
    return { dispose: () => undefined };
  }
  /** The user closing the tab (or panel.dispose()) fires onDidDispose. */
  dispose = vi.fn(() => this.close());
  close() {
    const hs = this.didDisposeHandlers;
    this.didDisposeHandlers = [];
    for (const h of hs) h();
  }
}

const createdPanels: FakeWebviewPanel[] = [];

vi.mock("vscode", () => {
  return {
    Uri: {
      file: (p: string) => ({ fsPath: p, path: p, toString: () => p }),
      joinPath: (...parts: unknown[]) => {
        const joined = parts
          .map((p: unknown) => {
            if (typeof p === "string") return p;
            if (!p) return "";
            const obj = p as { fsPath?: string; path?: string };
            return obj.fsPath ?? obj.path ?? "";
          })
          .join("/");
        return { fsPath: joined, path: joined };
      },
    },
    ViewColumn: { Beside: 1, Active: 2, One: 3, Two: 4, Three: 5 },
    window: {
      createWebviewPanel: vi.fn((viewType: string, title: string) => {
        const p = new FakeWebviewPanel(viewType, title);
        createdPanels.push(p);
        return p;
      }),
      showErrorMessage: vi.fn(async () => undefined),
      showInformationMessage: vi.fn(async () => undefined),
    },
    commands: {
      executeCommand: vi.fn(async (_cmd: string, ..._rest: unknown[]) => undefined),
    },
    workspace: {
      getConfiguration: vi.fn(() => ({ get: (_key: string, def?: unknown) => def })),
      onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
    },
    env: { clipboard: { writeText: vi.fn(async () => undefined) } },
    CancellationToken: class {},
    EventEmitter: class {
      event = () => ({ dispose: () => undefined });
    },
  };
});

import * as vscode from "vscode";
import { ResultsPanel, type SaveContext } from "../resultsPanel";
import type { DbTransaction } from "../../adapters/types";
import type { QueryRunner, StatementResult } from "../../core/queryRunner";

function makeRunnerStub(): QueryRunner {
  return {
    loadMore: vi.fn(async () => []),
    cancel: vi.fn(async () => {}),
    isCancelled: vi.fn(() => false),
  } as unknown as QueryRunner;
}

function makePanel(): ResultsPanel {
  const panel = new ResultsPanel({ runner: makeRunnerStub() });
  panel.setExtensionUri({ fsPath: "/ext", path: "/ext" } as unknown as vscode.Uri);
  return panel;
}

function sampleResult(sql: string, rows: unknown[][], columns: string[]): StatementResult {
  return {
    index: 0,
    sql,
    status: "done",
    result: { columns, rows, rowCount: rows.length, durationMs: 0 },
    durationMs: 0,
  };
}

function statesOf(p: FakeWebviewPanel): Array<Record<string, unknown>> {
  return p.webview.postMessage.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((m) => m.type === "state");
}

type Manifest = {
  contributes: {
    views?: Record<string, Array<Record<string, unknown>>>;
    viewsContainers?: Record<string, Array<Record<string, unknown>>>;
    configuration?: { properties?: Record<string, unknown> };
    menus?: Record<string, unknown>;
    commands?: unknown[];
    keybindings?: unknown[];
    grammars?: unknown[];
  };
  activationEvents?: string[];
};

function loadResultsPanelSource(): string {
  return readFileSync(
    resolve(process.cwd(), "src/ui/resultsPanel.ts"),
    "utf8",
  );
}

function loadManifest(): { raw: string; json: Manifest } {
  const pkgPath = resolve(process.cwd(), "package.json");
  const raw = readFileSync(pkgPath, "utf8");
  const json = JSON.parse(raw) as Manifest;
  return { raw, json };
}

/**
 * Strip JSDoc/block comments and line comments so a positive token scan
 * doesn't trip over a `// removed in TASK-RP-001` reference in the
 * surviving doc block. Replaces comment bodies with spaces (preserving
 * line/column offsets for clearer error messages if a check fails).
 */
function stripComments(src: string): string {
  // Block comments (/* ... */ and JSDoc /** ... */). Non-greedy, multiline.
  // Using a single replacement that preserves newlines so error messages
  // still report the original line number.
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
  // Line comments (// ...). Stop at newline.
  const noLine = noBlock.replace(/(^|[^:])\/\/[^\n]*/g, (m, prefix: string) =>
    (prefix ?? "") + " ".repeat(Math.max(0, m.length - (prefix?.length ?? 0))),
  );
  return noLine;
}

beforeEach(() => {
  createdPanels.length = 0;
  vi.clearAllMocks();
});

describe("Results editor-tab regression net", () => {
  // ---- Case 1 - regression (source scan) --------------------------------
  it("case 1: resultsPanel.ts (post-strip-comments) opens an editor tab and has no bottom-panel machinery", () => {
    const code = stripComments(loadResultsPanelSource());

    expect(code).toContain("createWebviewPanel");
    expect(code).toContain("vscode.ViewColumn.Active");

    const forbidden = [
      "registerWebviewViewProvider",
      "resolveWebviewView",
      "WebviewViewProvider",
      "VSKit.results.focus",
      "moveEditorToBelowGroup",
      "moveEditorToAboveGroup",
      "resultsPlacement",
      "readPlacementSetting",
    ];
    const hits = forbidden.filter((tok) => code.includes(tok));
    expect(hits, `resultsPanel.ts still references: ${hits.join(", ")}`).toEqual([]);
  });

  // ---- Case 2 - regression (manifest scan) ------------------------------
  it("case 2: package.json has no VSKit-results container/view and no onView:VSKit.results; context menu stays", () => {
    const { raw, json } = loadManifest();

    const panelContainers = json.contributes.viewsContainers?.panel ?? [];
    expect(panelContainers.find((c) => c.id === "VSKit-results")).toBeUndefined();
    expect(json.contributes.views?.["VSKit-results"]).toBeUndefined();
    const allViewIds = Object.values(json.contributes.views ?? {}).flat().map((v) => v.id);
    expect(allViewIds).not.toContain("VSKit.results");

    expect(Array.isArray(json.activationEvents)).toBe(true);
    expect(json.activationEvents).not.toContain("onView:VSKit.results");

    expect(raw.includes("resultsPlacement")).toBe(false);
    const props = json.contributes.configuration?.properties ?? {};
    expect("VSKit.resultsPlacement" in props).toBe(false);

    // The Help-Grid menu is keyed by the panel's webview viewType.
    expect("webview/VSKit.results/context" in (json.contributes.menus ?? {})).toBe(true);
    expect(ResultsPanel.viewId).toBe("VSKit.results");
  });

  // ---- Case 3 - happy: single create + ready handshake -------------------
  it("case 3: show() creates exactly one VSKit.results panel in the active column; ready delivers rows", () => {
    const panel = makePanel();
    const cwvp = vi.mocked(vscode.window.createWebviewPanel);

    panel.render([sampleResult("SELECT id, name FROM t", [[1, "a"], [2, "b"]], ["id", "name"])], "q at T");

    expect(cwvp).toHaveBeenCalledTimes(1);
    const [viewType, , column, options] = cwvp.mock.calls[0]!;
    expect(viewType).toBe("VSKit.results");
    expect(column).toBe(vscode.ViewColumn.Active);
    expect(options).toMatchObject({ enableScripts: true, retainContextWhenHidden: true });
    expect(
      vi.mocked(vscode.commands.executeCommand).mock.calls.filter((c) => c[0] === "VSKit.results.focus"),
    ).toHaveLength(0);

    const tab = createdPanels[0]!;
    tab.webview.postMessage.mockClear();
    tab.webview.dispatch({ type: "ready" });
    const state = statesOf(tab)[0] as {
      header: string;
      busy: boolean;
      results: StatementResult[];
    };
    expect(state).toBeDefined();
    expect(state.header).toBe("q at T");
    expect(state.busy).toBe(false);
    expect(state.results).toHaveLength(1);
    expect(state.results[0]!.result!.rows).toEqual([[1, "a"], [2, "b"]]);
  });

  // ---- Case 4 - edge: reuse = reveal -------------------------------------
  it("case 4: a second show()/render() reveals the live tab and never creates a second panel", () => {
    const panel = makePanel();
    const cwvp = vi.mocked(vscode.window.createWebviewPanel);

    panel.show();
    panel.show();
    panel.render([sampleResult("SELECT 1", [[1]], ["c"])], "h");

    expect(cwvp).toHaveBeenCalledTimes(1);
    expect(createdPanels[0]!.reveal).toHaveBeenCalledTimes(2);
    for (const call of createdPanels[0]!.reveal.mock.calls) expect(call).toEqual([]);
  });

  // ---- Case 5 - edge: close then render recreates -------------------------
  it("case 5: after the tab is closed (onDidDispose) the next render creates a fresh tab with the new state", () => {
    const panel = makePanel();
    const cwvp = vi.mocked(vscode.window.createWebviewPanel);

    panel.render([sampleResult("SELECT 1", [[1]], ["c"])], "first");
    const first = createdPanels[0]!;
    first.close();
    expect(panel.isVisible()).toBe(false);

    panel.render([sampleResult("SELECT 2", [[2]], ["c"])], "second");

    expect(cwvp).toHaveBeenCalledTimes(2);
    expect(first.reveal).not.toHaveBeenCalled();
    const second = createdPanels[1]!;
    expect(second).not.toBe(first);
    const posted = statesOf(second);
    expect(posted).toHaveLength(1);
    expect((posted[0] as { header: string }).header).toBe("second");
    expect(panel.isVisible()).toBe(true);
  });

  // ---- Case 6 - regression: latest state wins on ready --------------------
  it("case 6: two renders then the ready handshake deliver the LATEST state exactly once", () => {
    const panel = makePanel();

    panel.render([sampleResult("SELECT 1 AS one", [[1]], ["one"])], "hdr v1");
    panel.render([sampleResult("SELECT 2 AS two", [[2]], ["two"])], "hdr v2");

    const tab = createdPanels[0]!;
    tab.webview.postMessage.mockClear();
    tab.webview.dispatch({ type: "ready" });

    const states = statesOf(tab);
    expect(states).toHaveLength(1);
    const posted = states[0] as { header: string; results: StatementResult[] };
    expect(posted.header).toBe("hdr v2");
    expect(posted.results).toHaveLength(1);
    expect(posted.results[0]!.sql).toBe("SELECT 2 AS two");
    expect(posted.results[0]!.result!.rows).toEqual([[2]]);
  });

  // ---- Case 7 - tab title -------------------------------------------------
  it("case 7: tab title is the browsed table name, falling back to 'VSKit Results'", () => {
    const panel = makePanel();

    panel.render([sampleResult("SELECT * FROM public.users", [[1]], ["id"])], "Browse public.users at 2026-01-01T00:00:00Z");
    const tab = createdPanels[0]!;
    expect(tab.title).toBe("public.users");

    panel.render([sampleResult("SELECT 1", [[1]], ["c"])], "plain run");
    expect(createdPanels).toHaveLength(1);
    expect(tab.title).toBe("VSKit Results");
  });

  // ---- Case 8 - active-schema seed rides the ready handshake --------------
  it("case 8: initialActiveSchema is posted on ready (after state), not at creation, and again for a re-created tab", () => {
    const seed = vi.fn(() => ({ schema: "analytics", connectionId: "conn-1" }));
    const panel = new ResultsPanel({ runner: makeRunnerStub(), initialActiveSchema: seed });
    panel.setExtensionUri({ fsPath: "/ext", path: "/ext" } as unknown as vscode.Uri);
    const types = (p: FakeWebviewPanel) =>
      p.webview.postMessage.mock.calls.map((c) => (c[0] as { type: string }).type);

    panel.render([sampleResult("SELECT 1", [[1]], ["c"])], "h");
    const first = createdPanels[0]!;
    // Creation + render post state only; no schemaChanged yet.
    expect(types(first)).not.toContain("schemaChanged");

    first.webview.postMessage.mockClear();
    first.webview.dispatch({ type: "ready" });
    const order = types(first);
    expect(order.indexOf("state")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("schemaChanged")).toBeGreaterThan(order.indexOf("state"));
    const msg = first.webview.postMessage.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find((m) => m.type === "schemaChanged");
    expect(msg).toEqual({ type: "schemaChanged", schema: "analytics", connectionId: "conn-1" });

    // Close, re-render: the NEW tab gets no seed until its own ready.
    first.close();
    panel.render([sampleResult("SELECT 2", [[2]], ["c"])], "h2");
    const second = createdPanels[1]!;
    expect(types(second)).not.toContain("schemaChanged");
    second.webview.postMessage.mockClear();
    second.webview.dispatch({ type: "ready" });
    const seeded = second.webview.postMessage.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .filter((m) => m.type === "schemaChanged");
    expect(seeded).toEqual([{ type: "schemaChanged", schema: "analytics", connectionId: "conn-1" }]);
  });

  // ---- Case 9 - hiding the tab is not closing it ---------------------------
  it("case 9: hiding the tab (visible=false, no dispose) keeps the open transaction; render() reveals the same panel", async () => {
    const rollback = vi.fn(async () => undefined);
    const transaction: DbTransaction = {
      commit: vi.fn(async () => undefined),
      rollback,
      runQuery: vi.fn(async () => ({ results: [] })),
    };
    const runner = makeRunnerStub();
    (runner as unknown as { beginTransaction: () => Promise<DbTransaction> }).beginTransaction =
      vi.fn(async () => transaction);
    const saveContext: SaveContext = {
      getDriver: () => "postgres",
      getManualCommit: () => true,
      listPkColumns: vi.fn(async () => ["id"]),
    };
    const panel = new ResultsPanel({ runner, saveContext });
    panel.setExtensionUri({ fsPath: "/ext", path: "/ext" } as unknown as vscode.Uri);
    const sql = "SELECT id, name FROM public.t WHERE id = 1";
    panel.render([sampleResult(sql, [[1, "a"]], ["id", "name"])], "hdr");
    const tab = createdPanels[0]!;
    tab.webview.dispatch({ type: "ready" });

    const saveP = (panel as unknown as { handleMessage: (m: unknown) => Promise<void> }).handleMessage({
      type: "saveEdits",
      index: 0,
      tableName: "t",
      pkColumns: ["id"],
      edits: [{ rowId: 0, colIndex: 1, value: "b" }],
      serverIndexByRowId: { "0": 0 },
    });
    for (let i = 0; i < 30; i++) await Promise.resolve();
    await saveP;
    expect(
      (runner as unknown as { beginTransaction: ReturnType<typeof vi.fn> }).beginTransaction,
    ).toHaveBeenCalled();

    // Hide the tab (another tab takes focus): not a dispose.
    tab.visible = false;
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(rollback).not.toHaveBeenCalled();
    expect(panel.isVisible()).toBe(false);

    panel.render([sampleResult(sql, [[1, "b"]], ["id", "name"])], "hdr");
    expect(vi.mocked(vscode.window.createWebviewPanel)).toHaveBeenCalledTimes(1);
    expect(tab.reveal).toHaveBeenCalledTimes(1);
    expect(rollback).not.toHaveBeenCalled();
  });
});
