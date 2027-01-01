import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAssetTracker } from "@/personal-finance-app/components/asset-tracker-provider";
import { CashFlowRoute } from "@/personal-finance-app/components/cash-flow-route";
import { HistoryRoute } from "@/personal-finance-app/components/history-route";
import { ImportsRoute } from "@/personal-finance-app/components/imports-route";
import { MortgageRoute } from "@/personal-finance-app/components/mortgage-route";
import { PlanningRoute } from "@/personal-finance-app/components/planning-route";
import { SettingsRoute } from "@/personal-finance-app/components/settings-route";
import { TaxPositionRoute } from "@/personal-finance-app/components/tax-position-route";
import {
  AssetTrackerCommandError,
  AssetTrackerDataSchema,
  getHouseholdTaxEstimate,
} from "@/personal-finance-app/domain";
import { getDemoAssetTrackerData } from "@/personal-finance-app/lib/demoData";
import { CashAccountProfiles } from "../../components/cash-account-profiles";
import { IncomeRoute } from "../../components/income-route";

vi.mock("@/personal-finance-app/components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));

vi.mock(
  "@/personal-finance-app/components/account-history-import-drawer",
  () => ({
    AccountHistoryImportDrawer: () => <p>Account history import</p>,
  }),
);

vi.mock(
  "@/personal-finance-app/components/income-history-import-drawer",
  () => ({
    IncomeHistoryImportDrawer: () => <p>Income history import</p>,
  }),
);

vi.mock("@/personal-finance-app/components/spreadsheet-import-drawer", () => ({
  SpreadsheetImportDrawer: () => <p>Spreadsheet import</p>,
}));

vi.mock("@/personal-finance-app/components/salary-history-manager", () => ({
  SalaryHistoryManager: () => <p>Salary history management</p>,
}));

vi.mock("@/personal-finance-app/components/salary-calculation-history", () => ({
  SalaryCalculationHistory: () => <p>Salary calculation history</p>,
}));

vi.mock("@/personal-finance-app/components/net-worth-chart", () => ({
  NetWorthChart: ({ currencyControl }: { currencyControl?: ReactNode }) => (
    <>
      <p>Net worth history</p>
      {currencyControl}
    </>
  ),
}));

vi.mock(
  "@/personal-finance-app/components/portfolio-contribution-chart",
  () => ({
    PortfolioContributionChart: () => <p>Contribution history</p>,
  }),
);

vi.mock(
  "@/personal-finance-app/components/asset-allocation-history-chart",
  () => ({
    AssetAllocationHistoryChart: () => <p>Allocation history</p>,
  }),
);

vi.mock("@/personal-finance-app/components/real-income-history-chart", () => ({
  RealIncomeHistoryChart: () => <p>Real income history</p>,
}));

vi.mock("@/personal-finance-app/components/real-gross-salary-history", () => ({
  RealGrossSalaryHistory: () => <p>Real gross salary history</p>,
}));

vi.mock("@/personal-finance-app/components/upcoming-flows", () => ({
  UpcomingFlows: () => <p>Upcoming flows</p>,
}));

vi.mock("@/personal-finance-app/components/recurring-flows-manager", () => ({
  RecurringFlowsManager: () => <p>Recurring flow management</p>,
}));

vi.mock("@/personal-finance-app/components/record-transfer-drawer", () => ({
  RecordTransferDrawer: () => <p>Record transfer</p>,
}));

vi.mock("@/personal-finance-app/components/flow-sankey-chart", () => ({
  FlowSankeyChart: () => <p>Flow map</p>,
}));

vi.mock("@/personal-finance-app/components/property-forecast", () => ({
  PropertyForecast: ({
    regular,
    children,
  }: {
    regular?: ReactNode;
    children: (periods: []) => ReactNode;
  }) => (
    <section>
      <p>Property forecast</p>
      {regular}
      {children([])}
    </section>
  ),
}));

vi.mock("@/personal-finance-app/components/property-flows", () => ({
  PropertyFlows: () => <p>Property cash-flow forecast</p>,
}));

vi.mock("@/personal-finance-app/components/property-tax", () => ({
  PropertyTax: () => <p>Property tax forecast</p>,
}));

vi.mock("@/personal-finance-app/components/income-expenditure-chart", () => ({
  IncomeExpenditureChart: () => <p>Income and spending</p>,
}));

vi.mock("@/personal-finance-app/components/portfolio-goal", () => ({
  PortfolioGoal: ({ showIncomeTools }: { showIncomeTools?: boolean }) => (
    <p>Planning tools without income: {String(showIncomeTools === false)}</p>
  ),
}));

vi.mock("@/personal-finance-app/components/mortgage-calculator", () => ({
  MortgageCalculator: () => <p>Mortgage calculator</p>,
}));

vi.mock(
  "@/personal-finance-app/components/mortgage-investment-comparison",
  () => ({
    MortgageInvestmentComparison: () => <p>Mortgage versus investing</p>,
  }),
);

vi.mock("@/personal-finance-app/components/housing-strategy-planner", () => ({
  HousingStrategyPlanner: () => <p>Housing strategy</p>,
}));

vi.mock("@/personal-finance-app/components/data-controls", () => ({
  DataControls: ({ mode }: { mode?: string }) => <p>Data controls: {mode}</p>,
}));

const mockUseAssetTracker = vi.mocked(useAssetTracker);

describe("Asset Tracker project routes", () => {
  beforeEach(() => {
    mockUseAssetTracker.mockReturnValue({
      netWorthData: [],
      netWorthDataByCurrency: {
        GBP: [{ date: "2026-01-01", total: 1 }],
        USD: [{ date: "2026-01-01", total: null }],
        EUR: [],
      },
      contributionData: [],
      assetAllocationHistory: [],
      baseCurrency: "GBP",
      setBaseCurrency: vi.fn(),
      cashSchedule: () => null,
      flowSankeyData: { nodes: [], links: [] },
      incomeHistory: [],
      salaryHistory: [],
      employmentPayReferences: [
        {
          id: "alex",
          displayName: "Alex",
          annualTakeHome: 52000,
          annualEmployeePension: 0,
          annualEmployerPension: 8000,
          jurisdiction: "england-and-northern-ireland",
          savedDaysOff: 30,
          savedWorkingDaysPerWeek: 5,
        },
      ],
      pensionEvidence: () => [],
      planningCases: [],
      setPlanningChecklistItemStatus: vi.fn(),
      spendingBaselines: [],
      recurringFlows: [],
      accountDetails: [],
      financialIndependence: {
        periods: [],
        spendingBasis: { kind: "reconciled" },
      },
      household: {
        members: [
          { id: "alex", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
        activeScope: { kind: "household" },
      },
      taxEstimate: getHouseholdTaxEstimate(getDemoAssetTrackerData()),
      soleTraderScenarios: getDemoAssetTrackerData().soleTraderScenarios ?? [],
      exportTaxEstimate: vi.fn(),
    } as unknown as ReturnType<typeof useAssetTracker>);
  });

  it("lets a member replace a closed cash account or return to automatic selection", async () => {
    const existing = mockUseAssetTracker();
    const save = vi
      .fn()
      .mockRejectedValueOnce(Error("stale"))
      .mockResolvedValueOnce(undefined);
    mockUseAssetTracker.mockReturnValue({
      ...existing,
      household: {
        ...existing.household,
        members: [
          { id: "alex", displayName: "Alex", defaultCashAccountId: "closed" },
        ],
      },
      cashAccountsByMember: {
        alex: [{ id: "new", name: "Bank", provider: "Example" }],
      },
      setDefaultCashAccount: save,
    });
    render(<CashAccountProfiles />);
    const choice = screen.getByLabelText("Cash account for Alex");
    const button = screen.getByRole("button", { name: "Save account" });
    expect(button).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/unavailable/);
    fireEvent.change(choice, { target: { value: "new" } });
    fireEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Something went wrong",
    );
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        memberId: "alex",
        accountId: "new",
        previous: "closed",
      }),
    );
    fireEvent.change(choice, { target: { value: "" } });
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountId: null }),
    );
  });

  it("identifies salary estimates in the tax view", () => {
    mockUseAssetTracker.mockReturnValue({
      ...mockUseAssetTracker(),
      estimatedPayIds: ["alex"],
    });
    render(<TaxPositionRoute />);
    expect(screen.getByText(/supplies estimated payroll/)).toBeVisible();
    expect(screen.getByText("Property tax forecast")).toBeVisible();
  });

  it("keeps contracting out of the default Income history view", async () => {
    const { rerender } = render(<IncomeRoute />);
    expect(screen.getByText("Real gross salary history")).toBeVisible();
    expect(screen.getByText("Real income history")).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Outside-IR35 day rate" }),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Income forecast" }), {
      key: "Enter",
    });
    expect(
      await screen.findByRole("heading", { name: "Outside-IR35 day rate" }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Day rate to equivalent salary" }),
    ).toBeVisible();
    expect(screen.getByText(/expected sick days/)).toBeVisible();
    expect(screen.getByLabelText("Current days off per year")).toHaveValue(30);
    expect(screen.getByText(/230 billable days/)).toBeVisible();
    expect(
      screen.getByText(/£52,000 annual take-home · £8,000 annual pension/),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("Current days off per year"), {
      target: { value: "40" },
    });
    rerender(<IncomeRoute />);
    expect(screen.getByText(/220 billable days/)).toBeVisible();
    expect(screen.getByText("Compare rates in a table")).toBeVisible();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Income history" }), {
      key: "Enter",
    });
    fireEvent.keyDown(screen.getByRole("tab", { name: "Income forecast" }), {
      key: "Enter",
    });
    expect(screen.getByLabelText("Current days off per year")).toHaveValue(40);
  });

  it("distinguishes a newer gross salary estimate from recurring take-home", async () => {
    const existing = mockUseAssetTracker();
    const [first] = existing.employmentPayReferences;
    if (first == null) throw new Error("Expected a saved pay reference");
    mockUseAssetTracker.mockReturnValue({
      ...existing,
      employmentPayReferences: [
        {
          ...first,
          annualTakeHome: 66_000,
          annualEmployerPension: 6_000,
          annualEmployeePension: 24_000,
          annualGrossSalary: 127_000,
          annualRecordedGrossPay: 120_000,
          salaryNewerThanTakeHome: true,
        },
      ],
    });
    render(<IncomeRoute />);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Income forecast" }), {
      key: "Enter",
    });
    const basis = await screen.findByLabelText("Take-home pay to match");
    expect(basis).toHaveValue("latest");
    expect(
      screen.getByText(/Latest salary record £127,000 gross/),
    ).toBeVisible();
    expect(
      screen.getByText(/£24,000 employee pension · £6,000 employer pension/),
    ).toBeVisible();
    expect(screen.getByText(/recorded gross salary of £127,000/)).toBeVisible();
    fireEvent.change(basis, { target: { value: "recorded" } });
    expect(
      screen.getByText(
        /£66,000 annual take-home · £30,000 annual pension · recorded take-home/,
      ),
    ).toBeVisible();
  });
  it("composes the history route", () => {
    render(<HistoryRoute />);

    expect(
      screen.getByRole("heading", { name: "Portfolio history" }),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Income" })).toHaveAttribute(
      "href",
      "/assettracker/income",
    );
    expect(screen.queryByText("Real gross salary history")).toBeNull();
    expect(screen.queryByText("Real income history")).toBeNull();
    expect(screen.getByText("Account history import")).toBeVisible();
    expect(screen.getByText("Net worth history")).toBeVisible();
    expect(screen.getByText("Contribution history")).toBeVisible();
    expect(screen.getByText("Allocation history")).toBeVisible();
    const currencySelect = screen.getByRole("combobox", {
      name: "Historical target currency",
    });
    expect(currencySelect).toBeVisible();
    expect(currencySelect).toHaveTextContent("GBP");
  });

  it("falls back to a currency with plottable history", () => {
    const current = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...current,
      baseCurrency: "USD",
    } as ReturnType<typeof useAssetTracker>);

    render(<HistoryRoute />);

    expect(
      screen.getByRole("combobox", { name: "Historical target currency" }),
    ).toHaveTextContent("GBP");
  });

  it("composes the cash-flow route", () => {
    render(<CashFlowRoute />);
    expect(screen.getByText("Flow map", { selector: "p" })).toBeVisible();
    expect(screen.getByText("Property cash-flow forecast")).toBeVisible();
    expect(screen.queryByText("Upcoming flows")).toBeNull();
    fireEvent.keyDown(
      screen.getByRole("tab", { name: "Income and spending" }),
      { key: "Enter" },
    );
    expect(
      screen.getByText("Income and spending", { selector: "p" }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Spending baseline" }),
    ).toBeVisible();
    expect(screen.getByText(/Add period income history/)).toBeVisible();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Schedule" }), {
      key: "Enter",
    });
    expect(screen.getByText("Upcoming flows")).toBeVisible();
    expect(screen.getByText("Recurring flow management")).toBeVisible();

    for (const label of ["Income history import", "Record transfer"]) {
      expect(screen.getByText(label)).toBeVisible();
    }
  });

  it("keeps planning focused on FI, runway, spending, and projections", () => {
    render(<PlanningRoute />);

    expect(
      screen.getByText("Planning tools without income: true"),
    ).toBeVisible();
    expect(screen.queryByText("Mortgage calculator")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "FI target" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(screen.getByRole("tab", { name: "Checklists" }), {
      key: "Enter",
    });
    expect(
      screen.getByText("Planning tools without income: true"),
    ).not.toBeVisible();
    expect(screen.getByText(/Create a planning case/)).toBeVisible();
  });

  it("links checklist anchors to tasks that can be updated", async () => {
    const setPlanningChecklistItemStatus = vi.fn().mockResolvedValue(undefined);
    const current = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...current,
      planningCases: [
        {
          id: "wedding",
          name: "Wedding",
          labels: ["wedding"],
          targetDate: "2027-06-12",
          checklistItems: [
            {
              id: "book-band",
              title: "Book the band",
              category: "suppliers",
              owner: "Alex",
              priority: "high",
              status: "blocked",
              dependencyIds: [],
              financialLinks: [],
              schedule: { kind: "due_date", dueDate: "2026-11-01" },
              statusHistory: [
                {
                  status: "blocked",
                  changedAt: "2026-10-24T12:00:00Z",
                  changedBy: "test",
                },
              ],
            },
          ],
        },
      ],
      setPlanningChecklistItemStatus,
    } as ReturnType<typeof useAssetTracker>);

    render(<PlanningRoute />);

    fireEvent.keyDown(screen.getByRole("tab", { name: "Checklists" }), {
      key: "Enter",
    });
    expect(document.querySelector("#task-book-band")).toHaveTextContent(
      "Book the band",
    );
    fireEvent.change(
      screen.getByRole("combobox", { name: "Status for Book the band" }),
      { target: { value: "in_progress" } },
    );

    await waitFor(() => {
      expect(setPlanningChecklistItemStatus).toHaveBeenCalledWith({
        planningCaseId: "wedding",
        itemId: "book-band",
        status: "in_progress",
        changedBy: "asset-tracker-ui",
      });
    });
  });

  it("composes mortgage planning separately from FI planning", () => {
    render(<MortgageRoute />);

    expect(screen.getByText("Mortgage calculator")).toBeVisible();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Overpay or invest" }), {
      key: "Enter",
    });
    expect(screen.getByText("Mortgage versus investing")).toBeVisible();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Housing choices" }), {
      key: "Enter",
    });
    expect(screen.getByText("Housing strategy")).toBeVisible();
    expect(
      screen.queryByText("Planning tools without income: true"),
    ).not.toBeInTheDocument();
  });

  it("binds a forecast to the selected member and refreshes the draft after a save", async () => {
    const tracker = mockUseAssetTracker();
    const setStatePension = vi.fn().mockResolvedValue(undefined);
    const localDatasetId = crypto.randomUUID();
    const existing = {
      ...tracker,
      localDatasetId,
      setStatePension,
      pensionEvidence: () => [
        {
          memberId: "sam",
          qualifyingYears: 2,
          startDate: "2060-02-01",
          asOfDate: "2026-12-01",
          ageMonths: 804,
          years: [
            { year: "2022-23", basis: "salary" as const },
            { year: "2023-24", basis: "income" as const },
            { year: "2024-25", basis: "partial" as const },
          ],
        },
      ],
    };
    mockUseAssetTracker.mockReturnValue(existing);
    const view = render(<SettingsRoute />);
    fireEvent.click(screen.getByText("Sam · Add State Pension forecast"));
    expect(
      screen.getByText("Estimated NI years from pay history · 2"),
    ).toBeVisible();
    expect(screen.getByText("2022-23 · Salary history")).toBeVisible();
    expect(screen.getByText("2023-24 · Income receipts only")).toBeVisible();
    expect(
      screen.getByText("2024-25 · Below the threshold, excluded"),
    ).toBeVisible();
    expect(
      screen.getByRole("link", {
        name: "Check your National Insurance record",
      }),
    ).toHaveAttribute(
      "href",
      "https://www.gov.uk/check-national-insurance-record",
    );
    const form = within(
      screen.getByRole("form", { name: "Sam State Pension forecast" }),
    );
    const forecast = {
      annualNet: 9500.15,
      source: "Personal forecast",
      asOfDate: "2025-01-21",
      startDate: "2050-01-01",
    };
    fireEvent.change(form.getByLabelText("Forecast source"), {
      target: { value: forecast.source },
    });
    fireEvent.change(form.getByLabelText("Forecast date"), {
      target: { value: forecast.asOfDate },
    });
    fireEvent.change(form.getByLabelText("First pension payment"), {
      target: { value: forecast.startDate },
    });
    fireEvent.change(form.getByLabelText("State Pension net per year (£)"), {
      target: { value: "9500.15" },
    });
    fireEvent.click(form.getByRole("button", { name: "Save forecast" }));
    await waitFor(() =>
      expect(setStatePension).toHaveBeenCalledWith({
        memberId: "sam",
        localDatasetId,
        forecast,
        previous: null,
      }),
    );
    mockUseAssetTracker.mockReturnValue({
      ...existing,
      pensionEvidence: () => [],
      household: {
        ...tracker.household,
        members: tracker.household.members.map((person) =>
          person.id === "sam" ? { ...person, statePension: forecast } : person,
        ),
      },
    });
    view.rerender(<SettingsRoute />);
    expect(screen.queryByText(/Estimated NI years/)).not.toBeInTheDocument();
    expect(screen.getByText(/Sam · £9,500.15 per year/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Saved" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove forecast" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm removal" }));
    await waitFor(() =>
      expect(setStatePension).toHaveBeenLastCalledWith({
        memberId: "sam",
        localDatasetId,
        forecast: null,
        previous: forecast,
      }),
    );
  });

  it("keeps incomplete or future profile edits local and saves only the selected member", async () => {
    const setBirthMonth = vi
      .fn()
      .mockRejectedValueOnce(new Error("Stale"))
      .mockResolvedValue(undefined);
    mockUseAssetTracker.mockReturnValue({
      ...mockUseAssetTracker(),
      setBirthMonth,
    });
    render(<SettingsRoute />);
    const year = screen.getByLabelText("Sam birth year");
    const month = screen.getByLabelText("Sam birth month");
    const form = screen.getByRole("form", { name: "Sam birth details" });
    const save = within(form).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    fireEvent.change(year, { target: { value: "19a7" } });
    expect(year).toHaveValue("197");
    expect(year).toHaveAccessibleDescription(/Enter a month/);
    expect(year).toBeInvalid();
    expect(month).toBeInvalid();
    fireEvent.submit(form);
    fireEvent.change(month, { target: { value: "12" } });
    fireEvent.change(year, { target: { value: "2999" } });
    expect(save).toBeDisabled();
    expect(setBirthMonth).not.toHaveBeenCalled();
    fireEvent.change(year, { target: { value: "1992" } });
    expect(year).toBeValid();
    expect(month).toBeValid();
    fireEvent.click(save);
    expect(await screen.findByRole("alert")).toHaveTextContent("Reload");
    expect(year).toHaveValue("1992");
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(setBirthMonth).toHaveBeenLastCalledWith({
      memberId: "sam",
      birthMonth: "1992-12",
      expectedBirthMonth: null,
    });
    expect(screen.getByLabelText("Alex birth year")).toHaveValue("");
  });

  it("explains why the browser cannot safely save birth details without Web Locks", async () => {
    const setBirthMonth = vi
      .fn()
      .mockRejectedValue(
        new AssetTrackerCommandError(
          "SNAPSHOT_LOCK_UNAVAILABLE",
          "Web Locks unavailable",
        ),
      );
    mockUseAssetTracker.mockReturnValue({
      ...mockUseAssetTracker(),
      setBirthMonth,
    });
    render(<SettingsRoute />);
    const form = within(
      screen.getByRole("form", { name: "Alex birth details" }),
    );
    fireEvent.change(form.getByLabelText("Alex birth year"), {
      target: { value: "1991" },
    });
    fireEvent.change(form.getByLabelText("Alex birth month"), {
      target: { value: "06" },
    });
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    expect(await form.findByRole("alert")).toHaveTextContent("Web Locks");
  });

  it("only removes a saved birth month after the user saves the cleared form", async () => {
    const setBirthMonth = vi.fn().mockResolvedValue(undefined);
    const tracker = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...tracker,
      household: {
        ...tracker.household,
        members: [{ id: "alex", displayName: "Alex", birthMonth: "1989-06" }],
      },
      setBirthMonth,
    });
    render(<SettingsRoute />);
    const form = within(
      screen.getByRole("form", { name: "Alex birth details" }),
    );
    expect(form.getByLabelText("Alex birth month")).toHaveValue("06");
    expect(form.getByLabelText("Alex birth year")).toHaveValue("1989");
    fireEvent.click(form.getByRole("button", { name: "Clear" }));
    expect(setBirthMonth).not.toHaveBeenCalled();
    fireEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(setBirthMonth).toHaveBeenCalledWith({
        memberId: "alex",
        birthMonth: null,
        expectedBirthMonth: "1989-06",
      }),
    );
  });

  it("separates imports from household settings", () => {
    const { unmount } = render(<ImportsRoute />);
    expect(screen.getByText("Account history import")).toBeVisible();
    expect(screen.getByText("Income history import")).toBeVisible();
    expect(screen.getByText("Spreadsheet import")).toBeVisible();
    expect(screen.getByText("Salary history management")).toBeVisible();
    expect(screen.getByText("Data controls: data")).toBeVisible();

    unmount();
    render(<SettingsRoute />);
    expect(screen.getByText("Data controls: settings")).toBeVisible();
  });

  it("shows the household tax estimate and its lineage", () => {
    render(<TaxPositionRoute />);

    expect(
      screen.getByRole("heading", { name: "UK tax position" }),
    ).toBeVisible();
    expect(screen.getByText("Calculation lineage")).toBeVisible();
    expect(screen.getAllByText("Savings interest tax")).toHaveLength(2);
    expect(screen.getAllByText("Personal Savings Allowance")).toHaveLength(2);
    expect(screen.getAllByText("Tax bands consumed")).toHaveLength(2);
    expect(screen.getAllByRole("heading", { name: "To date" })).toHaveLength(2);
    expect(screen.getAllByText("Year-end projection to 5 April")).toHaveLength(
      2,
    );
    expect(screen.getAllByText("Annual allowance usage")).toHaveLength(2);
    expect(screen.getAllByText("Pension annual allowance")).toHaveLength(2);
    expect(screen.getAllByText("ISA annual allowance")).toHaveLength(2);
    expect(
      screen.getAllByText(/effective 60% Income Tax/).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText(/after taper/).length).toBeGreaterThan(0);
    expect(
      screen.queryByText(/Applied the Personal Allowance/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Allowances use income before these bands/),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show explanations" }));

    expect(screen.getAllByText(/Applied the Personal Allowance/)).toHaveLength(
      2,
    );
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "P" &&
          element.textContent
            .replaceAll(/\s+/g, " ")
            .includes("The forecast adds £10,000.00 of taxable income"),
      ),
    ).toBeVisible();
    expect(
      screen.queryByText(/Allowances use income before these bands/),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Export calculation" }),
    ).toBeVisible();
    expect(screen.queryByText("No total shown")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Sole-trader side income" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Alex: Freelance design" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("£3,468.00")).toBeVisible();

    fireEvent.click(
      screen.getByRole("button", { name: "Alex: VAT-threshold growth" }),
    );

    expect(screen.getAllByText("£95,000.00")).toHaveLength(2);
    expect(screen.getAllByText("Required", { selector: "span" })).toHaveLength(
      2,
    );
  });

  it("offers demo-backed defaults when tax setup is missing", async () => {
    const current = mockUseAssetTracker();
    const data = AssetTrackerDataSchema.parse({ accounts: [], snapshots: [] });
    const saveTaxSetup = vi.fn().mockResolvedValue(undefined);
    mockUseAssetTracker.mockReturnValue({
      ...current,
      household: data.household,
      taxEstimate: getHouseholdTaxEstimate(data),
      taxPosition: undefined,
      currentSalaryHistory: [
        {
          id: "historical-salary",
          person: "Me",
          employer: "Old employer",
          employmentId: "old-employer",
          currency: "GBP",
          jurisdiction: "England",
          effectiveStart: "2015-07-01",
          effectiveEnd: "2016-06-30",
          payFrequency: "annual",
          amountKind: "annualSalary",
          grossPay: 19_000,
          source: { kind: "manual" },
          acceptedAt: "2026-10-08T12:00:00.000Z",
        },
      ],
      taxSetupIncomeSuggestions: {
        primary: { taxable: 9_600_000, ni: 10_000_000 },
      },
      saveTaxSetup,
    } as ReturnType<typeof useAssetTracker>);

    render(<TaxPositionRoute />);

    expect(screen.getByText("Review tax assumptions")).toBeVisible();
    expect(screen.getByDisplayValue("A")).toBeVisible();
    expect(
      screen.getByDisplayValue("England or Northern Ireland"),
    ).toBeVisible();
    expect(
      screen.getByLabelText("Projected taxable employment income (£)"),
    ).toHaveValue(96_000);
    const ni = screen.getByLabelText(
      /Projected annual pay for National Insurance/,
    );
    expect(ni).toHaveValue(100_000);
    fireEvent.change(ni, { target: { value: "-1" } });
    expect(screen.getByText("Save tax assumptions")).toBeDisabled();
    fireEvent.change(ni, { target: { value: "99500.25" } });
    fireEvent.click(screen.getByText("Save tax assumptions"));
    await waitFor(() =>
      expect(screen.getByText("Save tax assumptions")).toBeEnabled(),
    );
    expect(saveTaxSetup).toHaveBeenCalledWith(
      expect.objectContaining({
        people: [
          expect.objectContaining({
            annualTaxableIncomePence: 9_600_000,
            nationalInsurancePayPence: 9_950_025,
          }),
        ],
      }),
    );
    expect(screen.queryByText("No total shown")).not.toBeInTheDocument();
  });

  it("keeps edits visible when another tab has already configured a member", async () => {
    const tracker = mockUseAssetTracker();
    const saveTaxSetup = vi.fn().mockRejectedValue(new Error("Changed"));
    const localDatasetId = crypto.randomUUID();
    mockUseAssetTracker.mockReturnValue({
      ...tracker,
      localDatasetId,
      saveTaxSetup,
      taxSetupIncomeSuggestions: { alex: { taxable: 0, ni: 0 } },
    });
    render(<TaxPositionRoute />);
    fireEvent.change(screen.getByLabelText("Tax jurisdiction"), {
      target: { value: "wales" },
    });
    fireEvent.click(screen.getByText("Save tax assumptions"));
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByLabelText("Tax jurisdiction")).toHaveValue("wales");
    expect(saveTaxSetup).toHaveBeenCalledWith(
      expect.objectContaining({
        initialSetup: { localDatasetId },
        people: [
          expect.objectContaining({
            memberId: "alex",
            jurisdiction: "wales",
            annualTaxableIncomePence: 0,
          }),
        ],
      }),
    );
  });

  it("refreshes tax setup when household membership changes", () => {
    const current = mockUseAssetTracker();
    const saveTaxSetup = vi.fn().mockResolvedValue(undefined);
    const tracker = {
      ...current,
      household: {
        id: "household",
        members: [{ id: "alex", displayName: "Alex" }],
        activeScope: { kind: "household" as const },
      },
      taxPosition: undefined,
      taxSetupIncomeSuggestions: {
        alex: { taxable: 6_000_000, ni: 6_000_000 },
        sam: { taxable: 4_000_000, ni: 4_000_000 },
      },
      saveTaxSetup,
    } as ReturnType<typeof useAssetTracker>;
    mockUseAssetTracker.mockReturnValue(tracker);
    const { rerender } = render(<TaxPositionRoute />);
    expect(screen.getByRole("group", { name: "Alex" })).toBeVisible();

    mockUseAssetTracker.mockReturnValue({
      ...tracker,
      household: {
        ...tracker.household,
        members: [
          { id: "alex", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
      },
    });
    rerender(<TaxPositionRoute />);

    expect(screen.getByRole("group", { name: "Alex" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Person to set up"), {
      target: { value: "sam" },
    });
    expect(screen.getByRole("group", { name: "Sam" })).toBeVisible();
    fireEvent.click(screen.getByText("Save tax assumptions"));
    expect(saveTaxSetup).toHaveBeenCalledWith(
      expect.objectContaining({
        people: [
          expect.objectContaining({
            memberId: "sam",
            annualTaxableIncomePence: 4000000,
          }),
        ],
      }),
    );
  });

  it("offers setup for the active person without treating missing income as zero", () => {
    const tracker = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...tracker,
      taxMemberIds: ["alex"],
      household: {
        ...tracker.household,
        activeScope: { kind: "member", memberId: "sam" },
      },
    });
    render(<TaxPositionRoute />);
    expect(screen.getByLabelText("Tax view")).toHaveValue("person:sam");
    expect(
      screen.getByText("Add tax inputs to see this person's estimate."),
    ).toBeVisible();
    expect(
      screen.getByText("Unavailable", { selector: '[data-slot="card-title"]' }),
    ).toBeVisible();
    expect(screen.getByRole("group", { name: "Sam" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Alex" })).toBeNull();
  });

  it("withholds a combined total when a partner has unsupported tax inputs", () => {
    const tracker = mockUseAssetTracker();
    const people = tracker.taxEstimate.people.map((person) =>
      person.memberId === "sam"
        ? {
            ...person,
            available: false,
            totalTaxPence: null,
            unsupported: [
              { code: "unsupported", detail: "Unsupported tax residence" },
            ],
          }
        : person,
    );
    mockUseAssetTracker.mockReturnValue({
      ...tracker,
      taxEstimate: {
        ...tracker.taxEstimate,
        people,
        available: false,
        totalTaxPence: null,
      },
      household: {
        ...tracker.household,
        relationships: [
          { memberId: "alex", otherMemberId: "sam", kind: "married" },
        ],
      },
    });
    render(<TaxPositionRoute />);
    fireEvent.change(screen.getByLabelText("Tax view"), {
      target: { value: JSON.stringify(["alex", "sam"]) },
    });
    expect(
      screen.getByRole("heading", { name: "No total shown" }),
    ).toBeVisible();
    expect(
      screen.getByText("Unavailable", { selector: '[data-slot="card-title"]' }),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("Tax view"), {
      target: { value: "person:alex" },
    });
    expect(screen.queryByText("No total shown")).toBeNull();
    expect(screen.queryByText("Unavailable")).toBeNull();
  });

  it("scopes the total and export, and resets the chosen couple after a household switch", () => {
    const tracker = mockUseAssetTracker();
    const household = {
      ...tracker.household,
      relationships: [
        {
          memberId: "alex",
          otherMemberId: "sam",
          kind: "cohabiting" as const,
          plannedChange: { kind: "married" as const, when: "2030-06" },
        },
      ],
    };
    mockUseAssetTracker.mockReturnValue({ ...tracker, household });
    const { rerender } = render(<TaxPositionRoute />);
    const selector = screen.getByLabelText("Tax view");
    fireEvent.change(selector, {
      target: { value: JSON.stringify(["alex", "sam"]) },
    });
    expect(screen.getByText("Alex and Sam projected estimate")).toBeVisible();
    expect(screen.getByText("£21,206.21")).toBeVisible();
    expect(screen.queryByText("Export calculation")).toBeNull();
    expect(screen.queryByText("Imported records")).toBeNull();
    expect(screen.getByText(/June 2030/)).toBeVisible();
    mockUseAssetTracker.mockReturnValue({
      ...tracker,
      household: {
        ...household,
        activeScope: { kind: "member", memberId: "sam" },
      },
    });
    rerender(<TaxPositionRoute />);
    expect(screen.getByLabelText("Tax view")).toHaveValue("person:sam");
    expect(screen.queryByRole("heading", { name: "Alex" })).toBeNull();
    expect(screen.queryByText(/June 2030/)).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Alex: Freelance design" }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText("Tax view"), {
      target: { value: "household" },
    });
    expect(screen.getByText("Export calculation")).toBeVisible();
  });

  it("offers individual tax setup and derives couple views only from saved relationships", () => {
    const current = mockUseAssetTracker();
    const saveTaxSetup = vi.fn().mockResolvedValue(undefined);
    const tracker = {
      ...current,
      household: {
        id: "household",
        members: [{ id: "alex", displayName: "Alex" }],
        activeScope: { kind: "household" as const },
      },
      taxPosition: undefined,
      taxMemberIds: ["alex"],
      taxSetupIncomeSuggestions: {
        alex: { taxable: 6_000_000, ni: 6_000_000 },
        sam: { taxable: 4_000_000, ni: 4_000_000 },
      },
      saveTaxSetup,
    } as ReturnType<typeof useAssetTracker>;
    mockUseAssetTracker.mockReturnValue(tracker);
    const { rerender } = render(<TaxPositionRoute />);
    expect(screen.getByRole("group", { name: "Alex" })).toBeVisible();
    expect(screen.queryByLabelText("Tax view")).not.toBeInTheDocument();

    mockUseAssetTracker.mockReturnValue({
      ...tracker,
      household: {
        ...tracker.household,
        members: [
          { id: "alex", displayName: "Alex" },
          { id: "sam", displayName: "Sam" },
        ],
      },
    });
    rerender(<TaxPositionRoute />);

    expect(screen.getByRole("group", { name: "Alex" })).toBeVisible();
    expect(screen.queryByLabelText("Tax view")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Person to set up")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: "Sam" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "Alex and Sam" }),
    ).not.toBeInTheDocument();
    const active = mockUseAssetTracker();
    mockUseAssetTracker.mockReturnValue({
      ...active,
      taxMemberIds: ["alex", "sam"],
    });
    rerender(<TaxPositionRoute />);
    expect(
      within(screen.getByLabelText("Tax view"))
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Whole household", "Self", "Sam"]);
    expect(screen.getByRole("heading", { name: "Sam" })).toBeVisible();

    mockUseAssetTracker.mockReturnValue({
      ...active,
      taxMemberIds: ["alex"],
      household: {
        ...active.household,
        relationships: [
          { memberId: "alex", otherMemberId: "sam", kind: "married" },
        ],
      },
    });
    rerender(<TaxPositionRoute />);
    const taxView = screen.getByLabelText("Tax view");
    const couple = screen.getByRole("option", { name: "Alex and Sam" });
    expect(
      within(taxView).queryByRole("option", { name: "Sam" }),
    ).not.toBeInTheDocument();
    fireEvent.change(taxView, {
      target: { value: couple.getAttribute("value") },
    });
    expect(
      screen.getByText(
        "Add tax inputs for both people to see a combined estimate.",
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Marriage Allowance eligibility" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "Alex" })).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "Sam" }),
    ).not.toBeInTheDocument();
  });
});
