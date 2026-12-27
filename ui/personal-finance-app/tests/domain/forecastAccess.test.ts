import type { FundScenario } from "personal-finance-contracts/planner-drafts";
import { expect, it } from "vitest";
import {
  buildRetirementProjectionFacts,
  calculateRetirementStressComparison,
  initialDraft,
  type RetirementPlannerAccount,
  retirementAccounts,
  retirementHousingAccounts,
  retirementMortgagePlan,
} from "../../components/retirement-stress-planner-model";
import { personalOwnership } from "../../domain/household";
import type { RecurringFlow } from "../../domain/recurringFlow";
import {
  projectRetirementCapital,
  retirementStatementPlan,
} from "../../domain/retirementCapital";
import { retirementDefaults } from "../../domain/retirementDefaults";
import { retirementStopScenarios } from "../../domain/retirementProjectionRange";

const draft = initialDraft(retirementDefaults("2026-01-01", 12000, []));
function investment(
  id: string,
  overrides: Partial<RetirementPlannerAccount> = {},
): RetirementPlannerAccount {
  return {
    id,
    name: id,
    provider: "Provider",
    currency: "GBP",
    assetType: "stocks",
    expectedAnnualReturn: 0,
    isOpen: true,
    latestBalance: 5000,
    ...overrides,
  };
}
function payment(
  id: string,
  changes: Partial<RecurringFlow> = {},
): RecurringFlow {
  return {
    id,
    name: id,
    toAccountId: id,
    amount: 100,
    currency: "GBP",
    frequency: "monthly",
    compensationKind: "employeePension",
    startDate: "2025-01-01",
    ...changes,
  };
}
function inputs(
  accounts: RetirementPlannerAccount[],
  flows: RecurringFlow[],
  fundScenarios: readonly FundScenario[] = [],
) {
  return retirementAccounts(
    {
      accountDetails: accounts,
      baseCurrency: "GBP",
      household: {
        id: "home",
        activeScope: { kind: "household" },
        members: [{ id: "sam", displayName: "Sam", birthMonth: "1995-11" }],
      },
      householdAccounts: accounts.map((a) => ({
        id: a.id,
        ownership: personalOwnership("sam"),
      })),
      recurringFlows: flows,
      fundScenarios,
    },
    draft.startDate,
  );
}

function linkedFund(id: string, accountId: string, isin: string): FundScenario {
  return {
    id,
    accountId,
    name: id,
    memberId: "sam",
    date: "2026-01-01",
    isin,
    jurisdiction: "england-and-northern-ireland",
    fund: "uk-accumulation",
    rules: "reviewed",
    amount: 5_000,
    pooledCost: 4_000,
    isa: 0,
    pay: 50_000,
    totalReturn: 0.05,
    incomeYield: 0.02,
    dividends: 0,
    interest: 0,
    gains: 0,
    workingYears: 10,
    retirementYears: 30,
    retirementIncome: 0,
    draw: 0,
    firstRoom: 0,
    laterRoom: 0,
    exemptOnly: true,
  };
}

it("recognises active and former pension destinations without changing the recorded accounts", () => {
  const original = ["old", "work", "salary", "future", "invalid"].map((id) =>
    investment(id),
  );
  const flows = [
    payment("old", { endDate: "2025-04-01" }),
    payment("work", {
      compensationKind: "employerPension",
      startDate: draft.startDate,
    }),
    payment("salary", { compensationKind: "takeHomeIncome" }),
    payment("future", { startDate: "2026-01-02" }),
    payment("invalid", { endDate: "2024-12-31" }),
  ];
  const accounts = inputs(original, flows);
  expect(accounts.filter((a) => a.inferredPension).map((a) => a.id)).toEqual([
    "old",
    "work",
  ]);
  expect(original.every((a) => a.taxWrapper === undefined)).toBe(true);
  const facts = buildRetirementProjectionFacts(
    { ...draft, annualEmployerPensionContribution: 1200 },
    accounts,
    flows,
  );
  expect(facts.contributionPlans).toEqual([
    { accountId: "work", annualEmployeeGross: 0, annualEmployer: 1200 },
  ]);
  expect(facts.accounts[0]?.accessPolicy?.accessibleFromDate).toBe(
    "2052-11-01",
  );
  expect(facts.withdrawalOrder).toEqual([
    "future",
    "invalid",
    "salary",
    "old",
    "work",
  ]);
});

it("leaves explicit wrappers, homes and liabilities alone even if a flow calls them pensions", () => {
  const original = [
    investment("isa", { taxWrapper: "isa" }),
    investment("taxable", { taxWrapper: "taxable" }),
    investment("lisa", { taxWrapper: "lifetime-isa" }),
    investment("home", { assetType: "property" }),
    investment("loan", { assetType: "debt", latestBalance: -500 }),
  ];
  const flows = original.map((a) => payment(a.id));
  const accounts = inputs(original, flows);
  expect(accounts).toEqual(original);
  const facts = buildRetirementProjectionFacts(draft, accounts, flows);
  expect(facts.withdrawalOrder).toEqual(["taxable", "isa"]);
  expect(facts.accounts[2]?.accessPolicy?.canFundOrdinarySpending).toBe(false);
});

it("groups linked funds by owner and follows each forecast's work boundary", () => {
  const accounts = inputs(
    [
      investment("broker-a", { taxWrapper: "taxable" }),
      investment("broker-b", { taxWrapper: "taxable" }),
    ],
    [],
    [
      linkedFund("fund-a", "broker-a", "GB00BD3RZ582"),
      linkedFund("fund-b", "broker-b", "GB00B3X7QG63"),
    ],
  );
  expect(accounts).toMatchObject([
    { id: "broker-a", ownerId: "sam", fundTax: { incomePence: 5_000_000 } },
    { id: "broker-b", ownerId: "sam", fundTax: { incomePence: 5_000_000 } },
  ]);
  const comparison = calculateRetirementStressComparison({
    draft: {
      ...draft,
      plannedRetirementDate: "2027-01-01",
      annualSpending: 0,
      delayedIncomeAnnual: 0,
    },
    accounts,
  });
  expect(comparison.error).toBeNull();
  if (!comparison.comparison) throw new Error("Missing retirement comparison");
  const planned = comparison.comparison.centralForecast.scenario;
  expect(planned).toMatchObject({
    retirementDate: "2027-01-01",
    work: [
      {
        memberId: "sam",
        startDate: "2026-01-01",
        endDate: "2027-01-01",
      },
    ],
  });
  expect(retirementStatementPlan(planned).accounts).toMatchObject([
    { id: "broker-a", ownerId: "sam", taxRate: 0 },
    { id: "broker-b", ownerId: "sam", taxRate: 0 },
  ]);
  const stop = retirementStopScenarios(comparison.comparison.stopSearch);
  expect(stop.retired).toMatchObject({
    retirementDate: "2026-01-01",
    work: [{ memberId: "sam", endDate: "2026-01-01" }],
  });
  expect(stop.working).toMatchObject({
    retirementDate: "2061-02-01",
    work: [{ memberId: "sam", endDate: "2061-02-01" }],
  });
});

it("does not attach fund tax profiles to inaccessible accounts", () => {
  const accounts = inputs(
    [
      investment("illiquid", {
        taxWrapper: "taxable",
        liquidity: "illiquid",
      }),
      investment("future", {
        taxWrapper: "taxable",
        accessPolicy: {
          accessibleFromDate: "2027-01-01",
          canFundOrdinarySpending: true,
          accessDelayMonths: 0,
          withdrawalFeeRate: 0,
        },
      }),
      investment("available", { taxWrapper: "taxable" }),
    ],
    [],
    [
      linkedFund("illiquid-fund", "illiquid", "GB00BD3RZ582"),
      linkedFund("future-fund", "future", "GB00B3X7QG63"),
      linkedFund("available-fund", "available", "GB00B4X9L533"),
    ],
  );
  expect(accounts).toMatchObject([
    { id: "illiquid", fundTax: undefined },
    { id: "future", fundTax: undefined },
    { id: "available", fundTax: { incomePence: 5_000_000 } },
  ]);
  const result = calculateRetirementStressComparison({
    draft: { ...draft, annualSpending: 0, delayedIncomeAnnual: 0 },
    accounts,
  });
  expect(result.error).toBeNull();
});

it("keeps illiquid investments in net worth without spending them or blocking the rest of the plan", () => {
  const active = investment("available", {
    assetType: "cash",
    latestBalance: 400,
  });
  const facts = buildRetirementProjectionFacts(draft, [
    investment("private", { liquidity: "illiquid" }),
    investment("legacy", { name: "Legacy SIPP" }),
    investment("blocked", {
      accessPolicy: {
        canFundOrdinarySpending: false,
        accessDelayMonths: 0,
        withdrawalFeeRate: 0,
        taxTreatment: { kind: "unsupported", reason: "Private" },
      },
    }),
    active,
  ]);
  expect(facts.withdrawalOrder).toEqual(["available"]);
  const forecast = projectRetirementCapital({
    id: "locked",
    label: "Locked",
    startDate: draft.startDate,
    endDate: draft.startDate,
    annualSpending: 12000,
    accounts: facts.accounts,
    withdrawalOrder: facts.withdrawalOrder,
  });
  expect(forecast.openingNetWorth).toBe(15400);
  expect(forecast.openingOtherRestrictedCapital).toBe(15000);
  expect(forecast.points[0]?.spendingShortfall).toBe(600);
});

it("respects partial access rules and fills only missing tax assumptions", () => {
  const rules = {
    accessDelayMonths: 2,
    withdrawalFeeRate: 0.01,
    accessibleFromDate: "2040-02-01",
  };
  const accounts = inputs(
    [
      investment("locked", { liquidity: "illiquid", accessPolicy: rules }),
      investment("open", {
        liquidity: "illiquid",
        accessPolicy: { ...rules, canFundOrdinarySpending: true },
      }),
      investment("special", {
        accessPolicy: { ...rules, taxTreatment: { kind: "tax-free" } },
      }),
      investment("partial", { liquidity: "illiquid", accessPolicy: rules }),
    ],
    [payment("partial"), payment("open")],
  );
  const facts = buildRetirementProjectionFacts(
    { ...draft, pensionAccessOverride: "2030-01-01" },
    accounts,
  );
  expect(facts.withdrawalOrder).toEqual(["special", "open"]);
  expect(facts.accounts[1]?.accessPolicy).toEqual({
    ...rules,
    canFundOrdinarySpending: true,
    taxTreatment: { kind: "fixed-rate", rate: draft.pensionWithdrawalTaxRate },
  });
  expect(facts.accounts[2]?.accessPolicy?.taxTreatment).toEqual({
    kind: "tax-free",
  });
});

it("keeps pensions last even when they hold cash and routes home equity outside restricted accounts", () => {
  const accounts = [
    investment("home", { assetType: "property" }),
    investment("locked", { liquidity: "illiquid" }),
    investment("pension", { taxWrapper: "pension", assetType: "cash" }),
    investment("lisa", {
      taxWrapper: "lifetime-isa",
      assetType: "cash",
      lifetimeIsaAccessDate: "2035-01-01",
    }),
  ];
  const release = {
    ...draft,
    housingStrategy: "release-equity" as const,
    housingPropertyId: "home",
    housingReleaseDate: "2026-06-01",
    pensionAccessOverride: "2030-01-01",
  };
  expect(() => buildRetirementProjectionFacts(release, accounts)).toThrow(
    /withdrawal account/,
  );
  const facts = buildRetirementProjectionFacts(release, [
    ...accounts,
    investment("broker"),
    investment("awaiting", {
      assetType: "cash",
      accessPolicy: { accessDelayMonths: 6, withdrawalFeeRate: 0 },
    }),
    investment("cash", { assetType: "cash" }),
  ]);
  expect(facts.withdrawalOrder).toEqual([
    "awaiting",
    "cash",
    "broker",
    "lisa",
    "pension",
  ]);
  expect(facts.housingReleases?.[0]?.destinationAccountId).toBe("cash");
});

it("rejects a plan tax rate and a saved fee that together consume the whole withdrawal", () => {
  const account = investment("Fund", {
    accessPolicy: { accessDelayMonths: 0, withdrawalFeeRate: 0.2 },
  });
  expect(() =>
    buildRetirementProjectionFacts(
      { ...draft, taxableWithdrawalTaxRate: 0.8 },
      [account],
    ),
  ).toThrow(/Fund: Withdrawal tax and fee rates/);
});

it("settles only the loans secured on the released property", () => {
  const release = {
    ...draft,
    housingStrategy: "release-equity" as const,
    housingPropertyId: "home",
    housingReleaseDate: "2026-06-01",
    housingRetainedValue: 0,
  };
  const home = investment("home", { assetType: "property" });
  const second = investment("other", { assetType: "property" });
  const cash = investment("cash", { assetType: "cash" });
  const loan = investment("loan", {
    assetType: "mortgage",
    latestBalance: -1000,
    linkedAccountId: "home",
  });
  const otherLoan = {
    ...loan,
    id: "other-loan",
    latestBalance: -3500,
    linkedAccountId: "other",
  };
  const facts = buildRetirementProjectionFacts(release, [
    second,
    home,
    cash,
    loan,
    otherLoan,
  ]);
  expect(facts.housingReleases?.[0]?.liabilitySettlements).toEqual([
    { accountId: "loan", amount: 1000 },
  ]);
  const forecast = projectRetirementCapital({
    ...facts,
    id: "release",
    label: "Release",
    annualSpending: 0,
    endDate: "2026-06-01",
  });
  expect(forecast.points.at(-1)).toMatchObject({
    liabilities: 3500,
    retainedHomeEquity: 5000,
    accessibleCapital: 9000,
    housingReleases: [{ netReleasedCapital: 4000 }],
  });
});

it("only assumes an unlinked mortgage belongs to a single home", () => {
  const release = {
    ...draft,
    housingStrategy: "release-equity" as const,
    housingPropertyId: "home",
    housingReleaseDate: "2026-06-01",
  };
  const home = investment("home", { assetType: "property" });
  const cash = investment("cash", { assetType: "cash" });
  const loan = investment("loan", {
    assetType: "mortgage",
    latestBalance: -1000,
  });
  const accounts = [cash, home, loan];
  expect(
    buildRetirementProjectionFacts(release, accounts).housingReleases?.[0]
      ?.liabilitySettlements,
  ).toEqual([{ accountId: "loan", amount: 1000 }]);
  expect(() =>
    buildRetirementProjectionFacts(release, [
      ...accounts,
      { ...home, id: "other" },
    ]),
  ).toThrow(/link each mortgage/i);
});

it("requires a balance for the selected home's mortgage and ignores paid or closed loans", () => {
  const release = {
    ...draft,
    housingStrategy: "release-equity" as const,
    housingPropertyId: "home",
  };
  const home = investment("home", { assetType: "property" });
  const cash = investment("cash", { assetType: "cash" });
  const loan = investment("loan", {
    assetType: "mortgage",
    latestBalance: null,
    linkedAccountId: "home",
  });
  const build = (mortgage: RetirementPlannerAccount) =>
    buildRetirementProjectionFacts(release, [cash, home, mortgage]);
  expect(() => build(loan)).toThrow(/balance.*loan/i);
  expect(
    build({ ...loan, isOpen: false }).housingReleases?.[0]
      ?.liabilitySettlements,
  ).toEqual([]);
  expect(
    build({ ...loan, latestBalance: 0 }).housingReleases?.[0]
      ?.liabilitySettlements,
  ).toEqual([]);
  expect(
    build({ ...loan, linkedAccountId: "other" }).housingReleases?.[0]
      ?.liabilitySettlements,
  ).toEqual([]);
});
it("takes the mortgage out of ongoing spending and charges the due amount once", () => {
  const accounts = [
    investment("cash", {
      assetType: "cash",
      taxWrapper: "isa",
      latestBalance: 20000,
    }),
    investment("loan", {
      assetType: "mortgage",
      latestBalance: -500,
      expectedAnnualReturn: 0.1,
    }),
  ];
  const unchanged = {
    ...draft,
    annualSpending: 1760,
    assumptionSets: draft.assumptionSets
      .filter((a) => a.id === "central")
      .map((a) => ({
        ...a,
        annualReturn: 0,
        annualInflation: 0,
        annualSpendingChange: 0,
        annualFeeRate: 0,
      })),
  };
  const input = {
    draft: unchanged,
    accounts,
    mortgage: {
      valuationDate: draft.startDate,
      includedSpending: 560,
      payments: [
        {
          accountId: "loan",
          date: "2026-02-01",
          principal: 500,
          interest: 50,
          fees: 10,
        },
      ],
    },
  };
  const result = calculateRetirementStressComparison(input);
  expect(result.error).toBeNull();
  expect(
    result.comparison?.assumptionComparisons[0]?.outcomes[0],
  ).toMatchObject({
    liquidWithdrawalCapital: 7440,
    liabilities: 0,
    totalNetWorth: 7440,
  });
  expect(unchanged.annualSpending).toBe(1760);
  expect(
    calculateRetirementStressComparison({
      ...input,
      draft: { ...unchanged, annualSpending: 559 },
    }).error,
  ).toMatch(/spending.*mortgage/i);
});

it("opens later forecasts at the remaining principal and excludes loans without a usable balance", () => {
  const loan = investment("loan", {
    assetType: "mortgage",
    latestBalance: -1000,
  });
  const accounts = [
    loan,
    { ...loan, id: "closed", isOpen: false },
    { ...loan, id: "missing", latestBalance: null },
    investment("isa"),
  ];
  const mortgages = ["loan", "closed", "missing", "isa", "absent"].map(
    (accountId) => ({
      accountId,
      annualRequiredCashFlow: 1100,
      annualPrincipal: 1000,
      payments: [
        {
          date: "2026-02-01",
          openingBalance: 1000,
          principal: 500,
          interest: 50,
          fees: 0,
        },
        {
          date: "2026-03-01",
          openingBalance: 500,
          principal: 500,
          interest: 50,
          fees: 0,
        },
      ],
    }),
  );
  const plan = retirementMortgagePlan(accounts, mortgages, {
    startDate: "2026-03-01",
    valuationDate: draft.startDate,
  });
  expect(plan.mortgage?.includedSpending).toBe(1100);
  expect(plan.accounts[0]?.latestBalance).toBe(-500);
  expect(plan.mortgage?.payments).toEqual([
    {
      accountId: "loan",
      date: "2026-03-01",
      principal: 500,
      interest: 50,
      fees: 0,
    },
  ]);
  const paid = retirementMortgagePlan(accounts, mortgages, {
    startDate: "2026-03-02",
    valuationDate: draft.startDate,
  });
  expect(paid.accounts[0]?.latestBalance).toEqual(0);
  expect(paid.mortgage?.payments).toEqual([]);
  expect(loan.latestBalance).toBe(-1000);
});

it("clears a loan paid off before valuation without changing the statement or charging it on sale", () => {
  const loan = investment("loan", {
    assetType: "mortgage",
    latestBalance: -500,
    expectedAnnualReturn: 0.06,
    linkedAccountId: "home",
  });
  const accounts = [
    investment("cash", { assetType: "cash" }),
    investment("home", { assetType: "property" }),
    loan,
  ];
  const plan = retirementMortgagePlan(
    accounts,
    [
      {
        accountId: "loan",
        annualRequiredCashFlow: 0,
        annualPrincipal: 0,
        payments: [],
      },
    ],
    { startDate: draft.startDate, valuationDate: draft.startDate },
  );
  expect(plan.accounts[2]).toMatchObject({
    latestBalance: 0,
    expectedAnnualReturn: 0,
    expectedReturnChanges: [],
  });
  expect(plan.mortgage).toMatchObject({ includedSpending: 0, payments: [] });
  const facts = buildRetirementProjectionFacts(
    { ...draft, housingStrategy: "release-equity", housingPropertyId: "home" },
    plan.accounts,
    [],
    retirementHousingAccounts({ accountDetails: accounts }),
  );
  expect(facts.housingReleases?.[0]?.liabilitySettlements).toEqual([]);
  expect(loan.latestBalance).toBe(-500);
});
