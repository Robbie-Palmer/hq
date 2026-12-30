import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAssetTracker } from "@/personal-finance-app/components/asset-tracker-provider";
import { RetirementStressPlanner } from "@/personal-finance-app/components/retirement-stress-planner";
import type { AccountDetailView } from "@/personal-finance-app/domain";
import * as planningChart from "../../components/planning-series-chart";
import { initialDraft } from "../../components/retirement-stress-planner-model";
import { RetirementStressTimeline } from "../../components/retirement-stress-timeline";
import { retirementDefaults } from "../../domain/retirementDefaults";

vi.mock("@/personal-finance-app/components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));

const mockUseAssetTracker = vi.mocked(useAssetTracker);

function account(
  overrides: Partial<AccountDetailView> &
    Pick<AccountDetailView, "id" | "name">,
): AccountDetailView {
  const { id, name, ...rest } = overrides;
  return {
    id,
    name,
    provider: "Provider",
    currency: "GBP",
    assetType: "stocks",
    taxWrapper: "isa",
    expectedAnnualReturn: 0.05,
    isOpen: true,
    latestBalance: 300_000,
    latestSnapshotDate: "2026-10-01",
    cagr: null,
    createdAt: "2020-01-01",
    snapshots: [],
    capitalFlows: [],
    netContributed: null,
    gainLoss: null,
    ...rest,
  };
}

const tracked = {
  withdrawalRate: 0.04,
  household: {
    id: "household",
    activeScope: { kind: "household" },
    members: [],
  },
  valuationDate: "2026-01-01",
  financialIndependence: { annualCashFlowWhileMortgage: 24000 },
  recurringFlows: [],
};
const legacyKey = "assettracker:retirement-stress-planner:v2";
const sharedKey = "assettracker:retirement-stress-planner:v3";
const draftKey =
  'assettracker:retirement-stress-planner:v5:["household",null,"GBP"]:unassigned';

function loadEarlierEdits() {
  fireEvent.click(
    screen.getByRole("button", { name: "Load earlier browser edits" }),
  );
}

describe("RetirementStressPlanner", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [
        account({ id: "isa", name: "Stocks ISA" }),
        account({
          id: "pension",
          name: "Workplace pension",
          taxWrapper: "pension",
          liquidity: "illiquid",
          latestBalance: 200_000,
        }),
      ],
      baseCurrency: "GBP",
      ...tracked,
    } as unknown as ReturnType<typeof useAssetTracker>);
  });

  it("inspects a funded date in the draft only and clears the previous search", async () => {
    const saveRetirementDraft = vi.fn();
    mockUseAssetTracker.mockReturnValue({
      ...tracked,
      baseCurrency: "GBP",
      saveRetirementDraft,
      accountDetails: [
        account({ id: "isa", name: "ISA", latestBalance: 2_000_000 }),
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    const date = screen.getByLabelText("Planned retirement date");
    fireEvent.change(date, { target: { value: "2033-01-01" } });
    fireEvent.click(screen.getByText("Find earliest funded stop"));
    const inspect = await screen.findByText("Inspect this date");
    expect(date).toHaveValue("2033-01-01");
    fireEvent.click(inspect);
    expect(date).toHaveValue("2026-01-01");
    expect(screen.queryByText("Inspect this date")).toBeNull();
    expect(saveRetirementDraft).not.toHaveBeenCalled();
  });

  it("shows the household target even when a locked pension cannot cover the first bill", () => {
    mockUseAssetTracker.mockReturnValue({
      ...tracked,
      withdrawalRate: 0.0325,
      baseCurrency: "GBP",
      accountDetails: [
        account({
          id: "pot",
          name: "Pension",
          taxWrapper: "pension",
          latestBalance: 800000,
        }),
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    const target = screen.getByRole("region", {
      name: "Financial independence at retirement",
    });
    expect(target).toHaveTextContent(
      "Target reached · £800,000.00 of £738,461.54 in today’s money",
    );
    expect(target).toHaveTextContent(
      "£24,000.00 a year in living costs at a 3.25% withdrawal rate",
    );
    expect(
      screen.getByText(/Central · First shortfall on the 1 Feb 2026 statement/),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("Annual household spending"), {
      target: { value: "32500" },
    });
    expect(target).toHaveTextContent(
      "Below target · £800,000.00 of £1,000,000.00",
    );
    fireEvent.change(screen.getByLabelText("Planned retirement date"), {
      target: { value: "2064-01-01" },
    });
    expect(
      screen.queryByRole("region", {
        name: "Financial independence at retirement",
      }),
    ).toBeNull();
  });

  it("includes a large one-off bill in the first statement without changing the annual budget", () => {
    mockUseAssetTracker.mockReturnValue({
      ...tracked,
      baseCurrency: "GBP",
      accountDetails: [
        account({
          id: "cash",
          name: "Cash",
          assetType: "cash",
          latestBalance: 300_000,
        }),
      ],
      baselineCashFlows: [
        {
          id: "build",
          name: "Build",
          kind: "commitment",
          status: "active",
          currency: "GBP",
          stages: [
            {
              id: "bill",
              direction: "payment",
              fromAccountId: "cash",
              dueDate: "2026-01-15",
              amount: 400_000,
              actuals: [],
            },
          ],
        },
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(screen.getByLabelText("Annual household spending")).toHaveValue(
      24000,
    );
    expect(screen.getByText(/Keep one-off costs/)).toBeVisible();
    expect(
      screen.getByText(/Central · First shortfall on the 1 Feb 2026 statement/),
    ).toBeVisible();
    expect(screen.getAllByText("2026-02-01").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Planned retirement date"), {
      target: { value: "2026-01-15" },
    });
    fireEvent.change(screen.getByLabelText("Projection start"), {
      target: { value: "2026-01-15" },
    });
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
    expect(screen.queryByText("2026-02-15")).not.toBeInTheDocument();
  });

  it("starts new comparisons at the valuation with tracked current spending and no invented income or release fee", () => {
    const data = {
      ...tracked,
      valuationDate: "2026-02-28",
      financialIndependence: {
        annualCashFlowWhileMortgage: 33000,
        representativeAnnualCurrentExpenditure: 30000,
      },
      accountDetails: [
        account({ id: "cash", name: "Cash", assetType: "cash" }),
      ],
      baseCurrency: "GBP",
    };
    mockUseAssetTracker.mockReturnValue(
      data as unknown as ReturnType<typeof useAssetTracker>,
    );
    const view = render(<RetirementStressPlanner />);
    expect(screen.getByLabelText("Projection start")).toHaveValue(
      data.valuationDate,
    );
    expect(screen.getByLabelText("Planned retirement date")).toHaveValue(
      data.valuationDate,
    );
    expect(screen.getByLabelText("Annual household spending")).toHaveValue(
      33000,
    );
    expect(screen.getByLabelText("Annual net employment income")).toHaveValue(
      0,
    );
    expect(
      screen.getByLabelText("Annual delayed retirement income"),
    ).toHaveValue(0);
    expect(screen.getByLabelText("Home equity release fees")).toHaveValue(0);
    expect(window.localStorage.getItem(draftKey)).toBeNull();

    mockUseAssetTracker.mockReturnValue({
      ...data,
      financialIndependence: {
        annualCashFlowWhileMortgage: null,
        representativeAnnualCurrentExpenditure: 22678.787,
      },
    } as unknown as ReturnType<typeof useAssetTracker>);
    view.rerender(<RetirementStressPlanner />);
    expect(screen.getByLabelText("Annual household spending")).toHaveValue(
      22678.79,
    );
    expect(window.localStorage.getItem(draftKey)).toBeNull();
  });

  it.each([
    [48000, 60000, 60000, 60000],
    [21000, 21000, 30000, 21000],
    [0, 21000, 18000, 21000],
    [0, 0, 18000, 18000],
    [-1, null, 18000, 18000],
  ])(
    "uses positive spending when cash required is %s, current spending is %s and history is %s",
    (cash, current, history, expected) => {
      mockUseAssetTracker.mockReturnValue({
        ...tracked,
        accountDetails: [account({ id: "isa", name: "ISA" })],
        baseCurrency: "GBP",
        financialIndependence: {
          annualCashFlowWhileMortgage: cash,
          representativeAnnualCurrentExpenditure: current,
          reconciledAnnualCurrentExpenditure: history,
        },
      } as unknown as ReturnType<typeof useAssetTracker>);
      render(<RetirementStressPlanner />);
      expect(screen.getByLabelText("Annual household spending")).toHaveValue(
        expected,
      );
      expect(
        screen.getByRole("table", { name: /Retirement stress outcomes/ }),
      ).toBeVisible();
    },
  );

  it("only uses payments to valued pensions for both starting amounts and allocation", () => {
    const flow = {
      startDate: tracked.valuationDate,
      currency: "GBP",
      frequency: "monthly",
      amount: 100,
      compensationKind: "employeePension",
    };
    mockUseAssetTracker.mockReturnValue({
      ...tracked,
      baseCurrency: "GBP",
      accountDetails: [
        account({
          id: "work",
          name: "Work",
          taxWrapper: undefined,
          latestBalance: null,
        }),
        account({
          id: "other",
          name: "Other",
          taxWrapper: "pension",
          latestBalance: 0,
        }),
        account({ id: "isa", name: "ISA" }),
      ],
      recurringFlows: [
        { ...flow, toAccountId: "work" },
        { ...flow, toAccountId: "other", amount: 150 },
        { ...flow, toAccountId: "isa", compensationKind: "employerPension" },
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(
      screen.getByLabelText("Annual gross employee pension contribution"),
    ).toHaveValue(1800);
    expect(
      screen.getByLabelText("Annual employer pension contribution"),
    ).toHaveValue(0);
    expect(screen.getByText(/Excluded pension payments/)).toHaveTextContent(
      "Work, ISA",
    );
    expect(screen.getByText("Private pension · Work")).toBeVisible();
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
  });

  it("asks for spending and includes pension payments once a balance is recorded", () => {
    const pension = account({
      id: "work",
      name: "Work",
      taxWrapper: "pension",
      latestBalance: null,
    });
    const flow = {
      startDate: tracked.valuationDate,
      currency: "GBP",
      toAccountId: "work",
      frequency: "monthly",
      amount: 125,
    };
    const data = {
      ...tracked,
      baseCurrency: "GBP",
      accountDetails: [pension],
      financialIndependence: {
        annualCashFlowWhileMortgage: null,
        representativeAnnualCurrentExpenditure: null,
      },
      recurringFlows: [
        { ...flow, compensationKind: "employeePension" },
        { ...flow, compensationKind: "employerPension", amount: 210 },
      ],
    };
    mockUseAssetTracker.mockReturnValue(
      data as unknown as ReturnType<typeof useAssetTracker>,
    );
    const view = render(<RetirementStressPlanner />);
    expect(screen.getByText(/Enter annual household spending/)).toBeVisible();
    expect(
      screen.getByLabelText("Annual gross employee pension contribution"),
    ).toHaveValue(0);
    expect(
      screen.getByLabelText("Annual employer pension contribution"),
    ).toHaveValue(0);
    fireEvent.change(screen.getByLabelText("Annual household spending"), {
      target: { value: "30000" },
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Add a balance");
    expect(screen.queryByRole("table")).toBeNull();
    mockUseAssetTracker.mockReturnValue({
      ...data,
      accountDetails: [{ ...pension, latestBalance: 0 }],
    } as unknown as ReturnType<typeof useAssetTracker>);
    view.rerender(<RetirementStressPlanner />);
    expect(screen.queryByText(/Excluded pension payments/)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Use tracked amounts" }),
    );
    expect(
      screen.getByLabelText("Annual gross employee pension contribution"),
    ).toHaveValue(1500);
    expect(
      screen.getByLabelText("Annual employer pension contribution"),
    ).toHaveValue(2520);
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Use tracked amounts" }),
    ).toBeNull();
    fireEvent.change(screen.getByLabelText("Annual household spending"), {
      target: { value: "" },
    });
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("requires a separate choice to continue dated payroll beyond its end", () => {
    const flow = {
      startDate: tracked.valuationDate,
      endDate: "2026-04-30",
      currency: "GBP",
      frequency: "monthly",
      projection: { kind: "payroll", method: "net-pay", memberId: "a" },
    };
    mockUseAssetTracker.mockReturnValue({
      ...tracked,
      baseCurrency: "GBP",
      accountDetails: [
        account({ id: "cash", name: "Cash", assetType: "cash" }),
        account({ id: "pension", name: "Pension", taxWrapper: "pension" }),
      ],
      forecastFlows: [
        {
          ...flow,
          compensationKind: "takeHomeIncome",
          amount: 2500,
          toAccountId: "cash",
        },
        {
          ...flow,
          endDate: "2026-02-28",
          compensationKind: "employeePension",
          amount: 100,
          toAccountId: "pension",
        },
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    const pay = screen.getByLabelText("Annual net employment income");
    const pension = screen.getByLabelText(
      "Annual gross employee pension contribution",
    );
    expect(pay).toHaveValue(0);
    expect(pension).toHaveValue(0);
    expect(screen.getByText(/Estimated payroll ends/)).toHaveTextContent(
      "2026-02-28, 2026-04-30",
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Assume estimated payroll continues",
      }),
    );
    expect(pay).toHaveValue(30000);
    expect(pension).toHaveValue(1200);
    expect(
      JSON.parse(window.localStorage.getItem(draftKey) ?? "{}")
        .continueEstimatedPayroll,
    ).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: "Use tracked amounts" }),
    );
    expect(pay).toHaveValue(0);
    expect(pension).toHaveValue(0);
    expect(
      JSON.parse(window.localStorage.getItem(draftKey) ?? "{}")
        .continueEstimatedPayroll,
    ).toBeUndefined();
  });

  it("refreshes amounts on request without replacing dates, delayed income or a missing spending estimate", () => {
    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        ...initialDraft(retirementDefaults("2024-02-01", 22500, [])),
        delayedIncomeAnnual: 3200,
      }),
    );
    mockUseAssetTracker.mockReturnValue({
      ...tracked,
      baseCurrency: "GBP",
      accountDetails: [account({ id: "cash", name: "Cash" })],
      financialIndependence: {
        annualCashFlowWhileMortgage: null,
        representativeAnnualCurrentExpenditure: null,
      },
      recurringFlows: [
        {
          startDate: tracked.valuationDate,
          toAccountId: "cash",
          currency: "GBP",
          frequency: "monthly",
          amount: 3500,
          compensationKind: "takeHomeIncome",
        },
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(screen.getByLabelText("Annual net employment income")).toHaveValue(
      0,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Use tracked amounts" }),
    );
    expect(screen.getByLabelText("Annual net employment income")).toHaveValue(
      42000,
    );
    expect(screen.getByLabelText("Projection start")).toHaveValue("2024-02-01");
    expect(
      screen.getByLabelText("Annual delayed retirement income"),
    ).toHaveValue(3200);
    expect(screen.getByLabelText("Annual household spending")).toHaveValue(
      22500,
    );
    expect(
      JSON.parse(window.localStorage.getItem(draftKey) ?? "{}")
        .annualNetEmploymentIncome,
    ).toBe(42000);
  });

  it("migrates the shared draft once and keeps older tabs from overwriting household edits", () => {
    const oldDraft = (spending: number) =>
      JSON.stringify(
        initialDraft(retirementDefaults("2026-01-01", spending, [])),
      );
    window.localStorage.setItem(legacyKey, oldDraft(10000));
    window.localStorage.setItem(sharedKey, oldDraft(20000));
    const view = render(<RetirementStressPlanner />);
    const field = () => screen.getByLabelText("Annual household spending");
    expect(field()).toHaveValue(24000);
    loadEarlierEdits();
    expect(field()).toHaveValue(20000);
    fireEvent.change(field(), { target: { value: "31000" } });
    view.unmount();
    expect(window.localStorage.getItem(sharedKey)).toBe(oldDraft(20000));
    window.localStorage.setItem(sharedKey, oldDraft(99000));
    render(<RetirementStressPlanner />);
    expect(field()).toHaveValue(31000);
  });

  it("keeps edits separate across member, currency and household changes", () => {
    const choose = (id: string, memberId?: string, currency = "GBP") => {
      mockUseAssetTracker.mockReturnValue({
        ...tracked,
        baseCurrency: currency,
        accountDetails: [],
        household: {
          id,
          activeScope: memberId
            ? { kind: "member", memberId }
            : { kind: "household" },
        },
      } as unknown as ReturnType<typeof useAssetTracker>);
    };
    choose("household");
    const view = render(<RetirementStressPlanner />);
    const field = () => screen.getByLabelText("Annual household spending");
    fireEvent.change(field(), { target: { value: "31000" } });
    choose("household", "sam");
    view.rerender(<RetirementStressPlanner />);
    expect(field()).toHaveValue(24000);
    fireEvent.change(field(), { target: { value: "15000" } });
    choose("household", "alex");
    view.rerender(<RetirementStressPlanner />);
    expect(field()).toHaveValue(24000);
    choose("household", undefined, "USD");
    view.rerender(<RetirementStressPlanner />);
    expect(field()).toHaveValue(24000);
    choose("other");
    view.rerender(<RetirementStressPlanner />);
    expect(field()).toHaveValue(24000);
    choose("household", "sam");
    view.rerender(<RetirementStressPlanner />);
    expect(field()).toHaveValue(15000);
    choose("household");
    view.rerender(<RetirementStressPlanner />);
    expect(field()).toHaveValue(31000);
  });

  it("flags the old sample income and follows the start date only for immediate retirement", () => {
    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        ...initialDraft(retirementDefaults("2026-01-01", 24000, [])),
        delayedIncomeAnnual: 12000,
      }),
    );
    render(<RetirementStressPlanner />);
    expect(screen.getByText(/Earlier versions filled in/)).toBeVisible();
    const income = screen.getByLabelText("Annual delayed retirement income");
    expect(income).toHaveValue(12000);
    fireEvent.change(income, { target: { value: "0" } });
    expect(screen.queryByText(/Earlier versions filled in/)).toBeNull();
    const start = screen.getByLabelText("Projection start");
    const stop = screen.getByLabelText("Planned retirement date");
    fireEvent.change(start, { target: { value: "2026-02-01" } });
    expect(stop).toHaveValue("2026-02-01");
    fireEvent.change(stop, { target: { value: "2040-02-01" } });
    fireEvent.change(start, { target: { value: "2026-03-01" } });
    expect(stop).toHaveValue("2040-02-01");
  });

  it("explains estimated Lifetime ISA access and missing or disabled withdrawals", () => {
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [
        account({
          id: "a",
          name: "Known",
          taxWrapper: "lifetime-isa",
          lifetimeIsaAccessDate: "2040-07-01",
        }),
        account({
          id: "b",
          name: "Shared",
          taxWrapper: "lifetime-isa",
          assetType: "cash",
        }),
        account({
          id: "c",
          name: "Locked",
          latestBalance: null,
          taxWrapper: "lifetime-isa",
          accessPolicy: {
            canFundOrdinarySpending: false,
            accessDelayMonths: 0,
            withdrawalFeeRate: 0,
          },
        }),
      ],
      baseCurrency: "GBP",
      ...tracked,
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(screen.getByText(/current net balance of £600,000/)).toBeVisible();
    expect(screen.getByText(/Estimated access from 2040-07-01/)).toBeVisible();
    expect(screen.getByText(/sole owner and their birth month/)).toBeVisible();
    expect(screen.getByText(/disabled by the saved policy/)).toBeVisible();
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
  });

  it.each([null, "{}", "invalid JSON"])(
    "migrates a legacy date once when the current draft is %s",
    (current) => {
      if (current !== null) window.localStorage.setItem(draftKey, current);
      window.localStorage.setItem(
        legacyKey,
        JSON.stringify({
          ...initialDraft(retirementDefaults("2026-01-01", 12345, [])),
          pensionAccessOverride: undefined,
          pensionAccessDate: "2040-08-01",
        }),
      );
      mockUseAssetTracker.mockReturnValue({
        ...tracked,
        household: {
          ...tracked.household,
          members: [{ id: "sam", displayName: "Sam", birthMonth: "1995-11" }],
        },
        householdAccounts: [
          { id: "work", ownership: { kind: "personal", memberId: "sam" } },
        ],
        accountDetails: [
          account({ id: "work", name: "Workplace", taxWrapper: "pension" }),
        ],
        baseCurrency: "GBP",
      } as unknown as ReturnType<typeof useAssetTracker>);
      const original = window.localStorage.getItem(legacyKey);
      const view = render(<RetirementStressPlanner />);
      loadEarlierEdits();
      const label = /Pension access date override/;
      expect(screen.getByLabelText("Annual household spending")).toHaveValue(
        12345,
      );
      expect(screen.getByLabelText(label)).toHaveValue("");
      expect(
        screen.getByText(/Sam · estimated access from 2052-11-01/),
      ).toBeVisible();
      expect(screen.getByText(/minimum age rises/)).toBeVisible();
      fireEvent.click(
        screen.getByRole("button", { name: "Use previous date 2040-08-01" }),
      );
      expect(screen.getByText(/plan override of 2040-08-01/)).toBeVisible();
      view.unmount();
      expect(window.localStorage.getItem(legacyKey)).toBe(original);
      // An older tab writes its stale copy after the new planner saves.
      window.localStorage.setItem(
        legacyKey,
        JSON.stringify({
          ...initialDraft(retirementDefaults("2026-01-01", 9999, [])),
          pensionAccessOverride: undefined,
          pensionAccessDate: "2035-04-01",
        }),
      );
      render(<RetirementStressPlanner />);
      expect(screen.getByLabelText("Annual household spending")).toHaveValue(
        12345,
      );
      expect(screen.getByLabelText(label)).toHaveValue("2040-08-01");
      fireEvent.change(screen.getByLabelText(label), { target: { value: "" } });
      expect(
        screen.getByText(/Sam · estimated access from 2052-11-01/),
      ).toBeVisible();
      expect(
        JSON.parse(window.localStorage.getItem(draftKey) ?? "{}")
          .pensionAccessOverride,
      ).toBe("");
    },
  );

  it("routes converted payments into the plan currency and ignores other destinations", () => {
    const flow = {
      startDate: "2020-01-01",
      compensationKind: "employeePension",
      frequency: "monthly",
      amount: 500,
    };
    mockUseAssetTracker.mockReturnValue({
      baseCurrency: "GBP",
      ...tracked,
      accountDetails: [
        account({ id: "work", name: "Work", taxWrapper: "pension" }),
        account({ id: "second", name: "Other", taxWrapper: "pension" }),
        account({
          id: "eur",
          name: "Euros",
          taxWrapper: "pension",
          currency: "EUR",
        }),
      ],
      recurringFlows: [
        {
          ...flow,
          id: "converted",
          name: "Converted",
          currency: "USD",
          toAccountId: "work",
          conversion: { received: { currency: "GBP", amount: 400 } },
        },
        {
          ...flow,
          id: "foreign",
          name: "Foreign",
          currency: "EUR",
          toAccountId: "eur",
        },
        {
          ...flow,
          id: "outgoing",
          name: "Outgoing",
          currency: "GBP",
          toAccountId: "eur",
          conversion: { received: { currency: "EUR", amount: 550 } },
        },
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    fireEvent.change(
      screen.getByLabelText("Annual gross employee pension contribution"),
      { target: { value: "1200" } },
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
  });

  it("explains account classifications and recomputes them when the projection start changes", () => {
    mockUseAssetTracker.mockReturnValue({
      baseCurrency: "GBP",
      ...tracked,
      accountDetails: [
        account({ id: "work", name: "Work", taxWrapper: undefined }),
        account({ id: "legacy", name: "Legacy", taxWrapper: undefined }),
        account({
          id: "locked",
          name: "Private shares",
          taxWrapper: undefined,
          liquidity: "illiquid",
        }),
      ],
      recurringFlows: [
        {
          toAccountId: "work",
          compensationKind: "employeePension",
          startDate: "2025-01-01",
          frequency: "monthly",
          currency: "USD",
          conversion: { received: { currency: "GBP", amount: 400 } },
        },
        {
          toAccountId: "legacy",
          compensationKind: "employeePension",
          startDate: "2024-01-01",
          currency: "GBP",
          conversion: { received: { currency: "EUR", amount: 550 } },
        },
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    const start = screen.getByLabelText("Projection start");
    fireEvent.change(start, { target: { value: "2025-01-01" } });
    expect(screen.getByText(/Treated as a pension/)).toHaveTextContent("Work");
    expect(screen.queryByText(/Private pension · Legacy/)).toBeNull();
    expect(screen.getByText("Private shares").parentElement).toHaveTextContent(
      /cannot fund spending/,
    );
    fireEvent.change(start, { target: { value: "2024-12-31" } });
    expect(screen.queryByText(/Treated as a pension/)).toBeNull();
  });

  it("distinguishes non-UK assumptions and saved pension rules", () => {
    const accessPolicy = {
      accessibleFromDate: "2043-05-01",
      canFundOrdinarySpending: true,
      accessDelayMonths: 0,
      withdrawalFeeRate: 0,
      taxTreatment: { kind: "tax-free" as const },
    };
    const usd = { currency: "USD" as const, taxWrapper: "pension" as const };
    mockUseAssetTracker.mockReturnValue({
      baseCurrency: "USD",
      ...tracked,
      accountDetails: [
        account({ ...usd, id: "a", name: "Manual" }),
        account({ ...usd, id: "b", name: "Saved", accessPolicy }),
        account({
          ...usd,
          id: "c",
          name: "Locked",
          accessPolicy: { ...accessPolicy, canFundOrdinarySpending: false },
        }),
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(
      screen.getByText(/Enter an access date for this currency/),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText(/Pension access date override/), {
      target: { value: "2039-05-01" },
    });
    expect(screen.getByText(/plan override of 2039-05-01/)).toBeVisible();
    expect(screen.getByText(/Account access date 2043-05-01/)).toBeVisible();
    expect(screen.getByText(/Locked by the account rules/)).toBeVisible();
    fireEvent.change(
      screen.getByLabelText("Annual gross employee pension contribution"),
      { target: { value: "1000" } },
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Assign employee pension contributions/,
    );
  });

  it("shows fixed-horizon ranges, stress attribution, and retirement choices", () => {
    render(<RetirementStressPlanner />);

    expect(
      screen.getByRole("heading", { name: "Retirement stress ranges" }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement stress outcomes at 10, 15, 20, and 30 years",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement stress effects at 20 years",
      }),
    ).toBeVisible();
    expect(
      screen.getByRole("table", {
        name: "Retirement work choices at 10, 15, and 20 years",
      }),
    ).toHaveTextContent("Stay in work");
    expect(
      screen.getByRole("table", {
        name: "Retirement work choices at 10, 15, and 20 years",
      }),
    ).toHaveTextContent("Reduce earned income to 50%");
    expect(
      screen.getByLabelText("Severe downside annual return, %"),
    ).toHaveValue(3);
    expect(screen.getByLabelText("Central annual return, %")).toHaveValue(6.5);
    expect(screen.getByLabelText("Optimistic annual return, %")).toHaveValue(9);
    expect(
      screen.getByText(/Default returns assume a 100% equity portfolio/),
    ).toBeVisible();
  });

  it("compares both charts at one statement date without editing the forecast", () => {
    render(<RetirementStressPlanner />);
    const date = screen.getByRole("slider", { name: "Inspect forecast at" });
    expect(date).toHaveValue("12");
    expect(
      screen.getAllByRole("img", {
        name: /Available withdrawal capital in today’s money/,
      }),
    ).toHaveLength(2);
    fireEvent.change(screen.getByLabelText("Planned retirement date"), {
      target: { value: "2027-01-15" },
    });
    expect(date).toHaveAttribute("aria-valuetext", "1 Feb 2028");
    const saved = window.localStorage.getItem(draftKey);
    fireEvent.change(date, { target: { value: "0" } });
    expect(date).toHaveAttribute("aria-valuetext", "1 Jan 2026");
    expect(screen.getByText(/Before the work change/)).toBeVisible();
    const choices = within(
      screen.getByRole("region", { name: "Retirement work choices" }),
    );
    expect(choices.getAllByText("£300,000")).toHaveLength(3);
    fireEvent.click(screen.getByLabelText("Pension still restricted"));
    expect(choices.getAllByText("£200,000")).toHaveLength(3);
    fireEvent.click(screen.getByLabelText("Cumulative unfunded spending"));
    expect(choices.getAllByText("£0")).toHaveLength(3);
    expect(
      screen.getAllByRole("img", { name: /Cumulative unfunded spending/ }),
    ).toHaveLength(2);
    expect(
      screen.getAllByText(/First spending shortfall in/).length,
    ).toBeGreaterThan(0);
    expect(window.localStorage.getItem(draftKey)).toBe(saved);
  });

  it("leaves gaps after shorter forecasts and clamps a later work change to the final statement", () => {
    const chart = vi.spyOn(planningChart, "PlanningSeriesChart");
    try {
      render(<RetirementStressPlanner />);
      fireEvent.change(screen.getByLabelText("Annual net employment income"), {
        target: { value: "48000" },
      });
      fireEvent.change(
        screen.getByLabelText("Central longevity horizon, years"),
        { target: { value: "30" } },
      );
      fireEvent.change(screen.getByLabelText("Planned retirement date"), {
        target: { value: "2062-01-01" },
      });
      const date = screen.getByRole("slider", { name: "Inspect forecast at" });
      expect(date).toHaveAttribute("aria-valuetext", "1 Jan 2061");
      expect(screen.getAllByText("Beyond modelled horizon")).toHaveLength(4);
      const choices = chart.mock.calls.at(-1)?.[0];
      if (!choices) throw new Error("Expected the work choice chart");
      expect(choices.selected).toBe(420);
      expect(choices.data).toHaveLength(421);
      expect(choices.data[360]?.series0).toBeTypeOf("number");
      expect(choices.data[361]?.series0).toBeUndefined();
      expect(choices.timeLabel(360)).toBe("Jan 2056");
      expect(choices.timeLabel(-1)).toBe("");
      expect(choices.formatValue(12_000)).toMatch(/^£12k$/i);
      expect(choices.formatTooltipValue(12_000.05)).toBe("£12,000.05");
      fireEvent.change(date, { target: { value: "360" } });
      expect(screen.queryByText("Beyond modelled horizon")).toBeNull();
      expect(
        screen.getAllByText("Spending covered through Jan 2056"),
      ).toHaveLength(4);
    } finally {
      chart.mockRestore();
    }
  });

  it("omits the timeline when there are no statements to inspect", () => {
    const { container } = render(
      <RetirementStressTimeline
        currency="GBP"
        comparison={{
          workChangeDate: "2026-01-01",
          assumptionComparisons: [],
          pathComparisons: [],
        }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("moves the work change in anchored months and keeps manual dates in sync", () => {
    render(<RetirementStressPlanner />);
    const date = screen.getByLabelText("Planned retirement date");
    const slider = screen.getByRole("slider", {
      name: "Stop or reduce work in",
    });
    expect(slider).toHaveValue("0");
    expect(slider).toHaveAttribute("max", "420");
    fireEvent.change(screen.getByLabelText("Projection start"), {
      target: { value: "2028-01-31" },
    });
    fireEvent.change(slider, { target: { value: "1" } });
    expect(date).toHaveValue("2028-02-29");
    fireEvent.change(slider, { target: { value: "2" } });
    expect(date).toHaveValue("2028-03-31");
    fireEvent.change(date, { target: { value: "2029-05-15" } });
    expect(slider).toHaveValue("16");
    expect(slider).toHaveAttribute("aria-valuetext", "15 May 2029");
    expect(
      JSON.parse(window.localStorage.getItem(draftKey) ?? "{}")
        .plannedRetirementDate,
    ).toBe("2029-05-15");
    fireEvent.change(date, { target: { value: "" } });
    expect(
      screen.queryByRole("slider", { name: "Stop or reduce work in" }),
    ).toBeNull();
  });

  it("compares edited take-home pay and spending in starting money", () => {
    render(<RetirementStressPlanner />);
    const pay = screen.getByLabelText("Annual net employment income");
    fireEvent.change(pay, { target: { value: "44000" } });
    expect(screen.getByText("£22,000/yr reduced take-home pay")).toBeVisible();
    expect(screen.getByText(/£2,000\/yr below spending/)).toBeVisible();
    fireEvent.change(pay, { target: { value: "60000" } });
    expect(screen.getByText(/£6,000\/yr above spending/)).toBeVisible();
    fireEvent.change(pay, { target: { value: "48000" } });
    expect(screen.getByText(/Reduced pay matches spending/)).toBeVisible();
  });

  it("persists named assumptions and keeps every changed value visible", async () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(screen.getByLabelText("Severe downside name"), {
      target: { value: "Long downturn" },
    });
    fireEvent.change(screen.getByLabelText("Central inflation, %"), {
      target: { value: "3.2" },
    });
    fireEvent.change(screen.getByLabelText("Reduced-work net income, %"), {
      target: { value: "40" },
    });

    expect(screen.getByDisplayValue("Long downturn")).toBeVisible();
    expect(screen.getByLabelText("Central inflation, %")).toHaveValue(3.2);
    expect(
      within(
        screen.getByRole("table", { name: /Retirement work choices/ }),
      ).getAllByText("Reduce earned income to 40%"),
    ).toHaveLength(3);
    expect(
      within(
        screen.getByRole("region", { name: "Retirement work choices" }),
      ).getByText("Reduce earned income to 40%"),
    ).toBeVisible();
    await waitFor(() => {
      expect(window.localStorage.getItem(legacyKey)).toBeNull();
      const saved = window.localStorage.getItem(draftKey);
      const parsed = JSON.parse(saved ?? "{}");
      expect(parsed.lowerIncomeRate).toBe(0.4);
      expect(parsed.assumptionSets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "Long downturn" }),
          expect.objectContaining({
            id: "central",
            annualInflation: 0.032,
          }),
        ]),
      );
    });
  });

  it("shows invalid deterministic assumptions instead of false precision", () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(
      screen.getByLabelText("Severe downside longevity horizon, years"),
      { target: { value: "20" } },
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Longevity horizons must be whole years of at least 30",
    );
  });

  it("migrates a member's scoped draft without sharing property choices with older tabs", () => {
    const oldKey =
      'assettracker:retirement-stress-planner:v4:["household","sam","GBP"]';
    const oldDraft = JSON.stringify({
      ...initialDraft(retirementDefaults("2026-01-01", 17500, [])),
      housingStrategy: "release-equity",
    });
    window.localStorage.setItem(oldKey, oldDraft);
    mockUseAssetTracker.mockReturnValue({
      ...tracked,
      household: {
        ...tracked.household,
        activeScope: { kind: "member", memberId: "sam" },
      },
      baseCurrency: "GBP",
      accountDetails: [
        account({ id: "one", name: "Home", assetType: "property" }),
        account({ id: "two", name: "Flat", assetType: "property" }),
        account({ id: "cash", name: "Cash", assetType: "cash" }),
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    const view = render(<RetirementStressPlanner />);
    loadEarlierEdits();
    expect(screen.getByLabelText("Annual household spending")).toHaveValue(
      17500,
    );
    fireEvent.change(screen.getByLabelText("Property to release"), {
      target: { value: "two" },
    });
    view.unmount();
    expect(window.localStorage.getItem(oldKey)).toBe(oldDraft);
    window.localStorage.setItem(
      oldKey,
      JSON.stringify(initialDraft(retirementDefaults("2026-01-01", 99999, []))),
    );
    render(<RetirementStressPlanner />);
    expect(screen.getByLabelText("Property to release")).toHaveValue("two");
    expect(screen.getByLabelText("Annual household spending")).toHaveValue(
      17500,
    );
  });

  it("refuses to assign an unlinked loan when another household property is hidden from the member", () => {
    const memberView = (householdOpenPropertyCount: number) =>
      mockUseAssetTracker.mockReturnValue({
        ...tracked,
        household: {
          ...tracked.household,
          activeScope: { kind: "member", memberId: "sam" },
        },
        householdOpenPropertyCount,
        baseCurrency: "GBP",
        accountDetails: [
          account({ id: "home", name: "Home", assetType: "property" }),
          account({
            id: "loan",
            name: "Loan",
            assetType: "mortgage",
            latestBalance: -5000,
          }),
          account({ id: "cash", name: "Cash", assetType: "cash" }),
        ],
      } as unknown as ReturnType<typeof useAssetTracker>);
    memberView(2);
    const view = render(<RetirementStressPlanner />);
    fireEvent.change(screen.getByLabelText("Housing strategy"), {
      target: { value: "release-equity" },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/link each mortgage/i);
    expect(screen.queryByRole("table")).toBeNull();
    memberView(1);
    view.rerender(<RetirementStressPlanner />);
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
  });

  it("keeps earlier draft inputs but asks which home to release before resuming", () => {
    window.localStorage.setItem(
      draftKey,
      JSON.stringify({
        ...initialDraft(retirementDefaults("2026-01-01", 25000, [])),
        housingStrategy: "release-equity",
      }),
    );
    mockUseAssetTracker.mockReturnValue({
      ...tracked,
      baseCurrency: "GBP",
      accountDetails: [
        account({ id: "home", name: "Home", assetType: "property" }),
        account({ id: "cash", name: "Cash", assetType: "cash" }),
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    render(<RetirementStressPlanner />);
    expect(screen.getByLabelText("Annual household spending")).toHaveValue(
      25000,
    );
    expect(screen.getByLabelText("Property to release")).toHaveValue("");
    expect(screen.getByRole("alert")).toHaveTextContent(/choose a property/i);
    fireEvent.change(screen.getByLabelText("Property to release"), {
      target: { value: "home" },
    });
    expect(screen.queryByRole("alert")).toBeNull();
    const strategy = screen.getByLabelText("Housing strategy");
    fireEvent.change(strategy, { target: { value: "retain-home" } });
    expect(screen.queryByLabelText("Property to release")).toBeNull();
    fireEvent.change(strategy, { target: { value: "release-equity" } });
    expect(screen.getByLabelText("Property to release")).toHaveValue("home");
  });

  it("saves a specific home across reordering and requires a new choice if it closes", () => {
    const home = account({
      id: "one",
      name: "First home",
      assetType: "property",
    });
    const second = account({ id: "two", name: "Flat", assetType: "property" });
    const show = (...homes: AccountDetailView[]) =>
      mockUseAssetTracker.mockReturnValue({
        ...tracked,
        baseCurrency: "GBP",
        accountDetails: [
          ...homes,
          account({ id: "cash", name: "Cash", assetType: "cash" }),
          account({
            id: "unknown",
            name: "Unvalued",
            assetType: "property",
            latestBalance: null,
          }),
          account({
            id: "foreign",
            name: "Foreign",
            assetType: "property",
            currency: "EUR",
          }),
        ],
      } as unknown as ReturnType<typeof useAssetTracker>);
    show(home, second);
    const view = render(<RetirementStressPlanner />);
    const choice = () => screen.getByLabelText("Property to release");
    expect(screen.queryByLabelText("Property to release")).toBeNull();
    fireEvent.change(screen.getByLabelText("Housing strategy"), {
      target: { value: "release-equity" },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(/choose a property/i);
    expect(choice()).toHaveValue("");
    expect(
      screen.queryByRole("option", { name: /Unvalued|Foreign/ }),
    ).toBeNull();
    fireEvent.change(choice(), { target: { value: "two" } });
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
    view.unmount();
    show(second, home);
    const restored = render(<RetirementStressPlanner />);
    expect(choice()).toHaveValue("two");
    show(home, { ...second, isOpen: false });
    restored.rerender(<RetirementStressPlanner />);
    expect(choice()).toHaveValue("");
    expect(screen.getByRole("alert")).toHaveTextContent(/choose a property/i);
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.change(choice(), { target: { value: "one" } });
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
  });

  it("selects a sole home and refuses to omit a linked mortgage outside the plan currency", () => {
    const home = account({ id: "one", name: "Home", assetType: "property" });
    const loan = account({
      id: "loan",
      name: "Other loan",
      assetType: "mortgage",
      currency: "EUR",
      latestBalance: -5000,
    });
    const data = {
      ...tracked,
      baseCurrency: "GBP",
      accountDetails: [
        home,
        loan,
        account({ id: "cash", name: "Cash", assetType: "cash" }),
      ],
      householdAccounts: [{ id: "loan", linkedAccountId: "other" }],
    };
    mockUseAssetTracker.mockReturnValue(
      data as unknown as ReturnType<typeof useAssetTracker>,
    );
    const view = render(<RetirementStressPlanner />);
    fireEvent.change(screen.getByLabelText("Housing strategy"), {
      target: { value: "release-equity" },
    });
    expect(screen.getByLabelText("Property to release")).toHaveValue("one");
    expect(
      screen.getByRole("table", { name: /Retirement stress outcomes/ }),
    ).toBeVisible();
    mockUseAssetTracker.mockReturnValue({
      ...data,
      accountDetails: [
        home,
        { ...loan, linkedAccountId: "one" },
        data.accountDetails[2],
      ],
    } as unknown as ReturnType<typeof useAssetTracker>);
    view.rerender(<RetirementStressPlanner />);
    expect(screen.getByRole("alert")).toHaveTextContent(/balance.*Other loan/i);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("blocks an unsupported home-equity release before showing results", () => {
    render(<RetirementStressPlanner />);

    fireEvent.change(screen.getByLabelText("Housing strategy"), {
      target: { value: "release-equity" },
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Releasing home equity needs a valued property and a withdrawal account",
    );
    expect(
      screen.queryByRole("table", {
        name: "Retirement stress outcomes at 10, 15, 20, and 30 years",
      }),
    ).not.toBeInTheDocument();
  });
});

function mockTrackedLoan() {
  const mortgage = {
    accountId: "loan",
    annualRequiredCashFlow: 560,
    annualPrincipal: 500,
    payments: [
      {
        date: "2026-02-01",
        openingBalance: 500,
        principal: 500,
        interest: 50,
        fees: 10,
      },
    ],
  };
  window.localStorage.clear();
  mockUseAssetTracker.mockReturnValue({
    ...tracked,
    accountDetails: [
      account({ id: "isa", name: "ISA" }),
      account({
        id: "loan",
        name: "Loan",
        assetType: "mortgage",
        latestBalance: -500,
      }),
    ],
    baseCurrency: "GBP",
    financialIndependence: {
      annualCashFlowWhileMortgage: 1760,
      mortgages: [mortgage],
    },
  } as unknown as ReturnType<typeof useAssetTracker>);
}

it("keeps an older saved draft but requires a start covered by the mortgage schedule", () => {
  mockTrackedLoan();
  const saved = initialDraft(retirementDefaults("2025-10-01", 1760, []));
  window.localStorage.setItem(draftKey, JSON.stringify(saved));
  render(<RetirementStressPlanner />);
  const start = screen.getByLabelText("Projection start");
  expect(start).toHaveValue(saved.startDate);
  expect(screen.getByRole("alert")).toHaveTextContent(
    /projection start.*2026-01-01/i,
  );
  expect(screen.queryByText("Stress range outcomes")).toBeNull();
  fireEvent.change(start, { target: { value: tracked.valuationDate } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Stress range outcomes")).toBeVisible();
});

it("explains the mortgage portion and blocks a spending figure below it", () => {
  mockTrackedLoan();
  render(<RetirementStressPlanner />);
  expect(screen.getByText(/£560.*scheduled mortgages/)).toHaveTextContent(
    /after a missed payment.*arrears interest/i,
  );
  const spending = screen.getByLabelText("Annual household spending");
  expect(spending).toHaveValue(1760);
  const target = screen.getByRole("region", {
    name: "Financial independence at retirement",
  });
  expect(target).toHaveTextContent("£300,000.00 of £30,558.85");
  expect(target).toHaveTextContent(
    "£1,200.00 a year in living costs at a 4% withdrawal rate plus £558.85 in remaining mortgage payments",
  );
  fireEvent.change(spending, { target: { value: "559" } });
  expect(screen.getByRole("alert")).toHaveTextContent(/spending.*mortgage/i);
  fireEvent.change(spending, { target: { value: "1760" } });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByText("Stress range outcomes")).toBeVisible();
});

it("keeps the funded central stop visible when a downside sale cannot repay the mortgage", async () => {
  const start = tracked.valuationDate;
  const draft = {
    ...initialDraft(retirementDefaults(start, 5000, [])),
    plannedRetirementDate: "2027-01-01",
    annualNetEmploymentIncome: 24_000,
    housingStrategy: "release-equity",
    housingPropertyId: "home",
    housingReleaseDate: "2026-03-01",
    housingRetainedValue: 5000,
  };
  window.localStorage.clear();
  window.localStorage.setItem(draftKey, JSON.stringify(draft));
  mockUseAssetTracker.mockReturnValue({
    ...tracked,
    accountDetails: [
      account({ id: "isa", name: "ISA", latestBalance: 5000 }),
      account({
        id: "home",
        name: "Home",
        assetType: "property",
        latestBalance: 10_000,
      }),
      account({
        id: "loan",
        name: "Loan",
        assetType: "mortgage",
        latestBalance: -10_000,
        expectedAnnualReturn: 0,
      }),
    ],
    baseCurrency: "GBP",
    financialIndependence: {
      annualCashFlowWhileMortgage: 5000,
      mortgages: [
        {
          accountId: "loan",
          annualRequiredCashFlow: 5000,
          annualPrincipal: 5000,
          payments: [
            {
              date: "2026-02-01",
              openingBalance: 10_000,
              principal: 5000,
              interest: 0,
              fees: 0,
            },
          ],
        },
      ],
    },
  } as unknown as ReturnType<typeof useAssetTracker>);
  render(<RetirementStressPlanner />);
  const table = () =>
    screen.getByRole("table", { name: /Retirement stress outcomes/ });
  expect(table()).toHaveTextContent("Severe downside");
  fireEvent.click(screen.getByText("Find earliest funded stop"));
  fireEvent.click(await screen.findByText("Inspect this date"));
  expect(screen.getByLabelText("Planned retirement date")).toHaveValue(start);
  expect(screen.getByRole("alert")).toHaveTextContent(
    /Severe downside.*mortgage/,
  );
  expect(table()).toHaveTextContent("Central");
  expect(table()).toHaveTextContent("Optimistic");
  expect(table()).not.toHaveTextContent("Severe downside");
  expect(
    screen.getByRole("region", {
      name: "Financial independence at retirement",
    }),
  ).toBeVisible();
  fireEvent.change(screen.getByLabelText("Planned retirement date"), {
    target: { value: draft.plannedRetirementDate },
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(table()).toHaveTextContent("Severe downside");
  fireEvent.change(screen.getByLabelText("Home value retained after release"), {
    target: { value: "5500" },
  });
  expect(screen.getByRole("alert")).toHaveTextContent(
    /Sale proceeds cannot cover/,
  );
  expect(screen.queryByText("Stress range outcomes")).toBeNull();
});
