import { render, screen, within } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CoastFiDateChart } from "../../components/coast-fi-date-chart";
import { PortfolioFiProjectionChart } from "../../components/portfolio-fi-projection-chart";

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

afterEach(() => vi.unstubAllGlobals());

// Render the first and last data points as active tooltips without SVG layout.
vi.mock("recharts", async () => {
  const { cloneElement, createContext, useContext } = await import("react");
  type Point = Record<string, number | null>;
  const Data = createContext<Point[]>([]);
  type Children = { children: ReactNode };
  type Axis = { tickFormatter: (value: number) => string };
  return {
    ResponsiveContainer: ({ children }: Children) => children,
    LineChart: ({ children, data }: Children & { data: Point[] }) => (
      <Data.Provider value={data}>{children}</Data.Provider>
    ),
    CartesianGrid: () => null,
    Line: () => null,
    Legend: () => null,
    ReferenceLine: () => null,
    XAxis: ({ tickFormatter }: Axis) => (
      <span>{tickFormatter(new Date(2026, 0, 1).getTime())}</span>
    ),
    YAxis: ({ tickFormatter }: Axis) => <span>{tickFormatter(400_000)}</span>,
    Tooltip: ({
      content,
      filterNull = true,
    }: {
      content: ReactElement<Record<string, unknown>>;
      filterNull?: boolean;
    }) => {
      const rows = useContext(Data);
      return rows
        .filter((_, i) => i === 0 || i === rows.length - 1)
        .map((row) => {
          const label = row.coastDate ?? row.timestamp;
          const dataKey = "coastDate" in row ? "retirementDate" : "projected";
          const value = row[dataKey];
          if (filterNull && value == null) return null;
          return cloneElement(content, {
            key: label,
            active: true,
            label,
            payload: [{ dataKey, value }],
          });
        });
    },
  };
});

const valuationDate = "2026-01-01";
const finance = {
  target: 750_000,
  fiCapital: 400_000,
  expectedRealReturn: 0,
  mortgageCashFlow: null,
  projection: [
    { date: valuationDate, projected: 400_000, target: 750_000 },
    { date: "2027-01-01", projected: 750_000, target: 750_000 },
  ],
};

it("distinguishes an unreachable coast start from one that funds retirement immediately", () => {
  render(
    <CoastFiDateChart
      finance={finance}
      valuationDate={valuationDate}
      birthMonth="1990-03"
    />,
  );
  expect(screen.getByText("Beyond forecast")).toBeVisible();
  expect(screen.getByText(/Blank periods mean/)).toBeVisible();
  const plot = within(screen.getByRole("img"));
  expect(plot.getByText("Start coasting Jan 2026")).toBeVisible();
  expect(
    plot.getByText(/FI target not reached within 100 years/),
  ).toBeVisible();
  expect(plot.getByText("Start coasting Jan 2027")).toBeVisible();
  expect(plot.getByText("Jan 2027 · age 36")).toBeVisible();
});

it("distinguishes missing data from a zero-growth forecast without future savings", () => {
  const { rerender } = render(
    <CoastFiDateChart
      finance={{ ...finance, expectedRealReturn: null }}
      valuationDate={valuationDate}
    />,
  );
  expect(screen.getByText(/Add account balances/)).toBeVisible();
  rerender(
    <CoastFiDateChart
      finance={{ ...finance, projection: [] }}
      valuationDate={valuationDate}
    />,
  );
  expect(screen.getByText(/if you start coasting now/)).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
});

it("shows the payoff month and formats projected assets in the chosen currency", () => {
  render(
    <PortfolioFiProjectionChart
      projection={finance.projection}
      mortgagePayoffDate="2026-08-01"
      annualSavings={12_000}
      expectedRealReturn={0.05}
      currency="GBP"
    />,
  );
  expect(
    screen.getByText(/Mortgage payoff is scheduled for Aug 2026/),
  ).toBeVisible();
  expect(screen.getByText("Scheduled mortgage payoff")).toBeVisible();
  const plot = within(screen.getByRole("img"));
  expect(plot.getByText("Jan 2027")).toBeVisible();
  expect(plot.getByText("£400,000")).toBeVisible();
  expect(plot.getByText("£750,000")).toBeVisible();
});
