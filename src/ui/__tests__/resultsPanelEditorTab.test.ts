// src/ui/__tests__/resultsPanelEditorTab.test.ts
// Editor-tab shell for ResultsPanel: show() creates one `VSKit.results`
// webview panel in the active editor group, wires html/options/message and
// dispose handlers, and the `ready` handshake delivers the latest state.
// Behaviour cases (state/ready/dispose/epoch) from the former bottom-panel
// view-provider suite are kept and adapted.
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach } from "vitest";

type MessageHandler = (msg: unknown) => void;
type DisposeHandler = () => void;
type ChangeVisibilityHandler = (e: { visible: boolean }) => void;

class FakeWebview {
  html = "";
  cspSource = "vscode-webview://test";
  options: { enableScripts?: boolean; retainContextWhenHidden?: boolean; localResourceRoots?: unknown[] } = {};
  postMessage = vi.fn(async (_msg: unknown) => undefined);
  asWebviewUriCalls: unknown[] = [];
  onDidReceiveMessage = (h: MessageHandler) => {
    this.handler = h;
    return { dispose: () => undefined };
  };
  asWebviewUri = (u: unknown) => {
    this.asWebviewUriCalls.push(u);
    return u;
  };
  /** Test-only: dispatch a message into the host handler. */
  dispatch(msg: unknown) {
    if (this.handler) this.handler(msg);
  }
  private handler: MessageHandler | null = null;
}

class FakeWebviewPanel {
  webview = new FakeWebview();
  title = "";
  viewType = "VSKit.results";
  visible = true;
  reveal = vi.fn();
  private didDisposeHandlers: DisposeHandler[] = [];
  private didChangeVisibilityHandlers: ChangeVisibilityHandler[] = [];
  onDidDispose(h: DisposeHandler) {
    this.didDisposeHandlers.push(h);
    return { dispose: () => undefined };
  }
  onDidChangeViewState(h: ChangeVisibilityHandler) {
    this.didChangeVisibilityHandlers.push(h);
    return { dispose: () => undefined };
  }
  /** Mirrors the real API: disposing the panel fires onDidDispose once. */
  dispose = vi.fn(() => this.fireDidDispose());
  fireDidDispose() {
    const hs = this.didDisposeHandlers;
    this.didDisposeHandlers = [];
    for (const h of hs) h();
  }
}

/** Every panel created through the mocked createWebviewPanel, in order. */
const createdPanels: FakeWebviewPanel[] = [];
const lastPanel = (): FakeWebviewPanel => createdPanels[createdPanels.length - 1]!;

vi.mock("vscode", () => {
  return {
    Uri: {
      file: (p: string) => ({ fsPath: p, path: p, toString: () => p }),
      joinPath: (...parts: unknown[]) => ({
        fsPath: parts
          .map((p: unknown) => {
            if (typeof p === "string") return p;
            if (!p) return "";
            const obj = p as { fsPath?: string; path?: string };
            return obj.fsPath ?? obj.path ?? "";
          })
          .join("/"),
        path: parts
          .map((p: unknown) => {
            if (typeof p === "string") return p;
            if (!p) return "";
            const obj = p as { fsPath?: string; path?: string };
            return obj.fsPath ?? obj.path ?? "";
          })
          .join("/"),
      }),
    },
    ViewColumn: { Beside: 1, Active: 2, One: 3, Two: 4, Three: 5 },
    window: {
      createWebviewPanel: vi.fn((_viewType: string, title: string, _col: unknown, options: Record<string, unknown>) => {
        const p = new FakeWebviewPanel();
        p.title = title;
        p.webview.options = options;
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
      getConfiguration: vi.fn(() => ({
        get: (_key: string, def?: unknown) => def,
      })),
      onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
    },
    env: {
      clipboard: { writeText: vi.fn(async () => undefined) },
    },
    CancellationToken: class {},
    EventEmitter: class {
      event = () => ({ dispose: () => undefined });
    },
  };
});

import * as vscode from "vscode";
import { ResultsPanel, type SaveContext } from "../resultsPanel";
import type { QueryRunner, StatementResult } from "../../core/queryRunner";
import type { DbTransaction } from "../../adapters/types";

function makeRunnerStub(): QueryRunner {
  return {
    loadMore: vi.fn(async () => []),
    cancel: vi.fn(async () => {}),
    isCancelled: vi.fn(() => false),
  } as unknown as QueryRunner;
}

function makeStatementResult(
  index: number,
  rows: unknown[][],
  sql = "SELECT 1",
): StatementResult {
  return {
    index,
    sql,
    status: "done",
    result: {
      columns: rows[0]?.map((_, i) => `c${i}`) ?? [],
      rows,
      rowCount: rows.length,
      durationMs: 0,
    },
    durationMs: 0,
  };
}

beforeEach(() => {
  createdPanels.length = 0;
  vi.clearAllMocks();
});

const EXT = { fsPath: "/ext", path: "/ext" } as unknown as vscode.Uri;

function stateMessages(p: FakeWebviewPanel): Array<Record<string, unknown>> {
  return p.webview.postMessage.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((m) => m.type === "state");
}

describe("ResultsPanel — editor-tab shell", () => {
  // ---- Case 1 — happy ---------------------------------------------------
  it("case 1: first render creates the tab, wires html + options + message handler; ready handshake posts state", () => {
    const panel = new ResultsPanel({ runner: makeRunnerStub() });
    panel.setExtensionUri(EXT);

    panel.render([makeStatementResult(0, [[1]], "q at T")], "q at T");

    expect(createdPanels).toHaveLength(1);
    const view = lastPanel();
    const cwvp = vi.mocked(vscode.window.createWebviewPanel);
    expect(cwvp.mock.calls[0]![0]).toBe("VSKit.results");
    expect(cwvp.mock.calls[0]![2]).toBe(vscode.ViewColumn.Active);

    const opts = view.webview.options as {
      enableScripts?: boolean;
      retainContextWhenHidden?: boolean;
      localResourceRoots?: Array<{ path?: string; fsPath?: string }>;
    };
    expect(opts.enableScripts).toBe(true);
    expect(opts.retainContextWhenHidden).toBe(true);
    expect(Array.isArray(opts.localResourceRoots)).toBe(true);
    expect(
      opts.localResourceRoots!.some((r) =>
        (typeof r.path === "string" && r.path.includes("dist")) ||
        (typeof r.fsPath === "string" && r.fsPath.includes("dist")),
      ),
    ).toBe(true);

    // html contains CSP and the script tag for dist/webview.js. The mock
    // asWebviewUri is identity, so assert via the captured calls.
    expect(view.webview.html).toContain("Content-Security-Policy");
    const joinedUris = view.webview.asWebviewUriCalls.map((u) => {
      const obj = u as { fsPath?: string; path?: string };
      return obj.fsPath ?? obj.path ?? String(u);
    });
    expect(joinedUris.some((s) => s.includes("dist/webview.js"))).toBe(true);

    // ready handshake posts state + transactionStatus.
    view.webview.postMessage.mockClear();
    view.webview.dispatch({ type: "ready" });
    const calls = view.webview.postMessage.mock.calls.map((c) => c[0]) as Array<Record<string, unknown>>;
    const state = calls.find((m) => m.type === "state");
    const tx = calls.find((m) => m.type === "transactionStatus");
    expect(state).toBeDefined();
    expect(state!.header).toBe("q at T");
    expect(state!.busy).toBe(false);
    expect((state!.results as unknown[]).length).toBe(1);
    expect(tx).toBeDefined();
    expect(tx!.open).toBe(false);
  });

  it("addRow posts to the open tab and is a no-op without one; Ctrl/Cmd+N is scoped to the results tab", () => {
    const panel = new ResultsPanel({ runner: makeRunnerStub() });
    panel.setExtensionUri(EXT);
    panel.addRow();
    expect(createdPanels).toHaveLength(0);
    panel.show();
    panel.addRow();
    expect(lastPanel().webview.postMessage).toHaveBeenCalledWith({ type: "addRow" });

    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const binding = pkg.contributes.keybindings.find(
      (k: { command: string }) => k.command === "VSKit.addResultRow",
    );
    expect(binding).toMatchObject({ key: "ctrl+n", mac: "cmd+n" });
    expect(binding.when).toContain(`activeWebviewPanelId == '${ResultsPanel.viewId}'`);
  });

  // ---- Case 2 — edge: ready after render re-delivers state once ---------
  it("case 2: render posts state to the new tab; a later ready re-delivers exactly one state with the same rows", () => {
    const panel = new ResultsPanel({ runner: makeRunnerStub() });
    panel.setExtensionUri(EXT);

    panel.render([makeStatementResult(0, [[1, "a"], [2, "b"]])], "hdr");
    const view = lastPanel();
    expect(stateMessages(view)).toHaveLength(1);

    view.webview.postMessage.mockClear();
    view.webview.dispatch({ type: "ready" });

    const states = stateMessages(view);
    expect(states).toHaveLength(1);
    expect((states[0] as { results: StatementResult[] }).results[0]!.result!.rows).toEqual([
      [1, "a"],
      [2, "b"],
    ]);
  });

  // ---- Case 3 — edge: concurrency (stale continuation across dispose) ----
  it("case 3: closing the tab mid-requery suppresses the stale continuation into a re-created tab", async () => {
    const runner = makeRunnerStub();
    const panel = new ResultsPanel({ runner });
    panel.setExtensionUri(EXT);

    panel.render([makeStatementResult(0, [[1]], "SELECT 1")], "hdr");
    const viewA = lastPanel();
    viewA.webview.dispatch({ type: "ready" });
    viewA.webview.postMessage.mockClear();

    const deferred = Promise.withResolvers<unknown>();
    (runner as unknown as { runSql: (...args: unknown[]) => Promise<unknown> }).runSql =
      vi.fn(() => deferred.promise);

    viewA.webview.dispatch({ type: "requery", index: 0, where: "", orderBy: "" });
    for (let i = 0; i < 10; i++) await Promise.resolve();

    // User closes the tab mid-flight, then a new run re-creates it.
    viewA.fireDidDispose();
    panel.render([makeStatementResult(0, [[7]], "SELECT 7")], "hdr");
    expect(createdPanels).toHaveLength(2);
    const viewB = lastPanel();
    viewB.webview.dispatch({ type: "ready" });
    viewB.webview.postMessage.mockClear();

    const showErr = vi.mocked(vscode.window.showErrorMessage);
    showErr.mockClear();

    deferred.resolve({ results: [{ columns: ["x"], rows: [[42]], rowCount: 1, durationMs: 0 }] });
    for (let i = 0; i < 60; i++) {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 1));
    }

    expect(viewB.webview.postMessage).not.toHaveBeenCalled();
    expect(showErr).not.toHaveBeenCalled();
  });

  // ---- Case 4 — regression: show() reuses the tab ------------------------
  it("case 4: show() twice creates ONE editor-tab panel and reveals it (no focus command)", () => {
    const panel = new ResultsPanel({ runner: makeRunnerStub() });
    const cwvpMock = vi.mocked(vscode.window.createWebviewPanel);
    const execMock = vi.mocked(vscode.commands.executeCommand);

    panel.show();
    expect(cwvpMock).toHaveBeenCalledTimes(1);
    panel.show();

    expect(cwvpMock).toHaveBeenCalledTimes(1);
    expect(lastPanel().reveal).toHaveBeenCalledTimes(1);
    // reveal() without a column keeps the group the user dragged the tab to.
    expect(lastPanel().reveal.mock.calls[0]).toEqual([]);
    expect(execMock.mock.calls.filter((c) => c[0] === "VSKit.results.focus")).toHaveLength(0);
  });

  // ---- Case 5 — unit: dispose teardown ----------------------------------
  it("case 5: dispose() disposes the live tab and rolls back an open transaction", async () => {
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
    panel.setExtensionUri(EXT);
    const sample = (v: string) => ({
      index: 0,
      sql: "SELECT id, name FROM public.t WHERE id = 1",
      status: "done" as const,
      result: { columns: ["id", "name"], rows: [[1, v]], rowCount: 1, durationMs: 0 },
      durationMs: 0,
    });
    panel.render([sample("a")], "hdr");
    const view = lastPanel();
    view.webview.dispatch({ type: "ready" });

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

    panel.dispose();

    expect(view.dispose).toHaveBeenCalledTimes(1);
    expect((panel as unknown as { panel: unknown }).panel).toBeNull();
    expect(rollback).toHaveBeenCalled();
    expect(panel.isVisible()).toBe(false);

    // A later postMessage-producing call never reaches the disposed tab.
    view.webview.postMessage.mockClear();
    panel.setBusy(true);
    expect(view.webview.postMessage).not.toHaveBeenCalled();
  });

  // ---- Case 6 — unit: removed API ----------------------------------------
  it("case 6: constructor ignores legacy resultsPlacement/viewColumn and registers no config listener", () => {
    const onCfgMock = vi.mocked(vscode.workspace.onDidChangeConfiguration);
    const getCfgMock = vi.mocked(vscode.workspace.getConfiguration);
    onCfgMock.mockClear();
    getCfgMock.mockClear();

    const saveContext: SaveContext = {
      getDriver: () => null,
      listPkColumns: vi.fn(async () => []),
    };
    const panel = new ResultsPanel({
      runner: makeRunnerStub(),
      saveContext,
      resultsPlacement: "beside",
      viewColumn: vscode.ViewColumn.Active,
    } as unknown as { runner: QueryRunner; saveContext: SaveContext });

    panel.setExtensionUri(EXT);
    panel.show();
    lastPanel().webview.dispatch({ type: "ready" });
    panel.show();

    expect(onCfgMock).not.toHaveBeenCalled();
    expect(getCfgMock).not.toHaveBeenCalled();
  });

  // ---- Case 7 — unit: visibility mirrors the tab -------------------------
  it("case 7: isVisible() is false before show, mirrors the tab's visible flag after, false after the tab closes", () => {
    const panel = new ResultsPanel({ runner: makeRunnerStub() });
    expect(panel.isVisible()).toBe(false);
    panel.show();
    expect(panel.isVisible()).toBe(true);
    lastPanel().visible = false;
    expect(panel.isVisible()).toBe(false);
    lastPanel().visible = true;
    lastPanel().fireDidDispose();
    expect(panel.isVisible()).toBe(false);
  });
});
