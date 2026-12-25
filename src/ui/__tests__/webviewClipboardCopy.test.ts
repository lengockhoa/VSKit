// src/ui/__tests__/webviewClipboardCopy.test.ts
// TASK-CLIP-001 — jsdom bundle tests for spreadsheet-style clipboard copy.
//
// These tests load dist/webview.js after `npm run compile` and exercise the
// actual grid DOM/event path used by Cmd/Ctrl+C.
// @vitest-environment jsdom
import type { GridApi } from "ag-grid-community";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

type ResizeObserverLike = {
  observe(): void;
  unobserve(): void;
  disconnect(): void;
};

type MediaQueryListLike = {
  matches: boolean;
  media: string;
  onchange: null;
  addListener(): void;
  removeListener(): void;
  addEventListener(): void;
  removeEventListener(): void;
  dispatchEvent(): boolean;
};

beforeAll(() => {
  const g = globalThis as unknown as {
    ResizeObserver?: new () => ResizeObserverLike;
    matchMedia?: (query: string) => MediaQueryListLike;
  };
  if (typeof g.ResizeObserver === "undefined") {
    class StubResizeObserver implements ResizeObserverLike {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    g.ResizeObserver = StubResizeObserver as unknown as new () => ResizeObserverLike;
  }
  if (typeof g.matchMedia === "undefined") {
    g.matchMedia = (query: string): MediaQueryListLike => ({
      matches: false,
      media: query,
      onchange: null,
      addListener(): void {},
      removeListener(): void {},
      addEventListener(): void {},
      removeEventListener(): void {},
      dispatchEvent(): boolean {
        return false;
      },
    });
  }
});

// AG Grid queues state/render work on timers. Drain it before jsdom teardown
// so stale listeners from the bundle do not report late window errors.
afterEach(async () => {
  await new Promise<void>((resolve) => setTimeout(resolve, 5));
});

const distPath = resolve(process.cwd(), "dist", "webview.js");
const bundleSrc = existsSync(distPath) ? readFileSync(distPath, "utf8") : null;

interface VSKitApi {
  postMessage: (msg: unknown) => void;
}

interface VSKitDebug {
  gridApi?: GridApi;
  debugSetSpecs?: (specs: ReadonlyArray<Record<string, unknown>>) => void;
}

function loadBundle(): {
  received: Array<Record<string, unknown>>;
  root: HTMLDivElement;
} {
  if (!bundleSrc) {
    throw new Error(
      "dist/webview.js missing — run `npm run compile` before this test",
    );
  }
  document.body.innerHTML = '<div id="VSKit-root" class="VSKit-webview"></div>';
  const root = document.getElementById("VSKit-root") as HTMLDivElement;
  const received: Array<Record<string, unknown>> = [];
  const api: VSKitApi = {
    postMessage: (msg) => received.push(msg as Record<string, unknown>),
  };
  (globalThis as unknown as { acquireVsCodeApi: () => VSKitApi }).acquireVsCodeApi =
    () => api;
  (0, eval)(bundleSrc);
  return { received, root };
}

function dispatchState(rows: unknown[][], columns = ["id", "name"]): void {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: {
        type: "state",
        header: "test.sql",
        busy: false,
        results: [
          {
            index: 0,
            sql: "SELECT * FROM t",
            status: "done",
            result: {
              columns,
              rows,
              rowCount: rows.length,
              durationMs: 1,
            },
            durationMs: 1,
          },
        ],
      },
    }),
  );
}

async function flushGrid(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function getDebug(): VSKitDebug {
  return (window as unknown as { __VSKit: VSKitDebug }).__VSKit;
}

function getCell(root: HTMLElement, row: number, field: string): HTMLElement {
  const cell = root.querySelector(
    `.ag-row[row-index="${row}"] [col-id="${field}"]`,
  );
  if (!(cell instanceof HTMLElement)) {
    throw new Error(`missing cell row=${row} field=${field}`);
  }
  return cell;
}

function drag(start: HTMLElement, end: HTMLElement): void {
  start.dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
  );
  end.dispatchEvent(
    new MouseEvent("mousemove", { bubbles: true, cancelable: true }),
  );
  window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
}

function ctrlC(target: EventTarget): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "c",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function copyMessages(received: Array<Record<string, unknown>>): Array<{ text: string }> {
  return received.filter((message) => message.type === "copy") as Array<{ text: string }>;
}

const itIfBundle = it.runIf(bundleSrc !== null);
const describeIfBundle = describe.runIf(bundleSrc !== null);

describeIfBundle("webview/main.ts clipboard copy shapes (TASK-CLIP-001)", () => {
  itIfBundle("1x1 range Cmd+C copies the single cell", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    const cell = getCell(root, 0, "name");
    drag(cell, cell);
    ctrlC(root.querySelector(".VSKit-grid-host")!);
    const copies = copyMessages(received);
    expect(copies).toHaveLength(1);
    expect(copies[0].text).toBe("alpha");
    expect(copies[0].text).not.toMatch(/[\t\n]/);
  });

  itIfBundle("2x2 rectangle copies rows tab-joined, lines newline-joined", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    drag(getCell(root, 0, "id"), getCell(root, 1, "name"));
    ctrlC(root.querySelector(".VSKit-grid-host")!);
    const copies = copyMessages(received);
    expect(copies).toHaveLength(1);
    expect(copies[0].text).toBe("1\talpha\n2\tbeta");
  });

  itIfBundle("checkbox row selection copies 2 rows", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    const grid = getDebug().gridApi!;
    let index = 0;
    grid.forEachNode((node) => {
      if (index < 2 && node.data) node.setSelected(true, false, "api");
      index++;
    });
    ctrlC(root.querySelector(".VSKit-grid-host")!);
    const copies = copyMessages(received);
    expect(copies).toHaveLength(1);
    expect(copies[0].text.split("\n")).toHaveLength(2);
    expect(copies[0].text.split("\n").every((line) => line.includes("\t"))).toBe(true);
  });

  itIfBundle("single-column strip drag copies one column", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    drag(getCell(root, 0, "name"), getCell(root, 2, "name"));
    ctrlC(root.querySelector(".VSKit-grid-host")!);
    const copies = copyMessages(received);
    expect(copies).toHaveLength(1);
    expect(copies[0].text).toBe("alpha\nbeta\ngamma");
    expect(copies[0].text).not.toContain("\t");
  });

  // Real user order: pick cells, then pick the format (which mouses down on the
  // <select> and moves focus there), then Ctrl/Cmd+C without going back to the grid.
  function pickFormat(root: HTMLElement, format: string): HTMLSelectElement {
    const select = root.querySelector<HTMLSelectElement>(".VSKit-export-format")!;
    select.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    select.value = format;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return select;
  }

  it.runIf(bundleSrc !== null).each([
    ["tsv", '1\ta,"b"\n2\tbeta'],
    ["csv", '1,"a,""b"""\n2,beta'],
    ["json", '{"columns":["id","name"],"rows":[[1,"a,\\"b\\""],[2,"beta"]]}'],
  ])("range copy follows the %s format picked after selecting", async (format, expected) => {
    const { received, root } = loadBundle();
    dispatchState([[1, 'a,"b"'], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    drag(getCell(root, 0, "id"), getCell(root, 1, "name"));
    ctrlC(pickFormat(root, format));
    expect(copyMessages(received).map((m) => m.text)).toEqual([expected]);
  });

  itIfBundle("a SQL range copy sends whole rows, the columns outside it, and the values before editing", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    getDebug().gridApi!.getDisplayedRowAtIndex(1)!.data.name = "edited";
    drag(getCell(root, 0, "name"), getCell(root, 1, "name"));
    ctrlC(pickFormat(root, "sql-updates"));
    expect(copyMessages(received)).toEqual([]);
    expect(received.filter((m) => m.type === "exportRows")).toEqual([
      {
        type: "exportRows",
        to: "clipboard",
        index: 0,
        format: "sql-updates",
        columns: ["id", "name"],
        rows: [[1, "alpha"], [2, "edited"]],
        hiddenIndices: [0],
        originalRows: [[1, "alpha"], [2, "beta"]],
      },
    ]);
  });

  itIfBundle("a cell left to its default copies as empty text and as DEFAULT for INSERT", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"]]);
    await flushGrid();
    const marker = { __VSKit_default__: true };
    getDebug().gridApi!.getDisplayedRowAtIndex(0)!.data.name = marker;
    drag(getCell(root, 0, "id"), getCell(root, 0, "name"));
    ctrlC(pickFormat(root, "json"));
    ctrlC(pickFormat(root, "sql-where"));
    ctrlC(pickFormat(root, "sql-inserts"));
    expect(copyMessages(received).map((m) => m.text)).toEqual(['{"columns":["id","name"],"rows":[[1,null]]}']);
    const sent = received.filter((m) => m.type === "exportRows").map((m) => m.rows);
    expect(sent).toEqual([[[1, null]], [[1, marker]]]);
  });

  itIfBundle("single cell copies as JSON from the grid, null preserved", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, null], [2, "beta"]]);
    await flushGrid();
    pickFormat(root, "json");
    const cell = getCell(root, 0, "name");
    drag(cell, cell);
    ctrlC(cell);
    expect(copyMessages(received).map((m) => m.text)).toEqual([
      '{"columns":["name"],"rows":[[null]]}',
    ]);
  });

  itIfBundle("checked rows follow the format and the header checkbox", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    pickFormat(root, "csv");
    root.querySelector<HTMLInputElement>(".VSKit-export-header")!.click();
    getDebug().gridApi!.forEachNode((node) => {
      if (node.rowIndex === 1) node.setSelected(true, false, "api");
    });
    ctrlC(root.querySelector(".VSKit-grid-host")!);
    expect(copyMessages(received).map((m) => m.text)).toEqual(["id,name\n2,beta"]);
  });

  itIfBundle("hidden column excluded from range copy", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"]]);
    await flushGrid();
    drag(getCell(root, 0, "id"), getCell(root, 1, "name"));
    getDebug().debugSetSpecs!([
      { field: "id", headerName: "id", kind: "number", hidden: true },
      { field: "name", headerName: "name", kind: "string", hidden: false },
    ]);
    await flushGrid();
    ctrlC(root.querySelector(".VSKit-grid-host")!);
    const copies = copyMessages(received);
    expect(copies).toHaveLength(1);
    expect(copies[0].text).toBe("alpha\nbeta");
    expect(copies[0].text).not.toContain("1");
    expect(copies[0].text).not.toContain("2");
  });

  itIfBundle("Cmd+C with no selection and no focused cell posts nothing", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    ctrlC(root.querySelector(".VSKit-grid-host")!);
    expect(copyMessages(received)).toHaveLength(0);
  });

  itIfBundle("range clipped to displayed rows", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"], [3, "gamma"]]);
    await flushGrid();
    const gridHost = root.querySelector(".VSKit-grid-host")!;
    const grid = getDebug().gridApi!;
    grid.setFocusedCell(0, "name");
    const first = getCell(root, 0, "name");
    first.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    for (let i = 0; i < 9; i++) {
      gridHost.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
    ctrlC(gridHost);
    const copies = copyMessages(received);
    expect(copies).toHaveLength(1);
    expect(copies[0].text).toBe("alpha\nbeta\ngamma");
  });

  itIfBundle("Ctrl+C inside a text editor in the grid leaves native copy alone; a row checkbox still copies", async () => {
    const { received, root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"]]);
    await flushGrid();
    const cell = getCell(root, 0, "name");
    drag(cell, cell);
    const input = document.createElement("input");
    cell.appendChild(input);
    ctrlC(input);
    expect(copyMessages(received)).toHaveLength(0);
    input.type = "checkbox";
    ctrlC(input);
    expect(copyMessages(received).map((m) => m.text)).toEqual(["alpha"]);
  });

  itIfBundle("host addRow (Ctrl/Cmd+N) appends one undoable row like the button", async () => {
    const { root } = loadBundle();
    dispatchState([[1, "alpha"], [2, "beta"]]);
    await flushGrid();
    const grid = getDebug().gridApi!;
    window.dispatchEvent(new MessageEvent("message", { data: { type: "addRow" } }));
    expect(grid.getDisplayedRowCount()).toBe(3);
    root.querySelector<HTMLButtonElement>('button[aria-label^="Undo"]')!.click();
    expect(grid.getDisplayedRowCount()).toBe(2);
  });
});
