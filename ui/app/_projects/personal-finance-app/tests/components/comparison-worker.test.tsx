import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RetirementStopSearch } from "../../components/retirement-stop-search";
import { useComparison } from "../../components/use-comparison";
import { checkpoint } from "../../domain/comparisonProgress";
import { stopInput } from "../fixtures/retirementStop";

const plan = stopInput();

const workers: TestWorker[] = [];
class TestWorker {
  constructor() {
    workers.push(this);
  }
  terminate = vi.fn();
  postMessage = vi.fn();
  onmessage?: (event: { data: unknown }) => void;
  onmessageerror?: () => void;
  onerror?: () => void;
  reply(data: unknown) {
    this.onmessage?.({ data });
  }
}
beforeEach(() => {
  workers.length = 0;
  vi.stubGlobal("Worker", TestWorker);
});
afterEach(() => vi.unstubAllGlobals());

it("terminates a stale projection and ignores late progress and results", async () => {
  const { rerender, unmount } = render(
    <RetirementStopSearch input={plan} onStop={vi.fn()} />,
  );
  const start = () =>
    fireEvent.click(screen.getByText("Find earliest funded stop"));
  start();
  const first = workers[0];
  expect(first?.postMessage).toHaveBeenCalledWith({ key: "stop", input: plan });
  act(() => first?.reply({ kind: "progress", done: 2, total: 5 }));
  expect(
    screen.getByRole("status", { name: "Earliest funded stop" }),
  ).toHaveTextContent("40%");
  rerender(<RetirementStopSearch input={stopInput()} onStop={vi.fn()} />);
  await waitFor(() => expect(first?.terminate).toHaveBeenCalledOnce());
  act(() => {
    first?.reply({ kind: "progress", done: 4, total: 5 });
    first?.reply({ kind: "result", value: { date: "2027-04-01" } });
  });
  expect(
    screen.getByRole("status", { name: "Earliest funded stop" }),
  ).toBeEmptyDOMElement();
  start();
  fireEvent.click(screen.getByText("Cancel"));
  await waitFor(() => expect(workers[1]?.terminate).toHaveBeenCalledOnce());
  start();
  await act(async () =>
    workers[2]?.reply({ kind: "result", value: { date: null } }),
  );
  expect(
    screen.getByRole("status", { name: "Earliest funded stop" }),
  ).toHaveTextContent("No funded stop");
  start();
  unmount();
  await waitFor(() => expect(workers[3]?.terminate).toHaveBeenCalledOnce());
});

it("shows worker errors and allows a new search after cancellation", async () => {
  const { result } = renderHook(() => useComparison(plan, "stop"));
  act(() => {
    void result.current.run(plan);
  });
  await act(async () => workers[0]?.onerror?.());
  expect(result.current.status).toContain("Could not run");
  expect(workers[0]?.terminate).toHaveBeenCalledOnce();
  act(() => {
    void result.current.run(plan);
  });
  await act(async () => result.current.reset());
  expect(workers[1]?.terminate).toHaveBeenCalledOnce();
  expect(result.current.pending).toBe(false);
  act(() => {
    void result.current.run(plan);
  });
  await act(async () =>
    workers[2]?.reply({
      kind: "result",
      value: { date: plan.facts.plannedRetirementDate },
    }),
  );
  expect(result.current.result?.date).toBe(plan.facts.plannedRetirementDate);
});

it("times out a failed startup without limiting the length of a healthy search", async () => {
  vi.useFakeTimers();
  try {
    const { result } = renderHook(() => useComparison(plan, "stop"));
    act(() => {
      void result.current.run(plan);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(31_000);
    });
    expect(result.current.status).toContain("did not start");
    expect(workers[0]?.terminate).toHaveBeenCalledOnce();
    act(() => {
      void result.current.run(plan);
    });
    workers[1]?.reply({ kind: "ready" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(result.current.pending).toBe(true);
    await act(async () => result.current.reset());
    expect(workers[1]?.terminate).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("reports unreadable replies and errors from inside a trial", async () => {
  const { result } = renderHook(() => useComparison(plan, "stop"));
  act(() => {
    void result.current.run(plan);
  });
  await act(async () => workers[0]?.onmessageerror?.());
  expect(result.current.status).toContain("Could not read");
  act(() => {
    void result.current.run(plan);
  });
  await act(async () =>
    workers[1]?.reply({ kind: "error", message: "Invalid plan" }),
  );
  expect(result.current.status).toBe("Invalid plan");
});

it("runs the worker handler with serializable inputs, progress and validation errors", async () => {
  const scope = {
    importScripts: vi.fn(),
    postMessage: vi.fn(),
    onmessage: vi.fn(),
  };
  vi.stubGlobal("self", scope);
  const clock = vi.spyOn(performance, "now");
  let time = 0;
  clock.mockImplementation(() => {
    time += 60;
    return time;
  });
  try {
    await import("../../workers/comparison.worker");
    expect(scope.postMessage).toHaveBeenCalledWith({ kind: "ready" });
    for (const key of ["unknown", "toString", ["stop"]]) {
      await scope.onmessage({ data: { key, input: plan } });
      expect(scope.postMessage).toHaveBeenLastCalledWith({
        kind: "error",
        message: "Unknown comparison task.",
      });
    }
    await scope.onmessage({
      data: { key: "stop", input: structuredClone(plan) },
    });
    expect(scope.postMessage).toHaveBeenCalledWith({
      kind: "progress",
      done: 1,
      total: 3,
    });
    expect(scope.postMessage).toHaveBeenLastCalledWith({
      kind: "result",
      value: { date: "2027-03-01" },
    });
    await scope.onmessage({
      data: { key: "stop", input: { ...plan, endDate: "2020-01-01" } },
    });
    expect(scope.postMessage).toHaveBeenLastCalledWith({
      kind: "error",
      message: expect.stringMatching(/end date/i),
    });
  } finally {
    clock.mockRestore();
  }
});

it("lets the main thread cancel between batches", async () => {
  const controller = new AbortController();
  const now = vi
    .spyOn(performance, "now")
    .mockReturnValueOnce(0)
    .mockReturnValueOnce(20);
  try {
    const next = checkpoint(controller.signal, () => controller.abort());
    await expect(next(1, 3)).rejects.toMatchObject({ name: "AbortError" });
  } finally {
    now.mockRestore();
  }
});

it("discards a completed reply when the user cancels before it is displayed", async () => {
  const { result } = renderHook(() => useComparison(plan, "stop"));
  act(() => {
    void result.current.run(plan);
  });
  await act(async () => {
    workers[0]?.reply({ kind: "result", value: { date: "2027-03-01" } });
    result.current.reset();
  });
  expect(result.current.result).toBeUndefined();
  expect(result.current.pending).toBe(false);
  expect(workers[0]?.terminate).toHaveBeenCalledOnce();
});
