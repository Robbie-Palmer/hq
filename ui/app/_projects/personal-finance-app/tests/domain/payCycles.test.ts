import { expect, it } from "vitest";
import { buildIncomeExpenditureSeries } from "../../components/income-expenditure-chart";
import {
  AssetTrackerDataSchema,
  buildRepository,
  equalSharedOwnership,
  personalOwnership,
  reconcilePortfolio,
  scopeAssetTrackerData,
} from "../../domain";

function household() {
  const members = [
    { id: "primary", displayName: "Alex" },
    { id: "sam", displayName: "Sam" },
  ];
  return AssetTrackerDataSchema.parse({
    household: { members, activeScope: { kind: "household" } },
    ownership: {
      accounts: {
        a: personalOwnership("primary"),
        b: personalOwnership("sam"),
        joint: equalSharedOwnership(members),
      },
    },
    accounts: ["a", "b", "joint"].map((id) => ({
      id,
      name: id,
      provider: "Bank",
      currency: "GBP",
      assetType: "cash",
      expectedAnnualReturn: 0,
      createdAt: "2023-01-01",
    })),
    snapshots: [
      { accountId: "a", date: "2024-01-31", balance: 1000 },
      { accountId: "a", date: "2024-02-29", balance: 1600 },
      { accountId: "b", date: "2024-01-20", balance: 600 },
      { accountId: "b", date: "2024-02-20", balance: 850 },
      { accountId: "joint", date: "2024-01-31", balance: 100 },
      { accountId: "joint", date: "2024-02-29", balance: 200 },
    ],
    incomeHistory: [
      { date: "2024-02-09", amount: 600, memberId: "sam" },
      { date: "2024-02-20", amount: 400, memberId: "sam" },
      { date: "2024-02-28", amount: 2500 },
    ],
  });
}
it("reconciles multiple paydays and counts the joint balance only once", () => {
  const data = household();
  const repo = buildRepository(data);
  const periods = reconcilePortfolio(repo);
  expect(periods).toHaveLength(1);
  expect(periods[0]).toMatchObject({
    days: 29,
    income: 3500,
    personalCapitalFlow: 950,
    expenditure: 2550,
  });
  expect(periods[0]?.payments?.map((p) => [p.person, p.date])).toEqual([
    ["Sam", "2024-02-09"],
    ["Sam", "2024-02-20"],
    ["Alex", "2024-02-28"],
  ]);
  expect(buildIncomeExpenditureSeries(repo.incomeHistory, periods)).toEqual([
    {
      date: "2024-02-29",
      income: 3500,
      expenditure: 2550,
      currentExpenditure: 2550,
      difference: 950,
    },
  ]);
  data.household.activeScope = { kind: "member", memberId: "sam" };
  expect(
    scopeAssetTrackerData(data).snapshots.findLast(
      (r) => r.accountId === "joint",
    )?.balance,
  ).toBe(100);
});
it("combines recorded flows and untracked cash without counting either twice", () => {
  const data = household();
  data.capitalFlows.push({ date: "2024-02-28", accountId: "a", amount: 500 });
  expect(reconcilePortfolio(buildRepository(data))[0]).toMatchObject({
    personalCapitalFlow: 850,
    valuationGain: 100,
    retainedIncomeSource: "mixed",
  });
});
it("uses the prior payday for pre-pay observations and leaves later pay pending", () => {
  const data = household();
  data.incomeHistory = [
    { date: "2024-01-21", amount: 800, currency: "GBP", memberId: "sam" },
    { date: "2024-02-21", amount: 900, currency: "GBP", memberId: "sam" },
    { date: "2024-02-28", amount: 2500, currency: "GBP" },
  ];
  expect(reconcilePortfolio(buildRepository(data))[0]).toMatchObject({
    income: 3300,
    payments: [
      { date: "2024-01-21", from: "2024-01-20", through: "2024-02-20" },
      { date: "2024-02-28" },
    ],
  });
});
it.each(["2024-01-20", "2024-02-20"])(
  "skips missing personal balances on %s even if the joint account was updated",
  (date) => {
    const data = household();
    data.snapshots = data.snapshots.filter((r) => r.date !== date);
    expect(reconcilePortfolio(buildRepository(data))).toEqual([]);
  },
);
it("keeps an explicit zero, signed spending and same-day member attribution", () => {
  const data = household();
  data.incomeHistory = [
    { date: "2024-02-20", amount: 0, currency: "GBP", memberId: "sam" },
    { date: "2024-02-20", amount: 700, currency: "GBP" },
  ];
  expect(reconcilePortfolio(buildRepository(data))[0]).toMatchObject({
    income: 700,
    expenditure: -250,
    payments: [
      { person: "Sam", amount: 0 },
      { person: "Alex", amount: 700 },
    ],
  });
});

it("preserves earlier household totals when individual records start", () => {
  const data = household();
  data.snapshots.unshift({ accountId: "a", date: "2023-07-31", balance: 800 });
  data.incomeHistory.unshift({
    date: "2024-01-31",
    amount: 7000,
    currency: "GBP",
  });
  data.ownership.incomeHistory["2024-01-31"] = equalSharedOwnership(
    data.household.members,
  );
  const periods = reconcilePortfolio(buildRepository(data));
  expect(periods.map((p) => [p.endDate, p.income])).toEqual([
    ["2024-01-31", 7000],
    ["2024-02-29", 3500],
  ]);
});

it("keeps the household rounding rule when the two receipts include fractions of a penny", () => {
  const data = household();
  data.incomeHistory = [
    { date: "2024-02-20", amount: 100.004, currency: "GBP", memberId: "sam" },
    {
      date: "2024-02-20",
      amount: 200.004,
      currency: "GBP",
      memberId: "primary",
    },
  ];
  expect(reconcilePortfolio(buildRepository(data))[0]?.income).toBe(300.01);
});

it("skips a month with no receipt for one of the earners", () => {
  const data = household();
  data.snapshots.push(
    { accountId: "a", date: "2024-03-31", balance: 1800 },
    { accountId: "b", date: "2024-03-20", balance: 900 },
  );
  data.incomeHistory.push({
    date: "2024-03-25",
    amount: 2400,
    currency: "GBP",
    memberId: "primary",
  });
  expect(
    reconcilePortfolio(buildRepository(data)).map((p) => p.endDate),
  ).toEqual(["2024-02-29"]);
});

it("does not treat investment growth as cash saved across unmatched pay dates", () => {
  const data = household();
  for (const account of data.accounts) account.assetType = "stocks";
  expect(reconcilePortfolio(buildRepository(data))).toEqual([]);
});

it("requires an opening value for an existing account but starts a new account at zero", () => {
  const data = household();
  const card = {
    id: "card",
    name: "Card",
    provider: "Bank",
    currency: "GBP",
    assetType: "debt",
    expectedAnnualReturn: 0,
    createdAt: "2023-01-01",
  } as const;
  data.accounts.push(card);
  data.snapshots.push({ accountId: "card", date: "2024-02-15", balance: -50 });
  expect(reconcilePortfolio(buildRepository(data))).toEqual([]);
  data.accounts = [
    ...data.accounts.slice(0, -1),
    { ...card, createdAt: "2024-02-01" },
  ];
  expect(
    reconcilePortfolio(buildRepository(data))[0]?.personalCapitalFlow,
  ).toBe(900);
});

it("allocates a shared home deposit to the person who paid while splitting its value by title", () => {
  const data = household();
  const date = "2024-02-29";
  data.accounts.push({
    id: "home",
    name: "Home",
    provider: "Home",
    currency: "GBP",
    assetType: "property",
    expectedAnnualReturn: 0,
    createdAt: date,
  });
  data.ownership.accounts.home = equalSharedOwnership(data.household.members);
  data.snapshots.push({ accountId: "home", date, balance: 600 });
  data.transfers.push({
    id: "deposit",
    date,
    fromAccountId: "a",
    toAccountId: "home",
    amount: 600,
  });
  for (const [memberId, paid] of [
    ["primary", 600],
    ["sam", 0],
  ] as const) {
    data.household.activeScope = { kind: "member", memberId };
    const scoped = scopeAssetTrackerData(AssetTrackerDataSchema.parse(data));
    expect(scoped.snapshots.find((s) => s.accountId === "home")?.balance).toBe(
      300,
    );
    expect(scoped.capitalFlows).toMatchObject([
      { accountId: "home", amount: paid },
    ]);
    expect(scoped.transfers.map((t) => t.amount)).toEqual(paid ? [paid] : []);
    expect(() => buildRepository(scoped)).not.toThrow();
  }
});

it("does not use a joint valuation as evidence of a single earner’s payday", () => {
  const data = household();
  data.incomeHistory = [
    { date: "2024-01-31", memberId: "sam", amount: 900, currency: "GBP" },
    { date: "2024-02-29", memberId: "sam", amount: 1000, currency: "GBP" },
  ];
  const periods = reconcilePortfolio(buildRepository(data));
  expect(periods).toHaveLength(1);
  expect(periods[0]).toMatchObject({
    income: 900,
    payments: [{ person: "Sam", from: "2024-01-20", through: "2024-02-20" }],
  });
});

it("declines an incomplete conversion instead of dropping one paycheque", () => {
  const data = household();
  const pay = data.incomeHistory[0];
  if (!pay) throw new Error("Missing salary");
  pay.currency = "USD";
  expect(reconcilePortfolio(buildRepository(data))).toEqual([]);
});

it("does not count prior contributions or principal a second time for a new deposit", () => {
  const data = household();
  const date = "2024-02-29";
  data.accounts.push({
    id: "home",
    name: "Home",
    provider: "Home",
    assetType: "property",
    currency: "GBP",
    expectedAnnualReturn: 0,
    createdAt: "2023-01-01",
  });
  data.snapshots.push(
    { accountId: "home", date: "2024-01-31", balance: 600 },
    { accountId: "home", date, balance: 1100 },
  );
  data.capitalFlows.push(
    { accountId: "home", date: "2024-01-31", amount: 600 },
    { accountId: "home", date, amount: 100, kind: "debtPrincipal" },
  );
  data.transfers.push(
    { id: "first", date, amount: 300, fromAccountId: "a", toAccountId: "home" },
    {
      id: "second",
      date,
      amount: 100,
      fromAccountId: "joint",
      toAccountId: "home",
    },
  );
  expect(reconcilePortfolio(buildRepository(data))[0]).toMatchObject({
    propertyTransfers: [{ amount: 300 }, { amount: 100 }],
    personalCapitalFlow: 1450,
    debtPrincipalFlow: 100,
    valuationGain: 0,
  });
});
