import type { Progress } from "../domain/comparisonProgress";
import type {
  Comparison,
  Input,
  Output,
  Reply,
} from "../domain/comparisonTasks";

// A worker owns one run. Termination also interrupts synchronous date searches.
export async function runComparison<K extends Comparison>(
  key: K,
  input: Input<K>,
  signal: AbortSignal,
  progress: Progress,
): Promise<Output<K>> {
  signal.throwIfAborted();
  if (typeof Worker === "undefined") {
    const { execute } = await import("../domain/comparisonTasks");
    return execute(key, input, signal, progress);
  }
  const worker = new Worker(
    new URL("./comparison.worker.ts", import.meta.url),
    { type: "module" },
  );
  // Bundler chunk failures can occur before the worker installs its handler.
  // Limit startup only. A valid long-running simulation has no deadline.
  let startup: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<Output<K>>((resolve, reject) => {
      startup = setTimeout(
        () =>
          reject(
            new Error("Comparison worker did not start. Reload and try again."),
          ),
        30_000,
      );
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      worker.onerror = () =>
        reject(
          new Error("Could not run the comparison. Reload and try again."),
        );
      worker.onmessageerror = () =>
        reject(new Error("Could not read the comparison result."));
      worker.onmessage = ({ data }: MessageEvent<Reply<K>>) => {
        if (signal.aborted) return;
        if (data.kind === "ready") clearTimeout(startup);
        else if (data.kind === "progress") progress(data.done, data.total);
        else if (data.kind === "error") reject(new Error(data.message));
        else resolve(data.value);
      };
      worker.postMessage({ key, input });
    });
  } finally {
    clearTimeout(startup);
    if (abort) signal.removeEventListener("abort", abort);
    worker.terminate();
  }
}
