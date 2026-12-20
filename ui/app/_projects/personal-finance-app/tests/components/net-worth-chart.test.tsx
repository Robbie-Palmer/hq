import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cloneElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NetWorthChart } from "@/app/_projects/personal-finance-app/components/net-worth-chart";
import { selectedDates } from "@/app/_projects/personal-finance-app/components/planning-date-range";
import type { NetWorthDataPoint } from "@/app/_projects/personal-finance-app/domain";

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ComposedChart: ({
    children,
    data,
  }: {
    children: ReactNode;
    data: unknown[];
  }) => (
    <div data-chart-data={JSON.stringify(data)} data-testid="net-worth-chart">
      {children}
    </div>
  ),
  Area: ({ dataKey }: { dataKey: string }) => (
    <div data-series={dataKey} data-shape="area" />
  ),
  Line: ({ dataKey }: { dataKey: string }) => (
    <div data-series={dataKey} data-shape="line" />
  ),
  CartesianGrid: () => null,
  ReferenceLine: () => null,
  XAxis: ({
    dataKey,
    tickFormatter,
  }: {
    dataKey: (point: { date: string }) => number;
    tickFormatter: (value: number) => string;
  }) => (
    <span data-testid="date-axis">
      {tickFormatter(dataKey({ date: "2024-07-15" }))}
    </span>
  ),
  YAxis: ({ tickFormatter }: { tickFormatter: (value: number) => string }) => (
    <span data-testid="value-axis">{tickFormatter(500)}</span>
  ),
  Tooltip: ({
    content,
  }: {
    content: ReactElement<Record<string, unknown>>;
  }) => (
    <div data-testid="chart-tooltip">
      {cloneElement(content, {
        active: true,
        label: new Date(2024, 6, 15).getTime(),
        payload: [{ dataKey: "total", value: 1250, color: "blue" }],
      })}
    </div>
  ),
  Legend: () => null,
}));

const data: NetWorthDataPoint[] = [
  point("2024-01-01", 180, 100, 80),
  point("2024-02-01", 170, 100, 70),
];

describe("NetWorthChart", () => {
  beforeEach(() =>
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    ),
  );
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("labels dates and switches from display to household currency for FX", async () => {
    const user = userEvent.setup();
    render(
      <NetWorthChart
        data={data}
        currency="EUR"
        householdBaseCurrency="GBP"
        baseCurrencyData={data}
      />,
    );
    expect(screen.getByTestId("date-axis")).toHaveTextContent("Jul 24");
    expect(screen.getByTestId("value-axis")).toHaveTextContent("€500");
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent(
      "15 Jul 2024",
    );
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent("€1,250");
    await user.click(screen.getByRole("button", { name: "FX impact" }));
    expect(screen.getByTestId("value-axis")).toHaveTextContent("£500");
    expect(screen.getByTestId("chart-tooltip")).toHaveTextContent("£1,250");
  });

  it("restores a hidden account and resets when the last visible account is toggled off", () => {
    render(<NetWorthChart data={data} />);
    fireEvent.click(screen.getByRole("button", { name: "Show accounts" }));
    const cash = screen.getByRole("button", { name: "Cash" });
    const shares = screen.getByRole("button", { name: "US shares" });
    fireEvent.click(cash, { ctrlKey: true });
    expect(cash).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(cash, { ctrlKey: true });
    expect(cash).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(cash, { ctrlKey: true });
    fireEvent.click(shares, { ctrlKey: true });
    expect(cash).toHaveAttribute("aria-pressed", "true");
    expect(shares).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/for the selected accounts/)).toBeNull();
  });

  it("compares actual portfolio value with the same portfolio at fixed rates", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <NetWorthChart
        data={data}
        currency="GBP"
        baseCurrencyData={data}
        householdBaseCurrency="GBP"
      />,
    );

    expect(screen.getByRole("button", { name: "FX impact" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "FX impact" }));

    expect(screen.getByText("Currency impact on net worth")).toBeVisible();
    expect(
      screen.getByText(
        /removed from household net worth by currency movements/,
      ),
    ).toBeVisible();
    expect(container.querySelector('[data-series="impact"]')).toBeVisible();
    expect(container.querySelector('[data-series="actualTotal"]')).toBeNull();
    expect(
      container.querySelector('[data-series="fixedRateTotal"]'),
    ).toBeNull();
    expect(container.querySelector('[data-series="total"]')).toBeNull();

    const chartData = JSON.parse(
      screen.getByTestId("net-worth-chart").dataset.chartData ?? "[]",
    ) as Array<Record<string, number>>;
    expect(chartData.at(-1)).toEqual(
      expect.objectContaining({
        actualTotal: 170,
        fixedRateTotal: 180,
        impact: -10,
      }),
    );
  });

  it("keeps account filtering and period windows in the value view", async () => {
    const user = userEvent.setup();
    const { container } = render(<NetWorthChart data={data} currency="GBP" />);

    expect(container.querySelector('[data-series="total"]')).toBeVisible();
    expect(
      container.querySelector('[data-series="estimatedTotal"]'),
    ).toBeVisible();
    expect(container.querySelector('[data-series="Cash"]')).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show accounts" }));
    expect(container.querySelector('[data-series="Cash"]')).toBeVisible();
    expect(container.querySelector('[data-series="US shares"]')).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Cash" }));
    expect(container.querySelector('[data-series="Cash"]')).toBeVisible();
    expect(container.querySelector('[data-series="US shares"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Show all" })).toBeVisible();
    expect(screen.getByText(/for the selected accounts/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Cash" }));
    expect(container.querySelector('[data-series="US shares"]')).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "US shares" }), {
      ctrlKey: true,
    });
    expect(container.querySelector('[data-series="US shares"]')).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show all" }));

    const end = screen.getByRole("slider", { name: "Net worth end" });
    end.focus();
    fireEvent.keyDown(end, { key: "ArrowLeft" });
    expect(end).toHaveAttribute("aria-valuetext", "1 Feb 2024");
    expect(screen.getByText(/over 1 Jan 2024 to 1 Feb 2024/)).toBeVisible();
  });

  it("drops a slider selection if a refresh removes the endpoint before it is saved", () => {
    expect(selectedDates(["2024-01-01", "2024-01-02"], [1, 2])).toBeNull();
  });

  it("keeps calendar boundaries on refresh, clamps removed dates and resets to all dates", () => {
    const history = (days: number[]) =>
      days.map((day) => ({ date: `2024-01-${day}`, total: day }));
    const { rerender } = render(
      <NetWorthChart data={history([11, 12, 13, 14, 15])} />,
    );
    const start = screen.getByRole("slider", { name: "Net worth start" });
    const end = screen.getByRole("slider", { name: "Net worth end" });
    start.focus();
    fireEvent.keyDown(start, { key: "ArrowRight" });
    end.focus();
    fireEvent.keyDown(end, { key: "ArrowLeft" });
    expect(start).toHaveAttribute("aria-valuetext", "12 Jan 2024");
    expect(end).toHaveAttribute("aria-valuetext", "15 Jan 2024");
    rerender(<NetWorthChart data={history([10, 11, 12, 13, 14, 15, 16])} />);
    expect(start).toHaveAttribute("aria-valuetext", "12 Jan 2024");
    expect(end).toHaveAttribute("aria-valuetext", "15 Jan 2024");
    rerender(<NetWorthChart data={history([10, 11, 13, 14, 16])} />);
    expect(start).toHaveAttribute("aria-valuetext", "13 Jan 2024");
    expect(end).toHaveAttribute("aria-valuetext", "14 Jan 2024");
    fireEvent.click(screen.getByRole("button", { name: "Full range" }));
    rerender(<NetWorthChart data={history([10, 11, 12])} />);
    expect(start).toHaveAttribute("aria-valuetext", "10 Jan 2024");
    expect(screen.getByText(/over all time/)).toBeVisible();
  });

  it("retains closed accounts, respects valuation gaps and resets the window", async () => {
    const user = userEvent.setup();
    render(
      <NetWorthChart
        data={[
          { date: "2024-01-01", total: 50, Cash: 10, Previous: 40 },
          { date: "2024-01-15", total: null, Cash: 10, estimatedTotal: 52 },
          { date: "2024-01-31", total: 10, Cash: 10 },
        ]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Show accounts" }));
    await user.click(screen.getByRole("button", { name: "Previous" }));
    const rows = JSON.parse(
      screen.getByTestId("net-worth-chart").dataset.chartData ?? "[]",
    );
    expect(rows.slice(0, 3).map((row: NetWorthDataPoint) => row.total)).toEqual(
      [40, null, 0],
    );
    expect(screen.queryByText("Estimated net worth")).toBeNull();
    expect(
      screen.getByText(/carries forward the valuation from/),
    ).toBeVisible();
    const start = screen.getByRole("slider", { name: "Net worth start" });
    fireEvent.keyDown(start, { key: "ArrowRight" });
    expect(start).toHaveAttribute("aria-valuetext", "15 Jan 2024");
    expect(screen.queryByRole("button", { name: "Previous" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Full range" }));
    expect(screen.getByText(/over all time/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Hide accounts" }));
    expect(screen.queryByText(/for the selected accounts/)).toBeNull();
  });

  it("supports long-press account toggling without also focusing it", () => {
    vi.useFakeTimers();
    const { container } = render(<NetWorthChart data={data} currency="GBP" />);
    fireEvent.click(screen.getByRole("button", { name: "Show accounts" }));
    const cash = screen.getByRole("button", { name: "Cash" });

    fireEvent.pointerDown(cash);
    act(() => vi.advanceTimersByTime(450));
    fireEvent.pointerUp(cash);
    fireEvent.click(cash);
    fireEvent.contextMenu(cash);

    expect(container.querySelector('[data-series="Cash"]')).toBeNull();
    expect(container.querySelector('[data-series="US shares"]')).toBeVisible();
  });

  it("draws an account crossing zero at its own balance while keeping it in the total", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <NetWorthChart
        data={[
          { date: "2024-01-01", total: 105, Cash: 100, Card: 5 },
          { date: "2024-02-01", total: 97, Cash: 100, Card: -3 },
        ]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Show accounts" }));
    expect(container.querySelector('[data-series="Cash"]')).toHaveAttribute(
      "data-shape",
      "area",
    );
    expect(container.querySelector('[data-series="Card"]')).toHaveAttribute(
      "data-shape",
      "line",
    );
    expect(screen.getByTestId("net-worth-chart").dataset.chartData).toContain(
      '"total":97',
    );
    await user.click(screen.getByRole("button", { name: "Card" }));
    expect(screen.getByTestId("net-worth-chart").dataset.chartData).toContain(
      '"total":-3',
    );
  });

  it("reports when currency movements add value", async () => {
    const user = userEvent.setup();
    render(
      <NetWorthChart
        data={[
          point("2024-01-01", 180, 100, 80),
          point("2024-02-01", 190, 100, 90),
        ]}
        currency="GBP"
      />,
    );

    await user.click(screen.getByRole("button", { name: "FX impact" }));
    expect(
      screen.getByText(/added to household net worth by currency movements/),
    ).toBeVisible();
  });

  it("does not present an older FX impact when the latest point is incomplete", async () => {
    const user = userEvent.setup();
    const incomplete = point("2024-02-01", 170, 100, 70);
    incomplete.total = null;
    if (incomplete.conversion == null) {
      throw new Error("Expected conversion evidence");
    }
    incomplete.conversion.status = "incomplete";
    const usd = incomplete.conversion.accounts.find(
      (account) => account.accountId === "us-shares",
    );
    if (usd == null) throw new Error("Expected USD account evidence");
    usd.convertedValue = null;
    usd.issues = [{ kind: "missing_exchange_rate", currency: "USD" }];

    render(
      <NetWorthChart
        data={[point("2024-01-01", 180, 100, 80), incomplete]}
        currency="GBP"
      />,
    );

    await user.click(screen.getByRole("button", { name: "FX impact" }));
    expect(
      screen.getByText("FX impact is unavailable for the latest chart point."),
    ).toBeVisible();
    expect(screen.queryByText(/household net worth/)).toBeNull();
  });

  it("omits FX controls when every holding uses the household currency", () => {
    const gbpOnly: NetWorthDataPoint[] = [
      {
        date: "2024-01-01",
        total: 100,
        Cash: 100,
        conversion: {
          targetCurrency: "GBP",
          status: "complete",
          partialTotal: 100,
          accounts: [
            {
              accountId: "cash",
              accountName: "Cash",
              nativeValue: 100,
              nativeCurrency: "GBP",
              convertedValue: 100,
              rates: [],
              issues: [],
            },
          ],
        },
      },
    ];

    render(<NetWorthChart data={gbpOnly} currency="GBP" />);

    expect(screen.queryByRole("button", { name: "FX impact" })).toBeNull();
    expect(
      screen.getByRole("img", { name: "Market net worth over time" }),
    ).toBeVisible();
  });

  it("renders an empty value chart without a change summary", () => {
    render(<NetWorthChart data={[]} currency="GBP" />);

    expect(screen.getByText("Market net worth over time")).toBeVisible();
    expect(
      screen.getByText("Record an account balance to start net worth history."),
    ).toBeVisible();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText(/over all time/)).toBeNull();
  });

  it("provides a named chart and equivalent data table", () => {
    render(<NetWorthChart data={data} currency="GBP" />);

    expect(
      screen.getByRole("img", { name: "Market net worth over time" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show accounts" }));
    expect(
      screen.getByRole("img", {
        name: "Market net worth by account over time",
      }),
    ).toBeVisible();
    const table = screen.getByRole("table", {
      name: "Market net worth by account over time",
    });
    expect(table).toHaveTextContent("Cash");
    expect(table).toHaveTextContent("US shares");
    expect(
      screen.getByRole("slider", { name: "Net worth start" }),
    ).toBeVisible();
    expect(screen.getByRole("slider", { name: "Net worth end" })).toBeVisible();
  });
});

function point(
  date: string,
  total: number,
  gbpValue: number,
  usdValueInGbp: number,
): NetWorthDataPoint {
  return {
    date,
    total,
    estimatedTotal: total + 5,
    Cash: gbpValue,
    "US shares": usdValueInGbp,
    conversion: {
      targetCurrency: "GBP",
      status: "complete",
      partialTotal: total,
      accounts: [
        {
          accountId: "cash",
          accountName: "Cash",
          nativeValue: gbpValue,
          nativeCurrency: "GBP",
          convertedValue: gbpValue,
          rates: [],
          issues: [],
        },
        {
          accountId: "us-shares",
          accountName: "US shares",
          nativeValue: 100,
          nativeCurrency: "USD",
          convertedValue: usdValueInGbp,
          rates: [],
          issues: [],
        },
      ],
    },
  };
}
