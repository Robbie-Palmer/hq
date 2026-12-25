import { describe, expect, it } from "vitest";
import { getEmptyData } from "../../domain/assetTrackerRepository";
import {
  personalOwnership,
  scopeAssetTrackerData,
} from "../../domain/household";
import {
  householdForecast,
  mortgageFunding,
} from "../../domain/householdForecast";
import {
  flowOccurrenceDates,
  type RecurringFlow,
} from "../../domain/recurringFlow";
import {
  buildHouseholdTaxRequest,
  getHouseholdTaxOverview,
  suggestedAnnualEmploymentIncomePence,
} from "../../domain/taxPosition";
import { buildFlowSankeyData } from "../../lib/flowSankeyData";

const date = "2026-12-01";
const shared = {
  kind: "shared" as const,
  shares: [
    { memberId: "a", share: 0.5 },
    { memberId: "b", share: 0.5 },
  ],
};
function example() {
  const data = getEmptyData();
  data.household = {
    id: "hh",
    activeScope: { kind: "household" },
    members: [
      { id: "a", displayName: "Alex" },
      { id: "b", displayName: "Bee" },
    ],
  };
  data.accounts = ["first", "current", "pension", "mortgage"].map((id) => ({
    id,
    name: id,
    assetType:
      id === "mortgage" ? "mortgage" : id === "pension" ? "stocks" : "cash",
    currency: "GBP",
    createdAt: "2021-01-01",
    provider: "Provider",
    expectedAnnualReturn: 0,
  }));
  data.ownership.accounts = {
    first: personalOwnership("a"),
    current: personalOwnership("b"),
    pension: personalOwnership("b"),
    mortgage: shared,
  };
  data.salaryHistory = [
    {
      person: "Bee",
      employer: "Example",
      employmentId: "work",
      grossPay: 30000,
      currency: "GBP",
      jurisdiction: "Northern Ireland",
      amountKind: "annualSalary",
      payFrequency: "annual",
      effectiveStart: "2026-04-01",
      id: "one",
      source: { kind: "manual" },
      acceptedAt: "2026-06-01T00:00:00Z",
      employeePension: { rate: 0.05, basis: "unknown", arrangement: "unknown" },
      employerPension: { rate: 0.03, basis: "unknown", arrangement: "unknown" },
    },
  ];
  return data;
}
const payment: RecurringFlow = {
  id: "monthly",
  name: "Payment",
  currency: "GBP",
  frequency: "monthly",
  amount: 701.01,
  fromAccountId: "first",
  toAccountId: "mortgage",
  startDate: date,
};
describe("household projections", () => {
  it("projects both pension contributions and tax without creating ledger entries", () => {
    const data = example();
    const forecast = householdForecast(data, date);
    const overview = getHouseholdTaxOverview(forecast, date);
    expect(overview.taxMemberIds).toContain("b");
    expect(
      overview.taxEstimate.people.find((p) => p.memberId === "b")?.available,
    ).toBe(true);
    expect(
      forecast.recurringFlows.map((f) => [f.compensationKind, f.amount]),
    ).toEqual([
      ["takeHomeIncome", expect.any(Number)],
      ["employeePension", 125],
      ["employerPension", 75],
    ]);
    expect(householdForecast(forecast, date).recurringFlows).toHaveLength(3);
    expect(data.recurringFlows).toEqual([]);
    expect(data.ownership.recurringFlows).toEqual({});
  });
  it.each([
    ["a", 350.51, "first"],
    ["b", 350.5, "current"],
  ] as const)(
    "retains %s's payment share even when only one person sends the payment",
    (memberId, amount, account) => {
      const data = example();
      data.household.activeScope = { kind: "member", memberId };
      data.recurringFlows = [payment];
      data.ownership.recurringFlows.monthly = shared;
      expect(
        scopeAssetTrackerData(mortgageFunding(data)).recurringFlows,
      ).toMatchObject([{ amount, fromAccountId: account }]);
      expect(data.recurringFlows).toEqual([payment]);
    },
  );
  it("counts the payment on both date boundaries and excludes expired and future deals", () => {
    const accounts = example().accounts.map((a) => ({
      ...a,
      isOpen: true,
      latestBalance: 0,
    }));
    const flows = [
      { ...payment, startDate: "2021-01-01", endDate: "2026-11-30" },
      { ...payment, endDate: date },
      { ...payment, startDate: "2026-12-02" },
    ];
    expect(buildFlowSankeyData(accounts, flows, {}, date).links).toMatchObject([
      { label: "Payment", value: 701.01 },
    ]);
  });
});

it("uses the chosen account for estimated pay and mortgage funding without changing the recorded debit", () => {
  const data = example();
  const current = data.accounts[1],
    member = data.household.members[1];
  if (!current || !member) throw Error("Missing profile");
  data.accounts.push({ ...current, id: "preferred", name: "Another current" });
  data.ownership.accounts.preferred = personalOwnership("b");
  member.defaultCashAccountId = "preferred";
  data.recurringFlows = [payment];
  data.ownership.recurringFlows.monthly = shared;
  const forecast = mortgageFunding(householdForecast(data, date));
  expect(
    forecast.recurringFlows.find((f) => f.compensationKind === "takeHomeIncome")
      ?.toAccountId,
  ).toBe("preferred");
  expect(
    forecast.recurringFlows.find((f) => f.id === "monthly:share:b")
      ?.fromAccountId,
  ).toBe("preferred");
  expect(data.recurringFlows[0]?.fromAccountId).toBe("first");
  data.ownership.accounts.preferred = personalOwnership("a");
  expect(
    householdForecast(data, date).recurringFlows.find(
      (f) => f.compensationKind === "takeHomeIncome",
    )?.toAccountId,
  ).toBe("current");
});

it("allocates household mortgage amounts once and keeps the terms and rate unchanged", () => {
  const data = example();
  const row = { date, amount: 701.01 };
  const loan = data.accounts.find((a) => a.id === "mortgage");
  if (!loan) throw Error("Missing loan");
  loan.mortgageTerms = {
    firstPaymentDate: date,
    remainingTermMonths: 180,
    termChanges: [],
    fees: [row],
    recordedPayments: [row],
    overpayments: [row],
    overpaymentAllowance: { amount: 500, chargeRate: 0.03 },
  };
  for (const [memberId, amount] of [
    ["a", 350.51],
    ["b", 350.5],
  ] as const) {
    data.household.activeScope = { kind: "member", memberId };
    const terms = scopeAssetTrackerData(data).accounts.find(
      (a) => a.id === "mortgage",
    )?.mortgageTerms;
    expect(terms).toMatchObject({
      remainingTermMonths: 180,
      fees: [{ amount }],
      recordedPayments: [{ amount }],
      overpayments: [{ amount }],
      overpaymentAllowance: { amount: 250, chargeRate: 0.03 },
    });
  }
  expect(loan.mortgageTerms.recordedPayments?.[0]?.amount).toBe(701.01);
});

it("keeps net-pay pensions in NI earnings but excludes salary sacrifice", () => {
  const data = example();
  const role = data.salaryHistory[0];
  if (!role?.employeePension) throw Error("missing pension");
  function estimate() {
    return getHouseholdTaxOverview(
      householdForecast(data, date),
      date,
    ).taxEstimate.people.find((person) => person.memberId === "b");
  }
  role.employeePension.arrangement = "netPay";
  expect(
    suggestedAnnualEmploymentIncomePence(
      householdForecast(data, date),
      "b",
      "2026-27",
    ),
  ).toEqual({ taxable: 2_850_000, ni: 3_000_000 });
  const net = estimate();
  role.employeePension.arrangement = "salarySacrifice";
  const sacrifice = estimate();
  role.employeePension = undefined;
  const gross = estimate();
  expect(net?.nationalInsurance.amountPence).toEqual(
    gross?.nationalInsurance.amountPence,
  );
  expect(net?.nationalInsurance.amountPence).toBeGreaterThan(
    sacrifice?.nationalInsurance.amountPence ?? 0,
  );
  expect(net?.incomeTax.amountPence).toEqual(sacrifice?.incomeTax.amountPence);
});

it.each(["2026-08-01", date])(
  "uses pension dates for the whole tax year when opened on %s",
  (asOf) => {
    const data = example();
    const role = data.salaryHistory[0];
    if (!role?.employeePension || !role.employerPension)
      throw Error("missing pension");
    role.employeePension.effectiveStart = "2026-10-15";
    role.employeePension.effectiveEnd = "2027-01-01";
    role.employerPension.effectiveStart = "2026-12-01";
    const forecast = householdForecast(data, asOf);
    const request = buildHouseholdTaxRequest(forecast, asOf);
    const pay = forecast.recurringFlows.filter(
      (f) => f.compensationKind === "takeHomeIncome",
    );
    expect(pay[0]?.amount).toBeGreaterThan(pay[1]?.amount ?? 0);
    expect(pay.at(-1)?.amount).toEqual(pay[0]?.amount);
    // Pay falls on the first. Only November, December and January deduct £125.
    expect(
      request.incomes.map((i) => i.amountPence).reduce((a, b) => a + b, 0),
    ).toBe(2_962_500);
    expect(
      request.contributions
        .map((c) => c.amountPence)
        .reduce((a, b) => a + b, 0),
    ).toBe(3 * 12500 + 5 * 7500);
    expect(householdForecast(forecast, asOf)).toEqual(forecast);
  },
);

it("retains earlier earnings for tax after a raise while using the new monthly salary", () => {
  const data = example();
  const role = data.salaryHistory[0];
  if (!role) throw Error("missing job");
  role.employeePension = undefined;
  role.employerPension = undefined;
  role.effectiveEnd = "2026-11-30";
  data.salaryHistory.push({
    ...role,
    id: "raise",
    effectiveStart: date,
    effectiveEnd: undefined,
    grossPay: 36000,
  });
  const forecast = householdForecast(data, date);
  expect(forecast.recurringFlows).toMatchObject([
    { grossAmount: 2500, endDate: "2026-11-30" },
    { grossAmount: 3000, startDate: date },
  ]);
  expect(
    buildHouseholdTaxRequest(forecast, date).incomes.map((i) => i.amountPence),
  ).toEqual([2_050_000, 1_200_000]);
});

it("skips old tax years and overlapping jobs, then resumes after the overlap", () => {
  const data = example();
  const role = data.salaryHistory[0];
  if (!role) throw Error("missing job");
  data.salaryHistory.push(
    {
      ...role,
      id: "old",
      effectiveStart: "2023-01-01",
      effectiveEnd: "2024-01-01",
    },
    {
      ...role,
      id: "overlap",
      employmentId: "second",
      effectiveStart: "2026-08-01",
      effectiveEnd: "2026-08-31",
    },
  );
  const pay = householdForecast(data, date).recurringFlows.filter(
    (f) => f.compensationKind === "takeHomeIncome",
  );
  expect(pay).toMatchObject([
    { startDate: "2026-04-01", endDate: "2026-07-31" },
    { startDate: "2026-09-01" },
  ]);
});

it("applies an explicit employer policy only within the saved pension dates", () => {
  const data = example();
  const role = data.salaryHistory[0];
  if (!role?.employerPension) throw Error("missing employer pension");
  role.employerPensionPolicy = { kind: "explicit-amount", amountPence: 180000 };
  role.employerPension.effectiveStart = date;
  role.employerPension.effectiveEnd = "2027-03-31";
  expect(
    householdForecast(data, date).recurringFlows.filter(
      (f) => f.compensationKind === "employerPension",
    ),
  ).toMatchObject([{ startDate: date, endDate: "2027-03-31", amount: 150 }]);
});

it("keeps the role payday across a mid-month gap in recorded pay", () => {
  const data = example();
  data.recurringFlows = [
    {
      ...payment,
      fromAccountId: undefined,
      toAccountId: "current",
      startDate: "2026-04-01",
      endDate: "2026-11-14",
      compensationKind: "takeHomeIncome",
    },
  ];
  data.ownership.recurringFlows.monthly = personalOwnership("b");
  const estimates = householdForecast(data, date).recurringFlows.slice(1);
  expect(estimates).toHaveLength(3);
  for (const flow of estimates) {
    expect(flow.startDate).toBe("2026-11-15");
    expect(flowOccurrenceDates(flow, "2026-12-31")).toEqual([date]);
  }
});

it("returns to the original payroll day after a short month", () => {
  const data = example();
  const role = data.salaryHistory[0];
  if (!role) throw Error("Missing role");
  role.effectiveStart = "2026-01-31";
  const [pay] = householdForecast(data, date).recurringFlows;
  if (!pay) throw Error("Missing pay");
  expect(flowOccurrenceDates(pay, "2026-03-31")).toEqual([
    "2026-01-31",
    "2026-02-28",
    "2026-03-31",
  ]);
  expect(
    flowOccurrenceDates(
      { ...payment, startDate: role.effectiveStart },
      "2026-03-31",
    ),
  ).toEqual(["2026-01-31", "2026-02-28", "2026-03-28"]);
});

it("estimates only the missing pay period between recorded contracts", () => {
  const data = example();
  const pay = {
    ...payment,
    fromAccountId: undefined,
    toAccountId: "current",
    compensationKind: "takeHomeIncome" as const,
  };
  data.recurringFlows = [
    { ...pay, id: "before", startDate: "2026-04-05", endDate: "2026-11-30" },
    { ...pay, id: "after", startDate: "2027-01-01" },
  ];
  data.ownership.recurringFlows = {
    before: personalOwnership("b"),
    after: personalOwnership("b"),
  };
  const forecast = householdForecast(data, date);
  expect(forecast.recurringFlows.slice(2)).toMatchObject(
    Array.from({ length: 3 }, () => ({
      startDate: date,
      endDate: "2026-12-31",
    })),
  );
  for (const day of ["2026-11-30", "2027-01-01"])
    expect(householdForecast(data, day).recurringFlows).toEqual(
      data.recurringFlows,
    );
});

it("uses explicit member links, skips one-off pay and applies the saved employer policy", () => {
  const data = example();
  const role = data.salaryHistory[0];
  if (!role) throw Error("missing role");
  data.household.members.push({ id: "c", displayName: "Bee" });
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
  role.householdMemberId = "b";
  role.employeePension = {
    arrangement: "salarySacrifice",
    basis: "grossPay",
    rate: 0.1,
  };
  role.employerPensionPolicy = { kind: "explicit-amount", amountPence: 180000 };
  data.salaryHistory.push({
    ...role,
    id: "bonus",
    amountKind: "periodPay",
    payFrequency: "irregular",
  });
  const flows = householdForecast(data, date).recurringFlows;
  expect(flows).toMatchObject([
    { projection: { method: "salary-sacrifice", memberId: "b" } },
    { amount: 250 },
    { amount: 150 },
  ]);
  const accounts = data.accounts.map((a) => ({
    ...a,
    isOpen: true,
    latestBalance: 0,
  }));
  expect(
    buildFlowSankeyData(accounts, flows, {}, date).breakdown,
  ).toMatchObject([{ kind: "payroll" }, { value: 250 }, { value: 150 }]);
});

it("leaves unsupported payroll and ambiguous pension destinations out of projections", () => {
  const data = example();
  const role = data.salaryHistory[0];
  const pension = data.accounts[2];
  if (!role || !pension) throw Error("missing input");
  data.accounts.push({ ...pension, id: "extra" });
  data.ownership.accounts.extra = personalOwnership("b");
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
  data.accounts.pop();
  role.employeePension = {
    basis: "grossPay",
    arrangement: "reliefAtSource",
    rate: 0.01,
  };
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
  role.employeePension = {
    basis: "pensionablePay",
    arrangement: "netPay",
    rate: 0.05,
  };
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
  role.employeePension = {
    basis: "grossPay",
    arrangement: "netPay",
    rate: 0.05,
    effectiveEnd: "2026-11-30",
  };
  role.employerPension = undefined;
  expect(householdForecast(data, date).recurringFlows).toMatchObject([
    { compensationKind: "takeHomeIncome", endDate: "2026-11-30" },
    { compensationKind: "employeePension", endDate: "2026-11-30" },
    { compensationKind: "takeHomeIncome", startDate: date },
  ]);
  role.currency = "USD";
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
});

it("keeps shared payments intact when funding is missing or a generated id is in use", () => {
  const data = example();
  data.recurringFlows = [payment];
  data.ownership.recurringFlows.monthly = shared;
  const current = data.accounts[1];
  if (!current) throw Error("missing cash");
  current.closedAt = "2026-10-01";
  expect(mortgageFunding(data).recurringFlows).toEqual([payment]);
  current.closedAt = undefined;
  data.recurringFlows.push(
    { ...payment, id: "monthly:share:b" },
    { ...payment, id: "estimated-pay:b:employeePension" },
  );
  expect(mortgageFunding(householdForecast(data, date)).recurringFlows).toEqual(
    data.recurringFlows,
  );
});

it("keeps supported pay outside a temporary unsupported pension arrangement", () => {
  const data = example();
  const role = data.salaryHistory[0];
  if (!role) throw Error("missing job");
  role.employeePension = {
    basis: "grossPay",
    rate: 0.05,
    arrangement: "reliefAtSource",
    effectiveStart: "2026-10-01",
    effectiveEnd: "2026-11-30",
  };
  role.employerPension = undefined;
  expect(householdForecast(data, date).recurringFlows).toMatchObject([
    { startDate: "2026-04-01", endDate: "2026-09-30" },
    { startDate: date },
  ]);
});

it("moves a closed mortgage source to the owner's open cash account", () => {
  const data = example();
  const first = data.accounts[0];
  if (!first) throw Error("missing account");
  data.accounts.push({ ...first, id: "replacement" });
  data.ownership.accounts.replacement = personalOwnership("a");
  first.closedAt = "2026-10-01";
  data.recurringFlows = [payment];
  data.ownership.recurringFlows.monthly = shared;
  expect(mortgageFunding(data).recurringFlows).toMatchObject([
    { fromAccountId: "replacement", amount: 350.51 },
    { fromAccountId: "current", amount: 350.5 },
  ]);
  expect(data.recurringFlows[0]?.fromAccountId).toBe("first");
});

it("allocates the rounded monthly mortgage total once for links and breakdown", () => {
  const data = example();
  data.recurringFlows = [{ ...payment, amount: 8400.4, frequency: "yearly" }];
  data.ownership.recurringFlows.monthly = shared;
  const flows = mortgageFunding(data).recurringFlows;
  expect(flows.map((f) => f.amount)).toEqual([4200.2, 4200.2]);
  const accounts = data.accounts.map((a) => ({
    ...a,
    isOpen: true,
    latestBalance: 0,
  }));
  const chart = buildFlowSankeyData(accounts, flows, {}, date);
  expect(chart.links.map((l) => l.value)).toEqual([350.02, 350.01]);
  expect(chart.breakdown?.map((row) => row.value)).toEqual([350.02, 350.01]);
});

it("splits two pennies once across four equal owners", () => {
  const data = example();
  data.household.members.push(
    { id: "c", displayName: "C" },
    { id: "d", displayName: "D" },
  );
  const owner = {
    kind: "shared" as const,
    shares: data.household.members.map((m) => ({
      memberId: m.id,
      share: 0.25,
    })),
  };
  data.ownership.recurringFlows.monthly = owner;
  data.ownership.accounts.first = owner;
  data.recurringFlows = [{ ...payment, amount: 0.02 }];
  const parts = mortgageFunding(data).recurringFlows;
  expect(parts).toMatchObject([
    { id: "monthly:share:a", amount: 0.01 },
    { id: "monthly:share:c", amount: 0.01 },
  ]);
  data.recurringFlows = [{ ...payment, amount: 0.02, frequency: "weekly" }];
  const weekly = mortgageFunding(data).recurringFlows;
  expect(weekly.map((f) => f.amount)).toEqual([0.01, 0, 0.01, 0]);
  const accounts = data.accounts.map((a) => ({
    ...a,
    isOpen: true,
    latestBalance: 0,
  }));
  const chart = buildFlowSankeyData(accounts, weekly, {}, date);
  expect(chart.links.map((l) => l.value)).toEqual([0.09]);
  expect(chart.breakdown?.map((row) => row.value)).toEqual([
    0.02, 0.03, 0.02, 0.02,
  ]);
  expect(data.recurringFlows).toEqual([
    { ...payment, amount: 0.02, frequency: "weekly" },
  ]);
});

it("does not invent a salary without gross pay, a supported jurisdiction or a destination", () => {
  const data = example();
  const role = data.salaryHistory[0];
  if (!role) throw Error("Missing job");
  role.grossPay = undefined;
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
  role.grossPay = 30000;
  role.jurisdiction = "Ireland";
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
  role.jurisdiction = "Scotland";
  role.employeePension = {
    arrangement: "salarySacrifice",
    basis: "grossPay",
    rate: 1,
  };
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
  role.employeePension = { arrangement: "none", basis: "unknown" };
  role.employerPension = { arrangement: "unknown", basis: "unknown" };
  data.accounts = data.accounts.filter((a) => a.id !== "pension");
  expect(householdForecast(data, date).recurringFlows).toHaveLength(1);
  data.accounts = data.accounts.filter((a) => a.id !== "current");
  expect(householdForecast(data, date).recurringFlows).toEqual([]);
});
