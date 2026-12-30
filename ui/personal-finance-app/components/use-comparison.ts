import { useCallback, useEffect, useRef, useState } from "react";
import type { Comparison, Input, Output } from "../domain/comparisonTasks";
import { runComparison } from "../workers/runComparison";

type Run<T> = { source: object; status: string; pending: boolean; result?: T };

/** Drop stale trials whenever the plan or form changes. */
export function useComparison<K extends Comparison>(
  source: object | undefined,
  key: K,
) {
  const [state, setState] = useState<Run<Output<K>>>();
  const request = useRef<AbortController | null>(null);
  const reset = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setState(undefined);
  }, []);
  useEffect(() => {
    setState((old) => (old?.source === source ? old : undefined));
    return () => request.current?.abort();
  }, [source]);
  const run = useCallback(
    async (input: Input<K>) => {
      if (!source) return;
      request.current?.abort();
      const task = new AbortController();
      request.current = task;
      const report = (status: string) => {
        if (!task.signal.aborted) setState({ source, pending: true, status });
      };
      report("Comparing plans…");
      try {
        const result = await runComparison(
          key,
          input,
          task.signal,
          (done, total) =>
            report(`Comparing plans · ${Math.round((100 * done) / total)}%`),
        );
        if (!task.signal.aborted)
          setState({ source, result, status: "", pending: false });
      } catch (error) {
        if (task.signal.aborted) return;
        const status =
          error instanceof Error ? error.message : "Comparison failed.";
        setState({ source, pending: false, status });
      }
    },
    [source, key],
  );
  const active = state?.source === source ? state : undefined;
  return {
    result: active?.result,
    run,
    reset,
    status: active?.status ?? "",
    pending: active?.pending ?? false,
  };
}

// Automatic comparisons use a memoized input. A new projection cancels the
// old worker and hides its results before the next paint.
export function useProjection<K extends "estates">(
  key: K,
  input: Input<K> | undefined,
) {
  const { run, result, status } = useComparison(input, key);
  useEffect(() => {
    if (input) void run(input);
  }, [input, run]);
  return { result, status };
}
