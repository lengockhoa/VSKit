// src/ui/__tests__/resultsPanelViewManifest.test.ts
// Manifest guards for the Results editor-tab home.
//
// Asserts that `package.json`:
//   - declares NO `VSKit-results` panel container / view (results are an
//     editor tab created by createWebviewPanel, not a bottom-panel view)
//   - has no `onView:VSKit.results` activation event
//   - no longer has `contributes.configuration.properties["VSKit.resultsPlacement"]`
//   - keeps `contributes.views.VSKit` (schemaTree, adminTree) intact
//   - keeps the help-grid menu key `webview/VSKit.results/context`, which is
//     keyed by the panel's webview viewType (`ResultsPanel.viewId`).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Minimal vscode mock — only the surface that `resultsPanel.ts` touches at
// module-load time (constructor + class shape). The ResultsPanel itself is
// not constructed in these tests (only `ResultsPanel.viewId` is read), so we
// can keep the mock minimal. We still register `Uri`, `window`, `commands`,
// `workspace`, `env`, `CancellationToken`, and `EventEmitter` defensively in
// case the module reads anything at import time.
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
      createWebviewPanel: vi.fn(),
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

import { ResultsPanel } from "../resultsPanel";

type Manifest = {
  contributes: {
    views?: Record<string, Array<Record<string, unknown>>>;
    viewsContainers?: Record<string, Array<Record<string, unknown>>>;
    configuration?: {
      properties?: Record<string, unknown>;
    };
    menus?: Record<string, unknown>;
    commands?: unknown[];
    keybindings?: unknown[];
    grammars?: unknown[];
  };
  activationEvents?: string[];
};

function loadManifest(): { raw: string; json: Manifest } {
  const pkgPath = resolve(process.cwd(), "package.json");
  const raw = readFileSync(pkgPath, "utf8");
  // JSON.parse must not throw — that's also asserted in case 3.
  const json = JSON.parse(raw) as Manifest;
  return { raw, json };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("package.json manifest guards for Results editor-tab home", () => {
  // ---- Case 1 - bottom-panel contribution is gone ------------------------
  it("case 1: no VSKit-results panel container or view; VSKit activity bar views intact", () => {
    const { json } = loadManifest();
    const containers = json.contributes.viewsContainers ?? {};
    const views = json.contributes.views ?? {};

    const panelContainers = (containers.panel ?? []) as Array<Record<string, unknown>>;
    expect(panelContainers.find((c) => c.id === "VSKit-results")).toBeUndefined();
    expect(views["VSKit-results"]).toBeUndefined();
    const allViewIds = Object.values(views).flat().map((v) => v.id);
    expect(allViewIds).not.toContain("VSKit.results");

    // Existing VSKit activitybar container + views are untouched.
    const activityBar = containers.activitybar;
    expect(Array.isArray(activityBar)).toBe(true);
    expect((activityBar as Array<Record<string, unknown>>).some((c) => c.id === "VSKit")).toBe(true);
    const ids = (views.VSKit as Array<Record<string, unknown>>).map((v) => v.id);
    expect(ids).toContain("VSKit.schemaTree");
    expect(ids).toContain("VSKit.adminTree");
  });

  // ---- Case 2 - edge (negative) ------------------------------------------
  it("case 2: resultsPlacement configuration property is gone", () => {
    const { json, raw } = loadManifest();
    const props = json.contributes.configuration?.properties ?? {};
    expect("VSKit.resultsPlacement" in props).toBe(false);
    // Catches leftovers in descriptions / titles / anywhere in the file.
    expect(raw.includes("resultsPlacement")).toBe(false);
  });

  // ---- Case 3 - edge (consistency / malformed guard) ---------------------
  it("case 3: no onView:VSKit.results activation, intact config keys, results context menu preserved", () => {
    const { json } = loadManifest();
    expect(Array.isArray(json.activationEvents)).toBe(true);
    expect(json.activationEvents).not.toContain("onView:VSKit.results");

    const props = json.contributes.configuration?.properties ?? {};
    expect("VSKit.batchSize" in props).toBe(true);
    expect("VSKit.showRunLens" in props).toBe(true);

    // Help-Grid menu for the results webview is preserved (keyed by viewType).
    const menus = json.contributes.menus ?? {};
    expect("webview/VSKit.results/context" in menus).toBe(true);
  });

  // ---- Case 4 - unit (cross-check with code) -----------------------------
  it("case 4: the context-menu key's viewType matches ResultsPanel.viewId", () => {
    const { json } = loadManifest();
    expect(ResultsPanel.viewId).toBe("VSKit.results");
    expect(`webview/${ResultsPanel.viewId}/context` in (json.contributes.menus ?? {})).toBe(true);
  });
});
