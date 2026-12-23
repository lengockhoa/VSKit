// webview/console/editorTheme.ts — makes Monaco follow the active VS Code
// theme. VS Code exposes every WORKBENCH colour to webviews as a `--vscode-*`
// variable, so those are copied 1:1. It does not expose TOKEN colours, so
// syntax colours follow the default Dark+/Light+/High Contrast palettes.
import type * as Monaco from "monaco-editor/editor/editor.api";
import { Registry } from "monaco-editor/platform/registry/common/platform";
import { Extensions } from "monaco-editor/platform/theme/common/colorUtils";

const THEME_NAME = "VSKit-workbench";

type Base = "vs" | "vs-dark" | "hc-black" | "hc-light";

interface TokenPalette {
  keyword: string;
  type: string;
  func: string;
  string: string;
  escape: string;
  number: string;
  comment: string;
  name: string;
}

const PALETTES: Record<Base, TokenPalette> = {
  "vs-dark": {
    keyword: "569cd6", type: "4ec9b0", func: "dcdcaa", string: "ce9178",
    escape: "d7ba7d", number: "b5cea8", comment: "6a9955", name: "9cdcfe",
  },
  vs: {
    keyword: "0000ff", type: "267f99", func: "795e26", string: "a31515",
    escape: "ee0000", number: "098658", comment: "008000", name: "001080",
  },
  "hc-black": {
    keyword: "569cd6", type: "4ec9b0", func: "dcdcaa", string: "ce9178",
    escape: "d7ba7d", number: "b5cea8", comment: "7ca668", name: "9cdcfe",
  },
  "hc-light": {
    keyword: "0f4a85", type: "185e73", func: "5e2cbc", string: "a31515",
    escape: "a31515", number: "096d48", comment: "515151", name: "001080",
  },
};

function baseTheme(): Base {
  const c = document.body.classList;
  if (c.contains("vscode-high-contrast-light")) return "hc-light";
  if (c.contains("vscode-high-contrast")) return "hc-black";
  return c.contains("vscode-light") ? "vs" : "vs-dark";
}

/** Monaco themes accept only #hex; VS Code emits both hex and rgb()/rgba(). */
export function cssColorToHex(value: string): string | null {
  const v = value.trim();
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(v)) return v;
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/i.exec(v);
  if (!m) return null;
  const hex = (n: number): string =>
    Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
  return `#${hex(Number(m[1]))}${hex(Number(m[2]))}${hex(Number(m[3]))}${alpha < 1 ? hex(alpha * 255) : ""}`;
}

function workbenchColors(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const colors: Record<string, string> = {};
  const registry = Registry.as<{ getColors(): Array<{ id: string }> }>(Extensions.ColorContribution);
  for (const { id } of registry.getColors()) {
    const hex = cssColorToHex(style.getPropertyValue(`--vscode-${id.replace(/\./g, "-")}`));
    if (hex) colors[id] = hex;
  }
  return colors;
}

function applyTheme(monaco: typeof Monaco): void {
  const base = baseTheme();
  const p = PALETTES[base];
  monaco.editor.defineTheme(THEME_NAME, {
    base,
    inherit: true,
    colors: workbenchColors(),
    rules: [
      { token: "keyword", foreground: p.keyword },
      { token: "type", foreground: p.type },
      { token: "predefined", foreground: p.func },
      { token: "string", foreground: p.string },
      { token: "string.escape", foreground: p.escape },
      { token: "number", foreground: p.number },
      { token: "comment", foreground: p.comment },
      { token: "variable", foreground: p.name },
      { token: "identifier.quoted", foreground: p.name },
    ],
  });
  monaco.editor.setTheme(THEME_NAME);
}

/** The user's editor font, as VS Code publishes it to webviews. */
export function editorFont(): Monaco.editor.IEditorOptions {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string): string => style.getPropertyValue(`--vscode-editor-font-${name}`).trim();
  const size = Number.parseFloat(read("size"));
  return {
    fontFamily: read("family") || "SFMono-Regular, Consolas, 'Liberation Mono', monospace",
    fontWeight: read("weight") || "normal",
    fontSize: Number.isFinite(size) && size > 0 ? size : 13,
  };
}

/** Apply now, then again whenever VS Code swaps the theme or editor font (it
 *  rewrites the variables on <html> and the theme class on <body>). */
export function followWorkbenchTheme(monaco: typeof Monaco, onChange: () => void): void {
  applyTheme(monaco);
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    // One theme switch mutates several attributes — coalesce them.
    setTimeout(() => {
      queued = false;
      applyTheme(monaco);
      onChange();
    }, 0);
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
  observer.observe(document.body, { attributes: true, attributeFilter: ["class", "data-vscode-theme-id"] });
}
