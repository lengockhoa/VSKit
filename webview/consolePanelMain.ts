import type { ConsoleCompletionItem } from "../src/ui/consolePanelMessages";
import { createSqlEditor } from "./console/sqlEditor";

// SQL Console webview — tabs, toolbar, drafts, history and plan panes around
// a Monaco editor (webview/console/sqlEditor.ts).
//
// The shell is built ONCE. Every host `state` push only patches the tab strip
// and the text of tabs that really changed: rebuilding would throw away undo
// history, selection, scroll position and focus.
declare const acquireVsCodeApi: undefined | (() => { postMessage: (msg: unknown) => void });
const vscodeApi = typeof acquireVsCodeApi === "function" ? acquireVsCodeApi() : null;

type Msg = Record<string, unknown>;
interface Tab { id: string; name: string; buffer: string; active?: boolean; revision?: number }
const root = document.getElementById("VSKit-root") as HTMLDivElement;
let tabs: Tab[] = [{ id: "tab-1", name: "Query 1", buffer: "", active: true }];
let activeTabId = "tab-1";
let history: string[] = [];

function post(msg: Msg): void { vscodeApi?.postMessage(msg); }
function activeTab(): Tab { return tabs.find((t) => t.id === activeTabId) ?? tabs[0]!; }
function byId<T extends HTMLElement>(id: string): T { return document.getElementById(id) as T; }

// ---- Draft recovery ---------------------------------------------------------
// One trailing-edge debounce timer (latest wins) plus the set of tabs whose
// local text the host has not seen. `flushPending()` is the ONE flush: the
// debounce, page hide/unload, and every message that makes the host answer
// with a `state` (switch/close/create tab, format) go through it first, so a
// pending edit always reaches the host before the host's text comes back.
const FLUSH_DEBOUNCE_MS = 500;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const dirtyTabs = new Set<string>();
/** Revision of the last text posted per tab. The host echoes the revision it
 *  holds, so a `state` that left the host before our latest text arrived is
 *  recognised as stale instead of overwriting newer typing. */
let revision = 0;
const sentRevision = new Map<string, number>();
/** Clear drafts was clicked and the host's fresh tab is not here yet. */
let clearing = false;
/** The user typed after the last host `state`. */
let editedSinceState = false;

function cancelPendingFlush(): void {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
}

function flushPending(): void {
  cancelPendingFlush();
  for (const tabId of dirtyTabs) {
    const tab = tabs.find((t) => t.id === tabId);
    if (!tab) continue;
    revision += 1;
    sentRevision.set(tabId, revision);
    post({ type: "updateBuffer", tabId, buffer: tab.buffer, revision });
  }
  dirtyTabs.clear();
}

function onEdit(tabId: string, text: string): void {
  const tab = tabs.find((t) => t.id === tabId);
  if (!tab) return;
  tab.buffer = text;
  editedSinceState = true;
  if (!recalling) resetHistoryWalk();
  dirtyTabs.add(tabId);
  cancelPendingFlush();
  flushTimer = setTimeout(flushPending, FLUSH_DEBOUNCE_MS);
}

// ---- History recall ---------------------------------------------------------
/** -1 = not walking the history; otherwise the index currently shown. */
let historyIndex = -1;
/** What the user had typed before recalling; ArrowDown walks back to it. */
let textBeforeRecall = "";
let recalling = false;

function resetHistoryWalk(): void {
  historyIndex = -1;
  syncHistoryState();
}
function syncHistoryState(): void {
  editor.setHistoryState({ canRecall: history.length > 0, browsing: historyIndex >= 0 });
}
function onRecall(direction: "older" | "newer"): void {
  if (history.length === 0) return;
  if (historyIndex < 0) {
    if (direction === "newer") return;
    textBeforeRecall = editor.getText();
  }
  historyIndex = direction === "older" ? (historyIndex + 1) % history.length : historyIndex - 1;
  syncHistoryState();
  recall(
    historyIndex < 0 ? textBeforeRecall : history[historyIndex]!,
    direction === "older" ? "start" : "end",
  );
}

// ---- Requests answered by the host ------------------------------------------
let requestSeq = 0;
let ghostTurn = 0;
/** requestId → resolver. A cancelled or superseded request settles locally:
 *  the host intentionally never answers those. */
const pending = new Map<string, (result: unknown) => void>();

function request<T>(
  message: Msg,
  signal: AbortSignal,
  fallback: T,
  timeoutMs?: number,
): Promise<T> {
  if (signal.aborted) return Promise.resolve(fallback);
  requestSeq += 1;
  const requestId = `r${requestSeq}`;
  return new Promise<T>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (result: unknown): void => {
      if (timer !== undefined) clearTimeout(timer);
      if (pending.delete(requestId)) resolve(result as T);
    };
    pending.set(requestId, settle);
    signal.addEventListener("abort", () => settle(fallback), { once: true });
    if (timeoutMs !== undefined) timer = setTimeout(() => settle(fallback), timeoutMs);
    post({ ...message, requestId });
  });
}

/** Keywords are local, so a slow or dead database may not hold up the list. */
const COMPLETION_TIMEOUT_MS = 2000;

// ---- Shell --------------------------------------------------------------------
root.innerHTML = `<div class="VSKit-console">
    <div class="VSKit-console-tabs" role="tablist"></div>
    <div class="VSKit-console-toolbar">
      <button id="consoleRunBtn" class="VSKit-console-primary" title="Run (Cmd/Ctrl+Enter)">Run</button>
      <button id="consoleRunSelectionBtn" class="VSKit-console-secondary">Run Selection</button>
      <button id="consoleExplainBtn" class="VSKit-console-secondary">Explain</button>
      <button id="consoleExplainAnalyzeBtn" class="VSKit-console-secondary">Explain Analyze</button>
      <button id="consoleFormatBtn" class="VSKit-console-secondary" title="Format SQL (Shift+Alt+F)">Format</button>
      <button id="consoleSaveBtn" class="VSKit-console-secondary">Save</button>
      <button id="consoleNewTabBtn" class="VSKit-console-secondary">+ Tab</button>
      <button id="consoleHistoryBtn" class="VSKit-console-secondary">History</button>
      <button id="consoleClearDraftsBtn" class="VSKit-console-secondary" title="Clear all saved console drafts">Clear drafts</button>
      <button id="consoleSchemaBtn" class="VSKit-console-schema-chip" title="Active schema — click to change" aria-label="Active schema"></button>
    </div>
    <div id="consoleSqlEditor" class="VSKit-console-editor-wrap"></div>
    <pre id="consolePlanPane" class="VSKit-console-plan" hidden></pre>
    <div id="consoleHistoryPane" class="VSKit-console-history" hidden></div>
  </div>`;

const editor = createSqlEditor(byId("consoleSqlEditor"), root.dataset.editorWorker, {
  onEdit,
  onRun: runCurrent,
  onFormat: format,
  onSave: save,
  onRecall,
  async ghostText(tabId, documentText, cursorOffset, signal) {
    const turn = ++ghostTurn;
    const suffix = await request<string | null>(
      { type: "requestAutocomplete", tabId, cursorOffset, documentText }, signal, null,
    );
    // Stop the AI call nobody waits for — unless a newer request replaced it,
    // which the host already cancels by itself.
    if (signal.aborted && turn === ghostTurn) post({ type: "clearAutocomplete", tabId });
    return suffix;
  },
  completions(documentText, cursorOffset, signal) {
    return request<ConsoleCompletionItem[]>(
      { type: "requestCompletions", cursorOffset, documentText },
      signal, [], COMPLETION_TIMEOUT_MS,
    );
  },
});

/** Put a history entry in the editor: an undoable edit that keeps the walk. */
function recall(text: string, caret: "start" | "end"): void {
  recalling = true;
  try {
    editor.replaceText(text, caret);
  } finally {
    recalling = false;
  }
}

// ---- Actions ------------------------------------------------------------------
function runSelection(): boolean {
  const text = editor.getSelectedText();
  if (!text) return false;
  post({ type: "runSelection", tabId: activeTabId, text });
  return true;
}
function runCurrent(): void {
  const sql = editor.getText();
  if (!sql.trim() || runSelection()) return;
  post({ type: "runConsole", sql });
}
function explain(analyze: boolean): void {
  const sql = editor.getText();
  if (sql.trim()) post({ type: "explain", tabId: activeTabId, sql, analyze });
}
function format(): void {
  if (!editor.getText().trim()) return;
  // The host formats ITS copy of the buffer, so it needs the latest text.
  flushPending();
  post({ type: "format", tabId: activeTabId });
  editor.focus();
}
function save(): void {
  const sql = editor.getText();
  if (sql.trim()) post({ type: "saveConsoleAsSql", sql });
}
/** Post a tab operation after the pending edit it would otherwise overtake. */
function postTabOperation(msg: Msg): void {
  flushPending();
  post(msg);
}

function onClick(id: string, handler: () => void): void {
  byId(id).addEventListener("click", handler);
}
onClick("consoleRunBtn", runCurrent);
onClick("consoleRunSelectionBtn", () => { runSelection(); });
onClick("consoleExplainBtn", () => explain(false));
onClick("consoleExplainAnalyzeBtn", () => explain(true));
onClick("consoleFormatBtn", format);
onClick("consoleSaveBtn", save);
onClick("consoleNewTabBtn", () => postTabOperation({ type: "createTab" }));
onClick("consoleHistoryBtn", () => {
  post({ type: "historyList" });
  const pane = byId("consoleHistoryPane");
  pane.hidden = !pane.hidden;
  renderHistory();
});
onClick("consoleClearDraftsBtn", () => {
  // The explicit click IS the confirmation — no dialog.
  resetDrafts();
  activeTab().buffer = "";
  editor.setText(activeTabId, "");
  clearing = true;
  post({ type: "clearDrafts" });
});
onClick("consoleSchemaBtn", () => {
  if (schemaConnectionId !== undefined) post({ type: "pickActiveSchema" });
});

function resetDrafts(): void {
  cancelPendingFlush();
  dirtyTabs.clear();
  resetHistoryWalk();
}

// ---- Rendering ------------------------------------------------------------------
function renderTabs(): void {
  const bar = root.querySelector(".VSKit-console-tabs") as HTMLElement;
  bar.replaceChildren(...tabs.map((tab) => {
    const active = tab.id === activeTabId;
    const node = document.createElement("button");
    node.type = "button";
    node.className = `VSKit-console-tab${active ? " VSKit-console-tab-active" : ""}`;
    node.setAttribute("role", "tab");
    node.setAttribute("aria-selected", String(active));
    node.textContent = tab.name;
    node.addEventListener("click", () => postTabOperation({ type: "switchTab", tabId: tab.id }));
    const close = document.createElement("span");
    close.className = "VSKit-console-tab-close";
    close.textContent = "×";
    close.addEventListener("click", (ev) => {
      ev.stopPropagation();
      postTabOperation({ type: "closeTab", tabId: tab.id });
    });
    node.appendChild(close);
    return node;
  }));
}

function renderHistory(): void {
  byId("consoleHistoryPane").replaceChildren(...history.map((sql, i) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "VSKit-console-history-item";
    item.textContent = sql;
    item.addEventListener("click", () => {
      if (historyIndex < 0) textBeforeRecall = editor.getText();
      historyIndex = i;
      syncHistoryState();
      recall(sql, "end");
      editor.focus();
    });
    return item;
  }));
}

// Mirrors the host's `schemaChanged` posts. No connection id = no connection.
let schema: string | undefined;
let schemaConnectionId: string | undefined;
function renderSchemaChip(): void {
  const btn = byId<HTMLButtonElement>("consoleSchemaBtn");
  const connected = schemaConnectionId !== undefined;
  btn.disabled = !connected;
  btn.textContent = connected ? `Schema: ${schema ?? "default"}` : "No connection";
  btn.title = connected
    ? schema
      ? `Active namespace: ${schema}. New queries execute in this schema.`
      : "No namespace pinned — queries execute with the server default search_path. Click to choose one."
    : "No active connection. Open a connection to choose a namespace.";
}

/** Show `activeTabId` and drop the models of tabs that are gone. */
function showActiveTab(): void {
  editor.openTab(activeTabId, activeTab().buffer);
  editor.retainTabs(new Set(tabs.map((t) => t.id)));
  renderTabs();
}

function applyState(nextTabs: Tab[], nextActive: string | undefined): void {
  const previous = new Map(tabs.map((t) => [t.id, t]));
  // Sent before the host handled Clear drafts (a Format reply, say): it still
  // holds the cleared text. The fresh tab follows.
  if (clearing && (nextTabs.length !== 1 || previous.has(nextTabs[0]!.id))) return;
  // A reloaded webview starts counting again; stay ahead of the host's copy.
  for (const tab of nextTabs) revision = Math.max(revision, tab.revision ?? 0);
  const switched = nextActive !== undefined && nextActive !== activeTabId;
  editedSinceState = false;
  if (clearing) {
    // The fresh tab after Clear drafts. The old text is already gone, so
    // anything in the editor was typed since: move it to the new tab.
    clearing = false;
    const typed = activeTab().buffer;
    if (typed) {
      nextTabs = [{ ...nextTabs[0]!, buffer: typed }];
      dirtyTabs.add(nextTabs[0]!.id);
      cancelPendingFlush();
      flushTimer = setTimeout(flushPending, FLUSH_DEBOUNCE_MS);
    }
  }
  tabs = nextTabs.map((tab) => {
    const local = previous.get(tab.id);
    const newerLocally =
      dirtyTabs.has(tab.id) || (tab.revision ?? 0) < (sentRevision.get(tab.id) ?? 0);
    if (local && newerLocally) return { ...tab, buffer: local.buffer };
    editor.setText(tab.id, tab.buffer);
    return tab;
  });
  const ids = new Set(tabs.map((t) => t.id));
  for (const id of previous.keys()) {
    if (ids.has(id)) continue;
    dirtyTabs.delete(id);
    sentRevision.delete(id);
  }
  activeTabId = nextActive ?? tabs.find((t) => t.active)?.id ?? tabs[0]?.id ?? activeTabId;
  if (switched) resetHistoryWalk();
  showActiveTab();
  if (switched && document.hasFocus()) editor.focus();
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((x): x is string => typeof x === "string") : null;
}

window.addEventListener("message", (ev: MessageEvent<Msg>) => {
  const msg = ev.data;
  if (!msg || typeof msg !== "object") return;
  switch (msg.type) {
    case "state":
      if (!Array.isArray(msg.tabs) || msg.tabs.length === 0) return;
      history = strings(msg.history) ?? history;
      applyState(msg.tabs as Tab[], typeof msg.activeTabId === "string" ? msg.activeTabId : undefined);
      renderHistory();
      syncHistoryState();
      return;
    case "historyList":
      history = strings(msg.items) ?? history;
      resetHistoryWalk();
      renderHistory();
      return;
    case "explainResult": {
      const pane = byId("consolePlanPane");
      pane.hidden = false;
      pane.textContent = typeof msg.error === "string" ? msg.error : String(msg.plan ?? "");
      return;
    }
    case "autocompleteResult":
      if (typeof msg.requestId === "string") {
        pending.get(msg.requestId)?.(typeof msg.suffix === "string" ? msg.suffix : null);
      }
      return;
    case "completionsResult":
      if (typeof msg.requestId === "string") {
        pending.get(msg.requestId)?.(Array.isArray(msg.items) ? msg.items : []);
      }
      return;
    case "draftsCleared":
      // The host wiped the drafts. Its `state` (one fresh tab) normally got
      // here first — keep that tab: inventing an id the host does not know
      // would make it silently ignore everything typed from now on. Text typed
      // into it since is new, not a draft to clear.
      if (editedSinceState || dirtyTabs.size > 0) return;
      resetDrafts();
      tabs = [{ id: tabs.length === 1 ? tabs[0]!.id : "tab-1", name: "Query 1", buffer: "", active: true }];
      activeTabId = tabs[0]!.id;
      editor.setText(activeTabId, "");
      showActiveTab();
      return;
    case "schemaChanged":
      schema = typeof msg.schema === "string" && msg.schema ? msg.schema : undefined;
      schemaConnectionId = typeof msg.connectionId === "string" ? msg.connectionId : undefined;
      renderSchemaChip();
      return;
  }
});

// Belt for abrupt webview death: hand over the pending edit when the page
// hides (user switched away / closed the editor) or unloads.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushPending();
});
window.addEventListener("beforeunload", flushPending);
// Clicking the panel's title focuses the page, not an element: send the caret
// to the editor so the user can type straight away.
window.addEventListener("focus", () => {
  if (document.activeElement === document.body) editor.focus();
});

renderSchemaChip();
showActiveTab();
editor.focus();
