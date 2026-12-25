import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { build } from "esbuild";
import { runInNewContext } from "node:vm";
import { combineAbortSignals, promiseWithResolvers } from "../nodeCompat";

describe("promiseWithResolvers", () => {
  it("resolves and rejects from outside", async () => {
    const ok = promiseWithResolvers<number>();
    ok.resolve(7);
    await expect(ok.promise).resolves.toBe(7);
    const bad = promiseWithResolvers<number>();
    bad.reject(new Error("no"));
    await expect(bad.promise).rejects.toThrow("no");
  });
});

describe("combineAbortSignals", () => {
  it("aborts with the reason of the first signal to abort", () => {
    const a = new AbortController();
    const b = new AbortController();
    const both = combineAbortSignals([a.signal, b.signal]);
    expect(both.aborted).toBe(false);
    b.abort("second");
    a.abort("first");
    expect(both.aborted).toBe(true);
    expect(both.reason).toBe("second");
  });

  it("starts aborted when a source already is", () => {
    const a = new AbortController();
    a.abort("early");
    const both = combineAbortSignals([new AbortController().signal, a.signal]);
    expect(both.reason).toBe("early");
  });
});

describe("extension bundle", () => {
  it("rewrites the calls so they work where the built-ins are missing", async () => {
    // The same two settings esbuild.js gives the extension bundle.
    const source = readFileSync("esbuild.js", "utf8");
    expect(source).toContain('inject: ["src/core/nodeCompat.ts"]');
    expect(source).toContain('"Promise.withResolvers": "promiseWithResolvers"');
    expect(source).toContain('"AbortSignal.any": "abortSignalAny"');

    const out = await build({
      stdin: {
        contents: `const c = new AbortController(); c.abort("x");
          const r = Promise.withResolvers(); r.resolve(1);
          globalThis.result = [typeof r.promise.then, AbortSignal.any([c.signal]).reason];`,
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      format: "iife",
      target: "node18",
      inject: ["src/core/nodeCompat.ts"],
      define: {
        "Promise.withResolvers": "promiseWithResolvers",
        "AbortSignal.any": "abortSignalAny",
      },
    });
    class OldPromise extends Promise<unknown> {}
    Object.defineProperty(OldPromise, "withResolvers", { value: undefined });
    const OldAbortSignal = {};
    const sandbox: Record<string, unknown> = {
      Promise: OldPromise,
      AbortSignal: OldAbortSignal,
      AbortController,
    };
    runInNewContext(out.outputFiles[0].text, sandbox);
    expect(sandbox.result).toEqual(["function", "x"]);
  });
});
