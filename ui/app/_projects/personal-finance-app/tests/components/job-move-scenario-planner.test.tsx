import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { addMonths, format, parseISO } from "date-fns";
import * as consultancy from "personal-finance-contracts/consultancy-comparison";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import { JobMoveScenarioPlanner } from "@/app/_projects/personal-finance-app/components/job-move-scenario-planner";
import { todayIsoDate } from "@/app/_projects/personal-finance-app/lib";
import { ConsultancyComparisonPanel } from "../../components/consultancy-comparison";
import type { JobMoveScenario } from "../../domain";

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

vi.mock(
  "@/app/_projects/personal-finance-app/components/asset-tracker-provider",
  () => ({
    useAssetTracker: vi.fn(),
  }),
);

const mockUseAssetTracker = vi.mocked(useAssetTracker);
const saveConsultancyComparison = vi.fn().mockResolvedValue(undefined);
const saveJobMoveScenario = vi.fn().mockResolvedValue(undefined);
const duplicateJobMoveScenario = vi.fn().mockResolvedValue(undefined);
const deleteJobMoveScenario = vi.fn().mockResolvedValue(undefined);

function trackerValue() {
  return {
    accountDetails: [
      {
        id: "current",
        name: "Current account",
        currency: "GBP",
        assetType: "cash",
        isOpen: true,
      },
      {
        id: "pension",
        name: "Workplace pension",
        currency: "GBP",
        assetType: "stocks",
        isOpen: true,
      },
    ],
    baseCurrency: "GBP",
    valuationDate: "2026-01-01",
    household: {
      members: [
        { id: "primary", displayName: "Alex" },
        { id: "partner", displayName: "Sam" },
      ],
      activeScope: { kind: "household" },
    },
    recurringFlowOwnership: {
      salary: { kind: "personal", memberId: "primary" },
      "partner-salary": { kind: "personal", memberId: "partner" },
    },
    recurringFlows: [
      {
        id: "salary",
        name: "Salary",
        toAccountId: "current",
        amount: 3_000,
        currency: "GBP",
        frequency: "monthly",
        startDate: "2025-01-01",
        compensationKind: "takeHomeIncome",
      },
      {
        id: "partner-salary",
        name: "Partner salary",
        toAccountId: "current",
        amount: 2_500,
        currency: "GBP",
        frequency: "monthly",
        startDate: "2025-01-01",
        compensationKind: "takeHomeIncome",
      },
    ],
    futureCashFlows: [
      {
        id: "redundancy-cash",
        name: "Employer-confirmed net redundancy cash",
      },
    ],
    jobMoveScenarios: [
      {
        id: "offer",
        name: "Product lead offer",
        householdMemberId: "primary",
        employmentStatus: "employed",
        transitionDate: "2026-02-01",
        roleStartDate: "2026-03-01",
        employer: "Northstar",
        baseGrossPay: 80_000,
        variableGrossPay: 5_000,
        payFrequency: "monthly",
        currency: "GBP",
        jurisdiction: "England",
        employeePensionRate: 0.05,
        employeePensionMethod: "salarySacrifice",
        employeePensionBasis: "grossPay",
        employerPensionRate: 0.05,
        employerPensionBasis: "grossPay",
        annualEmployerNationalInsuranceSaving: 850,
        annualEmployerNationalInsuranceSavingContribution: 425,
        annualTakeHomeOverride: 55_000,
        annualSpendingOverride: 42_000,
        destinationAccountId: "current",
        pensionAccountId: "pension",
        replacedRecurringFlowIds: ["salary"],
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ],
    financialIndependence: {
      representativeAnnualExpenditure: 42_000,
      spendingBasis: { kind: "reconciled" },
    },
    solveReplacementIncomeThresholds: vi.fn().mockReturnValue([]),
    compareJobMoveScenario: vi.fn().mockReturnValue({
      scenarioId: "offer",
      warnings: [],
      compensation: {
        baselineAnnualTakeHomePay: 36_000,
        baselineAnnualPensionContribution: 2_000,
        scenarioAnnualTakeHomePay: 48_000,
        scenarioAnnualEmployeePensionContribution: 4_250,
        scenarioAnnualContractualEmployerPensionContribution: 4_250,
        scenarioAnnualEmployerPensionContribution: 4_675,
        scenarioAnnualEmployerNationalInsuranceSaving: 850,
        scenarioAnnualEmployerNationalInsuranceSavingContribution: 425,
        scenarioAnnualProviderPensionTaxRelief: 0,
        scenarioAnnualFurtherPensionTaxRelief: 0,
        currency: "GBP",
      },
      calculation: {
        kind: "tax-derived",
        taxYear: "2026-27",
        calculationVersion: "historical-salary-v2",
        ruleDatasetVersion: "2026.10.4",
      },
      timeline: [
        {
          date: "2026-01-01",
          baseline: {
            cashBalance: 12_000,
            totalBalance: 70_000,
            liquidBalance: 30_000,
            liquidMonths: 12,
            totalMonths: 28,
            emergencyFundBalance: 12_000,
            emergencyFundMonths: 6,
            spendingDrawdown: {
              cash: 0,
              liquid: 0,
              illiquid: 0,
              unfunded: 0,
            },
          },
          scenario: {
            cashBalance: 12_000,
            totalBalance: 70_000,
            liquidBalance: 30_000,
            liquidMonths: 12,
            totalMonths: 28,
            emergencyFundBalance: 12_000,
            emergencyFundMonths: 6,
            spendingDrawdown: {
              cash: 0,
              liquid: 0,
              illiquid: 0,
              unfunded: 0,
            },
          },
        },
        {
          date: "2031-01-01",
          baseline: {
            cashBalance: 30_000,
            totalBalance: 100_000,
            liquidBalance: 50_000,
            liquidMonths: 20,
            totalMonths: 40,
            emergencyFundBalance: 12_000,
            emergencyFundMonths: 6,
            spendingDrawdown: {
              cash: 2_000,
              liquid: 0,
              illiquid: 0,
              unfunded: 0,
            },
          },
          scenario: {
            cashBalance: 20_000,
            totalBalance: 130_000,
            liquidBalance: 60_000,
            liquidMonths: 24,
            totalMonths: 52,
            emergencyFundBalance: 16_000,
            emergencyFundMonths: 8,
            spendingDrawdown: {
              cash: 0,
              liquid: 0,
              illiquid: 0,
              unfunded: 0,
            },
          },
        },
      ],
      milestones: [
        {
          date: "2026-02-01",
          kind: "income-stops",
          label: "Current pay stops",
          detail: "Selected pay and pension flows stop from this date.",
        },
      ],
      financialIndependenceTarget: 120_000,
      fiComparison: {
        throughDate: "2056-01-01",
        retirementDate: "2046-01-01",
        currentPath: {
          fullFiDate: "2036-08-01",
          coastFiDate: "2032-08-01",
          fundingGapDate: null,
        },
        jobScenario: {
          fullFiDate: "2030-06-01",
          coastFiDate: "2029-04-01",
          fundingGapDate: null,
        },
      },
      financialIndependenceDates: {
        baseline: null,
        scenario: "2030-06-01",
      },
    }),
    saveConsultancyComparison,
    saveJobMoveScenario,
    duplicateJobMoveScenario,
    deleteJobMoveScenario,
  } as unknown as ReturnType<typeof useAssetTracker>;
}

describe("JobMoveScenarioPlanner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAssetTracker.mockReturnValue(trackerValue());
  });

  it("matches paid time off by default and saves an explicit contractor override", async () => {
    const user = userEvent.setup();
    render(<JobMoveScenarioPlanner />);

    const paidWeeks = screen.getByLabelText("Paid weeks off in salaried role");
    const unpaidWeeks = screen.getByLabelText("Unpaid weeks off contracting");
    const match = screen.getByRole("checkbox", {
      name: "Match the salaried role’s time off",
    });
    expect(match).toBeChecked();
    expect(unpaidWeeks).toHaveAttribute("readonly");
    await user.type(screen.getByLabelText("Day rate (£, before VAT)"), "500");
    await user.type(paidWeeks, "6");
    expect(unpaidWeeks).toHaveValue(6);
    expect(screen.getByText("230 billable days")).toBeVisible();
    expect(screen.getByText("£115,000 invoiced")).toBeVisible();

    await user.click(match);
    await user.clear(unpaidWeeks);
    await user.type(unpaidWeeks, "8");
    expect(screen.getByText("220 billable days")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save comparison" }));
    expect(saveConsultancyComparison).toHaveBeenCalledWith({
      id: "offer",
      localDatasetId: undefined,
      expectedUpdatedAt: "2026-01-01T00:00:00Z",
      comparison: expect.objectContaining({
        salariedWeeksOff: 6,
        contractorWeeksOff: 8,
        dayRate: 500,
      }),
    });
    expect(saveJobMoveScenario).not.toHaveBeenCalled();
  });

  it("labels assumptions and compares compensation, net worth, runway, and FI", () => {
    render(<JobMoveScenarioPlanner />);

    expect(screen.getByText("Hypothetical")).toBeVisible();
    expect(screen.getByText("Monthly take-home")).toBeVisible();
    expect(screen.getByText("Annual pension")).toBeVisible();
    expect(screen.getAllByText("Employer NI saving").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("Employer NI saving added to pension").length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Net worth at horizon")).toBeVisible();
    expect(screen.getByText("Liquid assets at horizon")).toBeVisible();
    expect(screen.getByText("Total runway at horizon")).toBeVisible();
    expect(screen.getByText("Asset growth from the move")).toBeVisible();
    expect(screen.getByText("Additional liquid assets")).toBeVisible();
    expect(screen.getByText("Additional net worth")).toBeVisible();
    expect(
      screen.getByRole("slider", { name: "Job forecast end" }),
    ).toBeVisible();
    expect(screen.getByRole("option", { name: "15 years" })).toBeVisible();
    expect(screen.getByRole("option", { name: "20 years" })).toBeVisible();
    expect(screen.getByText("FI path over time")).toBeVisible();
    expect(screen.getByText("Forecast milestones")).toBeVisible();
    expect(
      screen.getByText("Selected pay and pension flows stop from this date."),
    ).toBeVisible();
    expect(screen.getByText("Scenario 2030-06")).toBeVisible();
    expect(screen.getByText(/calculation historical-salary-v2/)).toBeVisible();
  });

  it("compares both paths and updates the retirement date used for Coast FI", () => {
    const tracker = trackerValue();
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<JobMoveScenarioPlanner />);

    const fi = within(
      screen.getByRole("region", { name: "Financial independence comparison" }),
    );
    expect(
      fi.getByRole("row", { name: "Full FI Aug 2036 Jun 2030 74 mo earlier" }),
    ).toBeVisible();
    expect(
      fi.getByRole("row", { name: "Coast FI Aug 2032 Apr 2029 40 mo earlier" }),
    ).toBeVisible();

    fireEvent.change(fi.getByLabelText("Retirement date for Coast FI"), {
      target: { value: "2046-01-01" },
    });
    expect(tracker.compareJobMoveScenario).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "offer" }),
      60,
      { retirementDate: "2046-01-01" },
    );
  });

  it("shows the first borrowing month even when the offer never reaches FI", () => {
    const tracker = trackerValue();
    const comparison = tracker.compareJobMoveScenario("offer", 60);
    vi.mocked(tracker.compareJobMoveScenario).mockReturnValue({
      ...comparison,
      fiComparison: {
        throughDate: "2056-01-01",
        currentPath: {
          fullFiDate: "2036-08-01",
          coastFiDate: null,
          fundingGapDate: null,
        },
        jobScenario: {
          fullFiDate: null,
          coastFiDate: null,
          fundingGapDate: "2027-05-01",
        },
      },
    });
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<JobMoveScenarioPlanner />);
    const fi = within(
      screen.getByRole("region", { name: "Financial independence comparison" }),
    );
    expect(
      fi.getByRole("row", {
        name: "First borrowing needed None in forecast May 2027",
      }),
    ).toBeVisible();
    expect(
      fi.getByRole("row", { name: "Full FI Aug 2036 No date in forecast" }),
    ).toBeVisible();
    expect(fi.queryByRole("row", { name: /Coast FI/ })).toBeNull();
  });

  it("compares a later Coast FI date against a current path that needs borrowing", () => {
    const tracker = trackerValue();
    const comparison = tracker.compareJobMoveScenario("offer", 60);
    vi.mocked(tracker.compareJobMoveScenario).mockReturnValue({
      ...comparison,
      fiComparison: {
        throughDate: "2056-01-01",
        retirementDate: "2046-01-01",
        currentPath: {
          fullFiDate: null,
          coastFiDate: "2032-08-01",
          fundingGapDate: "2040-05-01",
        },
        jobScenario: {
          fullFiDate: "2037-08-01",
          coastFiDate: "2033-08-01",
          fundingGapDate: null,
        },
      },
    });
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<JobMoveScenarioPlanner />);
    expect(
      screen.getByRole("row", {
        name: "Coast FI Aug 2032 Aug 2033 12 mo later",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("row", {
        name: "First borrowing needed May 2040 None in forecast",
      }),
    ).toBeVisible();
  });

  it("explains why an unvalued offer has no forecast", () => {
    const tracker = trackerValue();
    const comparison = tracker.compareJobMoveScenario("offer", 60);
    vi.mocked(tracker.compareJobMoveScenario).mockReturnValue({
      ...comparison,
      timeline: [],
      warnings: ["The USD offer could not be converted to GBP."],
    });
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<JobMoveScenarioPlanner />);
    expect(screen.getByText(/USD offer could not be converted/)).toBeVisible();
    expect(screen.queryByText(/Add reconciled spending/)).toBeNull();
  });

  it("asks for inputs when the comparison has no FI forecast", () => {
    const tracker = trackerValue();
    const comparison = tracker.compareJobMoveScenario("offer", 60);
    vi.mocked(tracker.compareJobMoveScenario).mockReturnValue({
      ...comparison,
      fiComparison: undefined,
    });
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<JobMoveScenarioPlanner />);
    expect(
      screen.getByText(/Add spending and account balances to compare FI dates/),
    ).toBeVisible();
  });

  it("saves unemployment as an indefinite income stop", async () => {
    const user = userEvent.setup();
    render(<JobMoveScenarioPlanner />);

    await user.click(screen.getByRole("button", { name: "Add scenario" }));
    await user.type(screen.getByLabelText("Scenario name"), "Career break");
    await user.selectOptions(screen.getByLabelText("Outcome"), "unemployed");
    fireEvent.change(screen.getByLabelText("Current income stops from"), {
      target: { value: "2026-06-01" },
    });
    expect(
      screen.getByText(/Quitting, redundancy, and dismissal/),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save scenario" }));

    await waitFor(() =>
      expect(saveJobMoveScenario).toHaveBeenCalledWith({
        id: undefined,
        scenario: expect.objectContaining({
          name: "Career break",
          householdMemberId: "primary",
          employmentStatus: "unemployed",
          transitionDate: "2026-06-01",
          roleStartDate: undefined,
          annualTakeHomeOverride: undefined,
          replacedRecurringFlowIds: ["salary"],
        }),
      }),
    );
  });

  it("replaces only the selected household member's job flows", async () => {
    const user = userEvent.setup();
    render(<JobMoveScenarioPlanner />);

    await user.click(screen.getByRole("button", { name: "Add scenario" }));
    await user.selectOptions(
      screen.getByLabelText("Whose employment changes?"),
      "partner",
    );
    expect(
      screen.getByRole("checkbox", { name: /Partner salary · Sam/ }),
    ).toBeChecked();
    expect(
      screen.queryByRole("checkbox", { name: /^Salary · Alex/ }),
    ).toBeNull();

    await user.type(screen.getByLabelText("Scenario name"), "Sam job loss");
    await user.selectOptions(screen.getByLabelText("Outcome"), "unemployed");
    await user.click(screen.getByRole("button", { name: "Save scenario" }));

    await waitFor(() =>
      expect(saveJobMoveScenario).toHaveBeenCalledWith({
        id: undefined,
        scenario: expect.objectContaining({
          householdMemberId: "partner",
          replacedRecurringFlowIds: ["partner-salary"],
        }),
      }),
    );
  });

  it("edits every prospective-role input and saves the revised assumption", async () => {
    const user = userEvent.setup();
    render(<JobMoveScenarioPlanner />);

    await user.click(
      screen.getByRole("button", { name: "Edit Product lead offer" }),
    );
    fireEvent.change(screen.getByLabelText("Scenario name"), {
      target: { value: "Revised offer" },
    });
    fireEvent.change(screen.getByLabelText("Current income stops from"), {
      target: { value: "2026-04-01" },
    });
    fireEvent.change(screen.getByLabelText("Current employer"), {
      target: { value: "Current Ltd" },
    });
    fireEvent.change(screen.getByLabelText("Current role started"), {
      target: { value: "2025-01-01" },
    });
    fireEvent.change(screen.getByLabelText("Annual take-home pay"), {
      target: { value: "50000" },
    });
    fireEvent.change(screen.getByLabelText("Annual spending in scenario"), {
      target: { value: "50000" },
    });
    fireEvent.change(screen.getByLabelText("New role starts"), {
      target: { value: "2026-05-01" },
    });
    fireEvent.change(screen.getByLabelText("Prospective employer"), {
      target: { value: "Revised Ltd" },
    });
    fireEvent.change(screen.getByLabelText("Annual base gross"), {
      target: { value: "90000" },
    });
    fireEvent.change(screen.getByLabelText("Expected annual variable gross"), {
      target: { value: "10000" },
    });
    await user.selectOptions(screen.getByLabelText("Pay frequency"), "annual");
    await user.selectOptions(screen.getByLabelText("Currency"), "USD");
    fireEvent.change(screen.getByLabelText("Tax jurisdiction"), {
      target: { value: "United States" },
    });
    fireEvent.change(screen.getByLabelText("Employee pension rate (%)"), {
      target: { value: "6" },
    });
    await user.selectOptions(
      screen.getByLabelText("Employee pension method"),
      "netPay",
    );
    fireEvent.change(screen.getByLabelText("Annual employer NI saving"), {
      target: { value: "" },
    });
    fireEvent.change(
      screen.getByLabelText("Employer NI saving added to pension"),
      { target: { value: "" } },
    );
    fireEvent.change(screen.getByLabelText("Employer pension rate (%)"), {
      target: { value: "7.5" },
    });
    fireEvent.change(screen.getByLabelText("Annual take-home override"), {
      target: { value: "60000" },
    });
    await user.selectOptions(
      screen.getByLabelText("Take-home account"),
      "pension",
    );
    await user.selectOptions(
      screen.getByLabelText("Pension account"),
      "current",
    );
    await user.click(screen.getByRole("checkbox", { name: /Salary/ }));
    await user.click(screen.getByRole("checkbox", { name: /Salary/ }));
    await user.click(
      screen.getByRole("checkbox", {
        name: "Employer-confirmed net redundancy cash",
      }),
    );
    const form = screen
      .getByRole("button", { name: "Save scenario" })
      .closest("form");
    expect(
      Array.from(form?.querySelectorAll(":invalid") ?? []).map(
        (element) => element.id,
      ),
    ).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Save scenario" }));

    await waitFor(() =>
      expect(saveJobMoveScenario).toHaveBeenCalledWith({
        id: "offer",
        scenario: expect.objectContaining({
          name: "Revised offer",
          transitionDate: "2026-04-01",
          roleStartDate: "2026-05-01",
          baseGrossPay: 90_000,
          variableGrossPay: 10_000,
          payFrequency: "annual",
          currency: "USD",
          employeePensionRate: 0.06,
          employeePensionMethod: "netPay",
          employerPensionRate: 0.075,
          annualTakeHomeOverride: 60_000,
          annualSpendingOverride: 50_000,
          currentRole: expect.objectContaining({
            employer: "Current Ltd",
            annualTakeHomePay: 50_000,
            activeFrom: "2025-01-01",
            activeTo: "2026-04-01",
          }),
          includedFutureCashFlowIds: ["redundancy-cash"],
          destinationAccountId: "pension",
          pensionAccountId: "current",
          replacedRecurringFlowIds: ["salary"],
        }),
      }),
    );
  });

  it("duplicates, deletes, cancels, and reports action failures", async () => {
    const user = userEvent.setup();
    duplicateJobMoveScenario.mockRejectedValueOnce(
      new Error("Duplicate failed"),
    );
    render(<JobMoveScenarioPlanner />);

    await user.click(
      screen.getByRole("button", { name: "Duplicate Product lead offer" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Something went wrong",
    );

    await user.click(
      screen.getByRole("button", { name: "Delete Product lead offer" }),
    );
    await waitFor(() =>
      expect(deleteJobMoveScenario).toHaveBeenCalledWith("offer"),
    );

    await user.click(screen.getByRole("button", { name: "Add scenario" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Scenario name")).toBeNull();
  });

  it("solves three job starts across named threshold assumptions", async () => {
    const user = userEvent.setup();
    const tracker = trackerValue();
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<JobMoveScenarioPlanner />);

    expect(
      screen.getByRole("heading", { name: "Replacement income threshold" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Job start 1")).toHaveValue("2026-03-01");
    expect(screen.getByLabelText("Job start 2")).toHaveValue("2026-06-01");
    expect(screen.getByLabelText("Job start 3")).toHaveValue("2026-09-01");

    await user.selectOptions(
      screen.getByLabelText("Goal"),
      "preserve-cash-reserve",
    );
    await user.click(
      screen.getByRole("button", { name: "Calculate thresholds" }),
    );

    expect(tracker.solveReplacementIncomeThresholds).toHaveBeenCalledWith(
      expect.objectContaining({
        scenarioId: "offer",
        roleStartDates: ["2026-03-01", "2026-06-01", "2026-09-01"],
        goal: { kind: "preserve-cash-reserve", amount: 12_000 },
        horizonMonths: 120,
        assumptionSets: [
          expect.objectContaining({ id: "conservative", name: "Conservative" }),
          expect.objectContaining({ id: "central", name: "Central" }),
          expect.objectContaining({ id: "optimistic", name: "Optimistic" }),
        ],
      }),
    );
    expect(
      screen.getByRole("table", {
        name: "Replacement income thresholds by job start and assumption set",
      }),
    ).toBeVisible();
  });

  it("shows a job-loss default when no scenarios have been saved", () => {
    mockUseAssetTracker.mockReturnValue({
      ...trackerValue(),
      jobMoveScenarios: [],
    });

    render(<JobMoveScenarioPlanner />);

    expect(screen.getByText("Lose my job")).toBeVisible();
    expect(screen.getByText("Default scenario")).toBeVisible();
    expect(screen.getByText("Baseline comparison")).toBeVisible();
    expect(screen.getByLabelText("Expected job loss date")).toHaveValue(
      format(addMonths(parseISO(todayIsoDate()), 1), "yyyy-MM-dd"),
    );
    expect(
      screen.getByRole("button", { name: "Compare 1 month vs 3 months" }),
    ).toBeVisible();
  });
});

describe("consultancy comparison", () => {
  const comparison = {
    salariedRole: "prospective",
    dayRate: 500,
    salariedWeeksOff: 6,
    workingDaysPerWeek: 5,
    annualCosts: 0,
    directorSalary: 12_570,
  } as const;

  function offer(): JobMoveScenario {
    const scenario = trackerValue().jobMoveScenarios[0];
    if (!scenario) throw new Error("Missing test offer");
    return { ...scenario, consultancyComparison: comparison };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAssetTracker.mockReturnValue(trackerValue());
  });

  it("restores saved terms and switches between matched and explicit pensions", async () => {
    const user = userEvent.setup();
    render(
      <ConsultancyComparisonPanel
        scenario={{
          ...offer(),
          currentRole: {
            employer: "Example",
            annualTakeHomePay: 48_000,
            annualEmployeePensionContribution: 3000,
            annualEmployerPensionContribution: 2000,
            currency: "GBP",
            jurisdiction: "Scotland",
            activeFrom: "2020-01-01",
            activeTo: "2026-02-01",
          },
        }}
      />,
    );
    const save = screen.getByRole("button", { name: "Save comparison" });
    expect(save).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Comparison saved.");
    fireEvent.submit(
      screen.getByRole("form", { name: "Consultancy comparison" }),
    );
    expect(saveConsultancyComparison).not.toHaveBeenCalled();
    await user.click(screen.getByText("Company salary, costs and pension"));
    const pension = screen.getByLabelText("Annual company pension (£)");
    const paid = screen.getByLabelText("Paid weeks off in salaried role");
    const role = screen.getByLabelText("Salaried role");
    await user.selectOptions(role, "current");
    expect(paid).toHaveValue(null);
    expect(pension).toHaveValue(5000);
    await user.type(paid, "4");
    expect(screen.getByText("£4,000")).toBeVisible();
    const match = screen.getByLabelText(
      "Match the salaried role’s total pension",
    );
    await user.click(match);
    await user.clear(pension);
    expect(save).toBeDisabled();
    await user.type(pension, "3200");
    await user.selectOptions(role, "prospective");
    expect(paid).toHaveValue(6);
    expect(pension).toHaveValue(3200);
    await user.click(match);
    expect(save).toBeDisabled();
    await user.click(match);
    await user.click(save);
    expect(saveConsultancyComparison).toHaveBeenCalledWith(
      expect.objectContaining({
        comparison: { ...comparison, companyPension: 3200 },
      }),
    );
  });

  it("validates empty and out-of-range values and reports an unaffordable contract", async () => {
    const user = userEvent.setup();
    render(<ConsultancyComparisonPanel scenario={offer()} />);
    const save = screen.getByRole("button", { name: "Save comparison" });
    const days = screen.getByLabelText("Working days per week");
    await user.clear(days);
    expect(days).toHaveValue(null);
    await user.type(days, "8");
    expect(save).toBeDisabled();
    await user.clear(days);
    await user.type(days, "4");
    await user.click(
      screen.getByLabelText("Match the salaried role’s time off"),
    );
    await user.clear(screen.getByLabelText("Unpaid weeks off contracting"));
    expect(save).toBeDisabled();
    await user.click(
      screen.getByLabelText("Match the salaried role’s time off"),
    );
    await user.click(screen.getByText("Company salary, costs and pension"));
    const costs = screen.getByLabelText("Annual allowable company costs (£)");
    await user.clear(costs);
    expect(save).toBeDisabled();
    await user.type(costs, "99000");
    expect(screen.getByRole("status")).toHaveTextContent(/Revenue is too low/);
    expect(screen.getAllByText("Unavailable")).toHaveLength(2);
    const salary = screen.getByLabelText("Annual director salary (£)");
    await user.clear(salary);
    expect(save).toBeDisabled();
    await user.type(salary, "0");
    expect(save).toBeEnabled();
  });

  it("shows a save failure, clears it on edit and resets on a new scenario revision", async () => {
    const user = userEvent.setup();
    saveConsultancyComparison.mockRejectedValueOnce(new Error());
    const { rerender } = render(
      <ConsultancyComparisonPanel scenario={offer()} />,
    );
    const rate = screen.getByLabelText("Day rate (£, before VAT)");
    await user.clear(rate);
    await user.type(rate, "450");
    await user.click(screen.getByRole("button", { name: "Save comparison" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Something went wrong",
    );
    await user.clear(rate);
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(
      <ConsultancyComparisonPanel
        scenario={{ ...offer(), updatedAt: "2026-04-30T10:00:00Z" }}
      />,
    );
    expect(screen.getByLabelText("Day rate (£, before VAT)")).toHaveValue(500);
  });

  it("keeps the salaried amounts visible when the company engine has no report", () => {
    const unavailable = vi
      .spyOn(consultancy, "evaluateConsultancyComparison")
      .mockReturnValue({
        available: false,
        billableDays: 230,
        weeksOff: 6,
        revenuePence: 11500000,
        report: undefined,
        companyPensionPence: 0,
        issues: [],
      });
    try {
      render(<ConsultancyComparisonPanel scenario={offer()} />);
      expect(
        screen.getByText("This contractor case could not be calculated."),
      ).toBeVisible();
      expect(screen.getByText("Monthly take-home")).toBeVisible();
      expect(screen.getAllByText("Unavailable")).toHaveLength(2);
    } finally {
      unavailable.mockRestore();
    }
  });

  it("hides unsupported salaries and resets leave when a saved role disappears", () => {
    const { rerender, container } = render(
      <ConsultancyComparisonPanel scenario={{ ...offer(), currency: "USD" }} />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <ConsultancyComparisonPanel
        scenario={{
          ...offer(),
          payFrequency: "irregular",
          annualTakeHomeOverride: undefined,
        }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
    rerender(
      <ConsultancyComparisonPanel
        scenario={{
          ...offer(),
          id: "another",
          consultancyComparison: { ...comparison, salariedRole: "current" },
        }}
      />,
    );
    expect(
      screen.getByLabelText("Paid weeks off in salaried role"),
    ).toHaveValue(null);
    expect(screen.getByLabelText("Salaried role")).toHaveValue("prospective");
  });
});
