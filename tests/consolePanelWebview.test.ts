// tests/consolePanelWebview.test.ts — SQL Console webview: tabs, toolbar and
// the Monaco editor's own behaviour (keys, history, completion, ghost text,
// text synchronisation with the host).
//
// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConsoleBundle, type ConsoleHarness, type Posted } from "./helpers/consoleBundle";

// Real Monaco in jsdom: the whole suite running beside it makes it slow.
vi.setConfig({ testTimeout: 30_000 });

let h: ConsoleHarness;
beforeEach(() => {
  h = loadConsoleBundle();
});

const click = (id: string): void => document.getElementById(id)!.click();
const tabNodes = (): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(".VSKit-console-tab"));

function state(
  tabs: Array<{ id: string; buffer: string; name?: string; revision?: number }>,
  activeTabId: string,
  history: string[] = [],
): Posted {
  return {
    type: "state",
    tabs: tabs.map((t) => ({ name: t.id, ...t, active: t.id === activeTabId })),
    activeTabId,
    history,
  };
}
const twoTabs = (active = "tab-A"): Posted =>
  state([{ id: "tab-A", buffer: "SELECT 1;" }, { id: "tab-B", buffer: "SELECT 2;" }], active);

describe("SQL Console webview — toolbar and tabs", () => {
  it("runSelection posts the selected text verbatim, from the shortcut and the button", () => {
    h.host(twoTabs());
    h.type("SELECT alpha FROM t WHERE id = 1;");
    h.editor.setSelection({ startLineNumber: 1, startColumn: 8, endLineNumber: 1, endColumn: 26 });
    expect(h.press("Enter", { ctrlKey: true })).toBe(true);
    click("consoleRunSelectionBtn");
    const expected = { type: "runSelection", tabId: "tab-A", text: "alpha FROM t WHERE" };
    expect(h.posted("runSelection")).toEqual([expected, expected]);
    expect(h.posted("runConsole")).toEqual([]);
  });

  it("Run with several cursors runs every selection, never the whole buffer", () => {
    h.host(twoTabs());
    h.type("SELECT 1;\nDELETE FROM t;\nSELECT 2;");
    const line = (n: number, end: number) =>
      ({ selectionStartLineNumber: n, selectionStartColumn: 1, positionLineNumber: n, positionColumn: end });
    h.editor.setSelections([line(2, 1), line(1, 10)]); // the primary cursor selects nothing
    h.press("Enter", { ctrlKey: true });
    click("consoleRunBtn");
    h.editor.setSelections([line(3, 10), line(1, 10)]);
    click("consoleRunBtn");
    expect(h.posted("runSelection").map((m) => m.text)).toEqual(["SELECT 1;", "SELECT 1;", "SELECT 1;\nSELECT 2;"]);
    expect(h.posted("runConsole")).toEqual([]);
  });

  it.each(["before", "after"])("Clear drafts keeps text typed %s the fresh tab arrives", (when) => {
    vi.useFakeTimers();
    try {
      h.host(twoTabs());
      h.type("old draft");
      click("consoleClearDraftsBtn");
      if (when === "before") h.type("SELECT 42");
      h.host(state([{ id: "fresh", buffer: "" }], "fresh"));
      if (when === "after") h.type("SELECT 42");
      h.host({ type: "draftsCleared" });
      vi.advanceTimersByTime(500);
      expect(h.text()).toBe("SELECT 42");
      expect(h.posted("updateBuffer")).toMatchObject([{ tabId: "fresh", buffer: "SELECT 42" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("Clear drafts ignores a Format reply that was already on its way", () => {
    h.host(state([{ id: "tab-A", buffer: "select 1" }], "tab-A"));
    click("consoleFormatBtn");
    click("consoleClearDraftsBtn");
    h.host(state([{ id: "tab-A", buffer: "SELECT 1" }], "tab-A"));
    expect(h.text()).toBe("");
    h.host(state([{ id: "fresh", buffer: "" }], "fresh"));
    h.host({ type: "draftsCleared" });
    expect(h.text()).toBe("");
    h.host(state([{ id: "fresh", buffer: "SELECT 2" }], "fresh")); // later updates apply again
    expect(h.text()).toBe("SELECT 2");
  });

  it("Format sends the latest text first, then shows the host's result as one undo step", () => {
    h.host(twoTabs());
    h.type("select 3");
    click("consoleFormatBtn");
    expect(h.received.map((m) => m.type)).toEqual(["updateBuffer", "format"]);
    const { revision } = h.received[0] as { revision: number };
    h.host(state([{ id: "tab-A", buffer: "SELECT\n  3;\n", revision }, { id: "tab-B", buffer: "SELECT 2;" }], "tab-A"));
    expect(h.text()).toBe("SELECT\n  3;\n");
    h.editor.trigger("test", "undo", null);
    expect(h.text()).toBe("select 3");
  });

  it("Format on an empty buffer posts nothing", () => {
    click("consoleFormatBtn");
    expect(h.received).toEqual([]);
  });

  it("renders one tab per host tab, switches the document, and closes tabs", () => {
    h.host(twoTabs());
    expect(tabNodes().map((n) => n.firstChild!.textContent)).toEqual(["tab-A", "tab-B"]);
    expect(tabNodes().map((n) => n.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    tabNodes()[1]!.click();
    expect(h.posted("switchTab")).toEqual([{ type: "switchTab", tabId: "tab-B" }]);
    h.host(twoTabs("tab-B"));
    expect(h.text()).toBe("SELECT 2;");
    (tabNodes()[0]!.querySelector(".VSKit-console-tab-close") as HTMLElement).click();
    expect(h.posted("closeTab")).toEqual([{ type: "closeTab", tabId: "tab-A" }]);
    expect(h.posted("switchTab")).toHaveLength(1);
  });

  it("keeps undo history and the caret per tab", () => {
    h.host(twoTabs());
    h.type("SELECT 1 + 1;");
    h.editor.setPosition({ lineNumber: 1, column: 4 });
    tabNodes()[1]!.click();
    const revision = h.posted("updateBuffer")[0]!.revision as number;
    const synced = [
      { id: "tab-A", buffer: "SELECT 1 + 1;", revision },
      { id: "tab-B", buffer: "SELECT 2;" },
    ];
    h.host(state(synced, "tab-B"));
    h.host(state(synced, "tab-A"));
    expect(h.editor.getPosition()!.column).toBe(4);
    h.editor.trigger("test", "undo", null);
    expect(h.text()).toBe("SELECT 1;");
  });

  it("+ Tab hands the pending edit to the host before asking for the tab", () => {
    h.type("SELECT 5");
    click("consoleNewTabBtn");
    expect(h.received.map((m) => m.type)).toEqual(["updateBuffer", "createTab"]);
  });

  it("schema chip shows readable text and only works with a connection", () => {
    const chip = document.getElementById("consoleSchemaBtn") as HTMLButtonElement;
    expect([chip.textContent, chip.disabled]).toEqual(["No connection", true]);
    h.host({ type: "schemaChanged", connectionId: "c1" });
    expect([chip.textContent, chip.disabled]).toEqual(["Schema: default", false]);
    h.host({ type: "schemaChanged", connectionId: "c1", schema: "sales" });
    expect(chip.textContent).toBe("Schema: sales");
    chip.click();
    expect(h.posted("pickActiveSchema")).toHaveLength(1);
  });
});

describe("SQL Console webview — host text versus local typing", () => {
  it("ignores a late state older than text the host was already sent", () => {
    const sync = (): void => void window.dispatchEvent(new Event("beforeunload"));
    h.host(twoTabs());
    h.type("typed A");
    click("consoleFormatBtn");
    const first = h.posted("updateBuffer")[0]!.revision as number;
    h.type("typed B");
    sync();
    const second = h.posted("updateBuffer")[1]!.revision as number;
    expect(second).toBeGreaterThan(first);
    const other = { id: "tab-B", buffer: "SELECT 2;" };
    h.host(state([{ id: "tab-A", buffer: "FORMATTED A", revision: first }, other], "tab-A"));
    expect(h.text()).toBe("typed B");
    // Away and back: neither the model nor the draft fell back to the old text.
    h.host(state([{ id: "tab-A", buffer: "FORMATTED A", revision: first }, other], "tab-B"));
    h.host(state([{ id: "tab-A", buffer: "typed B", revision: second }, other], "tab-A"));
    expect(h.text()).toBe("typed B");
    // An answer to the latest text does apply.
    h.host(state([{ id: "tab-A", buffer: "FORMATTED B", revision: second }, other], "tab-A"));
    expect(h.text()).toBe("FORMATTED B");
  });

  it("does not echo host text back, and keeps text typed since the last flush", () => {
    vi.useFakeTimers();
    try {
      h = loadConsoleBundle();
      h.host(twoTabs());
      vi.advanceTimersByTime(1000);
      expect(h.posted("updateBuffer")).toEqual([]);
      h.type("still typing");
      h.host(twoTabs());
      expect(h.text()).toBe("still typing");
    } finally {
      vi.useRealTimers();
    }
  });

  it("CRLF drafts are shown and posted with plain newlines", () => {
    h.host(state([{ id: "tab-A", buffer: "SELECT 1,\r\n  2" }], "tab-A"));
    click("consoleRunBtn");
    expect(h.posted("runConsole")).toEqual([{ type: "runConsole", sql: "SELECT 1,\n  2" }]);
  });
});

describe("SQL Console webview — query history keys", () => {
  const at = (column: number): void => h.editor.setPosition({ lineNumber: 1, column });

  it("ArrowUp at the very start walks back; ArrowDown at the end returns to the draft", () => {
    h.host(state([{ id: "tab-A", buffer: "draft" }], "tab-A", ["newest", "older"]));
    at(1);
    h.press("ArrowUp");
    expect(h.text()).toBe("newest");
    h.press("ArrowUp");
    expect(h.text()).toBe("older");
    at(6);
    h.press("ArrowDown");
    expect(h.text()).toBe("newest");
    h.press("ArrowDown");
    expect(h.text()).toBe("draft");
    h.press("ArrowDown");
    expect(h.text()).toBe("draft");
  });

  it("arrows stay cursor keys everywhere else", () => {
    h.host(state([{ id: "tab-A", buffer: "line 1\nline 2" }], "tab-A", ["newest"]));
    h.editor.setPosition({ lineNumber: 2, column: 3 });
    h.press("ArrowUp");
    expect(h.editor.getPosition()!.lineNumber).toBe(1);
    h.press("ArrowDown");
    h.press("ArrowDown");
    expect(h.text()).toBe("line 1\nline 2");
  });

  it("choosing an entry in the History pane loads it", () => {
    h.host(state([{ id: "tab-A", buffer: "draft" }], "tab-A", ["newest", "older"]));
    click("consoleHistoryBtn");
    expect(document.getElementById("consoleHistoryPane")!.hidden).toBe(false);
    document.querySelectorAll<HTMLElement>(".VSKit-console-history-item")[1]!.click();
    expect(h.text()).toBe("older");
  });
});

describe("SQL Console webview — suggestions", () => {
  const suggestWidget = (): string => document.querySelector(".suggest-widget")?.textContent ?? "";

  it("asks the host for schema objects and accepts one with Enter", async () => {
    h.type("SELECT * FROM users u WHERE u.");
    h.editor.trigger("test", "editor.action.triggerSuggest", {});
    await vi.waitFor(() => expect(h.posted("requestCompletions")).not.toEqual([]), 10_000);
    const request = h.posted("requestCompletions").at(-1)!;
    expect(request).toMatchObject({
      documentText: "SELECT * FROM users u WHERE u.", cursorOffset: 30,
    });
    h.host({
      type: "completionsResult",
      requestId: request.requestId,
      items: [{ label: "email", kind: "column", detail: "text" }],
    });
    await vi.waitFor(() => expect(suggestWidget()).toContain("email"), 10_000);
    // After a dot only object names make sense.
    expect(suggestWidget()).not.toContain("SELECT");
    await new Promise((resolve) => setTimeout(resolve, 100));
    h.press("Enter");
    expect(h.text()).toBe("SELECT * FROM users u WHERE u.email");
  });

  it("offers keywords without a connection", async () => {
    h.type("SEL");
    h.editor.trigger("test", "editor.action.triggerSuggest", {});
    await vi.waitFor(() => expect(h.posted("requestCompletions")).not.toEqual([]), 10_000);
    h.host({
      type: "completionsResult",
      requestId: h.posted("requestCompletions").at(-1)!.requestId,
      items: [],
    });
    await vi.waitFor(() => expect(suggestWidget()).toContain("SELECT"), 10_000);
  });

  it("shows AI ghost text and accepts it with ArrowRight at the end", async () => {
    h.type("SELECT 1");
    h.editor.trigger("test", "editor.action.inlineSuggest.trigger", {});
    await vi.waitFor(() => expect(h.posted("requestAutocomplete")).not.toEqual([]), 10_000);
    const request = h.posted("requestAutocomplete").at(-1)!;
    expect(request).toMatchObject({ tabId: "tab-1", documentText: "SELECT 1", cursorOffset: 8 });
    h.host({
      type: "autocompleteResult", tabId: "tab-1", requestId: request.requestId, suffix: " FROM dual",
    });
    await vi.waitFor(() => expect(document.querySelector(".ghost-text-decoration, .ghost-text")).toBeTruthy(), 10_000);
    // Monaco announces ghost text 50 ms after showing it and leaves that wait
    // as an unhandled "Canceled" rejection when the text goes away earlier.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(h.press("ArrowRight")).toBe(true);
    expect(h.text()).toBe("SELECT 1 FROM dual");
  });

  it("leaving the tab cancels its AI request on the host", async () => {
    h.host(twoTabs());
    h.type("SELECT 1");
    h.editor.trigger("test", "editor.action.inlineSuggest.trigger", {});
    await vi.waitFor(() => expect(h.posted("requestAutocomplete")).not.toEqual([]), 10_000);
    h.host(twoTabs("tab-B"));
    await vi.waitFor(() => expect(h.posted("clearAutocomplete")).toEqual([
      { type: "clearAutocomplete", tabId: "tab-A" },
    ]), 10_000);
  });
});

describe("SQL Console webview — SQL highlighting", () => {
  const tokens = (sql: string): string[] => {
    const lines = (globalThis as unknown as { monaco: typeof import("monaco-editor/esm/vs/editor/editor.api") })
      .monaco.editor.tokenize(sql, "VSKit-sql");
    return sql.split("\n").flatMap((line, i) => lines[i]!.map((t, j) => {
      const text = line.slice(t.offset, lines[i]![j + 1]?.offset);
      return `${text.trim()}:${t.type.replace(".vskit", "")}`;
    })).filter((t) => !t.startsWith(":"));
  };

  it("colours keywords, types, functions, quoted names, strings and comments", async () => {
    await vi.waitFor(() => expect(tokens("select")).toEqual(["select:keyword"]));
    expect(tokens("CAST(a AS int) -- x")).toEqual(expect.arrayContaining(["AS:keyword", "int:type", "-- x:comment"]));
    expect(tokens("count(1)")).toEqual(expect.arrayContaining(["count:predefined", "1:number"]));
    expect(tokens("$1 + @a + @@b").filter((t) => t.endsWith(":variable"))).toEqual(["$1:variable", "@a:variable", "@@b:variable"]);
    // A column that merely shares a function's name is not a function.
    expect(tokens("count").join()).not.toContain("predefined");
    expect(tokens("'it''s' \"Col\"").join(" ")).toMatch(/string.*identifier\.quoted/);
  });

  it("strings, block comments and $tag$ bodies span lines", async () => {
    await vi.waitFor(() => expect(tokens("select")).toEqual(["select:keyword"]));
    for (const sql of ["'a\nselect\nb'", "/* a\nselect\n*/", "$x$ a\n$$\n$x$"]) {
      expect(tokens(`${sql}\nfrom`).at(-1)).toBe("from:keyword");
      expect(tokens(sql).join()).not.toContain("select:keyword");
    }
  });
});
