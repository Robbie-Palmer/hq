import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanningSeriesChart } from "../../components/planning-series-chart";
import { WealthAttribution } from "../../components/wealth-attribution";
import type { PortfolioReconciliationPeriod } from "../../domain/portfolioReconciliation";

const tracker = {
  baseCurrency: "GBP",
  investmentPerformance: vi.fn(() => []),
  financialIndependence: { periods: [] as PortfolioReconciliationPeriod[] },
  netWorthData: [],
};
vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: () => tracker,
}));
vi.mock("../../components/planning-series-chart", () => ({
  PlanningSeriesChart: ({
    data,
    timeLabel,
    formatValue,
    formatTooltipValue,
  }: ComponentProps<typeof PlanningSeriesChart>) => (
    <div data-testid="chart">
      {data.map((row) => timeLabel(row.time)).join(", ")} · {formatValue(1000)}{" "}
      · {formatTooltipValue(1.23)}
    </div>
  ),
}));

const first: PortfolioReconciliationPeriod = {
  startDate: "2018-01-01",
  endDate: "2018-02-01",
  openingNetWorth: -100.13,
  closingNetWorth: 20.12,
  income: 300,
  personalCapitalFlow: 50,
  debtPrincipalFlow: 20,
  externalCapitalFlow: 30,
  netCapitalFlow: 80,
  retainedIncomeSource: "recorded-flows",
  valuationGain: 40.25,
  expenditure: 250,
  currentExpenditure: 270,
  days: 31,
  annualizedExpenditure: 3000,
  annualizedCurrentExpenditure: 3240,
};
const second: PortfolioReconciliationPeriod = {
  ...first,
  startDate: first.endDate,
  endDate: "2018-03-01",
  days: 28,
  openingNetWorth: 20.12,
  closingNetWorth: -60.13,
  personalCapitalFlow: -100,
  debtPrincipalFlow: 0,
  externalCapitalFlow: 0,
  netCapitalFlow: -100,
  expenditure: 400,
  currentExpenditure: 400,
  valuationGain: 19.75,
};

describe("net worth changes", () => {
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
  afterEach(() => vi.unstubAllGlobals());
  it("skips performance calculations when there are no periods", () => {
    tracker.financialIndependence.periods = [];
    tracker.investmentPerformance.mockClear();
    const { container } = render(<WealthAttribution />);
    expect(container).toBeEmptyDOMElement();
    expect(tracker.investmentPerformance).not.toHaveBeenCalled();
  });

  it("shows signed values, changes the endpoints and resets the range", () => {
    tracker.financialIndependence.periods = [first, second];
    render(<WealthAttribution />);
    expect(tracker.investmentPerformance).toHaveBeenCalledWith("observed");
    expect(screen.getByText("-£100.13")).toBeVisible();
    expect(screen.getByText("-£70.00")).toBeVisible();
    expect(screen.getByText("+£20.00")).toBeVisible();
    expect(screen.getByText("-£60.13")).toBeVisible();
    expect(
      screen.getByText("Monthly equivalents in Mar 2018 prices"),
    ).toBeVisible();
    expect(screen.getByTestId("chart")).toHaveTextContent("Feb 18, Mar 18");
    expect(screen.getByTestId("chart")).toHaveTextContent("£1.23");
    expect(screen.getByText(/of 2 periods with recorded flows/)).toBeVisible();
    fireEvent.keyDown(
      screen.getByRole("slider", { name: "Net worth changes start" }),
      { key: "ArrowRight" },
    );
    expect(screen.getByText("£20.12")).toBeVisible();
    expect(screen.getByText(/Real trends need two/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Full range" }));
    expect(screen.getByText("-£100.13")).toBeVisible();
  });

  it("explains property transfers and missing estimates even when no trend can be drawn", () => {
    tracker.financialIndependence.periods = [
      {
        ...first,
        propertyFunding: 20,
        propertyTransfers: [
          {
            id: "transfer",
            from: "Savings",
            to: "Home",
            amount: 10.25,
            date: first.endDate,
          },
        ],
      },
      { ...second, partialPayPeriod: true },
    ];
    render(<WealthAttribution />);
    fireEvent.click(screen.getByText("Transfers into property · £10.25"));
    expect(screen.getByText(/Savings → Home · £10.25/)).toBeVisible();
    fireEvent.click(screen.getByText(/Why some pay periods/));
    expect(
      screen.getByText(/Property funding · £20.00 as recorded/),
    ).toBeVisible();
    expect(screen.getByText(/Incomplete opening pay period/)).toBeVisible();
    expect(screen.queryByTestId("chart")).toBeNull();
  });

  it("breaks real trends over missing periods and uses the actual opening after a gap", () => {
    tracker.financialIndependence.periods = [
      first,
      {
        ...second,
        startDate: "2018-04-01",
        endDate: "2018-05-01",
        retainedIncomeSource: "mixed",
      },
    ];
    render(<WealthAttribution />);
    fireEvent.click(screen.getByText("View monthly equivalents by period"));
    expect(screen.getByRole("cell", { name: "Unavailable" })).toBeVisible();
    expect(screen.getAllByRole("rowheader")).toHaveLength(2);
    expect(screen.getByText(/Gaps between periods · 1/)).toBeVisible();
    expect(screen.getByTestId("chart")).toHaveTextContent(
      "Feb 18, Apr 18, May 18",
    );
    fireEvent.keyDown(
      screen.getByRole("slider", { name: "Net worth changes start" }),
      { key: "ArrowRight" },
    );
    expect(screen.getByText("Showing 1 Apr 2018 to 1 May 2018")).toBeVisible();
  });
});
