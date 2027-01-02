import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { addDays, format, parseISO } from "date-fns";
import type { ReactNode } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AccountFlows } from "@/personal-finance-app/components/account-flows";
import { AccountsTable } from "@/personal-finance-app/components/accounts-table";
import { AdoptedForecastCard } from "@/personal-finance-app/components/adopted-forecast-card";
import { AssetAllocationHistoryChart } from "@/personal-finance-app/components/asset-allocation-history-chart";
import { AssetTrackerDashboard } from "@/personal-finance-app/components/asset-tracker-dashboard";
import { useAssetTracker } from "@/personal-finance-app/components/asset-tracker-provider";
import { DecisionScenarioComparison } from "@/personal-finance-app/components/decision-scenario-comparison";
import { FlowSankeyChart } from "@/personal-finance-app/components/flow-sankey-chart";
import { ForecastAssumptionManager } from "@/personal-finance-app/components/forecast-assumption-manager";
import { FutureCashFlowManager } from "@/personal-finance-app/components/future-cash-flow-manager";
import { HousingStrategyPlanner } from "@/personal-finance-app/components/housing-strategy-planner";
import { PortfolioContributionChart } from "@/personal-finance-app/components/portfolio-contribution-chart";
import { PortfolioGoal } from "@/personal-finance-app/components/portfolio-goal";
import {
  formatRunwayDuration,
  plannedExpenditureSourceId,
  RunwayChartTooltip,
} from "@/personal-finance-app/components/runway-forecast";
import { SpendingBaselineManager } from "@/personal-finance-app/components/spending-baseline-manager";
import { UpcomingFlows } from "@/personal-finance-app/components/upcoming-flows";
import type {
  AccountDetailView,
  AdoptedDecisionForecastRecord,
  AdoptedForecastAction,
  AdoptedForecastReconciliation,
  PortfolioFinancialIndependence,
} from "@/personal-finance-app/domain";
import { getHouseholdTaxEstimate } from "@/personal-finance-app/domain";
import {
  buildFlowSankeyData as buildFlowSankeyDataAdapter,
  todayIsoDate,
} from "@/personal-finance-app/lib";
import { getDemoAssetTrackerData } from "@/personal-finance-app/lib/demoData";
import { DataQuality } from "../../components/data-quality";
import { buildRepository } from "../../domain";
import { getLatestPortfolioValuation } from "../../domain/assetTrackerQueries";
import { forecastReview } from "../../domain/dataQuality";

const buildFlowSankeyData = (
  accounts: Parameters<typeof buildFlowSankeyDataAdapter>[0],
  flows: Parameters<typeof buildFlowSankeyDataAdapter>[1],
  liabilityBalances: Parameters<typeof buildFlowSankeyDataAdapter>[2],
  asOfDate = "2026-01-01",
) => buildFlowSankeyDataAdapter(accounts, flows, liabilityBalances, asOfDate);

vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  LineChart: ({ children, data }: { children: ReactNode; data: unknown[] }) => (
    <div data-chart-data={JSON.stringify(data)} data-testid="line-chart">
      {children}
    </div>
  ),
  ComposedChart: ({
    children,
    data,
  }: {
    children: ReactNode;
    data: unknown[];
  }) => (
    <div data-chart-data={JSON.stringify(data)} data-testid="composed-chart">
      {children}
    </div>
  ),
  BarChart: ({ children, data }: { children: ReactNode; data: unknown[] }) => (
    <div data-chart-data={JSON.stringify(data)} data-testid="bar-chart">
      {children}
    </div>
  ),
  Bar: ({ children, dataKey }: { children?: ReactNode; dataKey: string }) => (
    <div data-series={dataKey} data-mark="bar">
      {children}
    </div>
  ),
  Area: ({ dataKey }: { dataKey: string }) => (
    <div data-range-series={dataKey} />
  ),
  Line: ({ dataKey, dot }: { dataKey: string; dot?: boolean }) => (
    <div
      data-dots={dot === false ? "hidden" : "visible"}
      data-series={dataKey}
    />
  ),
  CartesianGrid: () => null,
  ReferenceLine: ({ label, x }: { label?: { value?: string }; x?: number }) => (
    <div
      data-marker-x={x}
      data-testid={x == null ? undefined : "planned-spending-marker"}
    >
      {label?.value}
    </div>
  ),
  XAxis: () => null,
  YAxis: () => null,
  Legend: () => null,
  Sankey: ({
    align,
    data,
    link,
    node,
    onMouseEnter,
    onMouseLeave,
    sort,
  }: {
    align?: string;
    data: {
      links: Array<Record<string, unknown>>;
      nodes: Array<Record<string, unknown>>;
    };
    link?: (props: Record<string, unknown>) => ReactNode;
    node?: (props: Record<string, unknown>) => ReactNode;
    onMouseEnter?: (
      item: { index: number; payload: Record<string, unknown> },
      type: "link" | "node",
    ) => void;
    onMouseLeave?: () => void;
    sort?: boolean;
  }) => (
    <div data-align={align} data-sort={sort} data-testid="flow-sankey">
      {data.nodes.map((payload, index) => (
        <button
          aria-label={`Hover ${String(payload.id)}`}
          data-testid={`sankey-node-${String(payload.id)}`}
          key={String(payload.id)}
          onMouseEnter={() => onMouseEnter?.({ index, payload }, "node")}
          onMouseLeave={onMouseLeave}
          type="button"
        >
          <svg aria-hidden="true">
            {node?.({
              height: 20,
              index,
              payload: { ...payload, depth: index === 0 ? 0 : 1 },
              width: 12,
              x: 120,
              y: index * 24,
            })}
          </svg>
        </button>
      ))}
      {data.links.map((payload, index) => (
        <button
          aria-label={`Hover link ${index}`}
          data-testid={`sankey-link-${index}`}
          key={`${String(payload.flowKey)}:${index}`}
          onMouseEnter={() => onMouseEnter?.({ index, payload }, "link")}
          onMouseLeave={onMouseLeave}
          type="button"
        >
          <svg aria-hidden="true">
            {link?.({
              index,
              linkWidth: 10,
              payload,
              sourceControlX: 160,
              sourceX: 132,
              sourceY: index * 12 + 5,
              targetControlX: 200,
              targetX: 228,
              targetY: index * 12 + 5,
            })}
          </svg>
        </button>
      ))}
    </div>
  ),
  Tooltip: () => null,
}));

vi.mock("@/personal-finance-app/components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));

vi.mock("@/personal-finance-app/components/asset-allocation-chart", () => ({
  AssetAllocationChart: () => <p>Net worth composition</p>,
}));

vi.mock("@/personal-finance-app/components/account-balance-chart", () => ({
  AccountBalanceChart: () => <p>Account balances</p>,
}));

const mockUseAssetTracker = vi.mocked(useAssetTracker);
const FIXED_NOW = new Date("2026-07-03T12:00:00+01:00");
const originalScrollIntoView = Element.prototype.scrollIntoView;
const EMPTY_MONTHLY_BREAKDOWN = {
  baselineExpenditure: 0,
  explicitIncomeChange: { minimum: 0, expected: 0, maximum: 0 },
  explicitExpenditureChange: { minimum: 0, expected: 0, maximum: 0 },
  externalIncome: 0,
  accountTransfers: 0,
  debtPayments: 0,
  ordinaryRecurringOutflowsCoveredByBaseline: 0,
  committedCashFlows: 0,
  committedReceipts: 0,
  selectedDecisionCashFlows: 0,
  selectedDecisionReceipts: 0,
  possibleDecisions: { minimum: 0, expected: 0, maximum: 0 },
  possibleDecisionReceipts: { minimum: 0, expected: 0, maximum: 0 },
  spendingDrawdown: { cash: 0, liquid: 0, illiquid: 0, unfunded: 0 },
};
const EMPTY_FI: PortfolioFinancialIndependence = {
  periods: [],
  reconciledAnnualExpenditure: null,
  reconciledAnnualCurrentExpenditure: null,
  representativeAnnualExpenditure: null,
  representativeAnnualCurrentExpenditure: null,
  spendingBasis: {
    kind: "reconciled",
    baselineId: null,
    version: null,
    effectiveDate: null,
    currency: "GBP",
    annualEssentialSpending: null,
    annualDiscretionarySpending: null,
    annualDebtCashFlow: null,
  },
  mortgageCashFlow: null,
  mortgages: [],
  annualCashFlowWhileMortgage: null,
  annualExpenditureAfterMortgage: null,
  representativeAnnualSavings: null,
  savingsRate: null,
  takeHomeSavingsRate: null,
  currentCompensation: null,
  emergencyFund: 0,
  emergencyFundMonths: null,
  runway: {
    cash: { balance: 0, months: null },
    liquid: { balance: 0, months: null },
    total: { balance: 0, months: null },
  },
  runwayForecast: [],
  essentialOnlyRunwayForecast: [],
  target: null,
  progress: null,
  expectedRealReturn: null,
  projection: [],
  projectedFiDate: null,
  yearsToFi: null,
};

beforeAll(() => {
  for (const method of [
    "setPointerCapture",
    "releasePointerCapture",
    "hasPointerCapture",
  ]) {
    Object.defineProperty(HTMLElement.prototype, method, {
      configurable: true,
      value: vi.fn(),
    });
  }
  Element.prototype.scrollIntoView = vi.fn();
});

afterAll(() => {
  for (const method of [
    "setPointerCapture",
    "releasePointerCapture",
    "hasPointerCapture",
  ]) {
    Reflect.deleteProperty(HTMLElement.prototype, method);
  }
  Element.prototype.scrollIntoView = originalScrollIntoView;
});

function mockAssetTracker(
  overrides: Partial<ReturnType<typeof useAssetTracker>> = {},
) {
  const value = {
    accounts: [],
    accountDetails: [],
    netWorthData: [],
    netWorthDataByCurrency: { GBP: [], USD: [], EUR: [] },
    contributionData: [],
    assetAllocation: [],
    assetAllocationHistory: [],
    transfers: [],
    recurringFlows: [],
    plannedExpenditures: [],
    planningCases: [],
    futureCashFlows: [],
    forecastAssumptionSets: [],
    spendingBaselines: [],
    emergencyFundPlans: [],
    emergencyFundFacts: {
      essentialMonthlyExpenditure: null,
      monthlyDebtPayments: 0,
      employmentMonthlyIncome: null,
      monthlySideIncome: 0,
      annualInflationRate: 0.025,
    },
    compareDecisionScenario: vi.fn(() => ({
      requestedDecisionIds: [],
      includedDecisionIds: [],
      includedDependencyIds: [],
      warnings: [],
      materialDates: [],
      timeline: [],
      goalDates: {
        baseline: null,
        lowCost: null,
        expected: null,
        highCost: null,
      },
      actions: [],
      fundingMechanics: [],
      judgments: [],
    })),
    incomeHistory: [],
    financialIndependence: EMPTY_FI,
    household: {
      members: [
        { id: "alex", displayName: "Alex" },
        { id: "sam", displayName: "Sam" },
      ],
      activeScope: { kind: "household" },
    },
    housingPlanningPosition: null,
    portfolioReturn: null,
    positionSummary: null,
    inflation: 0.025,
    baseCurrency: "GBP" as const,
    valuationDate: null,
    valuationIssues: [],
    netWorthTarget: null,
    netWorthTargetIsReal: false,
    withdrawalRate: 0.04,
    hasLocalChanges: false,
    localDataStatus: "ready" as const,
    localDataError: null,
    createAccount: vi.fn(),
    recordBalance: vi.fn(),
    recordTransfer: vi.fn(),
    closeAccount: vi.fn(),
    deleteSnapshot: vi.fn(),
    addRecurringFlow: vi.fn(),
    createPlanningCase: vi.fn(),
    addCommitment: vi.fn(),
    addCashFlowDecision: vi.fn(),
    setCashFlowDecisionStatus: vi.fn(),
    setCommitmentStatus: vi.fn(),
    recordActualCashFlow: vi.fn(),
    deleteFutureCashFlow: vi.fn(),
    createForecastAssumptionSet: vi.fn(),
    addForecastAssumption: vi.fn(),
    saveSpendingBaseline: vi.fn(),
    versionForecastAssumptionSet: vi.fn(),
    deleteForecastAssumption: vi.fn(),
    addPlannedExpenditure: vi.fn(),
    deleteRecurringFlow: vi.fn(),
    deletePlannedExpenditure: vi.fn(),
    materializeFlow: vi.fn(),
    setExpectedReturn: vi.fn(),
    setInflation: vi.fn(),
    setWithdrawalRate: vi.fn(),
    setNetWorthTarget: vi.fn(),
    importIncomeHistory: vi.fn(),
    clearIncomeHistory: vi.fn(),
    resetData: vi.fn(),
    downloadBackup: vi.fn(),
    exportCsv: vi.fn(),
    previewBackup: vi.fn(),
    restoreBackup: vi.fn(),
    ...overrides,
  } as ReturnType<typeof useAssetTracker>;
  mockUseAssetTracker.mockReturnValue(value);
  return value;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("HousingStrategyPlanner", () => {
  it("compares four strategies while keeping net worth and withdrawal capital distinct", async ({
    onTestFinished,
  }) => {
    onTestFinished(stubResizeObserver());
    mockAssetTracker({
      housingPlanningPosition: {
        asOfDate: "2026-01-01",
        totalNetWorth: 500_000,
        withdrawalCapital: 300_000,
        homeValue: 400_000,
        mortgageBalance: 200_000,
        homeEquity: 200_000,
        annualNonHousingExpenditure: 24_000,
        annualInvestableIncome: 48_000,
        annualMortgageExpenditureRemoved: 0,
        annualMortgageCashRequired: 10_000,
        mortgagePayments: [
          {
            accountId: "mortgage",
            date: "2046-01-01",
            openingBalance: 200_000,
            principal: 200_000,
            interest: 0,
            fees: 0,
          },
        ],
        expectedRealReturn: 0.04,
        withdrawalRate: 0.04,
        mortgagePayoffDate: "2046-01-01",
      },
    });

    render(<HousingStrategyPlanner />);

    const annualSpending = screen.getByRole("list", {
      name: "Annual spending",
    });
    expect(annualSpending).toHaveTextContent("Stay£34,000");
    expect(annualSpending).toHaveTextContent("Sell and rentEnter annual rent");
    expect(annualSpending).toHaveTextContent(
      "DownsizeEnter a replacement home price",
    );
    expect(annualSpending).toHaveTextContent(
      "Equity releaseEnter a gross advance",
    );
    await userEvent.click(screen.getByText("Housing comparison figures"));
    const table = screen.getByRole("table", {
      name: "Housing strategy comparison",
    });
    expect(
      within(table).getByRole("rowheader", { name: "Stay" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Available capital" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Housing move date")).not.toBeVisible();

    await userEvent.click(screen.getByText("Adjust assumptions"));
    await userEvent.click(
      screen.getByText("Sell and rent", { selector: "summary" }),
    );
    await userEvent.clear(
      screen.getByRole("spinbutton", { name: "Sell and rent Annual rent" }),
    );
    await userEvent.type(
      screen.getByRole("spinbutton", { name: "Sell and rent Annual rent" }),
      "18000",
    );

    const sellRow = within(table)
      .getByRole("rowheader", { name: "Sell and rent" })
      .closest("tr");
    expect(sellRow).not.toBeNull();
    expect(sellRow).toHaveTextContent("£42,000");
    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: "Sell and rent Transaction costs",
      }),
      { target: { value: "8000" } },
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Net worth after transaction" }),
    );
    expect(
      screen.getByRole("list", { name: "Net worth after transaction" }),
    ).toHaveTextContent("Sell and rent£492,000");

    await userEvent.click(
      screen.getByText("Equity release", { selector: "summary" }),
    );
    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: "Equity release Gross equity advance",
      }),
      { target: { value: "40000" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: "Equity release New mortgage rate (%)",
      }),
      { target: { value: "6" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", {
        name: "Equity release Annual mortgage payment",
      }),
      { target: { value: "0" } },
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Cumulative mortgage interest" }),
    );
    const interestChart = screen.getByRole("img", {
      name: "Cumulative mortgage interest",
    });
    const chartData = within(interestChart)
      .getByTestId("line-chart")
      .getAttribute("data-chart-data");
    expect(JSON.parse(chartData ?? "[]")[1]).toMatchObject({
      "equity-release": 1200,
    });

    await userEvent.clear(
      screen.getByLabelText("Housing move date", { selector: "input" }),
    );
    expect(screen.getByLabelText("Housing move date")).toHaveValue(
      "2026-01-01",
    );
  });

  it("keeps settlement feedback while qualifying incomplete mortgage figures", async ({
    onTestFinished,
  }) => {
    onTestFinished(stubResizeObserver());
    mockAssetTracker({
      housingPlanningPosition: {
        asOfDate: "2026-01-01",
        totalNetWorth: 500_000,
        withdrawalCapital: 300_000,
        liquidCapital: 20_000,
        homeValue: 400_000,
        mortgageBalance: 200_000,
        homeEquity: 200_000,
        annualNonHousingExpenditure: 24_000,
        annualInvestableIncome: 48_000,
        annualMortgageExpenditureRemoved: 0,
        annualMortgageCashRequired: undefined,
        mortgagePayments: undefined,
        expectedRealReturn: 0.04,
        withdrawalRate: 0.04,
        mortgagePayoffDate: null,
      },
    });

    render(<HousingStrategyPlanner />);

    expect(
      screen.getByRole("list", { name: "Annual spending" }),
    ).toHaveTextContent("StayAdd current mortgage terms");

    await userEvent.click(screen.getByText("Adjust assumptions"));
    await userEvent.click(
      screen.getByText("Downsize", { selector: "summary" }),
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Downsize Replacement home" }),
      { target: { value: "250000" } },
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Downsize needs £50,000 at completion",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This comparison checks current liquid funds",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Available capital" }),
    );
    expect(
      screen.getByRole("list", { name: "Available capital" }),
    ).toHaveTextContent("DownsizeCheck funding");

    fireEvent.change(
      screen.getByLabelText("Housing move date", { selector: "input" }),
      { target: { value: "2027-01-01" } },
    );
    await userEvent.click(
      screen.getByText("Equity release", { selector: "summary" }),
    );
    for (const [name, value] of [
      ["Equity release Gross equity advance", "40000"],
      ["Equity release New mortgage rate (%)", "6"],
      ["Equity release Annual mortgage payment", "0"],
    ]) {
      fireEvent.change(screen.getByRole("spinbutton", { name }), {
        target: { value },
      });
    }
    expect(
      screen.queryByRole("img", { name: "Mortgage debt" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/future equity release/)).toBeVisible();
  });
});

function stubResizeObserver() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  return () => {
    vi.unstubAllGlobals();
  };
}

describe("AssetTrackerDashboard", () => {
  it("switches historical values only between available currencies", async ({
    onTestFinished,
  }) => {
    onTestFinished(stubResizeObserver());
    const user = userEvent.setup();
    const date = "2026-01-31";
    mockAssetTracker({
      accountDetails: [{ id: "account" } as AccountDetailView],
      netWorthDataByCurrency: {
        GBP: [{ date, total: 800 }],
        USD: [{ date, total: 1000 }],
        EUR: [{ date, total: null }],
      },
    });
    render(<AssetTrackerDashboard />);
    const history = () =>
      screen.getByRole("table", { name: "Market net worth over time" });
    await user.click(screen.getByText("View net worth data"));
    expect(history()).toHaveTextContent("£800");
    await user.click(
      screen.getByRole("combobox", { name: "Historical target currency" }),
    );
    expect(screen.queryByRole("option", { name: "EUR" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "USD" }));
    await user.click(screen.getByText("View net worth data"));
    expect(history()).toHaveTextContent("$1,000");
    expect(history()).not.toHaveTextContent("£800");
  });

  it("shows the household position instead of account and type counts", () => {
    mockAssetTracker({
      accountDetails: [{ id: "account" } as AccountDetailView],
      positionSummary: {
        date: "2026-01-31",
        grossAssets: 361_750,
        liabilities: 199_000,
        liquidAssets: 10_000,
        netWorth: 162_750,
      },
    });

    render(<AssetTrackerDashboard />);

    expect(screen.getByText("Total assets")).toBeVisible();
    expect(screen.getByText("£361,750.00")).toBeVisible();
    expect(screen.getByText("Liabilities")).toBeVisible();
    expect(screen.getByText("£199,000.00")).toBeVisible();
    expect(screen.getByText("Net worth")).toBeVisible();
    expect(screen.getByText("£162,750.00")).toBeVisible();
    expect(screen.getByText("Liquid assets")).toBeVisible();
    expect(screen.getByText("£10,000.00")).toBeVisible();
    expect(screen.queryByText("Open Accounts")).not.toBeInTheDocument();
    expect(screen.queryByText("Asset Types")).not.toBeInTheDocument();
  });

  it("marks position values unavailable when the portfolio cannot be valued", () => {
    mockAssetTracker({
      accountDetails: [{ id: "account" } as AccountDetailView],
    });

    render(<AssetTrackerDashboard />);

    expect(screen.getByText("Total assets")).toBeVisible();
    expect(screen.getByText("Liabilities")).toBeVisible();
    expect(screen.getByText("Net worth")).toBeVisible();
    expect(screen.getByText("Liquid assets")).toBeVisible();
    expect(screen.getAllByText("Unavailable")).toHaveLength(6);
  });

  it("reviews individual receipt coverage and tests household spending without changing balances", async () => {
    const data = getDemoAssetTrackerData();
    const today = "2026-12-18";
    data.settings.withdrawalRate = 0.04;
    data.incomeHistory = ["alex", "sam"].map((memberId) => ({
      date: "2026-11-30",
      amount: 1000,
      currency: "GBP",
      memberId,
    }));
    const repository = buildRepository(data);
    const valuation = getLatestPortfolioValuation(repository);
    const fi = {
      ...EMPTY_FI,
      annualCashFlowWhileMortgage: 24000,
      projectedFiDate: "2040-03-01",
    };
    const input = {
      repository,
      household: data.household,
      ownership: data.ownership,
      today,
      valuation,
      fi,
    };
    const review = forecastReview(input);
    const individual = forecastReview({
      ...input,
      household: {
        ...data.household,
        activeScope: { kind: "member", memberId: "sam" },
      },
    });
    expect(individual.people.map((p) => p.id)).toEqual(["sam"]);
    expect(review.people.map((p) => p.missing.length)).toEqual([11, 11]);
    const project = vi.fn((change: Parameters<typeof review.project>[0]) => ({
      date: change.kind === "balance" ? "2040-02-01" : "2040-05-01",
    }));
    const buildReview = vi.fn(() => ({ ...review, canCompare: true, project }));
    mockAssetTracker({
      valuationDate: valuation?.date,
      forecastReview: buildReview,
      financialIndependence: fi,
      accountDetails: [
        { id: "demo" } as ReturnType<
          typeof useAssetTracker
        >["accountDetails"][number],
      ],
    });
    render(<AssetTrackerDashboard />);
    expect(buildReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Data quality"));
    expect(
      await screen.findByText("What could move your FI date?"),
    ).toBeVisible();
    expect(screen.getAllByText(/· 1\/12/)).toHaveLength(2);
    fireEvent.change(
      screen.getByRole("combobox", { name: "Monthly spending change" }),
      {
        target: { value: "250" },
      },
    );
    const spending = screen.getByRole("button", { name: /Ongoing spending/ });
    fireEvent.click(spending);
    expect(spending).toHaveAttribute("aria-pressed", "true");
    expect(spending).toHaveTextContent("£75,000");
    expect(project).toHaveBeenLastCalledWith({
      kind: "spending",
      monthly: 250,
    });
    expect(screen.getByText("2 months later")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Review spending" }),
    ).toHaveAttribute("href", "/assettracker/cash-flow#spending");
    fireEvent.change(screen.getByRole("combobox", { name: "Older balances" }), {
      target: { value: "5" },
    });
    expect(
      screen.getByRole("link", { name: "Review account" }),
    ).toHaveAttribute(
      "href",
      expect.stringContaining("/assettracker/accounts?account="),
    );
    expect(project).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "balance" }),
    );
    expect(screen.getByText("1 month earlier")).toBeVisible();
    expect(getLatestPortfolioValuation(repository)).toEqual(valuation);
  });
  it("links to the affected cash-flow period and explains why a date is unavailable", () => {
    const data = getDemoAssetTrackerData();
    const review = forecastReview({
      repository: buildRepository(data),
      household: data.household,
      ownership: data.ownership,
      today: "2026-12-18",
      valuation: null,
      fi: EMPTY_FI,
    });
    mockAssetTracker({
      forecastReview: () => ({
        ...review,
        periods: [
          { end: "2026-10-31", spending: -50, funding: 100, amount: 100 },
        ],
      }),
    });
    render(<DataQuality />);
    expect(screen.getByRole("link", { name: /2026-10-31/ })).toHaveAttribute(
      "href",
      "/assettracker/cash-flow?period=2026-10-31#spending",
    );
    expect(
      screen.getByRole("link", { name: "Check FI inputs" }),
    ).toHaveAttribute("href", "/assettracker/planning#fi-results");
    expect(screen.getAllByText(/Value unavailable/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("combobox")).toBeNull();
  });
  it("offers clear next steps for an empty portfolio", () => {
    mockAssetTracker();

    render(<AssetTrackerDashboard />);

    expect(
      screen.getByRole("heading", { name: "Start with an account" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Add an account" }),
    ).toHaveAttribute("href", "/assettracker/accounts");
    expect(
      screen.getByRole("link", { name: "Import history" }),
    ).toHaveAttribute("href", "/assettracker/imports");
  });
});

describe("SpendingBaselineManager", () => {
  it("saves monthly spending as an annual manual baseline", async () => {
    const user = userEvent.setup();
    const saveSpendingBaseline = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({
      saveSpendingBaseline,
      valuationDate: "2025-12-31",
    });

    render(<SpendingBaselineManager />);

    await user.type(screen.getByLabelText("Essential spending"), "2000");
    await user.type(screen.getByLabelText("Discretionary spending"), "1000");
    await user.type(screen.getByLabelText("Debt cash flow"), "500");
    await user.type(
      screen.getByPlaceholderText(
        "Budget, statement, estimate, or other source",
      ),
      "Household budget",
    );
    await user.click(screen.getByRole("button", { name: "Use this budget" }));

    expect(saveSpendingBaseline).toHaveBeenCalledWith(
      expect.objectContaining({
        annualEssentialSpending: 24_000,
        annualDiscretionarySpending: 12_000,
        annualDebtCashFlow: 6_000,
        currency: "GBP",
        effectiveDate: "2025-12-31",
        ownership: {
          kind: "shared",
          shares: [
            { memberId: "alex", share: 0.5 },
            { memberId: "sam", share: 0.5 },
          ],
        },
        source: { kind: "manual" },
        sourceNotes: "Household budget",
      }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Your FI results now use £36,000/yr",
    );
    expect(
      screen.getByRole("link", { name: "View updated results" }),
    ).toHaveAttribute("href", "/assettracker/planning#fi-results");
  });

  it("accepts annual entry without multiplying the amounts", async () => {
    const user = userEvent.setup();
    const saveSpendingBaseline = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({ saveSpendingBaseline });
    render(<SpendingBaselineManager />);

    await user.click(
      screen.getByRole("combobox", { name: "Spending amount period" }),
    );
    await user.click(screen.getByRole("option", { name: "Annual" }));
    await user.type(screen.getByLabelText("Essential spending"), "24000");
    await user.type(screen.getByLabelText("Discretionary spending"), "12000");
    await user.type(screen.getByLabelText("Debt cash flow"), "6000");
    await user.click(screen.getByRole("button", { name: "Use this budget" }));

    expect(saveSpendingBaseline).toHaveBeenCalledWith(
      expect.objectContaining({
        annualEssentialSpending: 24_000,
        annualDiscretionarySpending: 12_000,
        annualDebtCashFlow: 6_000,
      }),
    );
  });

  it("creates a first reconciled baseline after confirming essentials", async () => {
    const user = userEvent.setup();
    const saveSpendingBaseline = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({
      saveSpendingBaseline,
      financialIndependence: {
        ...EMPTY_FI,
        periods: [
          {
            startDate: "2026-01-01",
            endDate: "2026-03-31",
            openingNetWorth: 100_000,
            closingNetWorth: 106_000,
            income: 12_000,
            netCapitalFlow: 6_000,
            personalCapitalFlow: 6_000,
            debtPrincipalFlow: 750,
            externalCapitalFlow: 0,
            retainedIncomeSource: "recorded-flows",
            valuationGain: 0,
            expenditure: 6_000,
            currentExpenditure: 6_750,
            days: 90,
            annualizedExpenditure: 24_349.5,
            annualizedCurrentExpenditure: 27_393.19,
          },
        ],
        reconciledAnnualExpenditure: 39_000,
        reconciledAnnualCurrentExpenditure: 42_000,
      },
    });

    render(<SpendingBaselineManager />);
    await user.type(screen.getByLabelText("Essential spending"), "2000");
    await user.click(screen.getByRole("button", { name: "Use history" }));

    expect(saveSpendingBaseline).toHaveBeenCalledWith(
      expect.objectContaining({
        annualEssentialSpending: 24_000,
        annualDiscretionarySpending: 15_000,
        annualDebtCashFlow: 3_000,
        source: {
          kind: "reconciled",
          periodStartDate: "2026-01-01",
          periodEndDate: "2026-03-31",
        },
      }),
    );
  });

  it("compares history and saves a reconciled version", async () => {
    const user = userEvent.setup();
    const saveSpendingBaseline = vi.fn().mockResolvedValue(undefined);
    const baseline = {
      id: "household-spending-v2",
      seriesId: "household-spending",
      version: 2,
      status: "active" as const,
      effectiveDate: "2026-04-01",
      annualEssentialSpending: 42_000,
      annualDiscretionarySpending: 5_398,
      annualDebtCashFlow: 0,
      currency: "GBP" as const,
      ownership: {
        kind: "shared" as const,
        shares: [
          { memberId: "alex", share: 0.5 },
          { memberId: "sam", share: 0.5 },
        ],
      },
      source: { kind: "manual" as const },
      sourceNotes: "Updated household budget",
      createdAt: "2026-04-01T12:00:00Z",
    };
    const previousReconciled = {
      ...baseline,
      id: "household-spending-v1",
      version: 1,
      status: "superseded" as const,
      effectiveDate: "2026-01-01",
      annualEssentialSpending: 12_000,
      source: {
        kind: "reconciled" as const,
        periodStartDate: "2026-01-01",
        periodEndDate: "2026-03-31",
      },
      sourceNotes: "Earlier reconciled history",
      createdAt: "2026-01-01T12:00:00Z",
    };
    mockAssetTracker({
      saveSpendingBaseline,
      spendingBaselines: [baseline, previousReconciled],
      financialIndependence: {
        ...EMPTY_FI,
        periods: [
          {
            startDate: "2026-01-01",
            endDate: "2026-03-31",
            openingNetWorth: 100_000,
            closingNetWorth: 106_000,
            income: 12_000,
            netCapitalFlow: 6_000,
            personalCapitalFlow: 6_000,
            debtPrincipalFlow: 750,
            externalCapitalFlow: 0,
            retainedIncomeSource: "recorded-flows",
            valuationGain: 0,
            expenditure: 6_000,
            currentExpenditure: 6_750,
            days: 90,
            annualizedExpenditure: 24_349.5,
            annualizedCurrentExpenditure: 27_393.19,
          },
        ],
        reconciledAnnualExpenditure: 17_398,
        reconciledAnnualCurrentExpenditure: 17_398,
        representativeAnnualExpenditure: 47_398,
        representativeAnnualCurrentExpenditure: 47_398,
        spendingBasis: {
          kind: "manual",
          baselineId: baseline.id,
          version: 2,
          effectiveDate: baseline.effectiveDate,
          currency: "GBP",
          annualEssentialSpending: 42_000,
          annualDiscretionarySpending: 5_398,
          annualDebtCashFlow: 0,
          sourceNotes: "Updated household budget",
        },
      },
    });

    render(<SpendingBaselineManager />);
    expect(screen.getAllByText("Manual")[0]).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Use history" }));
    expect(
      screen.getByRole("heading", { name: "Start from history" }),
    ).toBeVisible();
    expect(screen.getAllByText("£17,398/yr")[0]).toBeVisible();
    expect(screen.getByLabelText("Essential spending")).toHaveValue(1000);
    await user.click(screen.getByRole("button", { name: "Use history" }));

    expect(saveSpendingBaseline).toHaveBeenCalledWith(
      expect.objectContaining({
        annualEssentialSpending: 12_000,
        annualDiscretionarySpending: 5_398,
        annualDebtCashFlow: 0,
        source: {
          kind: "reconciled",
          periodStartDate: "2026-01-01",
          periodEndDate: "2026-03-31",
        },
      }),
    );
  });

  it("hydrates stored amounts and preserves personal ownership", async () => {
    const user = userEvent.setup();
    const saveSpendingBaseline = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({ localDataStatus: "loading", saveSpendingBaseline });
    const view = render(<SpendingBaselineManager />);
    await user.type(screen.getByLabelText("Essential spending"), "1500");
    const storedBaseline = {
      id: "household-spending-v1",
      seriesId: "household-spending",
      version: 1,
      status: "active" as const,
      effectiveDate: "2026-06-30",
      annualEssentialSpending: 24_000,
      annualDiscretionarySpending: 5_398,
      annualDebtCashFlow: 6_000,
      currency: "GBP" as const,
      ownership: { kind: "personal" as const, memberId: "alex" },
      source: { kind: "manual" as const },
      createdAt: "2026-07-01T12:00:00Z",
    };

    mockAssetTracker({
      localDataStatus: "ready",
      saveSpendingBaseline,
      spendingBaselines: [storedBaseline],
    });
    view.rerender(<SpendingBaselineManager />);

    await waitFor(() =>
      expect(screen.getByLabelText("Essential spending")).toHaveValue(1500),
    );
    expect(screen.getByLabelText("Discretionary spending")).toHaveValue(449.83);
    expect(screen.getByLabelText("Debt cash flow")).toHaveValue(500);
    expect(
      screen.getByRole("combobox", { name: "Spending baseline owner" }),
    ).toHaveTextContent("Alex");

    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(saveSpendingBaseline).toHaveBeenCalledWith(
      expect.objectContaining({
        ownership: { kind: "personal", memberId: "alex" },
      }),
    );
  });
});

describe("PortfolioGoal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    return stubResizeObserver();
  });

  it("compares Coast FI from today with an editable retirement date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
    mockAssetTracker({
      household: {
        id: "test",
        members: [
          { id: "alex", displayName: "Alex" },
          { id: "sam", displayName: "Sam", birthMonth: "1995-02" },
        ],
        activeScope: { kind: "household" },
      },
      valuationDate: "2026-01-01",
      financialIndependence: {
        ...EMPTY_FI,
        fiCapital: 400_000,
        expectedRealReturn: 0.05,
        target: 750_000,
        annualCashFlowWhileMortgage: 36_000,
        projection: [
          { date: "2027-01-01", target: 750_000, projected: 455_000 },
          { date: "2028-01-01", target: 750_000, projected: 525_000 },
        ],
      },
    });

    render(<PortfolioGoal />);
    const coast = within(screen.getByRole("region", { name: "Coast FI" }));
    expect(
      coast.getByRole("link", {
        name: "Compare job offers and part-time work",
      }),
    ).toHaveAttribute(
      "href",
      "/assettracker/decisions?tab=jobs#job-move-heading",
    );
    const targetDate = () => coast.getByLabelText("Target retirement date");
    const date = targetDate();
    const chart = coast.getByRole("img", {
      name: "Earliest retirement date by coast start date",
    });
    expect(chart).toBeVisible();
    const chartData = JSON.parse(
      within(chart).getByTestId("line-chart").getAttribute("data-chart-data") ??
        "[]",
    );
    expect(
      chartData.map((point: { coastDate: number }) => point.coastDate),
    ).toEqual([
      new Date(2026, 11, 14).getTime(),
      new Date(2027, 0, 1).getTime(),
      new Date(2028, 0, 1).getTime(),
    ]);
    expect(date).toHaveAttribute("min", "2026-12-14");
    expect(
      coast.getByText(/If you’d stopped saving at the Jan 2026 valuation/),
    ).toBeVisible();
    fireEvent.change(date, { target: { value: "2036-01-01" } });
    fireEvent.change(coast.getByLabelText(/Show ages for/), {
      target: { value: "sam" },
    });
    expect(coast.getAllByText(/· age /).length).toBeGreaterThan(0);
    expect(chartData[0].retirementDate).toBeGreaterThan(
      chartData[2].retirementDate,
    );
    expect(chartData[2].retirementDate).toBeLessThanOrEqual(
      new Date(2036, 0, 1).getTime(),
    );
    expect(coast.getByRole("slider", { name: "Coast FI end" })).toBeVisible();

    expect(targetDate()).toHaveValue("2036-01-01");
    expect(coast.getByText("Estimated coast date: Jan 2028")).toBeVisible();
    expect(coast.getByText(/more needed to start coasting/)).toBeVisible();
    expect(coast.getByText(/£36,000 a year/)).toBeVisible();
    expect(
      coast.getByRole("progressbar", { name: "Coast FI progress" }),
    ).toBeVisible();

    fireEvent.change(targetDate(), { target: { value: "2046-01-01" } });
    expect(
      coast.getByText("Estimated to meet this Coast FI target"),
    ).toBeVisible();
    expect(
      coast.getByText("Retirement target £750,000 in today's money."),
    ).toBeVisible();
  });

  it("distinguishes an estimated crossing since the last statement from a confirmed balance", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
    mockAssetTracker({
      valuationDate: "2026-01-01",
      financialIndependence: {
        ...EMPTY_FI,
        fiCapital: 100_000,
        expectedRealReturn: 0,
        target: 150_000,
        scheduledCashFlows: [{ date: "2028-02-01", amount: -5000 }],
        projection: [
          { date: "2026-10-01", target: 150_000, projected: 156_000 },
        ],
      },
    });
    render(<PortfolioGoal />);
    const coast = within(screen.getByRole("region", { name: "Coast FI" }));
    const date = coast.getByLabelText("Target retirement date");
    fireEvent.change(date, { target: { value: "2036-01-01" } });
    expect(coast.getByText(/Estimated crossing in Oct 2026/)).toBeVisible();
    expect(coast.getByText(/£5,000 set aside/)).toBeVisible();
    fireEvent.change(date, { target: { value: "2026-12-01" } });
    expect(
      coast.getByText(/Choose a retirement date from today/),
    ).toBeVisible();
  });

  it("keeps unpaid mortgage costs in an unreachable target when switching planning modes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
    mockAssetTracker({
      valuationDate: "2026-01-01",
      financialIndependence: {
        ...EMPTY_FI,
        fiCapital: 400_000,
        expectedRealReturn: 0,
        target: 751_000,
        mortgageReserve: 1000,
        mortgagePaymentsInTodaysMoney: [{ date: "2031-01-01", amount: 1000 }],
        projection: [
          { date: "2027-01-01", projected: 410_000, target: 751_000 },
        ],
      },
    });
    render(<PortfolioGoal />);
    const coast = within(screen.getByRole("region", { name: "Coast FI" }));
    fireEvent.change(coast.getByLabelText("Target retirement date"), {
      target: { value: "2030-01-01" },
    });
    expect(coast.getByText(/No coast date before retirement/)).toBeVisible();
    expect(
      coast.getByText(/including £1,000 for mortgage payments still due/),
    ).toBeVisible();
    fireEvent.click(coast.getByRole("button", { name: "By age" }));
    fireEvent.change(coast.getByLabelText("Current age"), {
      target: { value: "65" },
    });
    fireEvent.change(coast.getByLabelText("Retirement age"), {
      target: { value: "55" },
    });
    expect(coast.getByText(/Enter whole ages/)).toBeVisible();
    fireEvent.click(coast.getByRole("button", { name: "By date" }));
    expect(coast.getByLabelText("Target retirement date")).toHaveValue(
      "2030-01-01",
    );
  });

  it("estimates Coast FI from current and target ages", async () => {
    mockAssetTracker({
      valuationDate: "2026-01-01",
      financialIndependence: {
        ...EMPTY_FI,
        fiCapital: 400_000,
        expectedRealReturn: 0.05,
        target: 750_000,
      },
    });

    render(<PortfolioGoal />);
    const coast = within(screen.getByRole("region", { name: "Coast FI" }));
    await userEvent.click(coast.getByRole("button", { name: "By age" }));
    fireEvent.change(coast.getByLabelText("Current age"), {
      target: { value: "35" },
    });
    fireEvent.change(coast.getByLabelText("Retirement age"), {
      target: { value: "65" },
    });
    expect(coast.getByText(/Approximate retirement date/)).toBeVisible();
    expect(
      coast.getByText("Estimated to meet this Coast FI target"),
    ).toBeVisible();
  });

  it("updates the withdrawal rate used to derive the FI target", async () => {
    const setWithdrawalRate = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({ setWithdrawalRate });

    render(<PortfolioGoal />);

    const input = screen.getByLabelText("Withdrawal rate");
    await userEvent.clear(input);
    await userEvent.type(input, "3.5");
    await userEvent.tab();

    expect(setWithdrawalRate).toHaveBeenCalledWith(0.035);
  });

  it("preserves a stored withdrawal rate without persisting on an unchanged blur", async () => {
    const setWithdrawalRate = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({ withdrawalRate: 0.0355, setWithdrawalRate });

    render(<PortfolioGoal />);

    const input = screen.getByLabelText("Withdrawal rate");
    expect(input).toHaveValue(3.55);
    await userEvent.click(input);
    await userEvent.tab();

    expect(setWithdrawalRate).not.toHaveBeenCalled();
  });

  it("rejects an out-of-range withdrawal rate before saving", async () => {
    const setWithdrawalRate = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({ setWithdrawalRate });

    render(<PortfolioGoal />);

    const input = screen.getByLabelText("Withdrawal rate");
    await userEvent.clear(input);
    await userEvent.type(input, "0");
    await userEvent.tab();

    expect(setWithdrawalRate).not.toHaveBeenCalled();
    expect(
      screen.getByText("Withdrawal rate must be between 0.1% and 100%"),
    ).toBeVisible();
  });

  it("uses constrained mobile layout classes", () => {
    mockAssetTracker();

    const { container } = render(<PortfolioGoal />);

    expect(container.querySelector('[data-slot="card"]')).toHaveClass(
      "min-w-0",
    );
    expect(
      screen.getByRole("button", { name: "Add income history" }),
    ).toBeVisible();
  });

  it("uses a native progress element for an active goal", () => {
    mockAssetTracker({
      financialIndependence: {
        ...EMPTY_FI,
        periods: [],
        representativeAnnualExpenditure: 20_000,
        target: 500_000,
        progress: 0.25,
      },
    });

    render(<PortfolioGoal />);

    const progress = screen.getByRole("progressbar", {
      name: "Financial independence progress",
    });
    expect(progress.tagName).toBe("PROGRESS");
    expect(progress).toHaveAttribute("max", "1");
    expect(progress).toHaveAttribute("value", "0.25");
  });

  it("excludes closed accounts from the current FI net worth", () => {
    mockAssetTracker({
      accounts: [
        {
          id: "open-isa",
          name: "Open ISA",
          provider: "Broker",
          currency: "GBP" as const,
          assetType: "stocks",
          expectedAnnualReturn: 0.07,
          isOpen: true,
          latestBalance: 10_000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "closed-isa",
          name: "Closed ISA",
          provider: "Broker",
          currency: "GBP" as const,
          assetType: "stocks",
          expectedAnnualReturn: 0.07,
          isOpen: false,
          latestBalance: 5_000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      financialIndependence: {
        ...EMPTY_FI,
        target: 100_000,
        progress: 0.1,
      },
    });

    render(<PortfolioGoal />);

    expect(screen.getByText(/Total net worth is £10,000/)).toBeVisible();
  });

  it("plots current and long-term spending and switches to retained income", async () => {
    mockAssetTracker({
      incomeHistory: [
        { date: "2026-01-31", amount: 4_000.75, currency: "GBP" },
        { date: "2026-02-28", amount: 4_200, currency: "GBP" },
      ],
      financialIndependence: {
        ...EMPTY_FI,
        periods: [
          {
            startDate: "2025-12-31",
            endDate: "2026-01-31",
            openingNetWorth: 100_000,
            closingNetWorth: 101_500.25,
            income: 4_000.75,
            netCapitalFlow: 1_500.25,
            personalCapitalFlow: 1_500.25,
            debtPrincipalFlow: 500,
            externalCapitalFlow: 0,
            retainedIncomeSource: "balance-change",
            valuationGain: 0,
            expenditure: 2_500.5,
            currentExpenditure: 3_000.5,
            days: 31,
            annualizedExpenditure: 29_455.04,
            annualizedCurrentExpenditure: 35_346.05,
          },
        ],
        representativeAnnualExpenditure: 29_455.04,
        representativeAnnualCurrentExpenditure: 35_346.05,
        target: 736_376,
        progress: 0.14,
      },
    });

    render(<PortfolioGoal />);

    expect(
      screen.getByRole("img", { name: "Income and spending by period" }),
    ).toBeVisible();
    expect(screen.getByTestId("composed-chart")).toHaveAttribute(
      "data-chart-data",
      JSON.stringify([
        {
          date: "2026-01-31",
          income: 4_000.75,
          expenditure: 2_500.5,
          currentExpenditure: 3_000.5,
          difference: 1_500.25,
        },
        { date: "2026-02-28", income: 4_200 },
      ]),
    );
    expect(document.querySelector('[data-series="income"]')).toBeVisible();
    expect(
      document.querySelector('[data-series="expenditure"]'),
    ).toHaveAttribute("data-dots", "visible");
    expect(
      document.querySelector('[data-series="currentExpenditure"]'),
    ).toHaveAttribute("data-dots", "visible");
    const table = screen.getByRole("table", {
      name: "Income and spending by period",
    });
    expect(
      within(table)
        .getAllByRole("cell")
        .map((cell) => cell.textContent),
    ).toEqual([
      "2026-01-31",
      "£4,000.75",
      "£2,500.50",
      "£3,000.50",
      "£1,500.25",
      "2026-02-28",
      "£4,200.00",
      "Awaiting reconciliation",
      "Awaiting reconciliation",
      "Awaiting reconciliation",
    ]);
    expect(screen.getByText("Estimated from balances")).toBeVisible();
    expect(
      screen.getByText("£35,346/yr current spending, including debt principal"),
    ).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Retained" }));

    expect(
      screen.getByRole("img", { name: "Income retained by period" }),
    ).toBeVisible();
    expect(document.querySelector('[data-series="income"]')).toBeNull();
    expect(document.querySelector('[data-series="expenditure"]')).toBeNull();
    expect(
      document.querySelector('[data-series="difference"]'),
    ).toHaveAttribute("data-mark", "bar");
  });

  it("estimates the gross salary to coast and adjusts payroll without changing the plan", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    mockAssetTracker({
      financialIndependence: {
        ...EMPTY_FI,
        representativeAnnualCurrentExpenditure: 34_476,
      },
    });
    render(<PortfolioGoal />);
    const coast = within(screen.getByRole("region", { name: "Coast FI" }));
    expect(coast.getByText("£42,995 a year")).toBeVisible();
    fireEvent.click(coast.getByText("Salary assumptions"));
    const change = (label: string, value: string) =>
      fireEvent.change(coast.getByLabelText(label), { target: { value } });
    change("Employee pension contribution (£/yr)", "1000");
    expect(coast.getByText("£43,995 a year")).toBeVisible();
    change("Pension method", "net-pay");
    expect(coast.queryByText("£43,995 a year")).toBeNull();
    change("UK tax region", "scotland");
    expect(coast.getByText(/National Insurance in Scotland/)).toBeVisible();
    change("Other payroll deductions (£/yr)", "-1");
    expect(coast.getByText("Estimate unavailable")).toBeVisible();
    change("Other payroll deductions (£/yr)", "400");
    expect(coast.queryByText("Estimate unavailable")).toBeNull();
    change("Other take-home income (£/yr)", "-1");
    expect(coast.getByText("Estimate unavailable")).toBeVisible();
    change("Other take-home income (£/yr)", "34476");
    expect(coast.getByText("Covered by other income")).toBeVisible();
  });

  it("uses the only earner's saved region and reports unavailable payroll rules", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2099-12-09T12:00:00Z"));
    mockAssetTracker({
      employmentPayReferences: [{ jurisdiction: "wales" }] as ReturnType<
        typeof useAssetTracker
      >["employmentPayReferences"],
      financialIndependence: {
        ...EMPTY_FI,
        representativeAnnualCurrentExpenditure: 30_000,
      },
    });
    render(<PortfolioGoal />);
    const coast = within(screen.getByRole("region", { name: "Coast FI" }));
    expect(coast.getByText(/National Insurance in Wales/)).toBeVisible();
    expect(coast.getByText("Estimate unavailable")).toBeVisible();
  });

  it("shows the spending requirement without UK payroll in a different currency", () => {
    mockAssetTracker({
      baseCurrency: "EUR",
      financialIndependence: {
        ...EMPTY_FI,
        annualCashFlowWhileMortgage: 23000,
      },
    });
    render(<PortfolioGoal />);
    const coast = within(screen.getByRole("region", { name: "Coast FI" }));
    expect(coast.getByText(/€23,000 a year/)).toBeVisible();
    expect(coast.queryByText("Estimated gross salary to coast")).toBeNull();
  });

  it("keeps car loan principal in the Coast salary alongside scheduled mortgage payments", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
    // £24,000 spending plus £7,200 mortgage and £3,276 car loan principal.
    mockAssetTracker({
      financialIndependence: {
        ...EMPTY_FI,
        representativeAnnualExpenditure: 24_000,
        representativeAnnualCurrentExpenditure: 33_276,
        mortgageCashFlow: {
          annualRequiredCashFlow: 14_400,
          annualEconomicCost: 7_200,
          annualPrincipal: 7_200,
          payoffDate: "2045-12-01",
        },
        annualCashFlowWhileMortgage: 34_476,
      },
    });
    render(<PortfolioGoal />);
    const coast = within(screen.getByRole("region", { name: "Coast FI" }));
    expect(
      coast.getByText(/£34,476 a year, including scheduled mortgage payments/),
    ).toBeVisible();
    expect(coast.getByText("£42,995 a year")).toBeVisible();
    expect(screen.getByText("£34,476/yr")).toBeVisible();
  });

  it("separates mortgage cash flow, principal, and post-payoff spending", () => {
    mockAssetTracker({
      financialIndependence: {
        ...EMPTY_FI,
        representativeAnnualExpenditure: 24_000,
        representativeAnnualCurrentExpenditure: 30_000,
        mortgageCashFlow: {
          annualRequiredCashFlow: 14_400,
          annualEconomicCost: 7_200,
          annualPrincipal: 7_200,
          payoffDate: "2045-12-01",
        },
        annualCashFlowWhileMortgage: 31_200,
        annualExpenditureAfterMortgage: 16_800,
        target: 420_000,
      },
    });

    render(<PortfolioGoal />);

    expect(screen.getByText("Mortgage cash flow")).toBeVisible();
    expect(screen.getByText(/after payoff in Dec 2045/)).toBeVisible();
    expect(screen.getByText("Cash needed while mortgaged")).toBeVisible();
    expect(screen.getByText("£31,200/yr")).toBeVisible();
    expect(
      screen.getByText(/£31,200 a year, including scheduled mortgage payments/),
    ).toBeVisible();
    expect(screen.getByText("Of which principal")).toBeVisible();
    expect(screen.getByText("£7,200/yr")).toBeVisible();
    expect(screen.getByText("Spending after payoff")).toBeVisible();
    expect(screen.getByText("£16,800/yr")).toBeVisible();
  });

  it("shows emergency runway, savings rate, and a portfolio years-to-FI projection", () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    mockAssetTracker({
      household: {
        id: "household",
        activeScope: { kind: "household" },
        members: [
          { id: "alex", displayName: "Alex", birthMonth: "1990-08" },
          { id: "sam", displayName: "Sam", birthMonth: "1991-07" },
        ],
      },
      plannedExpenditures: [
        {
          id: "holiday",
          name: "Holiday",
          amount: 7_200,
          date: "2027-01-15",
          fromAccountId: "current",
        },
      ],
      futureCashFlows: [
        {
          id: "holiday",
          name: "Holiday",
          kind: "commitment",
          status: "active",
          changeability: "variable",
          refundable: false,
          labels: [],
          currency: "EUR",
          stages: [
            {
              id: "payment-1",
              direction: "payment",
              fromAccountId: "current",
              amount: 7_200,
              dueDate: "2027-01-15",
              actuals: [],
            },
          ],
        },
      ],
      financialIndependence: {
        ...EMPTY_FI,
        representativeAnnualExpenditure: 24_000,
        representativeAnnualSavings: 12_000,
        savingsRate: 0.333,
        takeHomeSavingsRate: 0.25,
        currentCompensation: {
          annualTakeHomeIncome: 32_000,
          annualTakeHomeSavings: 8_000,
          annualEmployeePensionContribution: 3_000,
          annualEmployerPensionContribution: 1_000,
        },
        emergencyFund: 9_000,
        emergencyFundMonths: 4.5,
        runway: {
          cash: { balance: 9_000, months: 4.5 },
          liquid: { balance: 84_000, months: 42 },
          total: { balance: 150_000, months: 75 },
        },
        runwayForecast: [
          {
            date: "2026-07-03",
            cashBalance: 9_000,
            liquidBalance: 84_000,
            totalBalance: 150_000,
            cashMonths: 4.5,
            liquidMonths: 42,
            totalMonths: 75,
            baselineCashMonths: 4.5,
            baselineLiquidMonths: 42,
            baselineTotalMonths: 75,
            monthlyBreakdown: EMPTY_MONTHLY_BREAKDOWN,
          },
          {
            date: "2027-07-03",
            cashBalance: 12_000,
            liquidBalance: 96_000,
            totalBalance: 172_800,
            cashMonths: 6,
            liquidMonths: 48,
            totalMonths: 86.4,
            baselineCashMonths: 7,
            baselineLiquidMonths: 50,
            baselineTotalMonths: 90,
            shortfallDebt: 750,
            monthlyBreakdown: EMPTY_MONTHLY_BREAKDOWN,
          },
        ],
        target: 600_000,
        fiAnnualSavings: 12000,
        fiCapital: 150000,
        progress: 0.25,
        expectedRealReturn: 0.04,
        projection: [
          { date: "2026-07-03", projected: 150_000, target: 600000 },
          { date: "2038-07-03", projected: 600_100, target: 600000 },
        ],
        projectedFiDate: "2038-07-03",
        yearsToFi: 12,
      },
    });

    render(<PortfolioGoal />);

    expect(screen.getByText("33.3%")).toBeVisible();
    expect(screen.getByText("All-in savings rate")).toBeVisible();
    expect(screen.getByText(/25.0% from take-home pay/)).toBeVisible();
    expect(screen.getByText(/£3,000 employee pension/)).toBeVisible();
    expect(screen.getAllByText("£9,000")[0]).toBeVisible();
    expect(
      screen.getByRole("img", {
        name: "Financial runway from cash, liquid assets, and total net worth",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", { name: "Financial runway data" }),
    ).toHaveTextContent(
      "Cash£9,0004.5 monthsLiquid assets£84,0003.5 yearsTotal net worth£150,0006.3 years",
    );
    expect(
      screen.getByRole("img", {
        name: "Expected cash, liquid asset, and total net worth runway over time",
      }),
    ).toBeVisible();
    expect(screen.getByTestId("planned-spending-marker")).toHaveTextContent(
      "€7,200",
    );
    expect(screen.getByText(/marked on their expected dates/)).toBeVisible();
    expect(
      screen.getByText("3.6 months less after future cash flows"),
    ).toBeVisible();
    expect(screen.getByText(/Funding gap from Jul 2027/)).toBeVisible();
    expect(
      screen.getByText(/Cumulative funding gap deducted from net worth: £750/),
    ).toBeVisible();
    expect(screen.getByText("12.0 years")).toBeVisible();
    expect(screen.getByText("Simple FI projection")).toBeVisible();
    expect(
      screen.getByText(
        /Around Jul 2038 · Alex age 47 · Sam age 47.*projected saving and dated commitments/,
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("img", {
        name: "Projected financial assets against the financial independence target",
      }),
    ).toBeVisible();
  });
});

describe("RunwayForecast", () => {
  it("formats chart values as years, months, and days", () => {
    expect(formatRunwayDuration(0)).toBe("0 days");
    expect(formatRunwayDuration(0.8)).toBe("24d");
    expect(formatRunwayDuration(188)).toBe("15y 8mo");
    expect(formatRunwayDuration(18.5)).toBe("1y 6mo 15d");
  });

  it("shows readable runway values and planned spending in the tooltip", () => {
    const holiday = {
      id: "holiday",
      name: "Japan holiday",
      amount: 7_200,
      date: "2027-01-15",
      direction: "payment" as const,
      fromAccountId: "current",
    };
    const point = {
      date: "2027-02-03",
      timestamp: parseISO("2027-02-03").getTime(),
      cashBalance: 9_000,
      liquidBalance: 84_000,
      totalBalance: 150_000,
      cashMonths: 4.5,
      liquidMonths: 42,
      totalMonths: 188,
      baselineCashMonths: 5,
      baselineLiquidMonths: 45,
      baselineTotalMonths: 192,
      monthlyBreakdown: EMPTY_MONTHLY_BREAKDOWN,
      forecastCashFlows: [
        {
          ...holiday,
          futureCashFlowId: holiday.id,
          stageId: "payment-1",
          currency: "EUR" as const,
          kind: "commitment" as const,
        },
      ],
    };

    render(
      <RunwayChartTooltip
        active
        payload={[
          {
            color: "purple",
            dataKey: "totalMonths",
            payload: point,
            value: 188,
          },
        ]}
      />,
    );

    expect(screen.getByText("3 Feb 2027")).toBeVisible();
    expect(screen.getByText("Total net worth")).toBeVisible();
    expect(screen.getByText("15y 8mo")).toBeVisible();
    expect(screen.getByText("Future cash flows applied")).toBeVisible();
    expect(screen.getByText("Japan holiday · 15 Jan")).toBeVisible();
    expect(screen.getByText("−€7,200")).toBeVisible();
  });

  it("adds a dated commitment from the selected account", async () => {
    const addCommitment = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({
      accounts: [
        {
          id: "current",
          name: "Current account",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          liquidity: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 10_000,
          latestSnapshotDate: "2026-07-01",
          cagr: null,
        },
      ],
      addCommitment,
    });

    render(<FutureCashFlowManager />);

    await userEvent.type(screen.getByLabelText("Name"), "New car");
    await userEvent.type(screen.getByLabelText("Amount"), "12000");
    await userEvent.click(
      screen.getByRole("button", { name: "Add commitment" }),
    );

    expect(addCommitment).toHaveBeenCalledWith({
      name: "New car",
      planningCaseId: undefined,
      labels: [],
      currency: "GBP",
      changeability: "fixed",
      refundable: false,
      stages: [
        {
          amount: 12_000,
          direction: "payment",
          dueDate: format(addDays(parseISO(todayIsoDate()), 1), "yyyy-MM-dd"),
          fromAccountId: "current",
        },
      ],
    });
  });

  it("adds a receipt with an explicit destination and gross-to-net lineage", async () => {
    const user = userEvent.setup();
    const addCommitment = vi.fn().mockResolvedValue(undefined);
    mockAssetTracker({
      accounts: [
        {
          id: "current",
          name: "Current account",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          liquidity: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 10_000,
          latestSnapshotDate: "2026-07-01",
          cagr: null,
        },
      ],
      addCommitment,
    });
    render(<FutureCashFlowManager />);

    await user.click(screen.getByRole("checkbox", { name: "Refundable" }));
    await user.click(screen.getByRole("combobox", { name: "Direction" }));
    await user.click(screen.getByRole("option", { name: "Receipt" }));
    await user.type(screen.getByLabelText("Name"), "Employment settlement");
    await user.type(screen.getByLabelText("Amount"), "8000");
    await user.type(screen.getByLabelText("Gross amount"), "10000");
    await user.type(screen.getByLabelText("Tax"), "1500");
    await user.type(screen.getByLabelText("Fees"), "250");
    await user.type(screen.getByLabelText("Other deductions"), "250");
    await user.type(screen.getByLabelText("Source notes"), "Employer estimate");
    await user.type(
      screen.getByLabelText("Calculation lineage (comma separated)"),
      "settlement-v1, tax-2026",
    );
    await user.click(screen.getByRole("button", { name: "Add commitment" }));

    expect(
      screen.getByRole("combobox", { name: "Receive into" }),
    ).toBeVisible();
    expect(addCommitment).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Employment settlement",
        refundable: false,
        stages: [
          expect.objectContaining({
            direction: "receipt",
            toAccountId: "current",
            amount: 8_000,
            amountBreakdown: {
              grossAmount: 10_000,
              taxAmount: 1_500,
              feeAmount: 250,
              deductions: [{ label: "Other deductions", amount: 250 }],
              netAmount: 8_000,
              sourceNotes: "Employer estimate",
              calculationLineage: ["settlement-v1", "tax-2026"],
            },
          }),
        ],
      }),
    );
  }, 15_000);

  it("falls back when the selected payment account is no longer eligible", () => {
    const currentAccount = {
      id: "current",
      name: "Current account",
      provider: "Bank",
      currency: "GBP" as const,
      assetType: "cash" as const,
      liquidity: "cash" as const,
      expectedAnnualReturn: 0,
      isOpen: true,
      latestBalance: 10_000,
      latestSnapshotDate: "2026-07-01",
      cagr: null,
    };
    const stocksIsa = {
      ...currentAccount,
      id: "stocks-isa",
      name: "Stocks ISA",
      assetType: "stocks" as const,
      liquidity: "liquid" as const,
    };
    expect(
      plannedExpenditureSourceId([currentAccount, stocksIsa], "stocks-isa"),
    ).toBe("stocks-isa");
    expect(plannedExpenditureSourceId([currentAccount], "stocks-isa")).toBe(
      "current",
    );
  });
});

describe("DecisionScenarioComparison", () => {
  it("compares selected choices without collapsing judgment inputs into a score", async () => {
    const adoptDecisionForecast = vi.fn().mockResolvedValue(undefined);
    const decision = {
      id: "extension",
      name: "Extension",
      planningCaseId: "home",
      kind: "decision" as const,
      status: "selected" as const,
      importance: "More living space",
      confidence: 0.6,
      reversibility: "irreversible" as const,
      dependencyIds: [],
      alternativeToIds: [],
      labels: [],
      currency: "GBP" as const,
      stages: [
        {
          id: "build",
          direction: "payment" as const,
          fromAccountId: "current",
          expectedDate: "2027-07-01",
          minimumAmount: 35_000,
          expectedAmount: 45_000,
          maximumAmount: 55_000,
          actuals: [],
        },
      ],
    };
    const metrics = {
      cashBalance: 20_000,
      liquidBalance: 60_000,
      totalBalance: 150_000,
      cashMonths: 8,
      liquidMonths: 24,
      totalMonths: 60,
      reserveCoverageMonths: 5,
      accountShortfalls: [],
    };
    const compareDecisionScenario = vi.fn(() => ({
      requestedDecisionIds: ["extension"],
      includedDecisionIds: ["extension"],
      includedDependencyIds: [],
      warnings: [],
      materialDates: ["2027-07-01"],
      timeline: [
        {
          date: "2027-07-01",
          isMaterialDate: true,
          baseline: { ...metrics, cashBalance: 65_000, totalBalance: 195_000 },
          lowCost: { ...metrics, cashBalance: 30_000, totalBalance: 160_000 },
          expected: metrics,
          highCost: { ...metrics, cashBalance: 10_000, totalBalance: 140_000 },
          cumulativeEffect: {
            cash: -45_000,
            liquid: -45_000,
            total: -45_000,
            cashMonths: -18,
            liquidMonths: -18,
            totalMonths: -18,
          },
          marginalEffect: {
            cash: -45_000,
            liquid: -45_000,
            total: -45_000,
            cashMonths: -18,
            liquidMonths: -18,
            totalMonths: -18,
          },
          accountEffects: [
            {
              accountId: "current",
              accountName: "Current account",
              baselineBalance: 65_000,
              expectedBalance: 20_000,
              lowCostBalance: 30_000,
              highCostBalance: 10_000,
              cumulativeEffect: -45_000,
              marginalEffect: -45_000,
            },
          ],
        },
      ],
      goalDates: {
        baseline: "2035-01-01",
        lowCost: "2037-01-01",
        expected: "2038-01-01",
        highCost: "2040-01-01",
      },
      actions: [
        {
          id: "extension:build",
          sourceDecisionId: "extension",
          sourceStageId: "build",
          accountId: "current",
          date: "2027-07-01",
          cadence: "once" as const,
          kind: "payment" as const,
          name: "Extension",
          accountName: "Current account",
          amount: 45_000,
          currency: "GBP" as const,
          countsAsExpenditure: true,
        },
      ],
      fundingMechanics: [
        {
          id: "extension:build",
          accountId: "cash",
          decisionName: "Extension",
          stageName: "Payment",
          accountName: "Current account",
          fundingMethod: "cash" as const,
          liquidity: "cash" as const,
          annualReturn: 0.02,
          accessDelayDays: 0,
          currency: "GBP" as const,
          convertsToBaseCurrency: false,
          taxAndFees: "Fees are included in the entered amount.",
        },
      ],
      judgments: [
        {
          id: "extension",
          name: "Extension",
          planningCaseId: "home",
          importance: "More living space",
          confidence: 0.6,
          reversibility: "irreversible" as const,
        },
      ],
    }));
    mockAssetTracker({
      futureCashFlows: [decision],
      planningCases: [
        { id: "home", name: "Home work", labels: [], checklistItems: [] },
      ],
      emergencyFundPlans: [
        {
          id: "reserve-v1",
          seriesId: "reserve",
          name: "Reserve",
          version: 1,
          status: "active",
          createdAt: "2026-01-01T12:00:00Z",
          essentialMonthlyExpenditure: 2_000,
          annualIrregularEssentialCosts: 0,
          monthlyDebtPayments: 0,
          employmentMonthlyIncome: 4_000,
          monthlySideIncome: 0,
          accessNeedDays: 7,
          missingData: [],
          coverageMonths: [6, 12],
          accountPolicies: [],
          stressScenarios: [
            {
              id: "loss",
              name: "Income loss",
              durationMonths: 6,
              employmentIncomeLossRate: 1,
              sideIncomeDelayMonths: 0,
              unexpectedCost: 0,
              annualInflationRate: 0,
            },
          ],
        },
      ],
      compareDecisionScenario,
      adoptDecisionForecast,
    });

    render(<DecisionScenarioComparison />);

    expect(compareDecisionScenario).toHaveBeenCalledWith({
      decisionIds: ["extension"],
      horizonMonths: 60,
      reserveMonths: 6,
    });
    expect(
      screen.getByRole("img", {
        name: "Portfolio effect versus committed-only",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("img", {
        name: "Runway effect versus committed-only",
      }),
    ).toBeVisible();
    const fundingChecks = screen.getByRole("table", {
      name: "Projected funding account balance and reserve coverage for each payment",
    });
    expect(within(fundingChecks).getAllByText("1 Jul 2027")).toHaveLength(2);
    expect(within(fundingChecks).getByText("£20,000")).toBeVisible();
    expect(within(fundingChecks).getByText("5.0 months")).toBeVisible();
    expect(within(fundingChecks).getByText("Funded")).toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Adopt as live forecast" }),
    );
    expect(adoptDecisionForecast).toHaveBeenCalledWith({
      decisionIds: ["extension"],
      horizonMonths: 60,
      reserveMonths: 6,
    });
    await userEvent.click(screen.getByText("View exact figures"));
    expect(
      screen.getByRole("table", {
        name: "Decision effects on material cash-flow dates and at the selected horizon",
      }),
    ).toBeVisible();
    expect(
      screen.getAllByText("5.0 months, below the 6-month preference"),
    ).toHaveLength(2);
    await userEvent.click(
      screen.getByText("Review assumptions and implied actions"),
    );
    expect(
      screen.getByText(
        "These inputs remain separate. The comparison does not rank the choices.",
      ),
    ).toBeVisible();
    expect(screen.getByText("Jan 2038")).toBeVisible();
    expect(
      screen.getByText("Extension · Current account", { exact: false }),
    ).toBeVisible();
  });

  it("plots mutually exclusive choices as separate paths", () => {
    const decisions = [
      {
        id: "extension",
        name: "Extension",
        kind: "decision" as const,
        status: "selected" as const,
        reversibility: "irreversible" as const,
        dependencyIds: [],
        alternativeToIds: ["loft"],
        labels: [],
        currency: "GBP" as const,
        stages: [],
      },
      {
        id: "loft",
        name: "Loft conversion",
        kind: "decision" as const,
        status: "considering" as const,
        reversibility: "irreversible" as const,
        dependencyIds: [],
        alternativeToIds: ["extension"],
        labels: [],
        currency: "GBP" as const,
        stages: [],
      },
    ];
    const compareDecisionScenario = vi.fn(
      ({ decisionIds }: { decisionIds: readonly string[] }) => ({
        requestedDecisionIds: [...decisionIds],
        includedDecisionIds: [...decisionIds],
        includedDependencyIds: [],
        warnings: [],
        materialDates: [],
        timeline: [],
        goalDates: {
          baseline: null,
          lowCost: null,
          expected: null,
          highCost: null,
        },
        actions: [],
        fundingMechanics: [],
        judgments: [],
      }),
    );
    mockAssetTracker({
      futureCashFlows: decisions,
      compareDecisionScenario,
    });

    render(<DecisionScenarioComparison />);

    expect(
      screen.getByText(
        "Mutually exclusive choices are shown as separate paths, not added together.",
      ),
    ).toBeVisible();
    expect(compareDecisionScenario).toHaveBeenCalledWith({
      decisionIds: ["extension"],
      horizonMonths: 60,
      reserveMonths: null,
    });
    expect(compareDecisionScenario).toHaveBeenCalledWith({
      decisionIds: ["loft"],
      horizonMonths: 60,
      reserveMonths: null,
    });
    expect(compareDecisionScenario).not.toHaveBeenCalledWith(
      expect.objectContaining({ decisionIds: ["extension", "loft"] }),
    );
  });
});

describe("AdoptedForecastCard", () => {
  const forecastAction = {
    id: "extension:save",
    sourceDecisionId: "extension",
    sourceStageId: "build",
    accountId: "current",
    date: "2026-11-01",
    cadence: "monthly",
    kind: "saving",
    name: "Save for the extension",
    accountName: "Current account",
    amount: 1_000,
    currency: "GBP",
  } satisfies AdoptedForecastAction;
  const forecast = {
    id: "forecast-1",
    kind: "adopted-forecast",
    title: "Extension live forecast",
    adoptedAt: "2026-10-17T12:00:00.000Z",
    calculationVersion: "decision-scenario-v1",
    selectedDecisions: [{ id: "extension", name: "Build an extension" }],
    undecidedDecisions: [{ id: "loft", name: "Convert the loft" }],
    planningCases: [{ id: "home", name: "Improve the house" }],
    commitments: [{ id: "tax", name: "Council tax" }],
    sourceBalances: [
      {
        accountId: "current",
        accountName: "Current account",
        date: "2026-10-01",
        balance: 60_000,
        currency: "GBP",
      },
    ],
    assumptionSets: [
      {
        id: "household-v1",
        seriesId: "household",
        name: "Household changes",
        version: 1,
        incomeAssumptionIds: ["bonus"],
        expenditureAssumptionIds: ["energy"],
      },
    ],
    reservePreference: { coverageMonths: 6 },
    rates: [
      {
        accountId: "current",
        accountName: "Current account",
        annualRate: 0.02,
        effectiveDate: "2026-10-17",
      },
    ],
    actions: [forecastAction],
    balanceCheckpoints: [
      {
        date: "2027-07-01",
        accounts: [
          {
            accountId: "current",
            accountName: "Current account",
            expectedBalance: 20_000,
            currency: "GBP",
          },
        ],
      },
    ],
    reviews: [],
  } satisfies AdoptedDecisionForecastRecord;

  it("leads with exceptions and keeps the audit trail on demand", async () => {
    const revisitAdoptedDecision = vi.fn().mockResolvedValue(undefined);
    const reconciliation = {
      actions: [
        {
          action: forecastAction,
          actualAmount: 1_100,
          actualDate: "2026-11-02",
          amountVariance: 100,
          timingVarianceDays: 1,
        },
        {
          action: {
            ...forecastAction,
            id: "survey",
            name: "Complete the survey",
          },
          actualAmount: 1_000,
          actualDate: "2026-11-04",
          amountVariance: 0,
          timingVarianceDays: 3,
        },
        {
          action: {
            ...forecastAction,
            id: "appliances",
            name: "Buy the appliances",
          },
          actualAmount: 1_075,
          actualDate: "2026-11-01",
          amountVariance: 75,
          timingVarianceDays: 0,
        },
      ],
      balances: [
        {
          checkpointDate: "2027-07-01",
          accountId: "current",
          accountName: "Current account",
          currency: "GBP",
          expectedBalance: 20_000,
          observedBalance: 19_500,
          observedAt: "2027-07-01",
          variance: -500,
        },
      ],
      varianceSources: [
        {
          kind: "changed-amount",
          label: "Build cost changed",
          subject: "Build an extension · 2 Nov 2026",
          amount: 100,
          decisionId: "extension",
        },
        {
          kind: "changed-timing",
          label: "Build started late",
          subject: "Build an extension · 2 Nov 2026",
          amount: null,
          decisionId: "extension",
        },
        {
          kind: "household-cash-flow",
          label: "Unexpected saving",
          subject: "Current account · 15 Mar 2027",
          amount: 500,
          decisionId: null,
        },
        {
          kind: "market-or-currency",
          label: "Account value moved",
          subject: "Current account · 1 Jul 2027",
          amount: -500,
          decisionId: null,
        },
        {
          kind: "revised-assumption",
          label: "Income changed",
          subject: "Household changes · v1",
          amount: null,
          decisionId: null,
        },
      ],
    } satisfies AdoptedForecastReconciliation;
    mockAssetTracker({
      revisitAdoptedDecision,
      reconcileAdoptedForecast: vi.fn(() => reconciliation),
    });

    render(<AdoptedForecastCard forecast={forecast} />);

    expect(screen.getByText("Extension live forecast")).toBeVisible();
    expect(screen.getByText("£500 below forecast")).toBeVisible();
    expect(screen.getByText("Needs review")).toBeVisible();
    expect(
      screen.getByText("Observed 1 Jul 2027 · 1 of 1 balances"),
    ).toBeVisible();
    expect(screen.getByText("What changed")).toBeVisible();
    expect(screen.getByText("Biggest drivers")).toBeVisible();
    expect(screen.getByText("Actions needing attention")).toBeVisible();
    expect(screen.getByText("£100 higher · 1 day late")).toBeVisible();
    expect(screen.getByText("3 days late")).toBeVisible();
    expect(screen.getByText("£75 higher")).toBeVisible();
    expect(screen.queryByText(/£0 lower/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 days early/)).not.toBeInTheDocument();
    expect(screen.getByText("Frozen forecast sources")).not.toBeVisible();
    expect(screen.getByText("Convert the loft")).not.toBeVisible();
    await userEvent.click(screen.getByText("View plan details"));
    expect(screen.getByText("Improve the house")).toBeVisible();
    expect(screen.getByText("Convert the loft")).toBeVisible();
    expect(screen.getByText(/Save for the extension · monthly/)).toBeVisible();
    expect(screen.getByText(/Build cost changed/)).toHaveTextContent(
      "Changed amount: Build cost changed (£100)",
    );
    expect(
      screen.getByRole("img", { name: "Largest forecast changes" }),
    ).toBeVisible();
    expect(
      screen.getByRole("img", {
        name: "Adopted and observed account balances",
      }),
    ).toBeVisible();
    const charts = screen.getAllByTestId("bar-chart");
    expect(charts[0]).toHaveAttribute(
      "data-chart-data",
      expect.stringContaining(
        '"label":"Market / FX · Current account · 1 Jul 2027","amount":-500',
      ),
    );
    expect(charts[0]).toHaveAttribute(
      "data-chart-data",
      expect.stringContaining('"fill":"var(--chart-4)"'),
    );
    expect(charts[1]).toHaveAttribute(
      "data-chart-data",
      expect.stringContaining('"expected":20000,"observed":19500'),
    );

    await userEvent.click(
      screen.getByRole("button", {
        name: "Reopen decision: Build an extension",
      }),
    );
    await userEvent.type(
      screen.getByPlaceholderText("What changed?"),
      "Quote changed",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm reopen" }),
    );
    await waitFor(() =>
      expect(revisitAdoptedDecision).toHaveBeenCalledWith({
        forecastId: "forecast-1",
        decisionId: "extension",
        reason: "Quote changed",
      }),
    );
  });

  it("totals matching accounts and highlights the largest absolute difference", () => {
    const account = {
      checkpointDate: "2027-07-01",
      accountId: "current",
      accountName: "Current account",
      currency: "GBP" as const,
      expectedBalance: 20000,
      observedBalance: 19500,
      observedAt: "2027-07-01",
      variance: -500,
    };
    mockAssetTracker({
      reconcileAdoptedForecast: vi.fn(() => ({
        actions: [],
        balances: [
          account,
          {
            ...account,
            accountId: "reserve",
            accountName: "Reserve",
            observedBalance: 20600,
            variance: 600,
          },
        ],
        varianceSources: [],
      })),
    });
    render(<AdoptedForecastCard forecast={forecast} />);
    expect(screen.getByText("£100 above forecast")).toBeVisible();
    expect(screen.getByText(/Largest difference/)).toHaveTextContent(
      "Reserve was £600 above forecast",
    );
  });

  it("keeps late observations out of the checkpoint total and comparison chart", () => {
    mockAssetTracker({
      reconcileAdoptedForecast: vi.fn(() => ({
        actions: [],
        balances: [
          {
            checkpointDate: "2027-07-01",
            accountId: "current",
            accountName: "Current account",
            currency: "GBP" as const,
            expectedBalance: 20000,
            observedBalance: 19500,
            observedAt: "2027-07-02",
            variance: null,
          },
        ],
        varianceSources: [],
      })),
    });
    render(<AdoptedForecastCard forecast={forecast} />);
    expect(screen.getByText("Waiting for observations")).toBeVisible();
    expect(screen.getByText(/A total needs same-day balances/)).toBeVisible();
    expect(
      screen.getByText("Checkpoint 1 Jul 2027 · 0 of 1 balances"),
    ).toBeVisible();
    expect(
      screen.queryByText("Account balance comparison"),
    ).not.toBeInTheDocument();
  });

  it("shows why a decision was reopened and links to scenario review", () => {
    mockAssetTracker({
      reconcileAdoptedForecast: vi.fn(() => ({
        actions: [],
        balances: [],
        varianceSources: [],
      })),
    });

    render(
      <AdoptedForecastCard
        forecast={{
          ...forecast,
          reviews: [
            {
              id: "extension-review",
              decisionId: "extension",
              requestedAt: "2027-02-01T12:00:00.000Z",
              reason: "The contractor quote changed.",
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Reopened 1 Feb 2027")).toBeVisible();
    expect(screen.getByText("The contractor quote changed.")).toBeVisible();
    expect(
      screen.getByText(/No longer included in the live forecast/),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Review scenarios" }),
    ).toHaveAttribute("href", "/assettracker/decisions?tab=compare");
    expect(
      screen.queryByRole("button", {
        name: "Reopen decision: Build an extension",
      }),
    ).not.toBeInTheDocument();
  });

  it("shows empty reconciliation states and reports a revisit failure", async () => {
    mockAssetTracker({
      revisitAdoptedDecision: vi.fn().mockRejectedValue(new Error("failed")),
      reconcileAdoptedForecast: vi.fn(() => ({
        actions: [],
        balances: [],
        varianceSources: [],
      })),
    });

    render(
      <AdoptedForecastCard
        forecast={{
          ...forecast,
          planningCases: [],
          reservePreference: { coverageMonths: null },
          actions: [],
          undecidedDecisions: [],
        }}
      />,
    );

    expect(screen.getByText("Waiting for observations")).toBeVisible();
    expect(screen.getByText("Awaiting data")).toBeVisible();
    await userEvent.click(screen.getByText("View plan details"));
    expect(screen.getByText("No named case")).toBeVisible();
    expect(screen.getByText("No warning threshold")).toBeVisible();
    expect(
      screen.getByText("No material variance has been observed yet."),
    ).toBeVisible();
    expect(screen.getByText("None")).toBeVisible();

    await userEvent.click(
      screen.getByRole("button", {
        name: "Reopen decision: Build an extension",
      }),
    );
    await userEvent.type(
      screen.getByPlaceholderText("What changed?"),
      "Costs changed",
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm reopen" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This decision could not be reopened.",
    );
  });
});

describe("ForecastAssumptionManager", () => {
  const currentAccount = {
    id: "current",
    name: "Current account",
    provider: "Bank",
    currency: "GBP" as const,
    assetType: "cash" as const,
    liquidity: "cash" as const,
    expectedAnnualReturn: 0,
    isOpen: true,
    latestBalance: 10_000,
    latestSnapshotDate: "2026-07-01",
    cagr: null,
  };
  const household = {
    id: "household",
    members: [
      { id: "alex", displayName: "Alex" },
      { id: "sam", displayName: "Sam" },
    ],
    activeScope: { kind: "household" as const },
  };
  const taxEstimate = getHouseholdTaxEstimate(getDemoAssetTrackerData());

  it("shows source lineage and manages reusable assumption-set versions", async () => {
    const createForecastAssumptionSet = vi.fn();
    const versionForecastAssumptionSet = vi.fn();
    const deleteForecastAssumption = vi.fn();
    mockAssetTracker({
      accounts: [currentAccount],
      household,
      taxEstimate,
      createForecastAssumptionSet,
      versionForecastAssumptionSet,
      deleteForecastAssumption,
      forecastAssumptionSets: [
        {
          id: "baseline-v1",
          seriesId: "baseline",
          name: "Previous outlook",
          version: 1,
          status: "superseded",
          createdAt: "2026-01-01T12:00:00Z",
          assumptions: [],
        },
        {
          id: "baseline-v2",
          seriesId: "baseline",
          name: "Current outlook",
          version: 2,
          status: "active",
          createdAt: "2026-02-01T12:00:00Z",
          supersedesId: "baseline-v1",
          assumptions: [
            {
              id: "take-home",
              name: "Take-home change",
              kind: "income",
              startDate: "2027-01-01",
              monthlyChange: {
                minimum: -700,
                expected: -500,
                maximum: -300,
              },
              currency: "GBP",
              ownership: { kind: "personal", memberId: "alex" },
              accountId: "current",
              source: { kind: "manual-take-home" },
            },
            {
              id: "tax-derived",
              name: "Tax-derived change",
              kind: "income",
              startDate: "2027-02-01",
              endDate: "2027-12-31",
              monthlyChange: {
                minimum: 200,
                expected: 250,
                maximum: 300,
              },
              currency: "GBP",
              ownership: { kind: "personal", memberId: "sam" },
              accountId: "current",
              source: {
                kind: "tax-derived",
                taxYear: "2026-27",
                calculationVersion: "1",
                ruleDatasetVersion: "rules-1",
              },
              sourceNotes: "Latest tax calculation",
            },
            {
              id: "manual-cost",
              name: "Temporary cost",
              kind: "expenditure",
              startDate: "2027-03-01",
              monthlyChange: {
                minimum: 100,
                expected: 100,
                maximum: 100,
              },
              currency: "GBP",
              ownership: { kind: "personal", memberId: "alex" },
              source: { kind: "manual" },
            },
          ],
        },
      ],
    });

    render(<ForecastAssumptionManager />);

    expect(screen.getAllByText("Manual take-home income")[0]).toBeVisible();
    expect(
      screen.getByText(/2026-27 tax rules · dataset rules-1/),
    ).toBeVisible();
    expect(screen.getAllByText("Manual assumption")[0]).toBeVisible();
    expect(screen.getByText("No changes in this set.")).toBeVisible();

    await userEvent.click(
      screen.getByRole("button", { name: "Create next version" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Delete assumption Temporary cost" }),
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: "New reusable assumption set" }),
      "Alternative outlook",
    );
    await userEvent.click(screen.getByRole("button", { name: "Add set" }));

    expect(versionForecastAssumptionSet).toHaveBeenCalledWith("baseline-v2");
    expect(deleteForecastAssumption).toHaveBeenCalledWith(
      "baseline-v2",
      "manual-cost",
    );
    expect(createForecastAssumptionSet).toHaveBeenCalledWith({
      name: "Alternative outlook",
    });
  });

  it("adds a tax-derived income range for one household member", async () => {
    const addForecastAssumption = vi.fn();
    mockAssetTracker({
      accounts: [currentAccount],
      household,
      taxEstimate,
      addForecastAssumption,
      forecastAssumptionSets: [
        {
          id: "baseline-v1",
          seriesId: "baseline",
          name: "Household baseline",
          version: 1,
          status: "active",
          createdAt: "2026-01-01T12:00:00Z",
          assumptions: [],
        },
      ],
    });
    const user = userEvent.setup();
    render(<ForecastAssumptionManager />);

    await user.type(
      screen.getByRole("textbox", { name: "Name" }),
      "Reduced working hours",
    );
    await user.type(
      screen.getByRole("spinbutton", { name: "Expected monthly change" }),
      "-500",
    );
    await user.type(
      screen.getByRole("spinbutton", { name: "Minimum" }),
      "-700",
    );
    await user.type(
      screen.getByRole("spinbutton", { name: "Maximum" }),
      "-300",
    );
    await user.type(
      screen.getByRole("spinbutton", { name: "Confidence % (optional)" }),
      "80",
    );
    await user.type(screen.getByLabelText("Ends (optional)"), "2027-12-31");
    await user.type(
      screen.getByRole("textbox", { name: "Source notes (optional)" }),
      "Current tax calculation",
    );
    await user.click(screen.getByRole("combobox", { name: "Applies to" }));
    await user.click(screen.getByRole("option", { name: "Sam" }));
    await user.click(screen.getByRole("combobox", { name: "Source" }));
    await user.click(
      screen.getByRole("option", {
        name: `${taxEstimate.taxYear} tax estimate`,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Add forecast change" }),
    );

    expect(addForecastAssumption).toHaveBeenCalledWith({
      setId: "baseline-v1",
      name: "Reduced working hours",
      kind: "income",
      startDate: todayIsoDate(),
      endDate: "2027-12-31",
      monthlyChange: { minimum: -700, expected: -500, maximum: -300 },
      currency: "GBP",
      confidence: 0.8,
      ownership: { kind: "personal", memberId: "sam" },
      accountId: "current",
      source: {
        kind: "tax-derived",
        taxYear: taxEstimate.taxYear,
        calculationVersion: taxEstimate.calculationVersion,
        ruleDatasetVersion: taxEstimate.lineage.ruleDatasetVersion,
      },
      sourceNotes: "Current tax calculation",
    });
  });

  it("keeps expenditure changes household-owned and reports write errors", async () => {
    const addForecastAssumption = vi
      .fn()
      .mockRejectedValue(new Error("Assumption could not be saved"));
    mockAssetTracker({
      accounts: [currentAccount],
      household,
      taxEstimate,
      addForecastAssumption,
      forecastAssumptionSets: [
        {
          id: "baseline-v1",
          seriesId: "baseline",
          name: "Household baseline",
          version: 1,
          status: "active",
          createdAt: "2026-01-01T12:00:00Z",
          assumptions: [],
        },
      ],
    });
    const user = userEvent.setup();
    render(<ForecastAssumptionManager />);

    await user.click(screen.getByRole("combobox", { name: "Change to" }));
    await user.click(screen.getByRole("option", { name: "Expenditure" }));
    await user.type(
      screen.getByRole("textbox", { name: "Name" }),
      "Temporary travel",
    );
    await user.type(
      screen.getByRole("spinbutton", { name: "Expected monthly change" }),
      "250",
    );
    await user.click(
      screen.getByRole("button", { name: "Add forecast change" }),
    );

    expect(addForecastAssumption).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "expenditure",
        monthlyChange: { minimum: 250, expected: 250, maximum: 250 },
        accountId: undefined,
        source: { kind: "manual" },
        ownership: {
          kind: "shared",
          shares: [
            { memberId: "alex", share: 0.5 },
            { memberId: "sam", share: 0.5 },
          ],
        },
      }),
    );
    expect(screen.getByText("Something went wrong")).toBeVisible();
  });
});

describe("FutureCashFlowManager", () => {
  const currentAccount = {
    id: "current",
    name: "Current account",
    provider: "Bank",
    currency: "GBP" as const,
    assetType: "cash" as const,
    liquidity: "cash" as const,
    expectedAnnualReturn: 0,
    isOpen: true,
    latestBalance: 10_000,
    latestSnapshotDate: "2026-07-01",
    cagr: null,
  };

  it("creates a dated planning case and reports command errors", async () => {
    const createPlanningCase = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Planning case could not be saved"));
    mockAssetTracker({ accounts: [currentAccount], createPlanningCase });
    const user = userEvent.setup();
    render(<FutureCashFlowManager />);

    const name = screen.getByRole("textbox", { name: "New planning case" });
    await user.type(name, "Summer plans");
    await user.type(
      screen.getByLabelText("Target date (optional)"),
      "2027-08-01",
    );
    await user.click(screen.getByRole("button", { name: "Add case" }));
    expect(createPlanningCase).toHaveBeenCalledWith({
      name: "Summer plans",
      labels: [],
      targetDate: "2027-08-01",
    });

    await user.type(name, "Second plans");
    await user.click(screen.getByRole("button", { name: "Add case" }));
    expect(screen.getByText("Something went wrong")).toBeVisible();
  });

  it("adds a fully described weighted decision", async () => {
    const addCashFlowDecision = vi.fn();
    mockAssetTracker({
      accounts: [currentAccount],
      planningCases: [
        {
          id: "summer-plans",
          name: "Summer plans",
          labels: [],
          checklistItems: [],
        },
      ],
      futureCashFlows: [
        {
          id: "booking",
          name: "Firm booking",
          kind: "commitment",
          status: "active",
          changeability: "fixed",
          refundable: false,
          labels: [],
          currency: "GBP",
          stages: [
            {
              id: "payment-1",
              direction: "payment",
              fromAccountId: "current",
              dueDate: "2027-01-01",
              amount: 1_000,
              actuals: [],
            },
          ],
        },
        {
          id: "other-option",
          name: "Other option",
          kind: "decision",
          status: "declined",
          reversibility: "reversible",
          dependencyIds: [],
          alternativeToIds: [],
          labels: [],
          currency: "GBP",
          stages: [
            {
              id: "cash-flow-1",
              direction: "payment",
              fromAccountId: "current",
              expectedDate: "2027-02-01",
              minimumAmount: 100,
              expectedAmount: 200,
              maximumAmount: 300,
              actuals: [],
            },
          ],
        },
      ],
      addCashFlowDecision,
    });
    const user = userEvent.setup();
    render(<FutureCashFlowManager />);

    await user.click(screen.getByRole("combobox", { name: "Type" }));
    await user.click(screen.getByRole("option", { name: "Weighted decision" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Upgrade" },
    });
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Expected amount" }),
      { target: { value: "750" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Minimum amount" }),
      { target: { value: "500" } },
    );
    fireEvent.change(
      screen.getByRole("spinbutton", { name: "Maximum amount" }),
      { target: { value: "1200" } },
    );
    fireEvent.change(screen.getByLabelText("Expected date"), {
      target: { value: "2027-05-01" },
    });
    fireEvent.change(screen.getByLabelText("Earliest date"), {
      target: { value: "2027-04-01" },
    });
    fireEvent.change(screen.getByLabelText("Latest date"), {
      target: { value: "2027-06-01" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Importance" }), {
      target: { value: "Nice to have" },
    });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Confidence %" }), {
      target: { value: "65" },
    });
    fireEvent.change(
      screen.getByRole("textbox", { name: "Labels (comma separated)" }),
      { target: { value: "priority, flexible" } },
    );
    await user.click(screen.getByRole("combobox", { name: "Planning case" }));
    await user.click(screen.getByRole("option", { name: "Summer plans" }));
    await user.click(screen.getByRole("combobox", { name: "Reversibility" }));
    await user.click(screen.getByRole("option", { name: "Irreversible" }));
    await user.click(screen.getByRole("combobox", { name: "Depends on" }));
    await user.click(screen.getByRole("option", { name: "Firm booking" }));
    await user.click(screen.getByRole("combobox", { name: "Alternative to" }));
    await user.click(screen.getByRole("option", { name: "Other option" }));
    await user.click(screen.getByRole("button", { name: "Add decision" }));

    expect(addCashFlowDecision).toHaveBeenCalledWith({
      name: "Upgrade",
      planningCaseId: "summer-plans",
      labels: ["priority", "flexible"],
      currency: "GBP",
      importance: "Nice to have",
      confidence: 0.65,
      reversibility: "irreversible",
      dependencyIds: ["booking"],
      alternativeToIds: ["other-option"],
      stages: [
        {
          direction: "payment",
          fromAccountId: "current",
          earliestDate: "2027-04-01",
          expectedDate: "2027-05-01",
          latestDate: "2027-06-01",
          minimumAmount: 500,
          expectedAmount: 750,
          maximumAmount: 1_200,
        },
      ],
    });
  }, 15_000);

  it("updates statuses, deletes records, and records refunds", async () => {
    const setCommitmentStatus = vi.fn();
    const setCashFlowDecisionStatus = vi.fn();
    const deleteFutureCashFlow = vi.fn();
    const recordActualCashFlow = vi.fn();
    mockAssetTracker({
      accounts: [currentAccount],
      planningCases: [
        {
          id: "summer-plans",
          name: "Summer plans",
          labels: [],
          checklistItems: [],
        },
      ],
      futureCashFlows: [
        {
          id: "booking",
          name: "Firm booking",
          planningCaseId: "summer-plans",
          kind: "commitment",
          status: "active",
          changeability: "fixed",
          refundable: true,
          labels: [],
          currency: "GBP",
          stages: [
            {
              id: "payment-1",
              name: "Deposit",
              direction: "payment",
              fromAccountId: "current",
              dueDate: "2027-01-01",
              amount: 1_000,
              actuals: [
                {
                  id: "actual-1",
                  date: "2026-06-01",
                  amount: 200,
                  direction: "payment",
                },
              ],
            },
          ],
        },
        {
          id: "upgrade",
          name: "Optional upgrade",
          kind: "decision",
          status: "considering",
          importance: "Nice to have",
          reversibility: "partly-reversible",
          dependencyIds: ["booking"],
          alternativeToIds: ["unknown-option"],
          labels: [],
          currency: "GBP",
          stages: [
            {
              id: "cash-flow-1",
              direction: "payment",
              fromAccountId: "current",
              expectedDate: "2027-02-01",
              minimumAmount: 500,
              expectedAmount: 750,
              maximumAmount: 1_000,
              actuals: [],
            },
          ],
        },
      ],
      setCommitmentStatus,
      setCashFlowDecisionStatus,
      deleteFutureCashFlow,
      recordActualCashFlow,
    });
    const user = userEvent.setup();
    render(<FutureCashFlowManager />);

    expect(screen.getByText(/actual £200/)).toBeVisible();
    expect(
      screen.getByText(
        "Depends on Firm booking. Alternative to unknown-option.",
      ),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(setCommitmentStatus).toHaveBeenCalledWith("booking", "cancelled");

    await user.click(
      screen.getByRole("combobox", {
        name: "Forecast status for Optional upgrade",
      }),
    );
    await user.click(screen.getByRole("option", { name: "Include" }));
    expect(setCashFlowDecisionStatus).toHaveBeenCalledWith(
      "upgrade",
      "selected",
    );

    const booking = screen.getByText("Firm booking").closest("li");
    expect(booking).not.toBeNull();
    await user.click(
      within(booking as HTMLElement).getByRole("button", {
        name: "Record actual",
      }),
    );
    await user.type(
      within(booking as HTMLElement).getByRole("spinbutton", {
        name: "Amount",
      }),
      "75",
    );
    await user.click(
      within(booking as HTMLElement).getByRole("combobox", {
        name: "Direction",
      }),
    );
    await user.click(screen.getByRole("option", { name: "Refund" }));
    await user.click(
      within(booking as HTMLElement).getByRole("button", { name: "Save" }),
    );
    expect(recordActualCashFlow).toHaveBeenCalledWith({
      futureCashFlowId: "booking",
      stageId: "payment-1",
      date: todayIsoDate(),
      amount: 75,
      direction: "refund",
    });

    await user.click(
      screen.getByRole("button", { name: "Delete Optional upgrade" }),
    );
    expect(deleteFutureCashFlow).toHaveBeenCalledWith("upgrade");
  });

  it("explains why future cash flows cannot be added without an eligible account", () => {
    mockAssetTracker({
      accounts: [
        {
          ...currentAccount,
          id: "closed",
          isOpen: false,
        },
        {
          ...currentAccount,
          id: "property",
          assetType: "property",
          liquidity: "illiquid",
        },
      ],
    });

    render(<FutureCashFlowManager />);

    expect(
      screen.getByText(
        "Add an open cash or liquid investment account before recording future cash flows.",
      ),
    ).toBeVisible();
  });
});

describe("AssetAllocationHistoryChart", () => {
  it("keeps allocation changes and the data table aligned to selected calendar dates", ({
    onTestFinished,
  }) => {
    onTestFinished(stubResizeObserver());
    const data = [
      { date: "2026-01-01", totalAssets: 100, cash: 1 },
      { date: "2026-01-08", totalAssets: 100, cash: 0.8, stocks: 0.2 },
      { date: "2026-01-22", totalAssets: 100, cash: 0.5, stocks: 0.5 },
    ];
    const { rerender } = render(<AssetAllocationHistoryChart data={data} />);
    expect(screen.getByText("+50.0 pp")).toBeVisible();
    const start = screen.getByRole("slider", {
      name: "Asset allocation start",
    });
    fireEvent.keyDown(start, { key: "ArrowRight" });
    expect(start).toHaveAttribute("aria-valuetext", "8 Jan 2026");
    expect(screen.getByText("+30.0 pp")).toBeVisible();
    expect(screen.getByText("-30.0 pp")).toBeVisible();
    expect(screen.queryByText("2026-01-01")).toBeNull();
    rerender(
      <AssetAllocationHistoryChart
        data={[{ date: "2025-12-01", totalAssets: 100, stocks: 1 }, ...data]}
      />,
    );
    expect(start).toHaveAttribute("aria-valuetext", "8 Jan 2026");
    expect(screen.getByText("+30.0 pp")).toBeVisible();
    const earlier = [
      { date: "2025-11-01", totalAssets: 100, cash: 1 },
      { date: "2025-12-01", totalAssets: 100, stocks: 1 },
      { date: "2025-12-15", totalAssets: 100, cash: 1 },
    ] as const;
    rerender(<AssetAllocationHistoryChart data={[...earlier]} />);
    expect(start).toHaveAttribute("aria-valuetext", "1 Dec 2025");
    expect(screen.getByText("Showing 1 Dec 2025 to 15 Dec 2025")).toBeVisible();
    rerender(<AssetAllocationHistoryChart data={[earlier[1], ...data]} />);
    fireEvent.click(screen.getByRole("button", { name: "Full range" }));
    expect(screen.getByText("2025-12-01")).toBeInTheDocument();
    expect(screen.getByText("Showing 1 Dec 2025 to 22 Jan 2026")).toBeVisible();
    rerender(<AssetAllocationHistoryChart data={data.slice(0, 1)} />);
    expect(screen.queryByText("Change in percentage points")).toBeNull();
    expect(screen.queryByRole("slider")).toBeNull();
    rerender(<AssetAllocationHistoryChart data={[]} />);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("plots percentage series and exposes an accessible data table", () => {
    render(
      <AssetAllocationHistoryChart
        data={[
          { date: "2025-01-01", totalAssets: 100_000, cash: 0.2, stocks: 0.8 },
          { date: "2026-01-01", totalAssets: 120_000, cash: 0.1, stocks: 0.9 },
        ]}
      />,
    );

    expect(
      screen.getByRole("img", {
        name: "Percentage of assets by asset type over time",
      }),
    ).toBeVisible();
    expect(document.querySelector('[data-series="cash"]')).toBeVisible();
    expect(document.querySelector('[data-series="stocks"]')).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Percentage of assets by asset type over time",
      }),
    ).toHaveTextContent("2025-01-0120.0%80.0%2026-01-0110.0%90.0%");
  });
});

describe("PortfolioContributionChart", () => {
  it("plots contributed capital independently of worth and exposes its data", () => {
    render(
      <PortfolioContributionChart
        data={[
          { date: "2025-01-01", contributedCapital: 80_000 },
          { date: "2026-01-01", contributedCapital: 92_500 },
        ]}
      />,
    );

    expect(
      screen.getByRole("img", {
        name: "Cumulative contributed capital over time",
      }),
    ).toBeVisible();
    expect(
      document.querySelector('[data-series="contributedCapital"]'),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Cumulative contributed capital over time",
      }),
    ).toHaveTextContent("2025-01-01£80,0002026-01-01£92,500");
  });

  it("explains how to populate an empty contribution history", () => {
    render(<PortfolioContributionChart data={[]} />);

    expect(
      screen.getByText(/Import an account's “Total contributed to date”/),
    ).toBeVisible();
  });
});

describe("UpcomingFlows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps upcoming rows narrow-first on mobile", () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);

    const today = todayIsoDate();
    mockAssetTracker({
      accounts: [
        {
          id: "cash",
          name: "Current account",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: today,
          cagr: null,
        },
      ],
      accountDetails: [
        {
          id: "cash",
          name: "Current account",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: today,
          cagr: null,
          createdAt: today,
          snapshots: [{ date: today, balance: 1000 }],
          capitalFlows: [],
          netContributed: null,
          gainLoss: null,
        },
      ],
      recurringFlows: [
        {
          id: "salary",
          name: "Salary",
          toAccountId: "cash",
          amount: 2500,
          currency: "GBP",
          frequency: "monthly",
          startDate: today,
        },
      ],
    });

    const { container } = render(<UpcomingFlows />);

    expect(container.querySelector('[data-slot="card"]')).toHaveClass(
      "min-w-0",
    );
    const row = screen.getByText("Salary").closest("li");
    expect(row).toHaveClass("grid", "min-w-0", "sm:flex");
    expect(row?.querySelector("span")).toHaveClass("shrink-0", "sm:w-24");
  });

  it("shows both native amounts and the conversion fee", () => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    const today = todayIsoDate();
    mockAssetTracker({
      accounts: [
        {
          id: "gbp-cash",
          name: "GBP cash",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 2_000,
          latestSnapshotDate: today,
          cagr: null,
        },
        {
          id: "usd-cash",
          name: "USD cash",
          provider: "Bank",
          currency: "USD",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 0,
          latestSnapshotDate: today,
          cagr: null,
        },
      ],
      recurringFlows: [
        {
          id: "convert",
          name: "Convert savings",
          fromAccountId: "gbp-cash",
          toAccountId: "usd-cash",
          amount: 800,
          currency: "GBP",
          conversion: {
            received: { amount: 1_000, currency: "USD" },
            fee: { amount: 10, currency: "GBP" },
            provider: "Broker",
          },
          frequency: "monthly",
          startDate: today,
        },
        {
          id: "free-convert",
          name: "Fee-free conversion",
          fromAccountId: "gbp-cash",
          toAccountId: "usd-cash",
          amount: 80,
          currency: "GBP",
          conversion: {
            received: { amount: 100, currency: "USD" },
            provider: "Bank",
          },
          frequency: "monthly",
          startDate: today,
        },
      ],
    });

    render(<UpcomingFlows />);

    expect(
      screen.getByText(/£800\.00.*US\$1,000\.00.*£10\.00 fee/),
    ).toBeVisible();
    expect(screen.getByText(/£80\.00.*US\$100\.00$/)).toBeVisible();
  });
});

describe("AccountFlows", () => {
  it("shows converted amounts and delegates recording and deletion", async () => {
    const addRecurringFlow = vi.fn().mockResolvedValue(undefined);
    const materializeFlow = vi.fn().mockResolvedValue(undefined);
    const deleteRecurringFlow = vi.fn().mockResolvedValue(undefined);
    const account: AccountDetailView = {
      id: "current",
      name: "Current account",
      provider: "Bank",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0,
      isOpen: true,
      latestBalance: 1_000,
      latestSnapshotDate: "2026-07-03",
      cagr: null,
      createdAt: "2026-01-01",
      snapshots: [],
      capitalFlows: [],
      netContributed: 0,
      gainLoss: 0,
    };
    mockAssetTracker({
      accounts: [
        account,
        {
          id: "usd-account",
          name: "USD account",
          provider: "Bank",
          currency: "USD",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 500,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      addRecurringFlow,
      recurringFlows: [
        {
          id: "usd-salary",
          name: "USD salary",
          amount: 110,
          currency: "USD",
          conversion: {
            received: { amount: 85, currency: "GBP" },
            fee: { amount: 2, currency: "USD" },
            provider: "Wise",
          },
          frequency: "monthly",
          fromAccountId: "usd-account",
          toAccountId: "current",
          startDate: "2026-07-01",
        },
        {
          id: "usd-rent",
          name: "USD rent",
          amount: 40,
          currency: "GBP",
          conversion: {
            received: { amount: 50, currency: "USD" },
            fee: { amount: 1, currency: "GBP" },
            provider: "Bank FX",
          },
          frequency: "monthly",
          fromAccountId: "current",
          toAccountId: "usd-account",
          startDate: "2026-07-01",
        },
      ],
      materializeFlow,
      deleteRecurringFlow,
    });
    const user = userEvent.setup();

    render(<AccountFlows account={account} />);

    const salary = screen.getByText("USD salary").closest("li");
    const rent = screen.getByText("USD rent").closest("li");
    expect(salary).not.toBeNull();
    expect(rent).not.toBeNull();
    expect(within(salary as HTMLElement).getByText("+£85.00/mo")).toBeVisible();
    expect(within(salary as HTMLElement).getByText(/via Wise/)).toBeVisible();
    expect(within(rent as HTMLElement).getByText("-£41.00/mo")).toBeVisible();

    await user.click(
      within(salary as HTMLElement).getByRole("button", { name: "Record" }),
    );
    expect(materializeFlow).toHaveBeenCalledWith("usd-salary");

    await user.click(
      within(rent as HTMLElement).getByRole("button", {
        name: "Delete flow USD rent",
      }),
    );
    expect(deleteRecurringFlow).toHaveBeenCalledWith("usd-rent");

    await user.type(screen.getByLabelText("Flow name"), "Converted income");
    await user.type(screen.getByLabelText("Flow amount"), "110");
    await user.click(screen.getByRole("combobox", { name: "Flow source" }));
    await user.click(screen.getByRole("option", { name: "From USD account" }));
    await user.type(screen.getByLabelText("Amount received in GBP"), "85");
    await user.type(screen.getByLabelText("Conversion fee in USD"), "2");
    await user.type(screen.getByLabelText("Conversion provider"), "Wise");
    await user.click(
      screen.getByRole("button", {
        name: "Add expected flow into this account",
      }),
    );

    expect(addRecurringFlow).toHaveBeenCalledWith({
      name: "Converted income",
      amount: 110,
      currency: "USD",
      conversion: {
        received: { amount: 85, currency: "GBP" },
        fee: { amount: 2, currency: "USD" },
        provider: "Wise",
      },
      formula: undefined,
      frequency: "monthly",
      fromAccountId: "usd-account",
      toAccountId: "current",
    });
  });
});

describe("AccountsTable", () => {
  it("hides closed accounts until requested", async () => {
    const user = userEvent.setup();
    render(
      <AccountsTable
        ownerLabels={{
          current: "Alex",
          "old-fund": "Alex 60%, Sam 40%",
        }}
        accounts={[
          {
            id: "current",
            name: "Current account",
            provider: "Bank",
            currency: "GBP",
            assetType: "cash",
            expectedAnnualReturn: 0.01,
            isOpen: true,
            latestBalance: 2_000,
            latestSnapshotDate: "2026-01-01",
            cagr: null,
            createdAt: "2024-01-01",
            snapshots: [{ date: "2026-01-01", balance: 2_000 }],
            capitalFlows: [],
            netContributed: null,
            gainLoss: null,
          },
          {
            id: "old-fund",
            name: "Old fund",
            provider: "Broker",
            currency: "GBP",
            assetType: "stocks",
            expectedAnnualReturn: 0.05,
            isOpen: false,
            latestBalance: 0,
            latestSnapshotDate: "2025-01-01",
            cagr: null,
            createdAt: "2023-01-01",
            closedAt: "2025-01-01",
            snapshots: [{ date: "2025-01-01", balance: 0 }],
            capitalFlows: [],
            netContributed: null,
            gainLoss: null,
          },
        ]}
      />,
    );

    expect(screen.getByText("Current account")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Current account" }),
    ).toHaveAttribute("href", "/assettracker/accounts?account=current");
    expect(screen.queryByText("Old fund")).toBeNull();

    await user.click(
      screen.getByRole("button", { name: "Show closed accounts (1)" }),
    );

    expect(screen.getByText("Old fund")).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Hide closed accounts" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Open-account net worth")).toBeVisible();
  });

  it("shows a selected closed account on first render", () => {
    render(
      <AccountsTable
        initialShowClosed
        ownerLabels={{ "old-fund": "Alex" }}
        accounts={[
          {
            id: "old-fund",
            name: "Old fund",
            provider: "Broker",
            currency: "GBP",
            assetType: "stocks",
            expectedAnnualReturn: 0.05,
            isOpen: false,
            latestBalance: 0,
            latestSnapshotDate: "2025-01-01",
            cagr: null,
            createdAt: "2023-01-01",
            closedAt: "2025-01-01",
            snapshots: [{ date: "2025-01-01", balance: 0 }],
            capitalFlows: [],
            netContributed: null,
            gainLoss: null,
          },
        ]}
      />,
    );

    expect(screen.getByRole("link", { name: "Old fund" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Hide closed accounts" }),
    ).toHaveAttribute("aria-expanded", "true");
  });
});

describe("FlowSankeyChart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("labels estimated pay and shows the total of all mortgage shares", () => {
    render(
      <FlowSankeyChart
        data={{
          nodes: [],
          links: [],
          breakdown: [
            {
              kind: "payroll",
              id: "pay",
              label: "Estimated salary",
              value: 2500,
            },
            {
              kind: "mortgage-share",
              id: "first",
              label: "First share",
              value: 300,
            },
            {
              kind: "mortgage-share",
              id: "second",
              label: "Second share",
              value: 400,
            },
          ],
        }}
        currency="GBP"
      />,
    );
    expect(screen.getByText(/Mortgage payment/)).toHaveTextContent(/700/);
    expect(screen.getByText(/Estimated payroll uses/)).toBeVisible();
    expect(screen.getByText(/First share/)).toHaveTextContent(/300/);
  });

  it("preserves the calculated node order in the Sankey layout", async () => {
    const today = todayIsoDate();
    const tracker = mockAssetTracker({
      accountDetails: [
        {
          id: "current",
          name: "Current",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: today,
          cagr: null,
          createdAt: today,
          snapshots: [{ date: today, balance: 1000 }],
          capitalFlows: [],
          netContributed: null,
          gainLoss: null,
        },
        {
          id: "isa",
          name: "ISA",
          provider: "Broker",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 5000,
          latestSnapshotDate: today,
          cagr: null,
          createdAt: today,
          snapshots: [{ date: today, balance: 5000 }],
          capitalFlows: [],
          netContributed: null,
          gainLoss: null,
        },
      ],
      recurringFlows: [
        {
          id: "isa",
          name: "ISA contribution",
          fromAccountId: "current",
          toAccountId: "isa",
          amount: 500,
          currency: "GBP",
          frequency: "monthly",
          startDate: today,
        },
      ],
    });

    render(
      <FlowSankeyChart
        data={buildFlowSankeyData(
          tracker.accountDetails,
          tracker.recurringFlows,
          Object.fromEntries(
            tracker.accountDetails.map((account) => [
              account.id,
              account.latestBalance ?? 0,
            ]),
          ),
          today,
        )}
        currency="GBP"
      />,
    );

    expect(await screen.findByTestId("flow-sankey")).toHaveAttribute(
      "data-align",
      "left",
    );
    expect(screen.getByTestId("flow-sankey")).toHaveAttribute(
      "data-sort",
      "false",
    );
  });

  it("highlights every flow connected to a hovered account", async () => {
    const user = userEvent.setup();
    const today = todayIsoDate();
    const tracker = mockAssetTracker({
      accountDetails: [
        {
          id: "current",
          name: "Current",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: today,
          cagr: null,
          createdAt: today,
          snapshots: [{ date: today, balance: 1000 }],
          capitalFlows: [],
          netContributed: null,
          gainLoss: null,
        },
        {
          id: "isa",
          name: "ISA",
          provider: "Broker",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: 0.05,
          isOpen: true,
          latestBalance: 5000,
          latestSnapshotDate: today,
          cagr: null,
          createdAt: today,
          snapshots: [{ date: today, balance: 5000 }],
          capitalFlows: [],
          netContributed: null,
          gainLoss: null,
        },
      ],
      recurringFlows: [
        {
          id: "salary",
          name: "Salary",
          toAccountId: "current",
          amount: 2000,
          currency: "GBP",
          frequency: "monthly",
          startDate: today,
        },
        {
          id: "isa",
          name: "ISA contribution",
          fromAccountId: "current",
          toAccountId: "isa",
          amount: 500,
          currency: "GBP",
          frequency: "monthly",
          startDate: today,
        },
      ],
    });

    render(
      <FlowSankeyChart
        data={buildFlowSankeyData(
          tracker.accountDetails,
          tracker.recurringFlows,
          Object.fromEntries(
            tracker.accountDetails.map((account) => [
              account.id,
              account.latestBalance ?? 0,
            ]),
          ),
          today,
        )}
        currency="GBP"
      />,
    );

    const current = await screen.findByTestId("sankey-node-current");
    const incoming = screen.getByLabelText("External income to Current");
    const outgoing = screen.getByLabelText("Current to ISA");
    const unrelated = screen.getAllByLabelText("Expected returns to ISA")[0];
    if (!unrelated) throw new Error("Expected the return flow to be rendered");
    await user.hover(current);

    expect(current.querySelector("rect")).toHaveAttribute("fill-opacity", "1");
    expect(incoming).toHaveAttribute("stroke-opacity", "0.65");
    expect(outgoing).toHaveAttribute("stroke-opacity", "0.65");
    expect(unrelated).toHaveAttribute("stroke-opacity", "0.25");

    await user.unhover(current);
    expect(incoming).toHaveAttribute("stroke-opacity", "0.25");

    await user.hover(unrelated);
    const flowKey = unrelated.getAttribute("data-flow-key");
    expect(flowKey).not.toBeNull();
    for (const segment of document.querySelectorAll(
      `[data-flow-key="${flowKey}"]`,
    )) {
      const opacityAttribute =
        segment.tagName === "path" ? "stroke-opacity" : "fill-opacity";
      expect(segment).toHaveAttribute(opacityAttribute, "0.65");
    }
    expect(
      screen
        .getByTestId("sankey-node-__expected_returns")
        .querySelector("rect"),
    ).toHaveAttribute("fill-opacity", "1");
    expect(
      screen.getByTestId("sankey-node-isa").querySelector("rect"),
    ).toHaveAttribute("fill-opacity", "1");

    const waypoint = document.querySelector(
      '[data-testid^="sankey-node-__flow_waypoint:"]',
    );
    if (!(waypoint instanceof HTMLElement)) {
      throw new Error("Expected the skipped-column flow to have a waypoint");
    }
    await user.hover(waypoint);
    expect(unrelated).toHaveAttribute("stroke-opacity", "0.25");
  });
});

describe("buildFlowSankeyData", () => {
  it("omits closed accounts and recurring flows attached to them", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "closed-isa",
          name: "Closed ISA",
          provider: "Broker",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: 0.07,
          isOpen: false,
          latestBalance: 10_000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [
        {
          id: "closed-contribution",
          name: "Closed contribution",
          toAccountId: "closed-isa",
          amount: 500,
          currency: "GBP",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
      ],
      {},
      "2026-07-03",
    );

    expect(data).toEqual({ nodes: [], links: [] });
  });

  it("splits gross salary into take-home pay, pension, and tax", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "current",
          name: "Instant access",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1_000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "pension",
          name: "Pension",
          provider: "Provider",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 10_000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [
        {
          id: "salary",
          name: "Take-home salary",
          toAccountId: "current",
          amount: 4_100,
          grossAmount: 6_400,
          currency: "GBP",
          compensationKind: "takeHomeIncome",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
        {
          id: "employee-pension",
          name: "Employee pension",
          toAccountId: "pension",
          amount: 900,
          currency: "GBP",
          compensationKind: "employeePension",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
        {
          id: "employer-pension",
          name: "Employer pension",
          toAccountId: "pension",
          amount: 350,
          currency: "GBP",
          compensationKind: "employerPension",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
      ],
      {},
      "2026-07-03",
    );

    expect(data.nodes.map((node) => node.name)).toEqual([
      "External income",
      "Gross pay",
      "Instant access",
      "Pension",
      "Tax and deductions",
    ]);
    expect(data.links).toEqual([
      {
        source: 0,
        target: 1,
        value: 6_400,
        label: "Gross salary",
        sourceName: "External income",
        targetName: "Gross pay",
      },
      {
        source: 1,
        target: 2,
        value: 4_100,
        label: "Take-home salary",
        sourceName: "Gross pay",
        targetName: "Instant access",
      },
      {
        source: 1,
        target: 3,
        value: 900,
        label: "Employee pension",
        sourceName: "Gross pay",
        targetName: "Pension",
      },
      {
        source: 0,
        target: 3,
        value: 350,
        label: "Employer pension",
        sourceName: "External income",
        targetName: "Pension",
      },
      {
        source: 1,
        target: 4,
        value: 1_400,
        label: "Tax and deductions",
        sourceName: "Gross pay",
        targetName: "Tax and deductions",
      },
    ]);
  });

  it("keeps pension external when it would over-allocate gross pay", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "current",
          name: "Current",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1_000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "pension",
          name: "Pension",
          provider: "Provider",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 10_000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [
        {
          id: "salary",
          name: "Take-home salary",
          toAccountId: "current",
          amount: 90,
          grossAmount: 100,
          currency: "GBP",
          compensationKind: "takeHomeIncome",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
        {
          id: "employee-pension",
          name: "Employee pension",
          toAccountId: "pension",
          amount: 20,
          currency: "GBP",
          compensationKind: "employeePension",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
      ],
      {},
      "2026-07-03",
    );

    expect(
      data.links.map(({ sourceName, targetName, value }) => ({
        sourceName,
        targetName,
        value,
      })),
    ).toEqual([
      { sourceName: "External income", targetName: "Gross pay", value: 100 },
      { sourceName: "Gross pay", targetName: "Current", value: 90 },
      { sourceName: "External income", targetName: "Pension", value: 20 },
      {
        sourceName: "Gross pay",
        targetName: "Tax and deductions",
        value: 10,
      },
    ]);
  });

  it("tolerates floating-point noise in an exactly allocated gross pay", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "current",
          name: "Current",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 0,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "pension",
          name: "Pension",
          provider: "Provider",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 0,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [
        {
          id: "salary",
          name: "Take-home salary",
          toAccountId: "current",
          amount: 0.1,
          grossAmount: 0.3,
          currency: "GBP",
          compensationKind: "takeHomeIncome",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
        {
          id: "employee-pension",
          name: "Employee pension",
          toAccountId: "pension",
          amount: 0.2,
          currency: "GBP",
          compensationKind: "employeePension",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
      ],
      {},
      "2026-07-03",
    );

    expect(
      data.links.map(({ sourceName, targetName, value }) => ({
        sourceName,
        targetName,
        value,
      })),
    ).toEqual([
      { sourceName: "External income", targetName: "Gross pay", value: 0.3 },
      { sourceName: "Gross pay", targetName: "Current", value: 0.1 },
      { sourceName: "Gross pay", targetName: "Pension", value: 0.2 },
    ]);
  });

  it("converts regular flows into monthly Sankey links", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "current",
          name: "Current",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "isa",
          name: "ISA",
          provider: "Broker",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: 0.07,
          isOpen: true,
          latestBalance: 5000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "card",
          name: "Credit Card",
          provider: "Card",
          currency: "GBP",
          assetType: "debt",
          expectedAnnualReturn: 0.2,
          isOpen: true,
          latestBalance: -2000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [
        {
          id: "salary",
          name: "Salary",
          toAccountId: "current",
          amount: 3200,
          currency: "GBP",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
        {
          id: "isa",
          name: "ISA",
          fromAccountId: "current",
          toAccountId: "isa",
          amount: 6000,
          currency: "GBP",
          frequency: "yearly",
          startDate: "2026-07-01",
        },
        {
          id: "card",
          name: "Card minimum",
          fromAccountId: "current",
          toAccountId: "card",
          formula: {
            kind: "minimumPayment",
            percentOfBalance: 0.025,
            floor: 25,
          },
          currency: "GBP",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
      ],
      { card: -2000 },
      "2026-07-03",
    );

    expect(data.nodes.map((node) => node.name)).toEqual([
      "External income",
      "Current",
      "ISA",
      "Credit Card",
      "Expected returns",
      "Interest charged",
    ]);
    expect(data.links).toEqual([
      {
        source: 0,
        target: 1,
        value: 3200,
        label: "Salary",
        sourceName: "External income",
        targetName: "Current",
      },
      {
        source: 1,
        target: 2,
        value: 500,
        label: "ISA",
        sourceName: "Current",
        targetName: "ISA",
      },
      {
        source: 1,
        target: 3,
        value: 50,
        label: "Card minimum",
        sourceName: "Current",
        targetName: "Credit Card",
      },
      {
        source: 4,
        target: 2,
        value: 28.27,
        label: "Expected return",
        sourceName: "Expected returns",
        targetName: "ISA",
      },
      {
        source: 3,
        target: 5,
        value: 30.62,
        label: "Interest charged",
        sourceName: "Credit Card",
        targetName: "Interest charged",
      },
    ]);
  });

  it("splits linked liability repayments into interest and principal flows", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "current",
          name: "Current",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "home",
          name: "Home",
          provider: "Property",
          currency: "GBP",
          assetType: "property",
          expectedAnnualReturn: 0.03,
          isOpen: true,
          latestBalance: 298000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "mortgage",
          name: "Home Mortgage",
          provider: "Lender",
          currency: "GBP",
          assetType: "debt",
          expectedAnnualReturn: 0.0425,
          linkedAccountId: "home",
          isOpen: true,
          latestBalance: -212800,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [
        {
          id: "mortgage-payment",
          name: "Mortgage payment",
          fromAccountId: "current",
          toAccountId: "mortgage",
          amount: 1150,
          currency: "GBP",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
      ],
      { mortgage: -212800 },
      "2026-07-03",
    );

    expect(data.nodes.map((node) => node.name)).toEqual([
      "Current",
      "Home Mortgage",
      "Expected returns",
      "Home",
      "Interest charged",
    ]);
    expect(data.links).toEqual([
      {
        source: 0,
        target: 1,
        value: 1150,
        label: "Mortgage payment",
        sourceName: "Current",
        targetName: "Home Mortgage",
      },
      {
        source: 2,
        target: 3,
        value: 734.95,
        label: "Estimated property growth (non-cash)",
        sourceName: "Expected returns",
        targetName: "Home",
      },
      {
        source: 1,
        target: 4,
        value: 739.37,
        label: "Interest charged",
        sourceName: "Home Mortgage",
        targetName: "Interest charged",
      },
      {
        source: 1,
        target: 3,
        value: 410.63,
        label: "Principal repayment",
        sourceName: "Home Mortgage",
        targetName: "Home",
      },
    ]);
  });

  it("shows expected losses for depreciating assets", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "car",
          name: "Car",
          provider: "Owned",
          currency: "GBP",
          assetType: "property",
          expectedAnnualReturn: -0.12,
          isOpen: true,
          latestBalance: 10000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [],
      {},
      "2026-07-03",
    );

    expect(data.nodes.map((node) => node.name)).toEqual([
      "Car",
      "Expected losses",
    ]);
    expect(data.links).toEqual([
      {
        source: 0,
        target: 1,
        value: 105.96,
        label: "Expected loss",
        sourceName: "Car",
        targetName: "Expected losses",
      },
    ]);
  });

  it("skips invalid expected return calculations", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "asset",
          name: "Invalid return asset",
          provider: "Provider",
          currency: "GBP",
          assetType: "stocks",
          expectedAnnualReturn: -1,
          isOpen: true,
          latestBalance: 10000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [],
      {},
      "2026-07-03",
    );

    expect(data).toEqual({ nodes: [], links: [] });
  });

  it("does not create zero-value links after rounding", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "current",
          name: "Current",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "savings",
          name: "Savings",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [
        {
          id: "dust",
          name: "Dust",
          fromAccountId: "current",
          toAccountId: "savings",
          amount: 0.004,
          currency: "GBP",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
      ],
      {},
      "2026-07-03",
    );

    expect(data).toEqual({ nodes: [], links: [] });
  });

  it("deduplicates labels when merging equivalent links", () => {
    const data = buildFlowSankeyData(
      [
        {
          id: "current",
          name: "Current",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
        {
          id: "savings",
          name: "Savings",
          provider: "Bank",
          currency: "GBP",
          assetType: "cash",
          expectedAnnualReturn: 0,
          isOpen: true,
          latestBalance: 1000,
          latestSnapshotDate: "2026-07-03",
          cagr: null,
        },
      ],
      [
        {
          id: "first",
          name: "Transfer",
          fromAccountId: "current",
          toAccountId: "savings",
          amount: 10,
          currency: "GBP",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
        {
          id: "second",
          name: "Transfer",
          fromAccountId: "current",
          toAccountId: "savings",
          amount: 5,
          currency: "GBP",
          frequency: "monthly",
          startDate: "2026-07-01",
        },
      ],
      {},
      "2026-07-03",
    );

    expect(data.links).toEqual([
      {
        source: 0,
        target: 1,
        value: 15,
        label: "Transfer",
        sourceName: "Current",
        targetName: "Savings",
      },
    ]);
  });
});
