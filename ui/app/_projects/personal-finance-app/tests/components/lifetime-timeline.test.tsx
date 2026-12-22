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

const cash: RetirementCapitalAccount = {
  id: "cash",
  name: "Savings",
  provider: "Bank",
  balance: 1000,
  assetType: "cash",
  taxWrapper: "isa",
  expectedAnnualReturn: 0,
};
const pension: RetirementCapitalAccount = {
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
};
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
  const forecast = projectRetirementCapital({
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
  });
  return {
    centralForecast: {
      forecast,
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

  it("discounts the chart only and preserves absolute statement indices when zooming", () => {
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
