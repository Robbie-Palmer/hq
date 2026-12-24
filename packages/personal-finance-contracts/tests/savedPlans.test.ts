import { expect, it } from "vitest";
import { HouseholdScenarioSchema, RetirementStressDraftSchema, SavingScenarioSchema } from "../src/plannerDrafts";
import { EmergencyFundPlanInputSchema } from "../src/emergencyFund";
import { CashFlowDecisionSchema } from "../src/futureCashFlow";
import { PersonalCatalogue, globalAllCap, sp500Tracker } from "../src/fundMarket";

it("accepts older retirement drafts and validates new choices when supplied", () => {
  const choices = RetirementStressDraftSchema.pick({
    currency: true, housingPropertyId: true, pensionAccessOverride: true,
  });
  expect(choices.parse({})).toEqual({});
  const valid = { currency: "GBP", housingPropertyId: "flat", pensionAccessOverride: "2048-02-29" };
  expect(choices.parse(valid)).toEqual(valid);
  expect(choices.safeParse({ currency: "XXX" }).success).toBe(false);
  expect(choices.safeParse({ housingPropertyId: " " }).success).toBe(false);
  expect(choices.safeParse({ pensionAccessOverride: "2049-02-29" }).success).toBe(false);
});

const member = {
  memberId: "one",
  stopDate: "2040-01-01",
  monthlyTakeHome: 3000,
  monthlyPension: 200,
  monthlyLaterIncome: 0,
  pensionAccountId: "work",
};
const leave = {
  id: "gap",
  kind: "break",
  label: "Break",
  memberId: "one",
  date: "2027-01-01",
  through: "2027-08-01",
  niCredits: { from: "2027-02-01", through: "2027-08-01" },
};
const owner = { memberId: "one", share: 100, income: 24000, laterIncome: 0 };
const rental = {
  existing: true,
  start: "2027-01-01",
  value: 150000,
  region: "england-ni",
  additional: true,
  costBasis: 140000,
  purchaseFees: 0,
  saleFees: 1000,
  rent: 800,
  vacancy: 5,
  management: 10,
  repairs: 800,
  insurance: 300,
  growth: 1,
  loan: 160000,
  interestOnly: true,
  rate: 4,
  years: 10,
  resetDate: "2030-01-01",
  resetRate: 5,
  resetFee: 0,
  saleDate: "2035-01-01",
  benchmarkRate: 3,
  owners: [owner],
};
const target = { accountId: "bank", amount: 30, start: "2028-01-01", until: "2029-01-01" };
const savings = {
  transfers: false,
  reserve: 300,
  targets: [target, { ...target, start: target.until, until: "2030-01-01" }],
};
const plan = {
  id: "early",
  name: "Leave",
  annualSpending: 20000,
  currency: "GBP",
  endDate: "2070-01-01",
  members: [member],
  rental,
  events: [leave],
  savings,
};
const job = { id: "return", label: "Return to work", kind: "job", memberId: "one", jobId: "offer", date: "2027-09-01" };
const letHome = {
  propertyId: "home", use: "rental", date: "2028-01-01", rent: 900, vacancy: 5,
  management: 10, repairs: 500, insurance: 200, saleFees: 0,
};
const sellHome = { ...letHome, use: "sell", date: "2035-01-01", saleFees: 3000 };

it("preserves a reserve-only schedule separately from default routing", () => {
  const cash = { ...savings, targets: [] };
  expect(HouseholdScenarioSchema.parse({ ...plan, savings: cash }).savings).toEqual(cash);
  expect(HouseholdScenarioSchema.parse({ ...plan, savings: undefined }).savings).toBeUndefined();
});
it("allows negative equity on an existing rental and adjacent saving periods", () => {
  expect(HouseholdScenarioSchema.parse(plan)).toMatchObject(plan);
});
it("validates changes in calendar order even when the sale and return to work were entered first", () => {
  const input = { ...plan, events: [job, leave], propertyChanges: [sellHome, letHome] };
  expect(HouseholdScenarioSchema.parse(input)).toEqual(input);
});
it.each([
  [{ propertyChanges: [sellHome, { ...letHome, date: "2036-01-01" }] }, "before sale"],
  [{ propertyChanges: [letHome, { ...sellHome, date: "2028-01-25" }] }, "one change per property"],
  [{ propertyChanges: [{ ...sellHome, date: "2071-01-01" }] }, "within the forecast"],
  [{ events: [job, { ...job, id: "again", date: "2028-01-01" }] }, "Job already included"],
  [{ events: [leave, { ...job, date: leave.through }] }, "cannot overlap"],
  [{ riskMix: { stocks: 90, cash: 11, cashRate: 2 } }, "cannot exceed 100%"],
  [{ members: [{ ...member, pensionAccountId: undefined }] }, "pension for contributions"],
  [{ members: [{ ...member, monthlyLaterIncome: 500 }] }, "first payment date"],
  [{ rental: { ...rental, existing: false } }, "purchase price"],
  [{ rental: { ...rental, costBasis: 0 } }, "acquisition cost"],
  [{ rental: { ...rental, owners: [owner, owner] } }, "distinct owners"],
  [{ rental: { ...rental, owners: [{ ...owner, share: 90 }] } }, "totalling 100%"],
  [{ rental: { ...rental, owners: [{ ...owner, memberId: "other" }] } }, "owners in this plan"],
  [{ rental: { ...rental, saleDate: rental.start } }, "opening month"],
  [{ rental: { ...rental, resetDate: rental.saleDate } }, "before sale"],
  [{ rental: { ...rental, saleDate: "2071-01-01" } }, "horizon"],
  [{ members: [member, member] }, "only once"],
  [{ members: [member, { ...member, memberId: "two" }] }, "own pension"],
  [{ members: [{ ...member, stopDate: "2071-01-01" }] }, "stop date"],
  [{ scopeMemberId: "other" }, "person in this view"],
  [{ savings: { ...savings, targets: [target, target] } }, "non-overlapping"],
  [{ savings: { ...savings, transfers: true } }, "workplace transfers"],
  [{ events: [leave, leave] }, "Duplicate event"],
  [{ events: [{ ...leave, through: "2072-01-01" }] }, "horizon"],
  [
    { events: [{ ...leave, niCredits: { ...leave.niCredits, from: "2026-01-01" } }] },
    "credit period",
  ],
] as const)("reports %s in a saved household plan", (patch, reason) => {
  const result = HouseholdScenarioSchema.safeParse({ ...plan, ...patch });
  expect(result.error?.issues.map((issue) => issue.message)).toContainEqual(
    expect.stringContaining(reason),
  );
});

it("identifies invalid saving months and the exact employer match tier to correct", () => {
  const tier = { employeeRateUpToBasisPoints: 300, matchRatioBasisPoints: 10000 };
  const saving = {
    id: "extra", name: "Extra saving", memberId: member.memberId, startDate: "2027-04-06",
    allowanceDate: "2027-04-06", retirementDate: "2027-05-01", annualExtra: 500,
    isaUsed: 0, shockPercent: 0, tiers: [tier, { ...tier, employeeRateUpToBasisPoints: 500 }],
  };
  expect(SavingScenarioSchema.parse(saving)).toEqual(saving);
  const invalid = SavingScenarioSchema.safeParse({
    ...saving, retirementDate: "2027-04-30", tiers: [tier, tier],
  });
  expect(invalid.error?.issues.map(issue => issue.path)).toEqual(
    expect.arrayContaining([["retirementDate"], ["tiers", 1]]),
  );
});

it("keeps pension transfers and sickness assumptions tied to the right household member", () => {
  const sipp = {
    accountId: "personal", transferAmount: 500, intervalMonths: 6, fee: 20,
    cashMonth: true, workplaceFee: 0.4, sippFee: 0.2,
  };
  const partner = { ...member, memberId: "two", pensionAccountId: "second" };
  const protection = {
    memberId: "one", type: "Income protection", incident: "2028-01-01", absent: 12,
    wait: 3, limit: 24, monthly: 1200, premium: 30, lump: 0,
    sickness: { annualPay: 40000, weeklyEarnings: 770, jurisdiction: "wales", esa: "none" },
    retirementTest: { memberId: "two", until: "2045-01-01" },
  };
  const household = {
    ...plan, members: [{ ...member, sipp }, partner], protection,
    savings: { ...savings, transfers: true },
  };
  expect(HouseholdScenarioSchema.parse(household)).toEqual(household);
  for (const [patch, reason] of [
    [{ members: [{ ...member, sipp }, { ...partner, sipp }] }, "separate SIPP"],
    [{ members: [{ ...member, sipp: { ...sipp, fee: 500 } }, partner] }, "exceed its fee"],
    [{ protection: { ...protection, sickPay: 500 } }, "manual sick pay"],
    [{ protection: { ...protection, memberId: "two" } }, "another person"],
    [{ protection: { ...protection, memberId: "unknown" } }, "in this scenario"],
  ] as const) {
    const result = HouseholdScenarioSchema.safeParse({ ...household, ...patch });
    expect(result.error?.issues.map(issue => issue.message)).toContainEqual(expect.stringContaining(reason));
  }
});

it("keeps cash reserves unique and requires evidence for any protection limit", () => {
  const policy = {
    accountId: "cash",
    included: true,
    kind: "cash",
    accessDelayDays: 0,
    capitalRiskRate: 0,
    withdrawalFee: 0,
  };
  const reserve = {
    name: "Cash",
    essentialMonthlyExpenditure: 1700,
    annualIrregularEssentialCosts: 120,
    monthlyDebtPayments: 0,
    employmentMonthlyIncome: 2200,
    monthlySideIncome: 0,
    accessNeedDays: 1,
    coverageMonths: [6, 3, 6],
    accountPolicies: [policy],
    stressScenarios: [
      {
        id: "loss",
        name: "Loss",
        durationMonths: 6,
        employmentIncomeLossRate: 1,
        sideIncomeDelayMonths: 0,
        unexpectedCost: 100,
        annualInflationRate: 0.02,
      },
    ],
  };
  expect(EmergencyFundPlanInputSchema.parse(reserve).coverageMonths).toEqual([3, 6]);
  for (const accountPolicies of [[policy, policy], [{ ...policy, protectionLimit: 100000 }]]) {
    expect(EmergencyFundPlanInputSchema.safeParse({ ...reserve, accountPolicies }).success).toBe(
      false,
    );
  }
});

it("checks ownership, direction, dates and the net amount of a shared payment", () => {
  const share = { memberId: "one", share: 0.5 };
  const date = "2027-01-01";
  const stage = {
    id: "bill",
    direction: "payment",
    fromAccountId: "cash",
    expectedDate: date,
    minimumAmount: 80,
    expectedAmount: 90,
    maximumAmount: 100,
    actuals: [{ id: "deposit", date, direction: "payment", amount: 10 }],
    amountBreakdown: {
      grossAmount: 100,
      netAmount: 90,
      deductions: [{ label: "Credit", amount: 10 }],
    },
  };
  const flow = {
    id: "trip",
    name: "Trip",
    kind: "decision",
    costSharing: { kind: "shared", shares: [share, { ...share, memberId: "two" }] },
    stages: [stage],
  };
  expect(CashFlowDecisionSchema.safeParse(flow).success).toBe(true);
  for (const shares of [
    [share, share],
    [share, { memberId: "two", share: 0.2 }],
  ]) {
    expect(
      CashFlowDecisionSchema.safeParse({ ...flow, costSharing: { kind: "shared", shares } })
        .success,
    ).toBe(false);
  }
  for (const patch of [
    { actuals: [{ ...stage.actuals[0], direction: "receipt" }] },
    { minimumAmount: 95 },
    { expectedAmount: 95 },
    { earliestDate: "2028-01-01" },
    { amountBreakdown: { ...stage.amountBreakdown, feeAmount: 1 } },
  ]) {
    expect(
      CashFlowDecisionSchema.safeParse({ ...flow, stages: [{ ...stage, ...patch }] }).success,
    ).toBe(false);
  }
});

it("checks allocation limits per account and keeps an independent price history", () => {
  const entries = [globalAllCap, sp500Tracker].map(({ isin, name }) => ({
    isin,
    name,
    category: "Equities",
    policy: "accumulation",
    hedging: "unspecified",
    costBps: null,
    costDate: null,
    reportDate: null,
  }));
  const a = {
    householdId: crypto.randomUUID(),
    sourceId: "broker",
    isin: globalAllCap.isin,
    basisPoints: 6000,
  };
  const b = { ...a, isin: sp500Tracker.isin, basisPoints: 4000 };
  const position = {
    householdId: a.householdId,
    sourceId: a.sourceId,
    isin: a.isin,
    date: "2026-05-01",
    units: 100.2,
    cashMinor: 50,
    closingMinor: 10050,
  };
  const record = {
    revision: 0,
    entries,
    allocations: [a, b, { ...a, sourceId: "second" }],
    positions: [position],
  };
  expect(PersonalCatalogue.parse(record)).toEqual(record);
  for (const patch of [
    { positions: [position, position] },
    { entries: [...entries, ...entries] },
    { entries: [] },
    { allocations: [a, a] },
    { allocations: [a, { ...b, basisPoints: 4001 }] },
  ]) {
    expect(PersonalCatalogue.safeParse({ ...record, ...patch }).success).toBe(false);
  }
});
