import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import { EmergencyFundPlanner } from "@/app/_projects/personal-finance-app/components/emergency-fund-planner";
import {
  AssetTrackerDataSchema,
  analyseEmergencyFund,
  applyEmergencyFundDerivedFacts,
  buildRepository,
  type EmergencyFundAnalysis,
  type EmergencyFundPlanInput,
} from "@/app/_projects/personal-finance-app/domain";
import * as planningChart from "../../components/planning-series-chart";

vi.mock(
  "@/app/_projects/personal-finance-app/components/asset-tracker-provider",
  () => ({
    useAssetTracker: vi.fn(),
  }),
);

const mockUseAssetTracker = vi.mocked(useAssetTracker);
const saveEmergencyFundPlan = vi.fn();

const cashAccount = {
  id: "cash",
  name: "Current account",
  provider: "Example Bank",
  currency: "GBP",
  assetType: "cash",
  liquidity: "cash",
  expectedAnnualReturn: 0,
  isOpen: true,
  latestBalance: 12_000,
};

const cashPolicy = {
  accountId: "cash",
  included: true,
  kind: "cash" as const,
  accessDelayDays: 0,
  capitalRiskRate: 0,
  withdrawalFee: 0,
  protectionGroup: "Example Bank",
};

const savingsAccount = {
  ...cashAccount,
  id: "new-savings",
  name: "New savings account",
};

const emergencyFundFacts = {
  essentialMonthlyExpenditure: 1_000,
  monthlyDebtPayments: 175,
  employmentMonthlyIncome: 4_200,
  monthlySideIncome: 500,
  annualInflationRate: 0.025,
};

const analysis: EmergencyFundAnalysis = {
  monthlyEssentialNeed: 1_000,
  accessibleFunds: 12_000,
  accessibleCoverageMonths: 12,
  sources: [
    {
      accountId: "cash",
      accountName: "Current account",
      included: true,
      exclusionReason: null,
      balance: 12_000,
      effectiveBalance: 12_000,
      protectedBalance: null,
      policy: cashPolicy,
    },
  ],
  selectedDecisionCosts: 45_000,
  unconvertedDecisionCostIds: [],
  policyTargets: [
    {
      months: 6,
      target: 6_000,
      fundingGap: 0,
      availableAboveTarget: 6_000,
    },
    {
      months: 18,
      target: 18_000,
      fundingGap: 6_000,
      availableAboveTarget: 0,
    },
    {
      months: 12,
      target: 12_000,
      fundingGap: 0,
      availableAboveTarget: 0,
    },
  ],
  currentResults: [
    {
      scenarioId: "job-loss",
      scenarioName: "Job loss",
      policyMonths: null,
      startingReserve: 12_000,
      endingReserve: 1_000,
      firstShortfallMonth: null,
      shortfallMonths: 0,
      totalShortfall: 0,
      maximumMonthlyShortfall: 0,
      decisionCostsComplete: true,
      unconvertedDecisionCostIds: [],
      path: Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        date: `2027-${String(index + 1).padStart(2, "0")}-01`,
        reserveBalance: 11_000 - index * 1_000,
        monthlyNeed: 1_000,
        availableIncome: 0,
        decisionCosts: 0,
        uncoveredShortfall: 0,
      })),
    },
  ],
  policyResults: [
    {
      scenarioId: "job-loss",
      scenarioName: "Job loss",
      policyMonths: 6,
      startingReserve: 6_000,
      endingReserve: 0,
      firstShortfallMonth: 7,
      shortfallMonths: 6,
      totalShortfall: 6_000,
      maximumMonthlyShortfall: 1_000,
      decisionCostsComplete: true,
      unconvertedDecisionCostIds: [],
      path: Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        date: `2027-${String(index + 1).padStart(2, "0")}-01`,
        reserveBalance: 0,
        monthlyNeed: 1_000,
        availableIncome: 0,
        decisionCosts: 0,
        uncoveredShortfall: index >= 6 ? 1_000 : 0,
      })),
    },
    {
      scenarioId: "job-loss",
      scenarioName: "Job loss",
      policyMonths: 18,
      startingReserve: 18_000,
      endingReserve: 6_000,
      firstShortfallMonth: null,
      shortfallMonths: 0,
      totalShortfall: 0,
      maximumMonthlyShortfall: 0,
      decisionCostsComplete: true,
      unconvertedDecisionCostIds: [],
      path: Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        date: `2027-${String(index + 1).padStart(2, "0")}-01`,
        reserveBalance: 17_000 - index * 1_000,
        monthlyNeed: 1_000,
        availableIncome: 0,
        decisionCosts: 0,
        uncoveredShortfall: 0,
      })),
    },
  ],
};

function trackerContext(update: Record<string, unknown> = {}) {
  return {
    accountDetails: [cashAccount],
    analyseEmergencyFundDraft: ({
      coverageMonths,
    }: EmergencyFundPlanInput) => ({
      ...analysis,
      policyTargets: analysis.policyTargets.filter(({ months }) =>
        coverageMonths.includes(months),
      ),
      policyResults: analysis.policyResults.filter(
        ({ policyMonths }) =>
          policyMonths != null && coverageMonths.includes(policyMonths),
      ),
    }),
    baseCurrency: "GBP",
    emergencyFundFacts,
    emergencyFundPlans: [],
    financialIndependence: {
      representativeAnnualCurrentExpenditure: 12_000,
    },
    inflation: 0.025,
    saveEmergencyFundPlan,
    ...update,
  } as never;
}

beforeEach(() => {
  saveEmergencyFundPlan.mockReset().mockResolvedValue(undefined);
  mockUseAssetTracker.mockReturnValue(trackerContext());
});

describe("EmergencyFundPlanner", () => {
  it("uses compact axis labels and exact tooltip balances in the household currency", () => {
    mockUseAssetTracker.mockReturnValue(
      trackerContext({ baseCurrency: "EUR" }),
    );
    const chart = vi.spyOn(planningChart, "PlanningSeriesChart");
    try {
      render(<EmergencyFundPlanner />);
      const props = chart.mock.calls.at(-1)?.[0];
      if (!props) throw new Error("Expected the reserve chart");
      expect(props.formatValue(12_000)).toMatch(/^€12k$/i);
      expect(props.formatTooltipValue(12_000.05)).toBe("€12,000.05");
      expect(props.data[0]).toMatchObject({ time: 0, "0": 12_000, "1": 6_000 });
      expect(props.data.at(-1)).toMatchObject({ time: 12, "0": 0, "1": 0 });
    } finally {
      chart.mockRestore();
    }
  });

  it("cycles the chart palette and falls back to the first colour for an unknown series", () => {
    const { planningSeriesColor, PLANNING_SERIES_COLORS } = planningChart;
    const first = planningSeriesColor(0);
    expect(planningSeriesColor(1)).not.toBe(first);
    expect(planningSeriesColor(PLANNING_SERIES_COLORS.length)).toBe(first);
    expect(planningSeriesColor(-1)).toBe(first);
  });

  it("compares current reserves with the chosen target", () => {
    render(<EmergencyFundPlanner />);

    expect(screen.getByText(/£6,000\.00 above target/)).toBeInTheDocument();
    expect(screen.queryByText(/£6,000\.00 short/)).not.toBeInTheDocument();
    const target = screen.getByRole("spinbutton", {
      name: "Reserve target in months",
    });
    fireEvent.change(target, { target: { value: "18" } });
    expect(screen.getByText(/£6,000\.00 short/)).toBeInTheDocument();
    expect(
      screen.queryByText(/£6,000\.00 above target/),
    ).not.toBeInTheDocument();
    fireEvent.change(target, { target: { value: "12" } });
    expect(screen.getByText("On target")).toBeVisible();
    fireEvent.change(target, { target: { value: "18" } });
    expect(
      screen.getByRole("img", {
        name: "Current and target reserve under stress",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("list", { name: "Reserve chart legend" }),
    ).toHaveTextContent("Current reserve");
    const time = screen.getByRole("slider", { name: "Inspect reserve at" });
    fireEvent.change(time, { target: { value: "3" } });
    expect(time).toHaveAttribute("aria-valuetext", "Month 3");
    fireEvent.click(screen.getByText("Reserve assumptions and accounts"));
    expect(screen.queryByText(/income reliability/i)).not.toBeInTheDocument();
    expect(screen.getByText("£4,200/month")).toBeVisible();
    expect(screen.getByText("Active take-home income flows")).toBeVisible();
  });

  it("edits each assumption and persists a reviewed plan", async () => {
    render(<EmergencyFundPlanner />);
    fireEvent.click(screen.getByText("Reserve assumptions and accounts"));
    const changes: Array<[string, string]> = [
      ["Irregular essentials per year", "2400"],
      ["Funds needed within", "5"],
      ["Reserve target in months", "8"],
      ["Missing or uncertain facts", "Childcare, contract renewal"],
      ["Access delay for Current account", "2"],
      ["Potential loss percentage for Current account", "5"],
      ["Withdrawal fee for Current account", "10"],
      ["Duration", "18"],
      ["Employment income lost", "80"],
      ["Side-income delay", "4"],
      ["Unexpected cost", "3000"],
    ];
    for (const [label, value] of changes) {
      fireEvent.change(screen.getByLabelText(label), {
        target: { value },
      });
    }
    fireEvent.click(
      screen.getByLabelText("Use Current account as an emergency reserve"),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Save reserve plan" }),
    );

    expect(saveEmergencyFundPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        essentialMonthlyExpenditure: 1_000,
        annualIrregularEssentialCosts: 2_400,
        monthlyDebtPayments: 175,
        employmentMonthlyIncome: 4_200,
        monthlySideIncome: 500,
        accessNeedDays: 5,
        coverageMonths: [8],
        missingData: ["Childcare", "contract renewal"],
        accountPolicies: [
          expect.objectContaining({
            accountId: "cash",
            included: false,
            accessDelayDays: 2,
            capitalRiskRate: 0.05,
            withdrawalFee: 10,
          }),
        ],
        stressScenarios: [
          expect.objectContaining({
            durationMonths: 18,
            employmentIncomeLossRate: 0.8,
            sideIncomeDelayMonths: 4,
            unexpectedCost: 3_000,
            annualInflationRate: 0.025,
          }),
        ],
      }),
    );
  });

  it("reports persistence errors without asking for regulatory sources", async () => {
    saveEmergencyFundPlan.mockRejectedValueOnce(
      new Error("Storage unavailable"),
    );
    render(<EmergencyFundPlanner />);

    expect(screen.queryByText("Protection limit")).not.toBeInTheDocument();
    expect(screen.queryByText("Source URL")).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Save reserve plan" }),
    );

    expect(await screen.findByText("Something went wrong")).toBeVisible();
  });

  it("preserves unsaved edits and adds policies when tracker data changes", async () => {
    const { rerender } = render(<EmergencyFundPlanner />);
    fireEvent.change(screen.getByLabelText("Irregular essentials per year"), {
      target: { value: "2400" },
    });
    mockUseAssetTracker.mockReturnValue(
      trackerContext({
        accountDetails: [cashAccount, savingsAccount],
        emergencyFundFacts: { ...emergencyFundFacts, monthlySideIncome: 750 },
      }),
    );

    rerender(<EmergencyFundPlanner />);

    expect(screen.getByLabelText("Irregular essentials per year")).toHaveValue(
      2400,
    );
    expect(
      screen.getByLabelText("Use New savings account as an emergency reserve"),
    ).toBeChecked();
    await userEvent.click(
      screen.getByRole("button", { name: "Save reserve plan" }),
    );
    expect(saveEmergencyFundPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        monthlySideIncome: 750,
        annualIrregularEssentialCosts: 2400,
      }),
    );
  });

  it("warns when a selected decision cost cannot be converted", () => {
    const incompleteResult = {
      ...analysis.currentResults[0],
      decisionCostsComplete: false,
      unconvertedDecisionCostIds: ["foreign-decision:payment"],
    };
    mockUseAssetTracker.mockReturnValue(
      trackerContext({
        analyseEmergencyFundDraft: () => ({
          ...analysis,
          unconvertedDecisionCostIds: ["foreign-decision:payment"],
          currentResults: [incompleteResult],
        }),
      }),
    );

    render(<EmergencyFundPlanner />);

    expect(
      screen.getByText(
        /Stress results omit 1 decision cost with missing exchange rates/,
      ),
    ).toBeVisible();
  });

  it("previews and versions all saved targets without discarding any", async () => {
    const { rerender } = render(<EmergencyFundPlanner />);
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [cashAccount],
      analyseEmergencyFundDraft: () => analysis,
      baseCurrency: "GBP",
      emergencyFundFacts,
      emergencyFundPlans: [
        {
          id: "household-emergency-reserves-v2",
          seriesId: "household-emergency-reserves",
          name: "Household emergency reserves",
          version: 2,
          status: "active",
          createdAt: "2026-10-05T12:00:00Z",
          essentialMonthlyExpenditure: 1_000,
          annualIrregularEssentialCosts: 0,
          monthlyDebtPayments: 0,
          employmentMonthlyIncome: 1_000,
          monthlySideIncome: 0,
          accessNeedDays: 7,
          missingData: [],
          coverageMonths: [6, 18],
          accountPolicies: [cashPolicy],
          stressScenarios: [
            {
              id: "job-loss",
              name: "Job loss",
              durationMonths: 12,
              employmentIncomeLossRate: 1,
              sideIncomeDelayMonths: 2,
              unexpectedCost: 0,
              annualInflationRate: 0.025,
            },
          ],
        },
      ],
      financialIndependence: {
        representativeAnnualCurrentExpenditure: 12_000,
      },
      inflation: 0.025,
      saveEmergencyFundPlan,
    } as never);

    rerender(<EmergencyFundPlanner />);
    expect(screen.getByText("Version 2")).toBeVisible();
    const targets = screen.getByLabelText(/Reserve targets in months/);
    expect(targets).toHaveValue("6, 18");
    const save = screen.getByRole("button", { name: "Save as new version" });
    await userEvent.click(save);
    expect(saveEmergencyFundPlan).toHaveBeenCalledWith(
      expect.objectContaining({ coverageMonths: [6, 18] }),
    );
    fireEvent.change(targets, { target: { value: "6, ,18" } });
    expect(save).toBeDisabled();
    fireEvent.change(targets, { target: { value: "4.5,18" } });
    await userEvent.click(save);
    expect(saveEmergencyFundPlan).toHaveBeenLastCalledWith(
      expect.objectContaining({ coverageMonths: [4.5, 18] }),
    );
  });

  it("prevents an invalid target from showing or saving stale results", async () => {
    render(<EmergencyFundPlanner />);
    const target = screen.getByLabelText("Reserve target in months");
    const save = screen.getByRole("button", { name: "Save reserve plan" });
    for (const value of ["", "0", "-1", "121"]) {
      fireEvent.change(target, { target: { value } });
      expect(screen.getByRole("alert")).toHaveTextContent("above zero");
      expect(save).toBeDisabled();
      expect(screen.queryByRole("slider")).toBeNull();
    }
    fireEvent.change(target, { target: { value: "120" } });
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(save);
    expect(saveEmergencyFundPlan).toHaveBeenCalledWith(
      expect.objectContaining({ coverageMonths: [120] }),
    );
  });

  it("keeps uncovered amounts, decision costs and the month within the selected scenario", async () => {
    const job = analysis.currentResults[0];
    if (!job) throw new Error("Expected a job-loss scenario");
    const other = {
      ...job,
      scenarioId: "repair",
      scenarioName: "Repair",
      path: job.path
        .slice(0, 2)
        .map((point) => ({ ...point, decisionCosts: -10 })),
      unconvertedDecisionCostIds: ["a", "b"],
      decisionCostsComplete: false,
    };
    mockUseAssetTracker.mockReturnValue(
      trackerContext({
        analyseEmergencyFundDraft: () => ({
          ...analysis,
          currentResults: [
            {
              ...job,
              path: job.path.map((point) => ({ ...point, decisionCosts: 1 })),
            },
            other,
          ],
        }),
      }),
    );
    render(<EmergencyFundPlanner />);
    const time = screen.getByRole("slider", { name: "Inspect reserve at" });
    expect(screen.getByText(/£12\.00 in net costs/)).toBeVisible();
    expect(screen.getByText(/First shortfall in month 7/)).toBeVisible();
    fireEvent.change(time, { target: { value: "7" } });
    expect(screen.getByText(/£1,000\.00 uncovered this month/)).toBeVisible();
    await userEvent.selectOptions(
      screen.getByLabelText("Stress scenario"),
      "repair",
    );
    expect(screen.getByText(/£20\.00 in net receipts/)).toBeVisible();
    expect(screen.getByText(/omit 2 decision costs/)).toBeVisible();
    expect(screen.queryByText(/First shortfall/)).toBeNull();
    const next = screen.getByRole("slider", { name: "Inspect reserve at" });
    expect(next).toHaveAttribute("aria-valuetext", "Start");
    expect(next).toHaveAttribute("max", "2");
  });

  it.each([
    { monthlyDebtPayments: 500, annualCosts: 0 },
    { monthlyDebtPayments: 0, annualCosts: 6_000 },
  ])(
    "withholds comparisons until spending is known with $monthlyDebtPayments debt and $annualCosts annual costs",
    ({ monthlyDebtPayments, annualCosts }) => {
      const date = "2026-10-01";
      const repository = buildRepository(
        AssetTrackerDataSchema.parse({
          accounts: [{ ...cashAccount, createdAt: date }],
          snapshots: [{ accountId: cashAccount.id, date, balance: 12_000 }],
        }),
      );
      function setSpendingEstimate(essentialMonthlyExpenditure: number | null) {
        const facts = {
          ...emergencyFundFacts,
          essentialMonthlyExpenditure,
          monthlyDebtPayments,
        };
        mockUseAssetTracker.mockReturnValue(
          trackerContext({
            emergencyFundFacts: facts,
            analyseEmergencyFundDraft: (draft: EmergencyFundPlanInput) =>
              analyseEmergencyFund(
                repository,
                applyEmergencyFundDerivedFacts(draft, facts),
                date,
              ),
          }),
        );
      }
      setSpendingEstimate(null);
      const { rerender } = render(<EmergencyFundPlanner />);
      fireEvent.change(screen.getByLabelText("Irregular essentials per year"), {
        target: { value: String(annualCosts) },
      });
      expect(
        screen.getByText(/Coverage needs a spending estimate/),
      ).toBeVisible();
      expect(
        screen.queryByText(/above target|Covers 24|6-month target/),
      ).toBeNull();
      const legend = screen.getByRole("list", { name: "Reserve chart legend" });
      expect(legend).toHaveTextContent(/^Current reserve$/);

      setSpendingEstimate(0);
      rerender(<EmergencyFundPlanner />);
      expect(screen.getByText(/£9,000\.00 above target/)).toBeVisible();
      expect(legend).toHaveTextContent("6-month target");
    },
  );

  it("does not present zero target balances as available surplus without a spending basis", () => {
    mockUseAssetTracker.mockReturnValue(
      trackerContext({
        analyseEmergencyFundDraft: () => ({
          ...analysis,
          accessibleCoverageMonths: null,
          monthlyEssentialNeed: 0,
        }),
      }),
    );
    render(<EmergencyFundPlanner />);
    expect(
      screen.getByText(/Coverage needs a spending estimate/),
    ).toBeVisible();
    expect(
      screen.getByRole("list", { name: "Reserve chart legend" }),
    ).not.toHaveTextContent("month target");
  });

  it("hides the chart for an empty set of stress paths", () => {
    mockUseAssetTracker.mockReturnValue(
      trackerContext({
        analyseEmergencyFundDraft: () => ({
          ...analysis,
          currentResults: [],
          policyResults: [],
        }),
      }),
    );
    render(<EmergencyFundPlanner />);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByText(/accessible today/)).toBeVisible();
  });

  it("keeps the shared reserve plan out of a member scope", () => {
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [cashAccount],
      analyseEmergencyFundDraft: () => analysis,
      baseCurrency: "GBP",
      emergencyFundFacts,
      emergencyFundPlans: [],
      financialIndependence: {
        representativeAnnualCurrentExpenditure: 12_000,
      },
      household: { activeScope: { kind: "member", memberId: "alex" } },
      inflation: 0.025,
      saveEmergencyFundPlan,
    } as never);

    render(<EmergencyFundPlanner />);

    expect(
      screen.getByText(/Switch the account scope to Household/),
    ).toBeVisible();
  });
});
