import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NetWorthChart } from "@/app/_projects/personal-finance-app/components/net-worth-chart";
import { todayIsoDate } from "@/app/_projects/personal-finance-app/lib";

// Give Recharts a fixed viewport in jsdom but use its real scales and SVG paths.
vi.mock("recharts", async (importOriginal) => {
  const charts = await importOriginal<typeof import("recharts")>();
  return {
    ...charts,
    ResponsiveContainer: ({ children }: { children: ReactElement }) => (
      <charts.ResponsiveContainer width={640} height={400}>
        {children}
      </charts.ResponsiveContainer>
    ),
  };
});

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("marks isolated balances and estimates without marking gaps or connected values", async () => {
  const { container } = render(
    <NetWorthChart
      data={[
        { date: "2025-01-01", total: 0 },
        { date: "2025-01-02", total: null, estimatedTotal: 17 },
        { date: "2025-01-03", total: 10, Card: -5 },
        { date: "2025-01-04", total: null },
        { date: "2025-01-05", total: 25 },
        { date: "2025-01-06", total: 30 },
      ]}
    />,
  );
  const markers = () => container.querySelectorAll("svg circle");
  await waitFor(() => expect(markers()).toHaveLength(3));
  expect(
    new Set(Array.from(markers(), (mark) => mark.getAttribute("cx"))).size,
  ).toBe(3);
  fireEvent.click(screen.getByRole("button", { name: "Show accounts" }));
  await waitFor(() => expect(markers()).toHaveLength(4));
});

it("draws a single valuation recorded today without inventing a second date", async () => {
  const { container } = render(
    <NetWorthChart data={[{ date: todayIsoDate(), total: 100 }]} />,
  );
  await waitFor(() =>
    expect(container.querySelectorAll("svg circle")).toHaveLength(1),
  );
  expect(screen.queryByRole("slider")).toBeNull();
});
