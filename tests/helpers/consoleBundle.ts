// Runs the real dist/consolePanel.js — real Monaco included — in jsdom.
// Build it first with `npm run compile`.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type * as Monaco from "monaco-editor/esm/vs/editor/editor.api";

const distPath = resolve(process.cwd(), "dist", "consolePanel.js");
export const consoleBundleSrc = existsSync(distPath) ? readFileSync(distPath, "utf8") : null;

export type Posted = Record<string, unknown>;

export interface ConsoleHarness {
  /** Every message the webview posted to the host. */
  received: Posted[];
  editor: Monaco.editor.IStandaloneCodeEditor;
  text(): string;
  /** Replace the whole document the way typing over a selection does. */
  type(text: string): void;
  /** Press a key on the editor; true when the editor swallowed it. */
  press(key: keyof typeof KEY_CODES, modifiers?: KeyboardEventInit): boolean;
  /** Deliver a host → webview message. */
  host(message: Posted): void;
  posted(type: string): Posted[];
}

const KEY_CODES = { Enter: 13, ArrowUp: 38, ArrowDown: 40, ArrowRight: 39, Tab: 9, F: 70 };

/** Browser APIs Monaco needs and jsdom does not have. */
function stubBrowserApis(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  g.CSS ??= { escape: (value: string) => value };
  // The scrollbar ruler paints on a canvas; every call is a no-op here.
  HTMLCanvasElement.prototype.getContext = (() =>
    new Proxy({}, { get: () => () => ({ width: 0 }), set: () => true })) as never;
  window.matchMedia ??= ((media: string) => ({
    matches: false,
    media,
    addEventListener(): void {},
    removeEventListener(): void {},
    addListener(): void {},
    removeListener(): void {},
  })) as unknown as typeof window.matchMedia;
}

let disposePrevious: (() => void) | undefined;

export function loadConsoleBundle(): ConsoleHarness {
  if (!consoleBundleSrc) {
    throw new Error("dist/consolePanel.js missing — run `npm run compile` before this test");
  }
  stubBrowserApis();
  disposePrevious?.();
  document.body.innerHTML = '<div id="VSKit-root" class="VSKit-console"></div>';
  const received: Posted[] = [];
  const g = globalThis as unknown as {
    acquireVsCodeApi: () => { postMessage: (msg: unknown) => void };
    MonacoEnvironment?: { globalAPI?: boolean };
    monaco: typeof Monaco;
  };
  g.acquireVsCodeApi = () => ({ postMessage: (msg) => received.push(msg as Posted) });
  // Makes Monaco publish `globalThis.monaco`, so tests drive the real editor.
  g.MonacoEnvironment = { globalAPI: true };

  // Each evaluation is a new webview: drop the previous one's page listeners.
  const added: Array<[EventTarget, Parameters<EventTarget["addEventListener"]>]> = [];
  const restore = [window, document].map((target) => {
    const original = target.addEventListener;
    target.addEventListener = ((...args: Parameters<EventTarget["addEventListener"]>) => {
      added.push([target, args]);
      original.apply(target, args as never);
    }) as typeof target.addEventListener;
    return () => { target.addEventListener = original; };
  });
  try {
    (0, eval)(consoleBundleSrc);
  } finally {
    for (const undo of restore) undo();
  }

  const editor = g.monaco.editor.getEditors()[0] as Monaco.editor.IStandaloneCodeEditor;
  disposePrevious = () => {
    editor.dispose();
    for (const [target, args] of added) target.removeEventListener(args[0], args[1], args[2]);
  };
  return {
    received,
    editor,
    text: () => editor.getModel()!.getValue(),
    type(text) {
      editor.setSelection(editor.getModel()!.getFullModelRange());
      editor.executeEdits("keyboard", [{ range: editor.getModel()!.getFullModelRange(), text }]);
      editor.setPosition(editor.getModel()!.getFullModelRange().getEndPosition());
    },
    press(key, modifiers = {}) {
      const event = new KeyboardEvent("keydown", {
        key, code: key, bubbles: true, cancelable: true, ...modifiers,
      });
      // jsdom ignores the legacy field Monaco reads.
      Object.defineProperty(event, "keyCode", { value: KEY_CODES[key] });
      editor.getDomNode()!.querySelector("textarea")!.dispatchEvent(event);
      return event.defaultPrevented;
    },
    host: (data) => void window.dispatchEvent(new MessageEvent("message", { data })),
    posted: (type) => received.filter((m) => m.type === type),
  };
}
