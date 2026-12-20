import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChartContainer, ChartTooltipContent } from "@/components/ui/chart";
import { InvestmentPerformance } from "../../components/investment-performance";
import type { PerformanceSeries } from "../../domain/historicalPerformance";
import { marketThrough } from "../../domain/ukMarketHistory";

const points = [
  { date: "2019-01-01", totalReturn: 0 },
  { date: "2019-06-01", totalReturn: -0.2 },
  { date: "2020-01-01", totalReturn: 0 },
];
function series(group: PerformanceSeries["group"]): PerformanceSeries {
  return {
    group,
    points,
    balances: points.map(({ date, totalReturn }) => ({
      date,
      balance: 100 * (1 + totalReturn),
    })),
    externalFlows: [],
    accountIds: [group],
    accountCount: 1,
    excludedAccountCount: 0,
    includesEstimatedCashInterest: group === "cash",
  };
}

describe("Investment performance", () => {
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
  it("keeps the selected group and switches to a cash or market benchmark", () => {
    render(
      <InvestmentPerformance
        series={[series("financial"), series("cash")]}
        currency="GBP"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Drawdown" }));
    expect(
      screen.getByText(/Largest fall -20.0% in Jun 2019 · recovered Jan 2020/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Same deposits" }));
    const benchmark = screen.getByRole("combobox", { name: /Compare with/ });
    expect(benchmark).toHaveValue("cash");
    fireEvent.change(benchmark, { target: { value: "jst1" } });
    expect(screen.getByText("JST Macrohistory 6")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Extra annual fee (%)"), {
      target: { value: "100" },
    });
    expect(
      screen.getByText("Enter a fee from 0 to under 100%."),
    ).toBeInTheDocument();
  });
  it("distinguishes an unrecovered loss from a period without any fall", () => {
    const portfolio = series("financial");
    portfolio.points = points.slice(0, 2);
    const { rerender } = render(
      <InvestmentPerformance series={[portfolio]} currency="GBP" />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Drawdown" }));
    expect(screen.getByText(/no recovery in range/)).toBeVisible();
    const flat = {
      ...portfolio,
      points: points.map(({ date }) => ({ date, totalReturn: 0 })),
    };
    rerender(<InvestmentPerformance series={[flat]} currency="GBP" />);
    expect(screen.getByText(/No fall below a previous peak/)).toBeVisible();
  });
  it("stops at the last stock valuation covered by cash and skips later deposits", () => {
    const stocks = series("stocks");
    const cash = series("cash");
    cash.points = points
      .slice(0, 2)
      .map(({ date }) => ({ date, totalReturn: 0 }));
    stocks.externalFlows = [{ date: "2019-12-01", amount: 200 }];
    render(<InvestmentPerformance series={[stocks, cash]} currency="GBP" />);
    fireEvent.click(screen.getByRole("button", { name: "Same deposits" }));
    expect(screen.getByText(/vs benchmark/)).toHaveTextContent(
      "-£20 vs benchmark",
    );
    expect(screen.getByText(/Comparison ends 2019-06-01/)).toBeVisible();
    expect(
      screen.getByRole("slider", { name: "Performance end" }),
    ).toHaveAttribute("aria-valuetext", "Jan 2020");
  });

  it("uses the first shared valuation when the cash history starts later", () => {
    const stocks = series("stocks");
    const cash = series("cash");
    cash.points = points.slice(1).map(({ date }) => ({ date, totalReturn: 0 }));
    render(<InvestmentPerformance series={[stocks, cash]} currency="GBP" />);
    fireEvent.click(screen.getByRole("button", { name: "Same deposits" }));
    expect(screen.getByText(/vs benchmark/)).toHaveTextContent(
      "£20 vs benchmark",
    );
    expect(screen.getByText(/Comparison starts 2019-06-01/)).toBeVisible();
  });

  it("does not compare on a single shared valuation", () => {
    const stocks = series("stocks");
    const cash = series("cash");
    cash.points = [
      { date: "2020-01-01", totalReturn: 0 },
      { date: "2020-03-01", totalReturn: 0 },
    ];
    render(<InvestmentPerformance series={[stocks, cash]} currency="GBP" />);
    fireEvent.click(screen.getByRole("button", { name: "Same deposits" }));
    expect(screen.getByText(/benchmark needs prices/)).toBeVisible();
    expect(screen.queryByText(/vs benchmark/)).toBeNull();
  });

  it("compares through the last common valuation when the current year is incomplete", () => {
    const dates = [marketThrough, marketThrough + 1, marketThrough + 2].map(
      (year) => `${year}-01-01`,
    );
    const portfolio = series("financial");
    portfolio.points = dates.map((date) => ({ date, totalReturn: 0 }));
    portfolio.balances = dates.map((date) => ({ date, balance: 100 }));
    render(<InvestmentPerformance series={[portfolio]} currency="GBP" />);
    fireEvent.click(screen.getByRole("button", { name: "Same deposits" }));
    expect(
      screen.getByText(
        new RegExp(`Comparison ends ${marketThrough + 1}-01-01`),
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/estimates from 2021/)).toBeInTheDocument();
  });

  it("rebases the selected range and restores the full history", () => {
    render(
      <InvestmentPerformance series={[series("financial")]} currency="GBP" />,
    );
    const start = screen.getByRole("slider", { name: "Performance start" });
    start.focus();
    fireEvent.keyDown(start, { key: "ArrowRight" });
    expect(screen.getByText(/Showing Jun 2019 to Jan 2020/)).toBeVisible();
    expect(screen.getByText(/\+25.0% total/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Rolling year" }));
    expect(screen.getByText(/Choose at least a year/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Full range" }));
    expect(screen.getByText(/Showing Jan 2019 to Jan 2020/)).toBeVisible();
    expect(
      screen.getByRole("img", { name: "Financial portfolio rolling year" }),
    ).toBeVisible();
  });
  it("switches groups and omits sterling comparisons for other currencies", () => {
    const cash = series("cash");
    cash.excludedAccountCount = 1;
    render(
      <InvestmentPerformance
        series={[series("financial"), cash]}
        currency="USD"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cash" }));
    expect(screen.getByText("Cash cumulative return")).toBeVisible();
    expect(
      screen.getByText("1 of 2 accounts have enough valuations"),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Rolling year" }));
    expect(screen.queryByText(/CPIH/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Same deposits" }));
    expect(screen.queryByText(/UK equities/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Extra annual fee (%)"), {
      target: { value: "0.25" },
    });
    expect(screen.getByText("Fee impact")).toBeVisible();
  });
  it("explains missing history and never substitutes an unpriced benchmark", () => {
    const portfolio = series("financial");
    portfolio.points = [];
    render(
      <InvestmentPerformance
        series={[portfolio, series("cash")]}
        currency="USD"
      />,
    );
    expect(screen.getByText("Needs comparable valuations")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Same deposits" }));
    expect(screen.getByText(/No other asset group/)).toBeVisible();
  });
  it("keeps explicit tooltip titles and unformatted values for existing charts", () => {
    render(
      <ChartContainer config={{}}>
        <ChartTooltipContent
          active
          heading="Selected"
          hideIndicator
          label={1}
          formatHeading={() => "Automatic"}
          payload={[
            { dataKey: "Units", color: "blue", value: 50 },
            { dataKey: "Fund", color: "red", value: "Example" },
          ]}
        />
      </ChartContainer>,
    );
    expect(screen.getByText("Selected")).toBeVisible();
    expect(screen.queryByText("Automatic")).toBeNull();
    expect(screen.getByText("Units")).toBeVisible();
    expect(screen.getByText("50")).toBeVisible();
    expect(screen.getByText("Example")).toBeVisible();
  });
  it("formats numeric tooltip headings and returns, including a zero observation", () => {
    render(
      <ChartContainer config={{ rolling: { label: "Annual return" } }}>
        <ChartTooltipContent
          active
          label={0}
          formatHeading={(value) => `Month ${value}`}
          formatValue={(value) => `${value}%`}
          payload={[{ dataKey: "rolling", color: "blue", value: 0 }]}
        />
      </ChartContainer>,
    );
    expect(screen.getByText("Month 0")).toBeInTheDocument();
    expect(screen.getByText("Annual return")).toBeInTheDocument();
    expect(screen.getByText("0%")).toBeInTheDocument();
  });
});
