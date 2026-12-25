// esbuild.js — VSKit extension + webview bundler.
// TASK-001 scaffold: builds two entries (extension host + webview).
// TASK-203: CSS for the webview is now bundled via esbuild's CSS import
// resolution from webview/main.ts (see ag-grid-community/styles/* and
// ./styles.css imports). dist/webview.css is the bundled output, not a copy.
// TASK-004: added newTableFormConfig (DataGrip-style designer dialog).
// TASK-003 (AI Chat panel): added aiChatPanelConfig.
const esbuild = require("esbuild");

const watch = process.argv.includes("--watch");
const minify = process.argv.includes("--minify") || process.env.NODE_ENV === "production";

/** @type {import('esbuild').BuildOptions} */
const extensionConfig = {
  entryPoints: ["src/extension.ts"],
  outfile: "dist/extension.js",
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  external: ["vscode"],
  // tedious calls both; the Node in older VS Code versions has neither.
  inject: ["src/core/nodeCompat.ts"],
  define: {
    "Promise.withResolvers": "promiseWithResolvers",
    "AbortSignal.any": "abortSignalAny",
  },
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
/** @type {import('esbuild').BuildOptions} */
const webviewConfig = {
  entryPoints: ["webview/main.ts"],
  outfile: "dist/webview.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
/** @type {import('esbuild').BuildOptions} */
const connectionFormConfig = {
  entryPoints: ["webview/connectionFormMain.ts"],
  outfile: "dist/connectionForm.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
/** @type {import('esbuild').BuildOptions} */
const newTableFormConfig = {
  entryPoints: ["webview/newTableFormMain.ts"],
  outfile: "dist/newTableForm.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
/** @type {import('esbuild').BuildOptions} */
const aiSettingsFormConfig = {
  entryPoints: ["webview/aiSettingsFormMain.ts"],
  outfile: "dist/aiSettingsForm.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
/** @type {import('esbuild').BuildOptions} */
const renameFormConfig = {
  entryPoints: ["webview/renameFormMain.ts"],
  outfile: "dist/renameForm.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
/** @type {import('esbuild').BuildOptions} */
const aiChatPanelConfig = {
  entryPoints: ["webview/aiChatPanelMain.ts"],
  outfile: "dist/aiChatPanel.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
// TASK-CHATV2-005 — V2-scoped chat stylesheet. Built as its own CSS entry so
// dist/aiChatPanel.css can be linked independently of the legacy
// dist/webview.css; keeping the CSS out of the JS bundle also keeps the
// stdout-bundling webview tests (which feed aiChatPanelMain.ts to esbuild with
// no outfile) working.
/** @type {import('esbuild').BuildOptions} */
const aiChatPanelCssConfig = {
  entryPoints: ["webview/aiChat/styles.css"],
  outfile: "dist/aiChatPanel.css",
  bundle: true,
  minify,
  logLevel: "info",
};
/** @type {import('esbuild').BuildOptions} */
const schemaFormConfig = {
  entryPoints: ["webview/schemaFormMain.ts"],
  outfile: "dist/schemaForm.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
/** Monaco ships its own older copy of DOMPurify, out of reach of npm updates.
 *  Bundle the patched npm package (see "overrides" in package.json) instead,
 *  and fail the build if a Monaco update moves the file. */
/** @type {import('esbuild').Plugin} */
const patchedDompurify = {
  name: "patched-dompurify",
  setup(build) {
    let replaced = false;
    build.onStart(() => {
      replaced = false;
    });
    build.onResolve({ filter: /\/dompurify\/dompurify\.js$/ }, () => {
      replaced = true;
      return build.resolve("dompurify", { kind: "import-statement", resolveDir: __dirname });
    });
    build.onEnd(() =>
      replaced ? undefined : { errors: [{ text: "Monaco no longer imports dompurify/dompurify.js; update patchedDompurify" }] },
    );
  },
};
/** SQL Console browser entry. Carries Monaco: esbuild also emits its styles as
 *  dist/consolePanel.css and its icon font next to it. */
/** @type {import('esbuild').BuildOptions} */
const consolePanelConfig = {
  entryPoints: ["webview/consolePanelMain.ts"],
  outfile: "dist/consolePanel.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  loader: { ".ttf": "file" },
  assetNames: "[name]",
  plugins: [patchedDompurify],
  sourcemap: !minify,
  // Always: Monaco halves in size, and with it the Console's start-up parse.
  minify: true,
  logLevel: "info",
};
/** Monaco's background worker; the Console starts it from this file. */
/** @type {import('esbuild').BuildOptions} */
const consoleEditorWorkerConfig = {
  entryPoints: ["webview/console/editorWorker.ts"],
  outfile: "dist/consoleEditorWorker.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: false,
  minify: true,
  logLevel: "info",
};
/** TASK-DBX03-004 (Schema & Data Compare): preview panel entry. */
/** @type {import('esbuild').BuildOptions} */
const comparePanelConfig = {
  entryPoints: ["webview/comparePanelMain.ts"],
  outfile: "dist/comparePanel.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
};
/** TASK-DBX04-003 (Relationship Explorer): diagram panel entry. */
/** @type {import('esbuild').BuildOptions} */
const erPanelConfig = {
  entryPoints: ["webview/erPanelMain.ts"],
  outfile: "dist/erPanel.js",
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "es2022",
  sourcemap: !minify,
  minify,
  logLevel: "info",
}
/** Monaco is bundled into dist/consolePanel.js; its licence and the notices of
 *  the code it contains have to ship with it. */
function writeMonacoNotices() {
  const { readFileSync, writeFileSync, mkdirSync } = require("node:fs");
  const dir = "node_modules/monaco-editor/";
  mkdirSync("dist", { recursive: true });
  writeFileSync(
    "dist/monaco-editor-NOTICES.txt",
    [readFileSync(dir + "LICENSE", "utf8"), readFileSync(dir + "ThirdPartyNotices.txt", "utf8")].join("\n\n"),
  );
}

async function run() {
  writeMonacoNotices();
  if (watch) {
    const ctx1 = await esbuild.context(extensionConfig);
    const ctx2 = await esbuild.context(webviewConfig);
    const ctx3 = await esbuild.context(connectionFormConfig);
    const ctx4 = await esbuild.context(newTableFormConfig);
    const ctx5 = await esbuild.context(aiSettingsFormConfig);
    const ctx6 = await esbuild.context(aiChatPanelConfig);
    const ctx7 = await esbuild.context(schemaFormConfig);
    const ctx8 = await esbuild.context(consolePanelConfig);
    const ctxConsoleWorker = await esbuild.context(consoleEditorWorkerConfig);
    const ctx9 = await esbuild.context(comparePanelConfig);
    const ctx10 = await esbuild.context(erPanelConfig);
    const ctxRename = await esbuild.context(renameFormConfig);
    const ctxAiChatCss = await esbuild.context(aiChatPanelCssConfig);
    await Promise.all([ctx1.watch(), ctx2.watch(), ctx3.watch(), ctx4.watch(), ctx5.watch(), ctx6.watch(), ctx7.watch(), ctx8.watch(), ctxConsoleWorker.watch(), ctx9.watch(), ctx10.watch(), ctxRename.watch(), ctxAiChatCss.watch()]);
    console.log("esbuild: watching...");
  } else {
    await Promise.all([
      esbuild.build(extensionConfig),
      esbuild.build(webviewConfig),
      esbuild.build(connectionFormConfig),
      esbuild.build(newTableFormConfig),
      esbuild.build(aiSettingsFormConfig),
      esbuild.build(aiChatPanelConfig),
      esbuild.build(schemaFormConfig),
      // TASK-AIX07-003: consolePanel was wired for watch mode (ctx8) but
      // omitted from this non-watch build array, so `npm run compile`
      // never emitted dist/consolePanel.js and consolePanelBundle.test.ts
      // failed on every fresh clone/worktree. Align build with watch.
      esbuild.build(consolePanelConfig),
      esbuild.build(consoleEditorWorkerConfig),
      esbuild.build(comparePanelConfig),
      esbuild.build(erPanelConfig),
      esbuild.build(renameFormConfig),
      // TASK-CHATV2-005 — emit dist/aiChatPanel.css for the V2 chat shell.
      esbuild.build(aiChatPanelCssConfig),
    ]);
    console.log("esbuild: build complete");
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
