export type Progress = (done: number, total: number) => void;
export function checkpoint(signal: AbortSignal, progress: Progress) {
  // A dedicated worker can be terminated during computation. Only the
  // main-thread fallback needs a timer to allow input and paint between batches.
  const worker = typeof self !== "undefined" && "importScripts" in self;
  const interval = worker ? 50 : 12;
  let last = performance.now();
  return async (done: number, total: number) => {
    signal.throwIfAborted();
    if (performance.now() - last < interval) return;
    progress(done, total);
    if (!worker) await new Promise((resolve) => setTimeout(resolve, 0));
    signal.throwIfAborted();
    last = performance.now();
  };
}
