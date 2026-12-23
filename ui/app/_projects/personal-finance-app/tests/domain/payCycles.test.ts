import { expect, it } from "vitest";
import { buildIncomeExpenditureSeries } from "../../components/income-expenditure-chart";
import {
  AssetTrackerDataSchema,
  applyRecordTransfer,
  buildRepository,
  equalSharedOwnership,
  getPortfolioFinancialIndependence,
  personalOwnership,
  reconcilePortfolio,
  scopeAssetTrackerData,
} from "../../domain";
import { withDepositFlows } from "../../domain/propertyFunding";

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
  const fi = getPortfolioFinancialIndependence(
    buildRepository(data),
    "2024-02-29",
  );
  expect(fi.fiAnnualSavings).toBeCloseTo((850 * 365.2425) / 29);
  expect(fi.projection.length).toBeGreaterThan(0);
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

it("counts untracked cash saving when the ledger only moves money between cash accounts", () => {
  const data = household();
  data.incomeHistory = [{ date: "2024-02-29", amount: 2500, currency: "GBP" }];
  const date = "2024-02-10";
  data.capitalFlows = [
    { accountId: "a", date, amount: -100 },
    { accountId: "joint", date, amount: 100 },
  ];
  data.transfers = [
    { id: "move", fromAccountId: "a", toAccountId: "joint", date, amount: 100 },
  ];
  expect(reconcilePortfolio(buildRepository(data))[0]).toMatchObject({
    personalCapitalFlow: 250,
    retainedIncomeSource: "mixed",
    propertyTransfers: [],
  });
});

it("omits an opening payday without a prior balance and flags a short first interval", () => {
  const data = household();
  data.incomeHistory = [{ date: "2024-01-31", amount: 2500, currency: "GBP" }];
  expect(reconcilePortfolio(buildRepository(data))).toEqual([]);
  data.snapshots.push({ accountId: "a", date: "2024-01-29", balance: 900 });
  expect(reconcilePortfolio(buildRepository(data))[0]).toMatchObject({
    startDate: "2024-01-29",
    days: 2,
    partialPayPeriod: true,
  });
});

it("uses only known accounts and ownership for a member’s history", () => {
  const data = household();
  data.household.activeScope = { kind: "member", memberId: "sam" };
  const date = "2024-02-20";
  data.capitalFlows = [{ date, accountId: "b", amount: 100 }];
  data.recurringFlows = [
    {
      id: "move",
      name: "Monthly deposit",
      fromAccountId: "a",
      toAccountId: "joint",
      currency: "GBP",
      amount: 100,
      startDate: date,
      frequency: "monthly",
    },
  ];
  data.ownership.recurringFlows.move = personalOwnership("sam");
  const scoped = scopeAssetTrackerData(data);
  expect(scoped.capitalFlows).toEqual([]);
  expect(scoped.recurringFlows).toEqual([]);
});

it("allocates a shared penny once and leaves no zero-value transfer for the other owner", () => {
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
  data.transfers = [
    {
      id: "deposit",
      date,
      fromAccountId: "joint",
      toAccountId: "home",
      amount: 0.01,
    },
  ];
  const shares = data.household.members.map(({ id }) => {
    data.household.activeScope = { kind: "member", memberId: id };
    return scopeAssetTrackerData(data);
  });
  expect(shares.map((row) => row.transfers.map((t) => t.amount))).toEqual([
    [0.01],
    [],
  ]);
  expect(shares.map((row) => row.capitalFlows[0]?.amount)).toEqual([0.01, 0]);
  delete data.ownership.accounts.joint;
  expect(scopeAssetTrackerData(data).capitalFlows[0]?.amount).toEqual(0);
});

const usdToGbp = (validAt: string) => ({
  id: validAt,
  validAt,
  acceptedAt: `${validAt}T00:00:00Z`,
  fromCurrency: "USD" as const,
  toCurrency: "GBP" as const,
  rate: 0.8,
  source: { kind: "manual" as const, id: "test" },
});

it("ignores an unchanged credit account and requires a rate for each observed change", () => {
  const data = household();
  data.accounts.push({
    id: "card",
    name: "Card",
    provider: "Bank",
    currency: "USD",
    assetType: "debt",
    expectedAnnualReturn: 0,
    createdAt: "2023-10-01",
  });
  data.snapshots.push({ accountId: "card", date: "2024-01-31", balance: -100 });
  const periods = () => reconcilePortfolio(buildRepository(data));
  expect(periods()).toEqual([]);
  data.settings.valuationMaxAgeDays = 7;
  data.exchangeRateObservations = [
    usdToGbp("2024-01-31"),
    usdToGbp("2024-02-29"),
  ];
  expect(periods()[0]?.personalCapitalFlow).toBe(950);
  data.snapshots.push({ accountId: "card", date: "2024-02-15", balance: -150 });
  expect(periods()).toEqual([]);
  data.exchangeRateObservations.push(usdToGbp("2024-02-15"));
  expect(periods()[0]?.personalCapitalFlow).toBe(910);
});

it("ignores ordinary transfers and never infers a home deposit across currencies", () => {
  const accounts = new Map([
    ["current", { assetType: "cash", currency: "GBP" }],
    ["savings", { assetType: "cash", currency: "GBP" }],
    ["home", { assetType: "property", currency: "USD" }],
  ]);
  const transfer = {
    date: "2024-02-29",
    fromAccountId: "current",
    amount: 100,
  };
  expect(
    withDepositFlows(
      [],
      [
        { ...transfer, id: "ordinary", toAccountId: "savings" },
        { ...transfer, id: "foreign", toAccountId: "home" },
      ],
      accounts,
    ),
  ).toEqual([]);
});

it("keeps cash saving when another owner funded the entire home deposit", () => {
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
  data.snapshots.push({ accountId: "home", date, balance: 5000 });
  data.capitalFlows = [{ accountId: "home", date, amount: 0 }];
  data.incomeHistory = [{ date, amount: 2000, currency: "GBP" }];
  expect(reconcilePortfolio(buildRepository(data))[0]).toMatchObject({
    personalCapitalFlow: 950,
    valuationGain: 5000,
    expenditure: 1050,
  });
});

it("uses household dates for repositories that only have period totals", () => {
  const data = household();
  data.incomeHistory = [{ date: "2024-02-29", amount: 2000, currency: "GBP" }];
  const repo = buildRepository(data);
  delete repo.incomeContext;
  expect(reconcilePortfolio(repo)[0]).toMatchObject({
    income: 2000,
    endDate: "2024-02-29",
  });
});

it("tracks each earner’s contributions only between their own balance dates", () => {
  const data = household();
  data.snapshots.push(
    { accountId: "a", date: "2024-03-31", balance: 1700 },
    { accountId: "b", date: "2024-03-20", balance: 1250 },
    { accountId: "joint", date: "2024-03-31", balance: 220 },
  );
  data.incomeHistory.push(
    { date: "2024-03-20", amount: 1000, currency: "GBP", memberId: "sam" },
    { date: "2024-03-31", amount: 2500, currency: "GBP" },
  );
  data.capitalFlows.push(
    { accountId: "b", date: "2024-02-25", amount: 300 },
    { accountId: "joint", date: "2024-02-25", amount: 80 },
  );
  const periods = () => reconcilePortfolio(buildRepository(data));
  expect(periods().map((p) => p.personalCapitalFlow)).toEqual([930, 420]);
  data.capitalFlows.push(
    { accountId: "b", date: "2024-01-20", amount: 999 },
    { accountId: "b", date: "2024-01-25", amount: 100 },
    { accountId: "b", date: "2024-02-20", amount: 50 },
  );
  expect(periods().map((p) => p.personalCapitalFlow)).toEqual([830, 420]);
});

it("uses the earner's closing dates for changes in untracked personal debt", () => {
  const data = household();
  data.accounts.push({
    id: "card",
    name: "Card",
    provider: "Bank",
    currency: "GBP",
    assetType: "debt",
    expectedAnnualReturn: 0,
    createdAt: "2023-01-01",
  });
  data.ownership.accounts.card = personalOwnership("sam");
  data.snapshots.push(
    { accountId: "card", date: "2024-01-20", balance: -100 },
    { accountId: "card", date: "2024-01-26", balance: -160 },
    { accountId: "card", date: "2024-02-25", balance: -300 },
  );
  expect(
    reconcilePortfolio(buildRepository(data))[0]?.personalCapitalFlow,
  ).toBe(890);
});

it("keeps earlier personal closes and uses joint balances after the last personal account closes", () => {
  const data = household();
  data.accounts = data.accounts.map((a) =>
    a.id === "b" ? { ...a, closedAt: "2024-03-01" } : a,
  );
  data.snapshots.push(
    { accountId: "b", date: "2024-03-01", balance: 0 },
    { accountId: "joint", date: "2024-03-31", balance: 1100 },
    { accountId: "joint", date: "2024-04-30", balance: 1150 },
    { accountId: "a", date: "2024-03-31", balance: 1800 },
    { accountId: "a", date: "2024-04-30", balance: 1900 },
  );
  data.incomeHistory.push(
    { date: "2024-03-19", amount: 1000, currency: "GBP", memberId: "sam" },
    { date: "2024-03-29", amount: 2500, currency: "GBP" },
    { date: "2024-04-19", amount: 1100, currency: "GBP", memberId: "sam" },
    { date: "2024-04-29", amount: 2500, currency: "GBP" },
  );
  const periods = reconcilePortfolio(buildRepository(data));
  expect(periods.map((p) => p.payments?.[0]?.through)).toEqual([
    "2024-02-20",
    "2024-03-31",
    "2024-04-30",
  ]);
  expect(periods.map((p) => p.personalCapitalFlow)).toEqual([950, 250, 150]);
});

it("keeps exact paydays before a second earner starts and requires both thereafter", () => {
  const data = household();
  data.incomeHistory = [
    { date: "2024-02-29", currency: "GBP", amount: 2500 },
    { date: "2024-03-15", currency: "GBP", amount: 1000, memberId: "sam" },
    { date: "2024-03-29", currency: "GBP", amount: 2600 },
    { date: "2024-04-30", currency: "GBP", amount: 2700 },
  ];
  data.snapshots.push(
    { accountId: "a", date: "2024-03-31", balance: 1800 },
    { accountId: "a", date: "2024-04-30", balance: 1900 },
  );
  const periods = () => reconcilePortfolio(buildRepository(data));
  expect(periods().map((p) => p.income)).toEqual([2500]);
  data.snapshots.push(
    { accountId: "b", date: "2024-03-20", balance: 900 },
    { accountId: "b", date: "2024-04-20", balance: 920 },
  );
  expect(periods().map((p) => p.income)).toEqual([2500, 3600]);
  data.incomeHistory.push({
    date: "2024-04-15",
    currency: "GBP",
    amount: 0,
    memberId: "sam",
  });
  expect(periods().map((p) => p.income)).toEqual([2500, 3600, 2700]);
  expect(periods()[0]?.payments).toBeUndefined();
});

it("keeps a late second earner's first receipt for the next close", () => {
  const data = household();
  data.incomeHistory = [
    { date: "2024-02-24", memberId: "sam", amount: 1000, currency: "GBP" },
    { date: "2024-02-29", amount: 2500, currency: "GBP" },
    { date: "2024-03-31", amount: 2600, currency: "GBP" },
  ];
  data.snapshots.push(
    { accountId: "b", date: "2024-03-20", balance: 950 },
    { accountId: "a", date: "2024-03-31", balance: 1700 },
  );
  const periods = reconcilePortfolio(buildRepository(data));
  expect(periods.map((p) => p.income)).toEqual([2500, 3600]);
  expect(periods[1]?.payments?.[0]?.date).toBe("2024-02-24");
});

it("does not infer pay from a balance calculated by transfers and fees", () => {
  const data = household();
  data.incomeHistory = [
    { date: "2024-02-21", memberId: "sam", amount: 1000, currency: "GBP" },
  ];
  const transfer = {
    date: "2024-02-22",
    fromAccountId: "b",
    toAccountId: "joint",
    amount: 25,
    feeAmount: 1,
  };
  const moved = applyRecordTransfer(
    applyRecordTransfer(data, transfer),
    transfer,
  );
  expect(reconcilePortfolio(buildRepository(moved))).toEqual([]);
  moved.snapshots.push({ accountId: "b", date: "2024-02-23", balance: 1798 });
  expect(reconcilePortfolio(buildRepository(moved))[0]?.payments).toMatchObject(
    [{ date: "2024-02-21", through: "2024-02-23" }],
  );
});

it("does not use a transfer-only date to close a household total", () => {
  const data = household();
  const date = "2024-03-31";
  data.incomeHistory = [{ date, amount: 3000, currency: "GBP" }];
  data.ownership.incomeHistory[date] = equalSharedOwnership(
    data.household.members,
  );
  const moved = applyRecordTransfer(data, {
    date,
    fromAccountId: "a",
    toAccountId: "joint",
    amount: 100,
  });
  expect(reconcilePortfolio(buildRepository(moved))).toEqual([]);
});

it.each([true, false])(
  "keeps both sides of a joint deposit together across personal closes (ledger %s)",
  (ledger) => {
    const data = household();
    const date = "2024-02-25";
    data.accounts.push({
      id: "home",
      name: "Home",
      provider: "Home",
      assetType: "property",
      createdAt: date,
      expectedAnnualReturn: 0,
      currency: "GBP",
    });
    data.ownership.accounts.home = personalOwnership("sam");
    data.snapshots = data.snapshots.filter(
      (row) => row.accountId !== "joint" || row.date < date,
    );
    data.snapshots.push(
      { accountId: "a", date: "2024-03-31", balance: 1700 },
      { accountId: "b", date: "2024-03-20", balance: 900 },
    );
    data.incomeHistory.push(
      { date: "2024-03-20", memberId: "sam", amount: 1000, currency: "GBP" },
      { date: "2024-03-31", amount: 2500, currency: "GBP" },
    );
    const moved = applyRecordTransfer(data, {
      date,
      fromAccountId: "joint",
      toAccountId: "home",
      amount: 75,
    });
    if (ledger)
      moved.capitalFlows.push(
        { accountId: "joint", date, amount: -75 },
        { accountId: "home", date, amount: 75 },
      );
    const periods = reconcilePortfolio(buildRepository(moved));
    expect(periods.map((p) => p.personalCapitalFlow)).toEqual([850, 150]);
    expect(periods.map((p) => p.propertyTransfers?.length)).toEqual([1, 0]);
    expect(periods.map((p) => p.valuationGain)).toEqual([0, 0]);
  },
);

it.each([true, false])(
  "cancels a cash transfer across staggered closes while keeping the transfer fee (ledger %s)",
  (ledger) => {
    const data = household();
    data.snapshots = data.snapshots.filter(
      (row) => row.accountId !== "joint" || row.date < "2024-02-25",
    );
    data.snapshots.push(
      { accountId: "a", date: "2024-03-31", balance: 1700 },
      { accountId: "b", date: "2024-03-20", balance: 975 },
    );
    data.incomeHistory.push(
      { date: "2024-03-20", memberId: "sam", amount: 1000, currency: "GBP" },
      { date: "2024-03-31", amount: 2500, currency: "GBP" },
    );
    const moved = applyRecordTransfer(data, {
      date: "2024-02-25",
      fromAccountId: "joint",
      toAccountId: "b",
      amount: 75,
      feeAmount: 1,
    });
    if (ledger)
      moved.capitalFlows.push(
        { date: "2024-02-25", accountId: "joint", amount: -76 },
        { date: "2024-02-25", accountId: "b", amount: 75 },
        { date: "2024-03-20", accountId: "b", amount: 50 },
      );
    const periods = reconcilePortfolio(buildRepository(moved));
    expect(periods.map((p) => p.personalCapitalFlow)).toEqual([849, 150]);
  },
);

it("does not adjust an observed balance for a later transfer that it cannot include", () => {
  const data = household();
  data.snapshots = data.snapshots.filter(
    (row) => row.accountId !== "joint" || row.date < "2024-02-25",
  );
  data.snapshots.push({ accountId: "joint", date: "2024-02-14", balance: 125 });
  data.transfers = [
    {
      id: "later",
      date: "2024-02-25",
      fromAccountId: "joint",
      toAccountId: "b",
      amount: 100,
    },
  ];
  expect(
    reconcilePortfolio(buildRepository(data))[0]?.personalCapitalFlow,
  ).toBe(875);
});

it("waits for the transfer-date rate when a monthly ledger includes only one side of a transfer", () => {
  const data = household();
  const joint = data.accounts.find((account) => account.id === "joint");
  if (!joint) throw new Error("Missing joint account");
  joint.currency = "USD";
  data.settings.valuationMaxAgeDays = 7;
  data.exchangeRateObservations = [
    usdToGbp("2024-01-31"),
    usdToGbp("2024-02-29"),
  ];
  // The joint ledger reports a net $100 increase, including a $75 transfer
  // to Sam after his February close. The credit belongs to his next period.
  data.capitalFlows.push({
    date: "2024-02-29",
    accountId: "joint",
    amount: 100,
  });
  const date = "2024-02-25";
  const moved = applyRecordTransfer(data, {
    date,
    fromAccountId: "joint",
    toAccountId: "b",
    amount: 75,
    receivedAmount: 60,
  });
  const periods = () => reconcilePortfolio(buildRepository(moved));
  expect(periods()).toEqual([]);
  moved.exchangeRateObservations?.push(usdToGbp(date));
  expect(periods()).toMatchObject([
    { income: 3500, personalCapitalFlow: 990, expenditure: 2510 },
  ]);
});
