import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { Tooltip as ChartTooltip } from "recharts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildIncomeExpenditureSeries,
  IncomeExpenditureChart,
} from "../../components/income-expenditure-chart";
import { PeriodReconciliation } from "../../components/period-reconciliation";
import { PlanningSeriesChart } from "../../components/planning-series-chart";
import { SpendingReview } from "../../components/spending-review";
import type { PortfolioReconciliationPeriod } from "../../domain";

const navigation = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(navigation.search),
}));
vi.mock("../../components/spending-baseline-manager", () => ({
  SpendingBaselineManager: () => <p>Baseline editor</p>,
}));

type Axis = {
  tickFormatter: (value: number) => string;
  domain?: (range: [number, number]) => number[];
};
type Tooltip = {
  content: ReactElement<{
    formatValue: (value: number) => string;
    formatHeading: (value: string | number) => string;
  }>;
};
type Reference = {
  x?: number;
  y?: number;
  ifOverflow?: string;
};
vi.mock("recharts", () => {
  const group = ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    ResponsiveContainer: group,
    LineChart: group,
    ComposedChart: group,
    CartesianGrid: () => null,
    Legend: () => null,
    XAxis: () => null,
    YAxis: ({ tickFormatter, domain }: Axis) => (
      <span
        data-testid="axis"
        data-range={
          typeof domain === "function" ? domain([-50, -20]).join() : undefined
        }
      >
        {tickFormatter(1000)}
      </span>
    ),
    Tooltip: vi.fn(({ content }: Tooltip) => (
      <span data-testid="tooltip">{content.props.formatValue(120.5)}</span>
    )),
    ReferenceLine: ({ x, y, ifOverflow }: Reference) =>
      x == null ? (
        <span data-testid="zero-line" data-overflow={ifOverflow}>
          {y}
        </span>
      ) : (
        <span data-testid="marker">{x}</span>
      ),
    Bar: () => <span>Retained bars</span>,
    Line: ({ dot }: { dot: boolean }) =>
      dot ? <span>Visible points</span> : null,
  };
});

const january: PortfolioReconciliationPeriod = {
  startDate: "2025-12-31",
  endDate: "2026-01-31",
  openingNetWorth: 900,
  closingNetWorth: 940,
  income: 100.25,
  netCapitalFlow: 40,
  personalCapitalFlow: 40,
  debtPrincipalFlow: 0,
  externalCapitalFlow: 0,
  retainedIncomeSource: "balance-change",
  valuationGain: 0,
  expenditure: 60.25,
  currentExpenditure: 60.25,
  days: 31,
  annualizedExpenditure: 710,
  annualizedCurrentExpenditure: 710,
};
const february: PortfolioReconciliationPeriod = {
  ...january,
  startDate: january.endDate,
  endDate: "2026-02-28",
  openingNetWorth: 940,
  closingNetWorth: 920,
  personalCapitalFlow: -20,
  netCapitalFlow: -20,
  expenditure: 120.25,
  currentExpenditure: 120.25,
  days: 28,
  retainedIncomeSource: "recorded-flows",
};
const periods = [january, february];
const slider = () =>
  screen.getByRole("slider", { name: "Reconciliation period" });

describe("spending review", () => {
  beforeEach(() => {
    navigation.search = "";
  });
  it("draws isolated observations on both sides of a missing period", () => {
    render(
      <PlanningSeriesChart
        label="Monthly amounts"
        series={[{ id: "income", label: "Income", color: "var(--chart-1)" }]}
        data={[{ time: 1, income: 1 }, { time: 2 }, { time: 3, income: 0 }]}
        timeLabel={String}
        formatValue={String}
        formatTooltipValue={String}
      />,
    );
    expect(screen.getByText("Visible points")).toBeVisible();
  });
  it("does not extend a fitted value domain to zero", () => {
    render(
      <PlanningSeriesChart
        label="Prices"
        series={[{ id: "price", label: "Price", color: "var(--chart-1)" }]}
        data={[
          { time: 1, price: 100 },
          { time: 2, price: 110 },
        ]}
        timeLabel={String}
        formatValue={String}
        formatTooltipValue={String}
        fitValues
      />,
    );
    expect(screen.getByTestId("zero-line")).toHaveAttribute(
      "data-overflow",
      "discard",
    );
  });
  it("shows the latest period, with amounts down to the penny and a dated chart marker", () => {
    render(<SpendingReview currency="GBP" periods={periods} hasIncome />);
    const summary = screen.getByText("Income and spending reconciliation");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    fireEvent.click(summary);
    expect(slider()).toHaveAttribute("aria-valuetext", "28 Feb 2026");
    expect(screen.getByText("-£20.00")).toBeVisible();
    expect(screen.getByTestId("tooltip")).toHaveTextContent("£120.50");
    fireEvent.change(slider(), { target: { value: "0" } });
    expect(
      screen.getByText(/Savings estimated from the change in balances/),
    ).toBeVisible();
    expect(screen.getByTestId("marker")).toHaveTextContent(
      String(Date.parse(january.endDate)),
    );
    expect(screen.getByText("£100.25")).toBeVisible();
  });
  it("explains the pay dates, cash estimates and multi-month principal in a combined period", () => {
    const period: PortfolioReconciliationPeriod = {
      ...february,
      retainedIncomeSource: "mixed",
      cumulativePrincipal: 345.67,
      payments: [
        {
          memberId: "a",
          person: "Alex",
          date: "2026-02-16",
          amount: 75.15,
          from: "2026-01-20",
          through: "2026-02-20",
        },
        {
          memberId: "b",
          person: "Sam",
          date: "2026-02-27",
          amount: 25.1,
          from: "2026-01-31",
          through: "2026-02-28",
        },
      ],
    };
    render(
      <>
        <PeriodReconciliation currency="GBP" periods={[period]} />
        <IncomeExpenditureChart periods={[period]} incomeHistory={[]} />
      </>,
    );
    fireEvent.click(screen.getByText("Income and spending reconciliation"));
    const pay = screen.getByRole("region", {
      name: "Pay used for this estimate",
    });
    expect(pay).toHaveTextContent("Alex · 2026-02-16");
    expect(pay).toHaveTextContent("Balances from 2026-01-20 to 2026-02-20");
    expect(pay).toHaveTextContent("£75.15");
    expect(pay).toHaveTextContent("Sam · 2026-02-27");
    expect(pay).toHaveTextContent("£25.10");
    expect(screen.getByText(/Savings include recorded flows/)).toBeVisible();
    expect(screen.getByText("£345.67")).toBeVisible();
    expect(screen.getByText(/Monthly estimates use/)).toHaveTextContent(
      "Mortgage reductions",
    );
  });
  it("opens a linked period, follows it by date after imports and handles a removed selection", () => {
    navigation.search = "?period=2026-01-31";
    const view = render(
      <PeriodReconciliation currency="GBP" periods={periods} />,
    );
    expect(slider()).toHaveAttribute("aria-valuetext", "31 Jan 2026");
    const older = {
      ...january,
      endDate: january.startDate,
      startDate: "2025-11-30",
    };
    view.rerender(
      <PeriodReconciliation currency="GBP" periods={[older, ...periods]} />,
    );
    expect(slider()).toHaveValue("1");
    view.rerender(<PeriodReconciliation currency="GBP" periods={[february]} />);
    expect(slider()).toBeDisabled();
    expect(slider()).toHaveAttribute("aria-valuetext", "28 Feb 2026");
    view.rerender(<PeriodReconciliation currency="GBP" periods={[]} />);
    expect(view.container).toBeEmptyDOMElement();
  });
  it("explains missing balance history alongside the editor", () => {
    render(<SpendingReview currency="GBP" periods={[]} hasIncome />);
    expect(screen.getByText("Baseline editor")).toBeVisible();
    expect(screen.getByText(/Income is saved/)).toBeVisible();
  });
  it("uses converted income once and keeps only unmatched base currency entries", () => {
    const extra = { date: "2026-01-01", amount: 15, currency: "GBP" as const };
    expect(
      buildIncomeExpenditureSeries(
        [
          { date: january.endDate, amount: 150, currency: "USD" },
          { date: "2026-03-01", amount: 100, currency: "USD" },
          extra,
        ],
        [january],
      ),
    ).toEqual([
      { date: extra.date, income: 15 },
      {
        date: january.endDate,
        income: 100.25,
        difference: 40,
        currentExpenditure: 60.25,
        expenditure: 60.25,
      },
    ]);
  });
  it("anchors negative retained bars at zero and falls back to income when reconciliation disappears", () => {
    const history = [
      { date: february.endDate, amount: 100.25, currency: "GBP" as const },
    ];
    const view = render(
      <IncomeExpenditureChart incomeHistory={history} periods={[february]} />,
    );
    expect(screen.getByTestId("tooltip")).toHaveTextContent("£120.50");
    const props = vi.mocked(ChartTooltip).mock.lastCall?.[0] as Tooltip;
    expect(props.content.props.formatHeading(february.endDate)).toBe(
      "28 Feb 2026",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retained" }));
    expect(screen.getByTestId("axis")).toHaveAttribute("data-range", "-50,0");
    expect(screen.getByText("Retained bars")).toBeVisible();
    view.rerender(
      <IncomeExpenditureChart incomeHistory={history} periods={[]} />,
    );
    expect(screen.getByRole("button", { name: "Retained" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Compare" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByText(/Expenditure will appear/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    view.rerender(<IncomeExpenditureChart incomeHistory={[]} periods={[]} />);
    expect(view.container).toBeEmptyDOMElement();
  });
});

it("shows pending income before and after a monthly estimate without repeating its payments", () => {
  const history = [
    { date: "2025-12-01", amount: 65, currency: "GBP" as const },
    { date: "2026-02-16", amount: 75, currency: "GBP" as const },
    { date: "2026-02-27", amount: 25.25, currency: "GBP" as const },
    { date: "2026-03-01", amount: 110, currency: "GBP" as const },
  ];
  const monthly = {
    ...february,
    payments: [
      { memberId: "a", person: "Alex", date: "2026-02-16", amount: 75 },
      { memberId: "b", person: "Sam", date: "2026-02-27", amount: 25.25 },
    ],
  };
  render(
    <IncomeExpenditureChart incomeHistory={history} periods={[monthly]} />,
  );
  expect(screen.getAllByRole("row")).toHaveLength(4);
  expect(screen.getByText("£65.00").closest("tr")).toHaveTextContent(
    "Awaiting reconciliation",
  );
  expect(screen.getByText("£110.00")).toBeInTheDocument();
  expect(screen.queryByText("2026-02-16")).not.toBeInTheDocument();
  expect(screen.queryByText("2026-02-27")).not.toBeInTheDocument();
});

it.each([true, false])(
  "retains the pending part of a same-day total (monthly %s)",
  (monthly) => {
    const date = february.endDate;
    const payments = [{ memberId: "a", person: "Alex", date, amount: 100.25 }];
    const series = buildIncomeExpenditureSeries(
      [{ date, amount: 150.35, currency: "GBP" }],
      [monthly ? { ...february, payments } : february],
    );
    expect(series.map((p) => p.income)).toEqual([100.25, 50.1]);
  },
);
