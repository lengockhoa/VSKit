// src/ui/__tests__/consolePanelBundle.test.ts — SQL Console bundle: Run/Save
// payloads, execution keys, the right-click menu, and draft recovery.
//
// IMPORTANT: must run after `npm run compile` so dist/consolePanel.js exists.
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  consoleBundleSrc,
  loadConsoleBundle,
  type ConsoleHarness,
} from "../../../tests/helpers/consoleBundle";

let h: ConsoleHarness;
function loadBundle(): Array<Record<string, unknown>> {
  h = loadConsoleBundle();
  return h.received;
}
function runBtn(): HTMLButtonElement {
  return document.getElementById("consoleRunBtn") as HTMLButtonElement;
}
function saveBtn(): HTMLButtonElement {
  return document.getElementById("consoleSaveBtn") as HTMLButtonElement;
}

describe("webview/consolePanelMain.ts bundle (TASK-002)", () => {
  it("#1 bundle exists after compile", () => {
    expect(consoleBundleSrc).not.toBeNull();
    // Pinned user-facing label from the context menu (acceptance criteria).
    expect(consoleBundleSrc!).toContain("Save as SQL file");
  });

  it("#2 initial render: empty focused SQL editor with line numbers, plus visible Run and Save controls", () => {
    loadBundle();
    expect(h.text()).toBe("");
    expect(h.editor.getModel()!.getLanguageId()).toBe("VSKit-sql");
    expect(h.editor.hasTextFocus()).toBe(true);
    expect(document.querySelector("#consoleSqlEditor .monaco-editor .margin")).toBeTruthy();
    for (const button of [runBtn(), saveBtn()]) {
      expect(button.hidden).toBe(false);
      expect(button.disabled).toBe(false);
    }
    expect((runBtn().textContent ?? "").toLowerCase()).toContain("run");
    expect((saveBtn().textContent ?? "").toLowerCase()).toContain("save");
  });

  it("#3 Run button posts exactly { type:'runConsole', sql:'SELECT 1' }", () => {
    const received = loadBundle();
    h.type("SELECT 1");
    runBtn().click();
    expect(received).toEqual([{ type: "runConsole", sql: "SELECT 1" }]);
  });

  it("#4 Save button posts exactly { type:'saveConsoleAsSql', sql:'SELECT 2' }", () => {
    const received = loadBundle();
    h.type("SELECT 2");
    saveBtn().click();
    expect(received).toEqual([{ type: "saveConsoleAsSql", sql: "SELECT 2" }]);
  });

  it("#5 edge-empty: empty execution is ignored (no run message)", () => {
    const received = loadBundle();
    h.type("");
    runBtn().click();
    const runs = received.filter((m) => m.type === "runConsole");
    expect(runs).toHaveLength(0);
  });

  it("#6 edge-shortcut: Cmd/Ctrl+Enter executes and is swallowed; plain Enter only types a newline", () => {
    const received = loadBundle();
    h.type("SELECT 3");
    h.press("Enter");
    expect(received.filter((m) => m.type === "runConsole")).toHaveLength(0);

    h.type("SELECT 3");
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      received.length = 0;
      expect(h.press("Enter", modifier)).toBe(true);
      expect(received).toEqual([{ type: "runConsole", sql: "SELECT 3" }]);
      expect(h.text()).toBe("SELECT 3");
    }
  });

  it("#7 'Save as SQL file' and Format are editor actions (right-click menu)", async () => {
    const received = loadBundle();
    h.type("SELECT 4");
    const save = h.editor.getAction("VSKit.console.save");
    expect(save?.label).toBe("Save as SQL file");
    await save!.run();
    expect(received).toEqual([{ type: "saveConsoleAsSql", sql: "SELECT 4" }]);
    received.length = 0;
    expect(h.press("F", { shiftKey: true, altKey: true })).toBe(true);
    expect(received.map((m) => m.type)).toEqual(["updateBuffer", "format"]);
  });
});

// ---- ARP-08 TASK-ARP08-003 — webview draft recovery -------------------------

function clearDraftsBtn(): HTMLButtonElement {
  return document.getElementById("consoleClearDraftsBtn") as HTMLButtonElement;
}
/** Pushes a host→webview `state` MessageEvent on window (the render path). */
function postWindowState(msg: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent("message", { data: msg }));
}
function updateBuffersOf(
  received: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  return received.filter((m) => m.type === "updateBuffer");
}

describe("webview/consolePanelMain.ts bundle — ARP-08 draft recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("#1 happy: editor input posts a debounced { updateBuffer, tabId, buffer } on the trailing edge", () => {
    const received = loadBundle();
    h.type("SELECT 1");
    // Trailing edge: nothing posted before the ~500ms window elapses.
    expect(updateBuffersOf(received)).toHaveLength(0);
    vi.advanceTimersByTime(500);
    expect(updateBuffersOf(received)).toEqual([
      { type: "updateBuffer", tabId: "tab-1", buffer: "SELECT 1", revision: 1 },
    ]);
  });

  it("#2 happy: Clear drafts posts { clearDrafts }, empties the editor, and never calls confirm()", () => {
    const received = loadBundle();
    const confirmSpy = vi.spyOn(window, "confirm");
    expect(clearDraftsBtn()).toBeTruthy();
    // The explicit click IS the confirmation — no dialog allowed.
    clearDraftsBtn().click();
    expect(received).toContainEqual({ type: "clearDrafts" });
    expect(h.text()).toBe("");
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("#3 edge restore-pre-input: a host state message with a non-empty buffer renders into the editor", () => {
    loadBundle();
    postWindowState({
      type: "state",
      tabs: [
        { id: "tab-1", name: "Query 1", buffer: "SELECT * FROM t", active: true },
      ],
      activeTabId: "tab-1",
      history: [],
    });
    expect(h.text()).toBe("SELECT * FROM t");
  });

  it("#4 edge latest-wins: three rapid inputs under one window post exactly ONE updateBuffer carrying the final text", () => {
    const received = loadBundle();
    h.type("A");
    h.type("B");
    h.type("C");
    vi.advanceTimersByTime(500);
    expect(updateBuffersOf(received)).toEqual([
      { type: "updateBuffer", tabId: "tab-1", buffer: "C", revision: 1 },
    ]);
  });

  it("#5 edge flush-on-unload: beforeunload flushes the pending buffer immediately, without waiting 500ms", () => {
    const received = loadBundle();
    h.type("SELECT unload");
    expect(updateBuffersOf(received)).toHaveLength(0);
    window.dispatchEvent(new Event("beforeunload"));
    expect(updateBuffersOf(received)).toEqual([
      { type: "updateBuffer", tabId: "tab-1", buffer: "SELECT unload", revision: 1 },
    ]);
    // The debounce stays cancelled after the flush — no double post.
    vi.advanceTimersByTime(500);
    expect(updateBuffersOf(received)).toHaveLength(1);
  });

  it("#6 edge flush-on-hidden: visibilitychange→hidden flushes the pending buffer immediately", () => {
    const received = loadBundle();
    // jsdom's visibilityState is a prototype getter — shadow it on the
    // instance, then drop the own property in `finally` to restore it.
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    try {
      h.type("SELECT hidden");
      expect(updateBuffersOf(received)).toHaveLength(0);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(updateBuffersOf(received)).toEqual([
        { type: "updateBuffer", tabId: "tab-1", buffer: "SELECT hidden", revision: 1 },
      ]);
    } finally {
      delete (document as unknown as { visibilityState?: string })
        .visibilityState;
    }
  });

  it("#7 regression divergence: updateBuffer(A) is posted BEFORE switchTab(B) when switching within the debounce window", () => {
    const received = loadBundle();
    postWindowState({
      type: "state",
      tabs: [
        { id: "tab-1", name: "Query 1", buffer: "", active: true },
        { id: "tab-2", name: "Query 2", buffer: "", active: false },
      ],
      activeTabId: "tab-1",
      history: [],
    });
    h.type("SELECT A");
    // Click tab B within the debounce window — the pending A buffer must
    // reach the host BEFORE the switch, or the host's next `state` push
    // clobbers A's edits (the latent divergence bug this task fixes).
    const tabButtons = document.querySelectorAll<HTMLButtonElement>(
      ".VSKit-console-tab",
    );
    tabButtons[1].click();
    const bufIdx = received.findIndex((m) => m.type === "updateBuffer");
    const switchIdx = received.findIndex((m) => m.type === "switchTab");
    expect(bufIdx).toBeGreaterThanOrEqual(0);
    expect(received[bufIdx]).toEqual({
      type: "updateBuffer",
      tabId: "tab-1",
      buffer: "SELECT A", revision: 1,
    });
    expect(received[switchIdx]).toEqual({ type: "switchTab", tabId: "tab-2" });
    expect(bufIdx).toBeLessThan(switchIdx);
  });

  it("#8 edge clear-cannot-resurrect: pending debounce is cancelled by Clear; the pre-clear text is never posted", () => {
    const received = loadBundle();
    h.type("SELECT 8");
    clearDraftsBtn().click();
    vi.advanceTimersByTime(500);
    expect(updateBuffersOf(received)).toHaveLength(0);
    expect(received).toContainEqual({ type: "clearDrafts" });
    expect(h.text()).toBe("");
  });

  it("#9 edge draftsCleared ack: resets to one fresh empty tab and renders pre-input state", () => {
    loadBundle();
    postWindowState({
      type: "state",
      tabs: [
        { id: "tab-1", name: "Query 1", buffer: "SELECT drafts", active: true },
        { id: "tab-2", name: "Query 2", buffer: "SELECT other", active: false },
      ],
      activeTabId: "tab-1",
      history: ["SELECT drafts"],
    });
    expect(h.text()).toBe("SELECT drafts");
    postWindowState({ type: "draftsCleared" });
    expect(h.text()).toBe("");
    const tabNodes = document.querySelectorAll<HTMLElement>(".VSKit-console-tab");
    expect(tabNodes).toHaveLength(1);
    // The label text node excludes the "×" close span appended after it.
    expect(tabNodes[0].firstChild?.textContent).toBe("Query 1");
  });
});
// End of bundle tests — AIC-004 ghost-text visual verification is done
// via a manual VS Code smoke test (see docs/AI_HANDOFF/tasks/TASK-AIC-004.md).
// The host seam (ConsolePanel.onAutocomplete) is covered by the unit test
// in src/ui/__tests__/consolePanel.test.ts; the wire shapes are covered
