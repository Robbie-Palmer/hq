import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JobMoveScenarioCharts } from "@/app/_projects/personal-finance-app/components/job-move-scenario-charts";
import type { JobMoveScenarioComparison } from "@/app/_projects/personal-finance-app/domain";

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

vi.mock("recharts", async () => {
  const React = await import("react");
  const WithChildren = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  const XAxis = ({
    tickFormatter,
  }: {
    tickFormatter?: (value: string) => string;
  }) => <span>{tickFormatter?.("2027-01-01")}</span>;
  const YAxis = ({
    tickFormatter,
  }: {
    tickFormatter?: (value: number) => string;
  }) => <span>{tickFormatter?.(1_000)}</span>;
  return {
    Area: () => null,
    AreaChart: WithChildren,
    CartesianGrid: () => null,
    Line: () => null,
    LineChart: WithChildren,
    Legend: WithChildren,
    ReferenceLine: ({ label }: { label?: { value?: string } }) =>
      label?.value == null ? null : <span>{label.value}</span>,
    ResponsiveContainer: WithChildren,
    Tooltip: ({ content }: { content?: ReactNode }) => {
      if (!React.isValidElement(content)) return null;
      return React.cloneElement(
        content as ReactElement<Record<string, unknown>>,
        {
          active: true,
          payload: [
            {
              payload: {
                date: "2027-01-01",
                baseline: 100_000,
                scenario: 120_000,
                target: 310_000,
                mortgageFreeTarget: 250_000,
                scenarioDebt: 12_000,
                cash: 1_000,
                liquid: 2_000,
                illiquid: 3_000,
                unfunded: 4_000,
                liquidGain: 5_000,
                netWorthGain: 6_000,
              },
            },
          ],
        },
      );
    },
    XAxis,
    YAxis,
  };
});

function balance(
  totalBalance: number,
  spendingDrawdown = { cash: 0, liquid: 0, illiquid: 0, unfunded: 0 },
) {
  return {
    cashBalance: 20_000,
    totalBalance,
    liquidBalance: 40_000,
    accessibleRetirementCapital: 60_000,
    pensionCapital: 20_000,
    liquidMonths: 20,
    totalMonths: 50,
    emergencyFundBalance: 10_000,
    emergencyFundMonths: 5,
    spendingDrawdown,
  };
}

function comparison(
  drawdown = false,
  target: number | null = 110_000,
): JobMoveScenarioComparison {
  return {
    scenarioId: "scenario",
    warnings: [],
    compensation: {
      baselineAnnualTakeHomePay: 36_000,
      baselineAnnualPensionContribution: 2_000,
      scenarioAnnualTakeHomePay: 48_000,
      scenarioAnnualEmployeePensionContribution: 4_000,
      scenarioAnnualContractualEmployerPensionContribution: 4_000,
      scenarioAnnualEmployerPensionContribution: 4_000,
      scenarioAnnualEmployerNationalInsuranceSaving: 0,
      scenarioAnnualEmployerNationalInsuranceSavingContribution: 0,
      scenarioAnnualProviderPensionTaxRelief: 0,
      scenarioAnnualFurtherPensionTaxRelief: 0,
      currency: "GBP",
    },
    calculation: { kind: "not-applicable" },
    timeline: [
      {
        date: "2027-01-01",
        baseline: balance(100_000),
        scenario: balance(
          100_000,
          drawdown
            ? { cash: 1_000, liquid: 2_000, illiquid: 3_000, unfunded: 4_000 }
            : undefined,
        ),
      },
      {
        date: "2028-01-01",
        baseline: balance(110_000),
        scenario: balance(130_000),
      },
      {
        date: "2030-01-01",
        baseline: balance(130_000),
        scenario: balance(170_000),
      },
    ],
    milestones: [
      {
        date: "2027-01-01",
        kind: "income-stops",
        label: "Current pay stops",
        detail: "Current pay stops here.",
      },
      {
        date: "2027-01-01",
        kind: "new-role-starts",
        label: "New role starts",
        detail: "New pay starts here.",
      },
    ],
    financialIndependenceTarget: target,
    financialIndependenceDates: {
      baseline: null,
      scenario: "2028-01-01",
    },
  };
}

describe("JobMoveScenarioCharts", () => {
  it("charts growth, combines same-day markers, and filters the visible window", () => {
    render(<JobMoveScenarioCharts comparison={comparison()} currency="GBP" />);

    expect(screen.getByText("Asset growth from the move")).toBeVisible();
    expect(screen.getAllByText("1, 2")).toHaveLength(2);
    expect(screen.getAllByText("Additional net worth")).toHaveLength(2);
    expect(screen.getByText("£6,000")).toBeVisible();

    expect(screen.getByLabelText("Job forecast end")).toHaveAttribute(
      "aria-valuetext",
      "Jan 2030",
    );
  });

  it.each(["2027-01-15", "2028-01-01"])(
    "zooms through retirement on %s or the first non-positive balances",
    (retirementDate) => {
      const job = comparison();
      job.jobLoss = true;
      job.fiComparison = {
        throughDate: "2032-01-01",
        retirementDate,
        currentPath: {
          fullFiDate: null,
          coastFiDate: null,
          fundingGapDate: null,
        },
        jobScenario: {
          fullFiDate: null,
          coastFiDate: null,
          fundingGapDate: null,
        },
      };
      job.forecast = {
        milestones: job.milestones,
        timeline: [100, 10, 0, -20, 2, -5].map((value, index) => ({
          date: `${2027 + index}-01-01`,
          baseline: balance(100),
          scenario: {
            ...balance(value + 10),
            fiCapital: value,
            liquidBalance: 0,
          },
        })),
      };
      render(<JobMoveScenarioCharts comparison={job} currency="GBP" />);
      const end = screen.getByLabelText("Job forecast end");
      expect(end).toHaveAttribute("aria-valuetext", "Jan 2028");
      fireEvent.click(
        screen.getByRole("button", { name: /Zero financial assets/ }),
      );
      expect(end).toHaveAttribute("aria-valuetext", "Jan 2029");
      fireEvent.click(screen.getByRole("button", { name: /Zero net worth/ }));
      expect(end).toHaveAttribute("aria-valuetext", "Jan 2030");
      expect(screen.getByText("Job loss net worth")).toBeVisible();
      fireEvent.click(
        screen.getByRole("button", {
          name: `Retirement · Jan ${retirementDate.slice(0, 4)}`,
        }),
      );
      expect(end).toHaveAttribute("aria-valuetext", "Jan 2028");
      expect(screen.queryByText("Job loss net worth")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Full range" }));
      expect(end).toHaveAttribute("aria-valuetext", "Jan 2032");
      fireEvent.keyDown(screen.getByLabelText("Job forecast start"), {
        key: "ArrowRight",
      });
      expect(screen.getByLabelText("Job forecast start")).toHaveAttribute(
        "aria-valuetext",
        "Jan 2028",
      );
      expect(screen.queryByText("1, 2")).toBeNull();
    },
  );

  it("shows the end of the search when neither threshold is crossed", () => {
    render(
      <JobMoveScenarioCharts
        comparison={{ ...comparison(), jobLoss: true }}
        currency="GBP"
      />,
    );
    expect(
      screen.getByText(/Zero net worth not reached by Jan 2030/),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Zero financial assets/ }),
    ).toBeNull();
  });

  it("charts all drawdown sources and supports an FI path without a target", () => {
    render(
      <JobMoveScenarioCharts
        comparison={comparison(true, null)}
        currency="GBP"
      />,
    );

    expect(screen.getByText("Drawdown funding over time")).toBeVisible();
    expect(screen.getAllByText("Cash reserves used")).toHaveLength(2);
    expect(screen.getByText("£1,000")).toBeVisible();
    expect(screen.getByText("£4,000")).toBeVisible();
    expect(
      screen.getByText(/Set an FI target to add the target line/),
    ).toBeVisible();
  });

  it("shows the falling target and the cost of financing the job-loss gap", () => {
    const job = comparison(true);
    job.scenarioLabel = "Job loss";
    job.mortgageFreeTarget = 250_000;
    const end = job.timeline.at(-1);
    if (!end) throw Error("No timeline");
    end.scenario.shortfallDebt = 12_000;
    const change = vi.fn();
    render(
      <JobMoveScenarioCharts
        onBorrowingRateChange={change}
        comparison={job}
        currency="GBP"
      />,
    );
    const rate = screen.getByLabelText("Annual borrowing rate");
    expect(rate).toHaveValue("7");
    fireEvent.change(rate, { target: { value: "12" } });
    expect(change).toHaveBeenCalledWith(0.12);
    expect(screen.getAllByText("Job loss")).toHaveLength(2);
    expect(screen.getByText(/After payoff it stays at £250,000/)).toBeVisible();
    expect(screen.getByText("£60,000")).toBeVisible();
    expect(screen.getByText("Borrowing deducted")).toBeVisible();
    expect(screen.getByText(/Job loss £12,000/)).toBeVisible();
    expect(screen.getByText(/7% a year before inflation/)).toBeVisible();
  });

  it("omits controls and milestone details when no timeline exists", () => {
    const empty = {
      ...comparison(),
      timeline: [],
      milestones: [],
    };
    render(<JobMoveScenarioCharts comparison={empty} currency="GBP" />);

    expect(screen.queryByLabelText("Job forecast end")).toBeNull();
    expect(screen.queryByText("Forecast milestones")).toBeNull();
  });
});
