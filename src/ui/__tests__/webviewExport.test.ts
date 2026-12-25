// src/ui/__tests__/webviewExport.test.ts
// TASK-502 — bundle-eval integration test for the export UI toolbar
// (format select + Header checkbox + To Clipboard + Export to file buttons).
//
// Loads dist/webview.js (built via `npm run compile`) into jsdom, stubs
// acquireVsCodeApi + ResizeObserver + matchMedia, then dispatches state
// messages and asserts the toolbar wiring.
//
// Mirrors the bundle pattern from src/ui/__tests__/webviewFilters.test.ts.
// If dist/webview.js is missing, all tests are skipped with an explanatory
// message — `npm run compile` must run first.
// @vitest-environment jsdom
import type { GridApi } from "ag-grid-community";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

// AG Grid's StateService debounces state dispatches with setTimeout(0). When
// the suite grows, those timers can fire after the jsdom environment is torn
// down ("window is not defined" unhandled error → non-zero exit). Drain them
// while the environment is still alive.
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 5));
});

// ---- minimal DOM stubs for AG Grid browser APIs ---------------------------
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
    ResizeObserver?: unknown;
    matchMedia?: unknown;
  };
  if (typeof g.ResizeObserver === "undefined") {
    g.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserverLike;
  }
  if (typeof g.matchMedia === "undefined") {
    const factory = (query: string): MediaQueryListLike => ({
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
    g.matchMedia = factory;
  }
});

// ---- bundle loading --------------------------------------------------------

const distPath = resolve(process.cwd(), "dist", "webview.js");
const bundleSrc = existsSync(distPath) ? readFileSync(distPath, "utf8") : null;

interface VSKitGlobals {
  gridApi?: GridApi;
}

interface VSKitApi {
  postMessage: (msg: unknown) => void;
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
    postMessage: (msg) => {
      received.push(msg as Record<string, unknown>);
    },
  };
  (globalThis as unknown as { acquireVsCodeApi: () => VSKitApi }).acquireVsCodeApi =
    () => api;

  (0, eval)(bundleSrc);

  return { received, root };
}

function dispatchState(msg: Record<string, unknown>): void {
  window.dispatchEvent(new MessageEvent("message", { data: msg }));
}

function threeRowsState(): Record<string, unknown> {
  return {
    type: "state",
    header: "test.sql",
    busy: false,
    results: [
      {
        index: 0,
        sql: "SELECT * FROM t",
        status: "done",
        result: {
          columns: ["id", "name"],
          rows: [
            [1, "alpha"],
            [2, "beta"],
            [3, "gamma"],
          ],
          rowCount: 3,
          durationMs: 1,
        },
        durationMs: 1,
      },
    ],
  };
}

// ---- tests ----------------------------------------------------------------

const itIfBundle = it.runIf(bundleSrc !== null);
const describeIfBundle = describe.runIf(bundleSrc !== null);

describeIfBundle("webview/main.ts export toolbar (TASK-502)", () => {
  itIfBundle(
    "1. toolbar renders a format <select> with 8 options",
    () => {
      const { root, received } = loadBundle();
      dispatchState(threeRowsState());
      void received;

      const select = root.querySelector(
        ".VSKit-export-format",
      ) as HTMLSelectElement | null;
      expect(select).toBeTruthy();
      const opts = Array.from(select!.options).map((o) => o.value);
      expect(opts).toEqual([
        "tsv",
        "csv",
        "xml",
        "json",
        "sql-inserts",
        "sql-inserts-multirow",
        "sql-updates",
        "sql-where",
      ]);
    },
  );

  itIfBundle(
    "2. Header checkbox enabled for tsv/csv/xml/json, disabled for SQL modes",
    () => {
      const { root, received } = loadBundle();
      dispatchState(threeRowsState());
      void received;

      const select = root.querySelector(
        ".VSKit-export-format",
      ) as HTMLSelectElement | null;
      const headerCb = root.querySelector(
        ".VSKit-export-header",
      ) as HTMLInputElement | null;
      expect(select).toBeTruthy();
      expect(headerCb).toBeTruthy();

      // Default TSV → enabled, unchecked.
      expect(headerCb!.disabled).toBe(false);

      // Switch to CSV → still enabled.
      select!.value = "csv";
      select!.dispatchEvent(new Event("change"));
      expect(headerCb!.disabled).toBe(false);

      // Switch to JSON → still enabled.
      select!.value = "json";
      select!.dispatchEvent(new Event("change"));
      expect(headerCb!.disabled).toBe(false);

      // Switch to XML → still enabled.
      select!.value = "xml";
      select!.dispatchEvent(new Event("change"));
      expect(headerCb!.disabled).toBe(false);

      // SQL modes → disabled + unchecked.
      for (const sqlFmt of [
        "sql-inserts",
        "sql-inserts-multirow",
        "sql-updates",
        "sql-where",
      ]) {
        select!.value = sqlFmt;
        select!.dispatchEvent(new Event("change"));
        expect(headerCb!.disabled, sqlFmt).toBe(true);
        expect(headerCb!.checked, sqlFmt).toBe(false);
      }
    },
  );

  itIfBundle(
    "3. Copy button posts `{type:'copy', text}` with TSV (default), Header off → no header line",
    () => {
      const { root, received } = loadBundle();
      dispatchState(threeRowsState());
      void received;

      const copyBtn = root.querySelector(
        ".VSKit-export-copy",
      ) as HTMLButtonElement | null;
      expect(copyBtn).toBeTruthy();
      copyBtn!.click();

      const copyMsg = received.filter((m) => m.type === "copy");
      expect(copyMsg.length).toBe(1);
      const t = (copyMsg[0] as { text: string }).text;
      // Header off (default) → first line is "1\talpha" (no "id\tname" line).
      expect(t.split("\n")[0]).toBe("1\talpha");
      expect(t).not.toContain("id\tname");
      void root;
    },
  );

  itIfBundle(
    "4. Copy button with Header checked → header line is included",
    () => {
      const { root, received } = loadBundle();
      dispatchState(threeRowsState());
      void received;

      const headerCb = root.querySelector(
        ".VSKit-export-header",
      ) as HTMLInputElement | null;
      headerCb!.checked = true;
      headerCb!.dispatchEvent(new Event("change"));

      const copyBtn = root.querySelector(
        ".VSKit-export-copy",
      ) as HTMLButtonElement | null;
      copyBtn!.click();

      const copyMsg = received.filter((m) => m.type === "copy");
      expect(copyMsg.length).toBe(1);
      const t = (copyMsg[0] as { text: string }).text;
      expect(t.split("\n")[0]).toBe("id\tname");
      expect(t).toContain("1\talpha");
      void root;
    },
  );

  itIfBundle(
    "5. Export-to-file button posts `{type:'exportFile', format, text}`",
    () => {
      const { root, received } = loadBundle();
      dispatchState(threeRowsState());
      void received;

      const select = root.querySelector(
        ".VSKit-export-format",
      ) as HTMLSelectElement | null;
      select!.value = "csv";
      select!.dispatchEvent(new Event("change"));

      const exportBtn = root.querySelector(
        ".VSKit-export-file",
      ) as HTMLButtonElement | null;
      expect(exportBtn).toBeTruthy();
      exportBtn!.click();

      const exportMsgs = received.filter((m) => m.type === "exportFile");
      expect(exportMsgs.length).toBe(1);
      const m = exportMsgs[0] as { format: string; text: string };
      expect(m.format).toBe("csv");
      // CSV header off (default) → first line is "1,alpha".
      expect(m.text.split("\n")[0]).toBe("1,alpha");
      void root;
    },
  );

  itIfBundle(
    "6. sql-where export sends the selected rows, SQL formats being written by the host",
    () => {
      const { root, received } = loadBundle();
      dispatchState(threeRowsState());
      void received;

      // Select row 0 + row 2 via the grid API (AG Grid auto-selects when
      // rowSelection.checkboxes is true).
      const api = (window as unknown as { __VSKit?: { gridApi?: GridApi } })
        .__VSKit?.gridApi;
      expect(api).toBeTruthy();
      api!.forEachNode((node) => {
        if (node.data && (node.data.__rowId === 0 || node.data.__rowId === 2)) {
          node.setSelected(true);
        }
      });

      const select = root.querySelector(
        ".VSKit-export-format",
      ) as HTMLSelectElement | null;
      select!.value = "sql-where";
      select!.dispatchEvent(new Event("change"));

      const exportBtn = root.querySelector(
        ".VSKit-export-file",
      ) as HTMLButtonElement | null;
      exportBtn!.click();

      expect(received.filter((m) => m.type === "exportFile")).toEqual([]);
      expect(received.filter((m) => m.type === "exportRows")).toEqual([
        {
          type: "exportRows",
          to: "file",
          index: 0,
          format: "sql-where",
          columns: ["id", "name"],
          rows: [[1, "alpha"], [3, "gamma"]],
          hiddenIndices: [],
          originalRows: [[1, "alpha"], [3, "gamma"]],
        },
      ]);
    },
  );

  itIfBundle("6b. every SQL format goes to the host with all rows, for copy and for file", () => {
    const { root, received } = loadBundle();
    dispatchState(threeRowsState());
    const select = root.querySelector<HTMLSelectElement>(".VSKit-export-format")!;
    for (const format of ["sql-inserts", "sql-inserts-multirow", "sql-updates"]) {
      select.value = format;
      select.dispatchEvent(new Event("change"));
      root.querySelector<HTMLButtonElement>(".VSKit-export-copy")!.click();
      root.querySelector<HTMLButtonElement>(".VSKit-export-file")!.click();
      const sent = received.splice(0).filter((m) => /^(copy|export)/.test(String(m.type)));
      const rows = [[1, "alpha"], [2, "beta"], [3, "gamma"]];
      const common = { type: "exportRows", index: 0, format, columns: ["id", "name"], rows, hiddenIndices: [] };
      expect(sent).toEqual([{ ...common, to: "clipboard" }, { ...common, to: "file" }]);
    }
  });

  // TASK-001 — INVERTED contract from TASK-006. The browse path no longer
  // wraps the SELECT to append `ctid`, so the column can only reach the
  // export when it is a real user column. The serializer's `hiddenColumns`
  // mechanism is no longer triggered for `ctid` automatically; the column
  // is exported like any other string column.
  itIfBundle(
    "TASK-001. ctid column appears in TSV export (an ordinary user column)",
    () => {
      const { root, received } = loadBundle();
      // Plain fixture SQL — no host wrap.
      dispatchState({
        type: "state",
        header: "Browse public.notes at 2024-01-01T00:00:00.000Z",
        busy: false,
        results: [
          {
            index: 0,
            sql: 'SELECT * FROM "public"."notes"',
            status: "done",
            result: {
              columns: ["name", "created_at", "ctid"],
              rows: [
                ["alice", "2024-01-01T00:00:00.000Z", "(0,1)"],
                ["bob", "2024-02-02T00:00:00.000Z", "(0,2)"],
              ],
              rowCount: 2,
              durationMs: 1,
            },
            durationMs: 1,
          },
        ],
      });
      void received;

      const select = root.querySelector(
        ".VSKit-export-format",
      ) as HTMLSelectElement | null;
      select!.value = "tsv";
      select!.dispatchEvent(new Event("change"));
      // Header is unchecked by default — toggle it on for the header assertion.
      const headerCb = root.querySelector(
        ".VSKit-export-header",
      ) as HTMLInputElement | null;
      headerCb!.checked = true;
      headerCb!.dispatchEvent(new Event("change"));

      const exportBtn = root.querySelector(
        ".VSKit-export-file",
      ) as HTMLButtonElement | null;
      exportBtn!.click();

      const exportMsgs = received.filter((m) => m.type === "exportFile");
      expect(exportMsgs.length).toBe(1);
      const m = exportMsgs[0] as { format: string; text: string };
      expect(m.format).toBe("tsv");
      const lines = m.text.split("\n");
      // Header has all three columns including ctid.
      expect(lines[0]).toBe("name\tcreated_at\tctid");
      // Data rows have 3 cells each, including the ctid value.
      expect(lines[1]).toBe("alice\t2024-01-01T00:00:00.000Z\t(0,1)");
      expect(lines[2]).toBe("bob\t2024-02-02T00:00:00.000Z\t(0,2)");
      // ctid values appear in the output (it is a user column on this fixture).
      expect(m.text).toMatch(/\bctid\b/);
      expect(m.text).toContain("(0,1)");
      expect(m.text).toContain("(0,2)");
    },
  );

  itIfBundle("a hidden column is left out of text exports and named to the host for SQL ones", () => {
    const { root, received } = loadBundle();
    dispatchState(threeRowsState());
    (window as unknown as { __VSKit: { debugSetSpecs(s: unknown[]): void } }).__VSKit.debugSetSpecs([
      { field: "id", headerName: "id", kind: "number", hidden: true },
      { field: "name", headerName: "name", kind: "string", hidden: false },
    ]);
    const copy = root.querySelector<HTMLButtonElement>(".VSKit-export-copy")!;
    copy.click();
    expect(received.filter((m) => m.type === "copy").map((m) => m.text)).toEqual(["alpha\nbeta\ngamma"]);
    const select = root.querySelector<HTMLSelectElement>(".VSKit-export-format")!;
    select.value = "sql-updates";
    select.dispatchEvent(new Event("change"));
    copy.click();
    // The key still travels: the host needs it for the WHERE.
    expect(received.filter((m) => m.type === "exportRows")).toMatchObject([
      { columns: ["id", "name"], rows: [[1, "alpha"], [2, "beta"], [3, "gamma"]], hiddenIndices: [0] },
    ]);
  });
});
