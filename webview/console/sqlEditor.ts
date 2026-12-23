// webview/console/sqlEditor.ts — the Console's Monaco editor.
//
// Owns everything Monaco: feature selection, worker, theme, one text model
// per Console tab (so undo, selection, scroll and folding survive a tab
// switch), completion providers and keybindings. consolePanelMain.ts owns the
// tab registry, drafts, toolbar and the host protocol.
import * as monaco from "monaco-editor/editor/editor.api";
import "monaco-editor/features/bracketMatching/register";
import "monaco-editor/features/caretOperations/register";
import "monaco-editor/features/clipboard/register";
import "monaco-editor/features/codeEditor/register";
import "monaco-editor/features/codicon/register";
import "monaco-editor/features/comment/register";
import "monaco-editor/features/contextmenu/register";
import "monaco-editor/features/cursorUndo/register";
import "monaco-editor/features/dnd/register";
import "monaco-editor/features/find/register";
import "monaco-editor/features/folding/register";
import "monaco-editor/features/fontZoom/register";
import "monaco-editor/features/gotoLine/register";
import "monaco-editor/features/hover/register";
import "monaco-editor/features/indentation/register";
import "monaco-editor/features/inlineCompletions/register";
import "monaco-editor/features/lineSelection/register";
import "monaco-editor/features/linesOperations/register";
import "monaco-editor/features/longLinesHelper/register";
import "monaco-editor/features/middleScroll/register";
import "monaco-editor/features/multicursor/register";
import "monaco-editor/features/placeholderText/register";
import "monaco-editor/features/smartSelect/register";
import "monaco-editor/features/snippet/register";
import "monaco-editor/features/suggest/register";
import "monaco-editor/features/toggleTabFocusMode/register";
import "monaco-editor/features/tokenization/register";
import "monaco-editor/features/unusualLineTerminators/register";
import "monaco-editor/features/wordHighlighter/register";
import "monaco-editor/features/wordOperations/register";
import "monaco-editor/features/wordPartOperations/register";
import type { ConsoleCompletionItem } from "../../src/ui/consolePanelMessages";
import { editorFont, followWorkbenchTheme } from "./editorTheme";
import { registerSqlLanguage, SQL_EDITOR_KEYWORDS, SQL_LANGUAGE_ID } from "./sqlLanguage";

export interface SqlEditorHooks {
  /** A user edit (typing, paste, undo, accepted completion, history recall). */
  onEdit(tabId: string, text: string): void;
  onRun(): void;
  onFormat(): void;
  onSave(): void;
  /** ArrowUp at the start / ArrowDown at the end: step through history. */
  onRecall(direction: "older" | "newer"): void;
  /** AI ghost text for the caret; null when there is nothing to offer. */
  ghostText(tabId: string, text: string, offset: number, signal: AbortSignal): Promise<string | null>;
  /** Schema-aware completion for the caret; [] when there is nothing to offer. */
  completions(text: string, offset: number, signal: AbortSignal): Promise<ConsoleCompletionItem[]>;
}

export interface SqlEditor {
  /** Show `tabId`, creating its model from `text` the first time. */
  openTab(tabId: string, text: string): void;
  /** Replace a tab's text as ONE undoable edit, without reporting a user edit. */
  setText(tabId: string, text: string): void;
  /** Drop models of tabs that no longer exist. */
  retainTabs(tabIds: ReadonlySet<string>): void;
  getText(): string;
  /** Selected SQL, or "" when nothing is selected. */
  getSelectedText(): string;
  /** Replace the active text as an undoable USER edit (history recall). */
  replaceText(text: string, caret: "start" | "end"): void;
  /** Tells the ArrowUp/ArrowDown bindings whether recall is possible. */
  setHistoryState(state: { canRecall: boolean; browsing: boolean }): void;
  focus(): void;
}

const LF = monaco.editor.EndOfLinePreference.LF;

interface TabModel {
  model: monaco.editor.ITextModel;
  viewState: monaco.editor.ICodeEditorViewState | null;
}

function installWorker(workerUrl: string | undefined): void {
  const env = self as unknown as { MonacoEnvironment?: monaco.Environment };
  env.MonacoEnvironment = {
    ...env.MonacoEnvironment,
    // A webview may not start a worker straight from its resource URL (other
    // origin); fetching the script and starting it from a blob is the route
    // VS Code documents for webviews.
    getWorker: async () => {
      if (!workerUrl) throw new Error("VSKit: editor worker URL missing");
      const source = await (await fetch(workerUrl)).blob();
      const url = URL.createObjectURL(source);
      try {
        return new Worker(url, { name: "VSKit-sql-editor" });
      } finally {
        // The worker already holds its own reference to the blob's fetch.
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    },
  };
}

const COMPLETION_KINDS: Record<ConsoleCompletionItem["kind"], monaco.languages.CompletionItemKind> = {
  column: monaco.languages.CompletionItemKind.Field,
  table: monaco.languages.CompletionItemKind.Struct,
  schema: monaco.languages.CompletionItemKind.Module,
  function: monaco.languages.CompletionItemKind.Function,
  constant: monaco.languages.CompletionItemKind.Constant,
  keyword: monaco.languages.CompletionItemKind.Keyword,
};

/** What belongs near the caret first: columns, then tables, … keywords last. */
const COMPLETION_ORDER: Record<ConsoleCompletionItem["kind"], string> = {
  column: "0", table: "1", schema: "2", function: "3", constant: "4", keyword: "5",
};

function abortSignalOf(token: monaco.CancellationToken): AbortSignal {
  const controller = new AbortController();
  if (token.isCancellationRequested) controller.abort();
  else token.onCancellationRequested(() => controller.abort());
  return controller.signal;
}

export function createSqlEditor(
  container: HTMLElement,
  workerUrl: string | undefined,
  hooks: SqlEditorHooks,
): SqlEditor {
  installWorker(workerUrl);
  registerSqlLanguage(monaco);

  const tabs = new Map<string, TabModel>();
  let activeTabId = "";
  /** True while text comes from the host, so it is not echoed as an edit. */
  let applyingHostText = false;

  const editor = monaco.editor.create(container, {
    model: null,
    ...editorFont(),
    // The classic hidden-textarea input path: the experimental EditContext
    // path does not receive the clipboard/IME events VS Code forwards to an
    // embedded webview.
    editContext: false,
    automaticLayout: true,
    fixedOverflowWidgets: true,
    minimap: { enabled: false },
    lineNumbersMinChars: 3,
    padding: { top: 8, bottom: 8 },
    scrollBeyondLastLine: false,
    smoothScrolling: true,
    renderLineHighlight: "all",
    renderLineHighlightOnlyWhenFocus: true,
    tabSize: 2,
    insertSpaces: true,
    detectIndentation: false,
    links: false,
    placeholder: "Type SQL here…",
    ariaLabel: "SQL Console editor",
    wordBasedSuggestions: "currentDocument",
    quickSuggestions: { other: true, strings: false, comments: false },
    suggest: { showStatusBar: false, preview: false },
    inlineSuggest: { enabled: true },
    stickyScroll: { enabled: false },
  });
  followWorkbenchTheme(monaco, () => {
    editor.updateOptions(editorFont());
    monaco.editor.remeasureFonts();
  });

  editor.onDidChangeModelContent(() => {
    if (!applyingHostText) hooks.onEdit(activeTabId, editor.getModel()?.getValue(LF) ?? "");
  });

  // ---- Keybindings + right-click menu ---------------------------------------
  const { KeyMod, KeyCode } = monaco;
  editor.addAction({
    id: "VSKit.console.run",
    label: "Run",
    // CtrlCmd is Cmd on macOS; Ctrl+Enter has always worked there too. The
    // right-click menu shows the last one.
    keybindings: [KeyMod.WinCtrl | KeyCode.Enter, KeyMod.CtrlCmd | KeyCode.Enter],
    contextMenuGroupId: "1_VSKit",
    contextMenuOrder: 1,
    run: () => hooks.onRun(),
  });
  editor.addAction({
    id: "VSKit.console.format",
    label: "Format SQL",
    keybindings: [KeyMod.Shift | KeyMod.Alt | KeyCode.KeyF],
    contextMenuGroupId: "1_VSKit",
    contextMenuOrder: 2,
    run: () => hooks.onFormat(),
  });
  editor.addAction({
    id: "VSKit.console.save",
    label: "Save as SQL file",
    contextMenuGroupId: "1_VSKit",
    contextMenuOrder: 3,
    run: () => hooks.onSave(),
  });

  // Caret position, published as context keys so the arrow keys stay ordinary
  // cursor keys everywhere except the exact spots they mean something else.
  const atStart = editor.createContextKey<boolean>("VSKitCaretAtStart", false);
  const atEnd = editor.createContextKey<boolean>("VSKitCaretAtEnd", false);
  const canRecall = editor.createContextKey<boolean>("VSKitCanRecall", false);
  const browsing = editor.createContextKey<boolean>("VSKitBrowsingHistory", false);
  const updateCaretKeys = (): void => {
    const model = editor.getModel();
    const selections = editor.getSelections();
    const caret = selections?.length === 1 && selections[0]!.isEmpty() ? selections[0]!.getPosition() : null;
    atStart.set(!!caret && caret.lineNumber === 1 && caret.column === 1);
    atEnd.set(!!caret && !!model && caret.equals(model.getFullModelRange().getEndPosition()));
  };
  editor.onDidChangeCursorSelection(updateCaretKeys);
  editor.onDidChangeModelContent(updateCaretKeys);
  editor.onDidChangeModel(updateCaretKeys);

  editor.addCommand(KeyCode.UpArrow, () => hooks.onRecall("older"),
    "editorTextFocus && VSKitCanRecall && VSKitCaretAtStart && !suggestWidgetVisible");
  editor.addCommand(KeyCode.DownArrow, () => hooks.onRecall("newer"),
    "editorTextFocus && VSKitBrowsingHistory && VSKitCaretAtEnd && !suggestWidgetVisible");
  editor.addCommand(KeyCode.RightArrow,
    () => editor.trigger("VSKit", "editor.action.inlineSuggest.commit", {}),
    "editorTextFocus && inlineSuggestionVisible && VSKitCaretAtEnd && !suggestWidgetVisible");

  // ---- Completion providers --------------------------------------------------
  monaco.languages.registerCompletionItemProvider(SQL_LANGUAGE_ID, {
    triggerCharacters: ["."],
    async provideCompletionItems(model, position, _context, token) {
      const word = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      const before = model.getValueInRange(
        new monaco.Range(position.lineNumber, 1, position.lineNumber, word.startColumn),
      );
      const items = await hooks.completions(
        model.getValue(LF), model.getOffsetAt(position), abortSignalOf(token),
      );
      if (token.isCancellationRequested) return { suggestions: [] };
      const all: ConsoleCompletionItem[] = items.filter((item) => item.kind !== "keyword");
      // Keywords are static, so they work without a connection — but never
      // after a dot, where only object names make sense.
      if (!/\.\s*$/.test(before)) {
        for (const label of SQL_EDITOR_KEYWORDS) all.push({ label, kind: "keyword" });
      }
      return {
        suggestions: all.map((item) => ({
          label: item.detail ? { label: item.label, description: item.detail } : item.label,
          kind: COMPLETION_KINDS[item.kind],
          insertText: item.insertText ?? item.label,
          sortText: COMPLETION_ORDER[item.kind] + item.label.toLowerCase(),
          range,
        })),
      };
    },
  });
  monaco.languages.registerInlineCompletionsProvider(SQL_LANGUAGE_ID, {
    async provideInlineCompletions(model, position, context, token) {
      const tabId = activeTabId;
      // With the suggest list open, ghost text would have to extend the
      // selected entry — the AI service completes the document instead.
      if (context.selectedSuggestionInfo || tabs.get(tabId)?.model !== model) return { items: [] };
      const suffix = await hooks.ghostText(
        tabId, model.getValue(LF), model.getOffsetAt(position), abortSignalOf(token),
      );
      if (!suffix || token.isCancellationRequested) return { items: [] };
      return {
        items: [{ insertText: suffix, range: monaco.Range.fromPositions(position) }],
      };
    },
    disposeInlineCompletions() {},
  });

  /** One undoable full-document replacement. */
  const replaceModelText = (model: monaco.editor.ITextModel, text: string): void => {
    model.pushStackElement();
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    model.pushStackElement();
  };
  const normalize = (text: string): string => text.replace(/\r\n?/g, "\n");

  return {
    openTab(tabId, text) {
      let tab = tabs.get(tabId);
      if (!tab) {
        const model = monaco.editor.createModel(normalize(text), SQL_LANGUAGE_ID);
        model.setEOL(monaco.editor.EndOfLineSequence.LF);
        tab = { model, viewState: null };
        tabs.set(tabId, tab);
      }
      if (tabId === activeTabId && editor.getModel() === tab.model) return;
      const previous = tabs.get(activeTabId);
      if (previous && editor.getModel() === previous.model) previous.viewState = editor.saveViewState();
      activeTabId = tabId;
      editor.setModel(tab.model);
      if (tab.viewState) editor.restoreViewState(tab.viewState);
    },
    setText(tabId, text) {
      const tab = tabs.get(tabId);
      const next = normalize(text);
      if (!tab || tab.model.getValue(LF) === next) return;
      applyingHostText = true;
      try {
        replaceModelText(tab.model, next);
      } finally {
        applyingHostText = false;
      }
    },
    retainTabs(tabIds) {
      for (const [id, tab] of tabs) {
        if (tabIds.has(id)) continue;
        tabs.delete(id);
        tab.model.dispose();
      }
    },
    getText: () => editor.getModel()?.getValue(LF) ?? "",
    getSelectedText() {
      // Every cursor counts, not only the primary one: "nothing selected" makes
      // Run execute the whole buffer. Joined by newlines, like a copy.
      const model = editor.getModel();
      const selections = (editor.getSelections() ?? []).filter((s) => !s.isEmpty());
      if (!model || selections.length === 0) return "";
      return selections
        .sort(monaco.Range.compareRangesUsingStarts)
        .map((s) => model.getValueInRange(s, LF))
        .join("\n");
    },
    replaceText(text, caret) {
      const model = editor.getModel();
      if (!model) return;
      replaceModelText(model, normalize(text));
      const position = caret === "start" ? new monaco.Position(1, 1) : model.getFullModelRange().getEndPosition();
      editor.setPosition(position);
      editor.revealPosition(position);
    },
    setHistoryState(state) {
      canRecall.set(state.canRecall);
      browsing.set(state.browsing);
    },
    focus: () => editor.focus(),
  };
}
