import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LifetimeTimeline } from "../../components/lifetime-timeline";
import * as chart from "../../components/planning-series-chart";

import * as lifetime from "../../domain/lifetime";
import {
  projectRetirementCapital,
  type RetirementCapitalAccount,
  type RetirementCapitalScenario,
} from "../../domain/retirementCapital";
import { targetAtStop } from "../../domain/retirementTarget";

const cash: RetirementCapitalAccount = {
  id: "cash",
  name: "Savings",
  provider: "Bank",
  balance: 1000,
  assetType: "cash",
  taxWrapper: "isa",
  expectedAnnualReturn: 0,
};
const pension = {
  ...cash,
  id: "pot",
  name: "Work pension",
  assetType: "stocks",
  taxWrapper: "pension",
  balance: 5000,
  accessPolicy: {
    accessibleFromDate: "2026-03-01",
    accessDelayMonths: 0,
    withdrawalFeeRate: 0,
    taxTreatment: { kind: "fixed-rate", rate: 0.2 },
    canFundOrdinarySpending: true,
  },
} satisfies RetirementCapitalAccount;
const loan: RetirementCapitalAccount = {
  ...cash,
  assetType: "mortgage",
  id: "loan",
  name: "Home loan",
  balance: -100,
};
const home: RetirementCapitalAccount = {
  ...cash,
  assetType: "property",
  id: "home",
  name: "Flat",
  balance: 10000,
};
const assumption = {
  id: "central",
  name: "Central",
  annualInflation: 0.1,
  annualReturn: 0,
  annualSpendingChange: 0,
  annualFeeRate: 0,
  longevityYears: 30,
  earlyReturnShock: 0,
  earlyReturnShockYears: 0,
};

function explore() {
  fireEvent.click(
    screen.getByRole("button", { name: "Explore monthly balances" }),
  );
}

function comparison(
  overrides: Partial<RetirementCapitalScenario> = {},
  workChangeDate = "2026-03-01",
) {
  const scenario: RetirementCapitalScenario = {
    id: "plan",
    label: "Central",
    startDate: "2026-01-31",
    endDate: "2027-01-31",
    openingSnapshot: true,
    annualSpending: 12000,
    accounts: [cash, pension, loan],
    withdrawalOrder: ["cash", "pot"],
    mortgagePayments: [
      {
        date: "2026-02-08",
        accountId: "loan",
        principal: 100,
        interest: 0,
        fees: 0,
      },
    ],
    ...overrides,
  };
  return {
    centralForecast: {
      scenario,
      forecast: projectRetirementCapital(scenario),
      assumption,
    },
    workChangeDate,
  };
}
function inspect() {
  return screen.getByRole("slider", { name: "Inspect household month" });
}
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Lifetime balances", () => {
  it("uses the first statement after a mid-period stop, preserves the earlier gap and shows gross pension withdrawals", () => {
    render(<LifetimeTimeline currency="GBP" comparison={comparison()} />);
    explore();
    expect(inspect()).toHaveAttribute("aria-valuetext", "31 Mar 2026");
    expect(
      screen.getByRole("button", {
        name: "31 Mar 2026 · Stop work, Work pension available",
      }),
    ).toBeVisible();
    fireEvent.click(screen.getByText(/How the month was funded/));
    expect(
      screen.getByText("Withdrawal tax").nextElementSibling,
    ).toHaveTextContent("£250.00");
    const row = screen.getByRole("row", { name: /Work pension/ });
    expect(
      within(row)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual([
      "£5,000.00",
      "£0.00",
      "£0.00",
      "£0.00",
      "£0.00",
      "£1,250.00",
      "£3,750.00",
    ]);
    fireEvent.click(
      screen.getByRole("button", {
        name: "28 Feb 2026 · First shortfall, Home loan paid off",
      }),
    );
    expect(inspect()).toHaveValue("1");
    expect(
      screen.getByText("Unfunded spending").nextElementSibling,
    ).toHaveTextContent("£100.00");
    expect(screen.getByText("8 Feb 2026 · Mortgage")).toBeVisible();
    expect(screen.getByRole("row", { name: /Home loan/ })).toHaveTextContent(
      "-£100.00",
    );
    fireEvent.change(inspect(), { target: { value: "0" } });
    expect(screen.getByText("Opening balances · 31 Jan 2026")).toBeVisible();
    expect(screen.queryByText("Net income")).toBeNull();
  });

  it("discounts the chart and summary and preserves absolute statement indices when zooming", () => {
    const plot = vi.spyOn(chart, "PlanningSeriesChart");
    const model = comparison(
      {
        annualSpending: 0,
        mortgagePayments: [],
        accounts: [cash, home, loan],
        withdrawalOrder: ["cash"],
      },
      "2028-01-01",
    );
    const { rerender } = render(
      <LifetimeTimeline comparison={model} currency="USD" />,
    );
    explore();
    expect(inspect()).toHaveValue("12");
    expect(screen.getByText(/after the last statement/)).toBeVisible();
    expect(
      screen.getByText("Property value").nextElementSibling,
    ).toHaveTextContent("$9,091");
    expect(screen.queryByText("Locked pension")).toBeNull();
    const start = screen.getByRole("slider", {
      name: "Lifetime forecast start",
    });
    start.focus();
    fireEvent.keyDown(start, { key: "ArrowRight" });
    const props = plot.mock.calls.at(-1)?.[0];
    if (!props) throw new Error("Missing balance chart");
    expect(props.selected).toBe(12);
    expect(props.data[0]?.time).toBe(1);
    expect(props.data.at(-1)?.debt).toBeCloseTo(-100 / 1.1);
    expect(props.timeLabel(1)).toBe("Feb 2026");
    expect(props.timeLabel(-1)).toBe("");
    expect(props.formatValue(12000)).toMatch(/12k/i);
    expect(props.formatTooltipValue(22.5)).toContain("22.50");
    fireEvent.click(screen.getByText(/How the month was funded/));
    expect(screen.getByRole("row", { name: /Flat/ })).toHaveTextContent(
      "$10,000.00",
    );
    fireEvent.change(inspect(), { target: { value: "9" } });
    rerender(
      <LifetimeTimeline
        comparison={comparison({ endDate: "2026-05-31" })}
        currency="USD"
      />,
    );
    expect(inspect()).toHaveValue("4");
    fireEvent.click(screen.getByRole("button", { name: /First shortfall/ }));
    expect(inspect()).toHaveAttribute("min", "0");
    expect(inspect()).toHaveValue("1");
  });

  it("lists released equity and dated receipts on their actual dates and keeps loan settlement separate", () => {
    const model = comparison({
      accounts: [cash, home, loan],
      withdrawalOrder: ["cash"],
      mortgagePayments: [],
      annualSpending: 0,
      housingReleases: [
        {
          id: "sale",
          date: "2026-02-05",
          sourcePropertyAccountId: "home",
          destinationAccountId: "cash",
          grossProceeds: 10000,
          retainedHousingValue: 1000,
          tax: 50,
          fees: 100,
          liabilitySettlements: [{ accountId: "loan", amount: 100 }],
        },
      ],
      plannedFlows: [
        { label: "Bonus", date: "2026-02-10", accountId: "cash", amount: 300 },
      ],
    });
    render(<LifetimeTimeline comparison={model} currency="GBP" />);
    explore();
    fireEvent.click(
      screen.getByRole("button", {
        name: /Home equity released, Home loan paid off/,
      }),
    );
    fireEvent.click(screen.getByText(/How the month was funded/));
    expect(
      screen.getByText("5 Feb 2026 · Home equity released").nextElementSibling,
    ).toHaveTextContent("£8,750.00");
    expect(
      screen.getByText("10 Feb 2026 · Bonus").nextElementSibling,
    ).toHaveTextContent("£300.00");
    expect(screen.getByRole("row", { name: /Savings/ })).toHaveTextContent(
      "£10,050.00",
    );
    expect(lifetime.lifetimeTimeline(model).data[0]?.property).toBe(10000);
  });

  it("identifies income that has nowhere to go and hides the chart on request", () => {
    const model = comparison({
      accounts: [pension],
      withdrawalOrder: ["pot"],
      mortgagePayments: [],
      incomeStreams: [
        {
          id: "pay",
          name: "Pay",
          ownerId: "primary",
          kind: "other",
          amount: 1200,
          amountBasis: "net",
          frequency: "monthly",
          currency: "GBP",
          startDate: "2026-02-01",
          inflation: { kind: "level" },
          provenance: { kind: "manual-estimate" },
          taxTreatment: { kind: "already-net" },
          interactingBenefits: [],
        },
      ],
    });
    render(<LifetimeTimeline comparison={model} currency="GBP" />);
    expect(
      screen.getByText(/All spending covered through 31 Jan 2027/),
    ).toBeVisible();
    explore();
    fireEvent.click(screen.getByText(/How the month was funded/));
    expect(screen.queryByText("Covering projected shortfalls")).toBeNull();
    expect(
      screen.getByText(/surplus income with no destination/),
    ).toHaveTextContent(
      "£2,280.10 in today’s money. It cannot cover later bills.",
    );
    expect(screen.getByText(/Surplus without a destination/)).toHaveTextContent(
      "£200.00",
    );
    expect(screen.getByRole("row", { name: /Work pension/ })).toHaveTextContent(
      "£5,000.00",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Hide monthly balances" }),
    );
    expect(screen.queryByText(/How the month was funded/)).toBeNull();
  });

  it("keeps a missing closing balance unavailable when it becomes the next opening balance", () => {
    const model = comparison();
    const february = model.centralForecast.forecast.points[1];
    if (!february) throw new Error("Expected a February statement");
    delete february.statement.balances.cash;
    render(<LifetimeTimeline comparison={model} currency="GBP" />);
    explore();
    fireEvent.click(screen.getByText(/How the month was funded/));
    const cells = () =>
      within(screen.getByRole("row", { name: /Savings/ })).getAllByRole("cell");
    expect(cells()[0]).toHaveTextContent("Unavailable");
    expect(cells().at(-1)).toHaveTextContent("£0.00");
    fireEvent.change(inspect(), { target: { value: "1" } });
    expect(cells()[0]).toHaveTextContent("£1,000.00");
    expect(cells().at(-1)).toHaveTextContent("Unavailable");
  });

  it("does not pair the selected statement with another month’s chart values", () => {
    const model = comparison();
    const timeline = lifetime.lifetimeTimeline(model);
    vi.spyOn(lifetime, "lifetimeTimeline").mockReturnValue({
      ...timeline,
      data: timeline.data.slice(0, 2),
    });
    render(<LifetimeTimeline comparison={model} currency="GBP" />);
    explore();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Balances are unavailable for this statement.",
    );
    expect(screen.queryByText(/How the month was funded/)).toBeNull();
  });

  it("omits the explorer without a statement", () => {
    const model = comparison();
    model.centralForecast.forecast.points = [];
    const { container } = render(
      <LifetimeTimeline comparison={model} currency="GBP" />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("Lifetime funding summary", () => {
  it("links the discounted first gap to the projected statement even when it predates stopping", () => {
    render(<LifetimeTimeline comparison={comparison()} currency="GBP" />);
    explore();
    expect(
      screen.getByText("First monthly shortfall").nextElementSibling,
    ).toHaveTextContent("£99.21");
    expect(
      screen.getByText(/Lowest available from stopping/).nextElementSibling,
    ).toHaveTextContent("30 Jun 2026");
    fireEvent.click(
      screen.getByRole("button", { name: /Inspect First monthly shortfall/ }),
    );
    expect(inspect()).toHaveValue("1");
    fireEvent.click(screen.getByText(/How the month was funded/));
    expect(
      screen.getByText("Unfunded spending").nextElementSibling,
    ).toHaveTextContent("£100.00");
  });

  it("separates the opening snapshot from the low before a March unlock and clears the zoom on jump", () => {
    const model = comparison({ annualSpending: 0 }, "2026-01-31");
    render(<LifetimeTimeline comparison={model} currency="GBP" />);
    explore();
    expect(
      screen.getByText("Available at the start").nextElementSibling,
    ).toHaveTextContent("£1,000.00");
    const bridge = screen.getByText(
      /Lowest available .*before pension access on 1 Mar 2026/,
    );
    expect(bridge.nextElementSibling).toHaveTextContent("£892.88");
    expect(bridge.nextElementSibling).toHaveTextContent("28 Feb 2026");
    const start = screen.getByRole("slider", {
      name: "Lifetime forecast start",
    });
    fireEvent.keyDown(start, { key: "ArrowRight" });
    expect(inspect()).toHaveAttribute("min", "1");
    fireEvent.click(
      screen.getByRole("button", { name: /Inspect Available at the start/ }),
    );
    expect(inspect()).toHaveAttribute("min", "0");
    expect(inspect()).toHaveValue("0");
  });

  it("does not infer a bridge balance when retirement and access fall between the same statements", () => {
    const model = comparison({ annualSpending: 0 }, "2026-02-28");
    const { rerender } = render(
      <LifetimeTimeline comparison={model} currency="GBP" />,
    );
    explore();
    expect(
      screen.getByText(/Available on the last statement/).nextElementSibling,
    ).toHaveTextContent("31 Jan 2026");
    expect(
      screen.getByText(/Lowest available .*before pension access/)
        .nextElementSibling,
    ).toHaveTextContent("28 Feb 2026");
    const earlier = comparison(
      {
        annualSpending: 0,
        accounts: [
          cash,
          loan,
          {
            ...pension,
            accessPolicy: {
              ...pension.accessPolicy,
              accessibleFromDate: "2026-02-28",
            },
          },
        ],
      },
      "2026-02-15",
    );
    rerender(<LifetimeTimeline comparison={earlier} currency="GBP" />);
    expect(
      screen.getByText("No monthly statement in this period"),
    ).toBeVisible();
    expect(
      screen.getByText("Lowest available across all months"),
    ).toBeVisible();
  });

  it("limits the low to the forecast when the next pension unlock is later", () => {
    const model = comparison(
      { annualSpending: 0, endDate: "2026-02-28" },
      "2026-02-15",
    );
    render(<LifetimeTimeline comparison={model} currency="GBP" />);
    explore();
    expect(
      screen.getByText(
        /Lowest available from stopping through the final statement/,
      ).nextElementSibling,
    ).toHaveTextContent("28 Feb 2026");
    expect(screen.queryByText("Lowest available across all months")).toBeNull();
  });
});

describe("Retirement reserve estimates", () => {
  const empty = {
    accounts: [{ ...cash, balance: 0 }],
    annualSpending: 0,
    withdrawalOrder: ["cash"],
    mortgagePayments: [],
    endDate: "2026-04-30",
  };
  const bill = { accountId: "cash", label: "Bill" };

  it.each([1200.04, 1200.02, 1200.06])(
    "retains fractional monthly spending for a full year of £%s",
    (annualSpending) => {
      const model = comparison({
        ...empty,
        annualSpending,
        endDate: "2027-01-31",
      });
      model.centralForecast.assumption = { ...assumption, annualInflation: 0 };
      expect(lifetime.lifetimeTimeline(model).reserve).toEqual({
        cash: annualSpending,
        monthly: 100.01,
      });
    },
  );

  it("keeps a fractional gap due before the first deposit on its original deadline", () => {
    const model = comparison({
      ...empty,
      accounts: [{ ...cash, balance: 9.996 }],
      plannedFlows: [
        { ...bill, date: "2026-02-15", amount: -10 },
        { ...bill, date: "2026-02-28", amount: -50 },
      ],
    });
    model.centralForecast.assumption = { ...assumption, annualInflation: 0 };
    expect(lifetime.lifetimeTimeline(model).reserve).toEqual({
      cash: 50.01,
      monthly: null,
    });
  });

  it("saves unused deposits but cannot use the March deposit for a mid-March bill", () => {
    const model = comparison({
      ...empty,
      plannedFlows: [
        { ...bill, date: "2026-02-28", amount: -50 },
        { ...bill, date: "2026-03-15", amount: -100 },
        { ...bill, date: "2026-04-30", amount: -30 },
      ],
    });
    model.centralForecast.assumption = { ...assumption, annualInflation: 0 };
    render(<LifetimeTimeline comparison={model} currency="GBP" />);
    expect(screen.queryByText("Covering projected shortfalls")).toBeNull();
    explore();
    expect(
      screen.getByText("Covering projected shortfalls").nextElementSibling,
    ).toHaveTextContent(
      "£180.00 on 31 Jan 2026 or £150.00 a month in today’s money from 28 Feb 2026 through the final statement",
    );
  });

  it("compares every deadline and rounds up a recurring deposit to the penny", () => {
    const model = comparison({
      ...empty,
      plannedFlows: [
        { ...bill, date: "2026-02-28", amount: -10 },
        { ...bill, date: "2026-04-30", amount: -90 },
      ],
    });
    model.centralForecast.assumption = { ...assumption, annualInflation: 0 };
    expect(lifetime.lifetimeTimeline(model).reserve).toEqual({
      cash: 100,
      monthly: 33.34,
    });
  });

  it("discounts each draw and flags a second bill due before the first deposit", () => {
    const model = comparison({
      ...empty,
      accounts: [{ ...cash, balance: 50 }],
      plannedFlows: [
        { ...bill, date: "2026-02-01", amount: -50 },
        { ...bill, date: "2026-02-08", amount: -100 },
        { ...bill, date: "2026-02-28", amount: -100 },
      ],
    });
    render(<LifetimeTimeline comparison={model} currency="USD" />);
    explore();
    const estimate = screen.getByText(
      "Covering projected shortfalls",
    ).nextElementSibling;
    expect(estimate).toHaveTextContent("$199.21 on 31 Jan 2026");
    expect(estimate).toHaveTextContent(
      "Monthly deposits alone would start too late to cover every bill.",
    );
  });

  it("pays missing principal once even if a sale later settles the outstanding mortgage", () => {
    const model = comparison({
      ...empty,
      accounts: [...empty.accounts, home, loan],
      mortgagePayments: [
        {
          date: "2026-02-08",
          accountId: "loan",
          principal: 100,
          interest: 0,
          fees: 0,
        },
      ],
      housingReleases: [
        {
          id: "sale",
          date: "2026-03-05",
          sourcePropertyAccountId: "home",
          destinationAccountId: "cash",
          grossProceeds: 10000,
          retainedHousingValue: 0,
          tax: 0,
          fees: 0,
          liabilitySettlements: [{ accountId: "loan", amount: 100 }],
        },
      ],
      plannedFlows: [{ ...bill, date: "2026-03-12", amount: -10000 }],
    });
    expect(lifetime.lifetimeTimeline(model).reserve).toEqual({
      cash: 100,
      monthly: null,
    });
    expect(
      model.centralForecast.forecast.points.map(
        (point) => point.spendingShortfall,
      ),
    ).toEqual([0, 100, 100, 0]);
  });
});

describe("Financial independence at retirement", () => {
  const start = "2026-01-31";
  const debt = {
    ...loan,
    id: "card",
    assetType: "debt" as const,
    balance: -200,
  };
  const payment = { date: "2026-02-28", principal: 100, interest: 10, fees: 5 };

  it("counts locked savings and subtracts debts without schedules, excluding the home", () => {
    const model = comparison(
      {
        accounts: [cash, pension, loan, home, debt],
        mortgagePayments: undefined,
      },
      start,
    );
    expect(targetAtStop(model, 0.04)).toEqual({
      date: start,
      capital: 5700,
      mortgage: 0,
      annual: 12000,
      target: 300000,
    });
  });

  it("keeps unscheduled debt when later instalments belong to another loan", () => {
    const model = comparison(
      {
        accounts: [
          cash,
          pension,
          loan,
          { ...loan, id: "second", balance: -500 },
          debt,
        ],
        mortgagePayments: [
          { ...payment, accountId: "loan", date: "2026-02-01" },
          { ...payment, accountId: "card", date: "2029-01-01" },
          { ...payment, date: "2029-01-01" },
        ],
      },
      start,
    );
    expect(targetAtStop(model, 0.04)).toMatchObject({
      capital: 5300,
      mortgage: 115,
    });
  });

  it("uses the last balance before stopping, including real spending growth but excluding one-off bills from the budget", () => {
    const model = comparison(
      {
        annualSpending: 1200,
        annualSpendingGrowthRate: 0.155,
        accounts: [{ ...cash, balance: 10000 }],
        withdrawalOrder: ["cash"],
        endDate: "2027-02-28",
        mortgagePayments: [],
        plannedFlows: [
          {
            accountId: "cash",
            label: "Trip",
            date: "2027-01-31",
            amount: -1100,
          },
        ],
      },
      "2027-02-28",
    );
    model.centralForecast.assumption = {
      ...assumption,
      annualSpendingChange: 0.05,
    };
    expect(targetAtStop(model, 0.04)).toEqual({
      date: "2027-01-31",
      capital: 6924.52,
      annual: 1260,
      mortgage: 0,
      target: 31500,
    });
    model.workChangeDate = "2027-02-01";
    expect(targetAtStop(model, 0.04)?.date).toBe("2027-01-31");
  });

  it("keeps a valuation-day instalment but drops charges already reflected in the starting balance", () => {
    const model = comparison(
      {
        annualSpending: 0,
        mortgagePayments: [
          { ...payment, date: start, principal: 10 },
          { ...payment, principal: 50 },
          { ...payment, date: "2026-03-15" },
        ],
      },
      start,
    );
    model.centralForecast.assumption = { ...assumption, annualInflation: 0 };
    expect(targetAtStop(model, 0.04)).toMatchObject({
      capital: 6000,
      mortgage: 145,
    });
    model.workChangeDate = "2026-03-15";
    expect(targetAtStop(model, 0.04)).toMatchObject({
      capital: 5910,
      mortgage: 55,
    });
  });

  it("prices later instalments at the last available statement and stops at payoff", () => {
    const model = comparison(
      {
        endDate: "2026-02-28",
        annualSpending: 0,
        mortgagePayments: [
          { ...payment, date: "2027-02-28" },
          { ...payment, date: "2027-02-15", principal: 40 },
          { ...payment, date: "2027-03-31" },
        ],
      },
      start,
    );
    expect(targetAtStop(model, 0.04)?.mortgage).toBe(
      Number((55 / 1.1 + 75 / 1.1 ** (13 / 12)).toFixed(2)),
    );
  });

  it("removes payments cancelled by a sale inside and beyond the forecast", () => {
    const model = comparison(
      {
        accounts: [cash, pension, home, loan],
        mortgagePayments: [payment, { ...payment, date: "2029-01-31" }],
        housingReleases: [
          {
            id: "sale",
            date: "2026-02-01",
            sourcePropertyAccountId: "home",
            destinationAccountId: "cash",
            grossProceeds: 10000,
            retainedHousingValue: 0,
            tax: 0,
            fees: 0,
            liabilitySettlements: [{ accountId: "loan", amount: 100 }],
          },
        ],
      },
      start,
    );
    expect(targetAtStop(model, 0.04)).toMatchObject({
      capital: 6000,
      mortgage: 0,
    });
    // Dropping a settled loan from the closing balances must also leave it paid off.
    const last = model.centralForecast.forecast.points.at(-1);
    if (!last) throw new Error("Missing closing statement");
    delete last.statement.balances.loan;
    expect(targetAtStop(model, 0.04)?.mortgage).toBe(0);
  });

  it("omits comparisons without a qualifying balance, a stop in range or a valid rate", () => {
    const model = comparison();
    expect(targetAtStop(model, 0)).toBeNull();
    expect(targetAtStop(model, 1.1)).toBeNull();
    model.workChangeDate = "2027-02-01";
    expect(targetAtStop(model, 0.04)).toBeNull();
    model.workChangeDate = "2025-12-31";
    expect(targetAtStop(model, 0.04)).toBeNull();
  });
});
