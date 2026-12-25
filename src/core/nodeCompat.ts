// src/core/nodeCompat.ts — stand-ins for two built-ins that tedious (the SQL
// Server driver) calls but the Node inside older VS Code versions lacks:
// Promise.withResolvers (Node 22) and AbortSignal.any (Node 18.17 / 20.3).
//
// esbuild.js rewrites those calls in dist/extension.js to the functions below.
// The globals are left alone: the extension host shares them with every other
// extension.

export function promiseWithResolvers<T>(): PromiseWithResolvers<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Aborts, with the same reason, as soon as one of `signals` does. */
export function combineAbortSignals(signals: Iterable<AbortSignal>): AbortSignal {
  const sources = [...signals];
  const controller = new AbortController();
  const aborted = sources.find((s) => s.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
    return controller.signal;
  }
  const onAbort = (event: Event): void => {
    for (const s of sources) s.removeEventListener("abort", onAbort);
    controller.abort((event.target as AbortSignal).reason);
  };
  for (const s of sources) s.addEventListener("abort", onAbort);
  return controller.signal;
}

// Reached through a computed key so the build does not rewrite this line too.
const nativeAny = (AbortSignal as unknown as Record<string, unknown>)["an" + "y"] as
  | ((signals: Iterable<AbortSignal>) => AbortSignal)
  | undefined;

/** The native version where there is one: it also frees unused signals. */
export const abortSignalAny: (signals: Iterable<AbortSignal>) => AbortSignal =
  typeof nativeAny === "function" ? nativeAny.bind(AbortSignal) : combineAbortSignals;
