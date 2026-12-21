import {
  type Position,
  PositionSchema,
  runningBalances,
} from "personal-finance-contracts/positions";
import { expect, it } from "vitest";
import {
  AssetTrackerDataSchema,
  buildRepository,
  getAssetAllocationTimeSeries,
  getNetWorthTimeSeries,
  getPortfolioPositionSummary,
  getTotalByAssetType,
  scopeAssetTrackerData,
} from "../../domain";

import { applyPositionEdit } from "../../domain/positionEdits";
import { outstandingPence, withPositions } from "../../domain/positions";

const home = {
  id: "home",
  name: "Home",
  provider: "Bank",
  assetType: "property",
  currency: "GBP",
  createdAt: "2020-01-01",
  expectedAnnualReturn: 0,
};
const advance = {
  date: "2024-01-01",
  kind: "advance" as const,
  amountPence: 8050,
};
const payment = {
  date: "2024-02-02",
  kind: "repayment" as const,
  amountPence: 1050,
};
const loan: Position = {
  positionId: "f9dcdd42-0f8d-4c28-9550-ce188595d29a",
  kind: "loan",
  name: "Trip",
  creditor: "primary",
  debtor: "second",
  entries: [advance, payment],
};
function worth(p: Position, id?: string) {
  const d = AssetTrackerDataSchema.parse({
    household: {
      members: [
        { id: "primary", displayName: "A" },
        { id: "second", displayName: "B" },
      ],
      activeScope: id
        ? { kind: "member", memberId: id }
        : { kind: "household" },
    },
    accounts: [home],
    ownership: { accounts: { home: { kind: "personal", memberId: "second" } } },
    snapshots: [],
    positions: [p],
  });
  const scoped = scopeAssetTrackerData(d);
  const repo = withPositions(buildRepository(scoped), d);
  expect(d.snapshots).toHaveLength(0);
  expect(repo.transfers).toHaveLength(0);
  return getNetWorthTimeSeries(repo).at(-1)?.total ?? 0;
}
it.each([
  { title: "loan", p: loan, a: 70, b: -70 },
  {
    title: "external loan",
    p: { ...loan, debtor: undefined, outsideParty: "Friend" },
    a: 70,
    b: 0,
  },
  {
    title: "external creditor",
    p: { ...loan, creditor: undefined, outsideParty: "Friend" },
    a: 0,
    b: -70,
  },
  {
    title: "equity",
    p: {
      ...loan,
      kind: "equity" as const,
      propertyKey: "home",
      entries: [{ ...advance, kind: "balance" as const }],
    },
    a: 80.5,
    b: -80.5,
  },
])("consolidates $title only once", ({ p, a, b }) => {
  expect(worth(p, "primary")).toBe(a);
  expect(worth(p, "second")).toBe(b);
  expect(worth(p)).toBe(a + b);
});
it.each([
  { ...loan, debtor: loan.creditor },
  { ...loan, entries: [payment] },
  {
    ...loan,
    entries: [
      { ...advance, transferKey: "x" },
      { ...payment, transferKey: "x" },
    ],
  },
  {
    ...loan,
    entries: [
      { ...payment, kind: "balance" },
      { ...payment, kind: "balance" },
    ],
  },
  { ...loan, entries: [{ ...advance, amountPence: 0.5 }] },
])("rejects invalid parties, amounts or duplicate references (%#)", (p) =>
  expect(PositionSchema.safeParse(p).success).toBe(false),
);
it("leaves net worth unchanged for a draft with no payments", () => {
  const data = AssetTrackerDataSchema.parse({ accounts: [], snapshots: [] });
  const repo = buildRepository(data);
  const draft = {
    ...loan,
    debtor: undefined,
    outsideParty: "Friend",
    entries: [],
  };
  expect(outstandingPence(draft.entries)).toBe(0);
  expect(withPositions(repo, { ...data, positions: [draft] })).toBe(repo);
  expect(PositionSchema.safeParse(draft).success).toBe(false);
});

it("resets to a confirmed amount without inventing repayments", () => {
  expect(
    runningBalances([
      advance,
      payment,
      { ...payment, kind: "balance", amountPence: 4500 },
      payment,
    ]).map((r) => r.outstanding),
  ).toEqual([8050, 7000, 4500, 3450]);
});

it("collapses same-day changes to the closing amount and retains a paid-off zero", () => {
  const data = AssetTrackerDataSchema.parse({
    accounts: [],
    snapshots: [],
    positions: [
      {
        ...loan,
        debtor: undefined,
        outsideParty: "Friend",
        entries: [
          advance,
          { ...payment, date: advance.date },
          { ...payment, amountPence: 7000 },
        ],
      },
    ],
  });
  const repo = withPositions(buildRepository(data), data);
  expect(repo.snapshots).toEqual([
    {
      date: advance.date,
      balance: 70,
      accountId: `position:${loan.positionId}`,
    },
    {
      date: payment.date,
      balance: 0,
      accountId: `position:${loan.positionId}`,
    },
  ]);
  expect(data.snapshots).toHaveLength(0);
  expect(data.accounts).toHaveLength(0);
  expect(getNetWorthTimeSeries(repo).at(-1)?.total).toBe(0);
});

const external = { ...loan, debtor: undefined, outsideParty: "Sam" };
const transfer = {
  id: "tx",
  date: advance.date,
  fromAccountId: "cash",
  amount: 80.5,
};
const cash = { ...home, id: "cash", assetType: "cash", name: "Loans · Trip" };
const linked = {
  ...external,
  entries: [
    { ...advance, transferKey: "tx" },
    { ...payment, accountKey: "cash" },
  ],
};
const workspace = {
  accounts: [cash],
  snapshots: [],
  transfers: [transfer],
  positions: [linked],
};
it("projects loans alongside similarly named accounts without creating payments", () => {
  const data = AssetTrackerDataSchema.parse(workspace);
  const repo = buildRepository(data);
  const projected = withPositions(repo, data);
  expect(projected.transfers).toEqual([transfer]);
  expect(projected.accounts.get(`position:${loan.positionId}`)?.name).toBe(
    "Loans · Trip (2)",
  );
  expect(repo.accounts.size).toBe(1);
  expect(repo.snapshots).toEqual([]);
  expect(getNetWorthTimeSeries(projected).at(-1)?.total).toBe(70);
});
it("keeps lending out of liquid assets and reports borrowing as a liability", () => {
  const data = AssetTrackerDataSchema.parse({
    accounts: [],
    snapshots: [],
    positions: [
      external,
      {
        ...external,
        positionId: crypto.randomUUID(),
        creditor: undefined,
        debtor: "primary",
        entries: [advance],
      },
    ],
  });
  expect(
    getPortfolioPositionSummary(withPositions(buildRepository(data), data)),
  ).toMatchObject({
    liquidAssets: 0,
    liabilities: 80.5,
    grossAssets: 70,
    netWorth: -10.5,
  });
});
it.each([
  { positions: [loan] },
  {
    positions: [
      external,
      { ...external, positionId: external.positionId.toUpperCase() },
    ],
  },
  { accounts: [{ ...cash, id: `position:${loan.positionId}` }] },
  { positions: [linked, { ...linked, positionId: crypto.randomUUID() }] },
  { transfers: [] },
  { transfers: [{ ...transfer, date: payment.date }] },
  { transfers: [{ ...transfer, amount: 79 }] },
  { accounts: [{ ...cash, currency: "USD" }] },
  { accounts: [{ ...cash, closedAt: "2024-01-30" }] },
  { accounts: [{ ...cash, createdAt: "2024-03-01" }] },
])("rejects invalid references in backup data (%#)", (invalid) => {
  expect(
    AssetTrackerDataSchema.safeParse({ ...workspace, ...invalid }).success,
  ).toBe(false);
});
it("rejects an unlinked payment reference before writing", () => {
  const data = AssetTrackerDataSchema.parse({
    ...workspace,
    positions: [],
    transfers: [],
  });
  expect(() =>
    applyPositionEdit(data, {
      localDatasetId: undefined,
      change: { action: "save", position: linked },
    }),
  ).toThrow(/unused GBP transfer/);
});
it("checks the allocating owner and stops projecting equity after title changes", () => {
  const equity: Position = {
    ...loan,
    kind: "equity",
    propertyKey: "home",
    entries: [{ ...advance, kind: "balance" }],
  };
  const input = {
    localDatasetId: undefined,
    change: { action: "save" as const, position: equity },
  };
  const household = {
    members: [
      { id: "primary", displayName: "A" },
      { id: "second", displayName: "B" },
    ],
    activeScope: { kind: "household" },
  };
  const data = AssetTrackerDataSchema.parse({
    household,
    accounts: [home],
    snapshots: [],
    ownership: { accounts: { home: { kind: "personal", memberId: "second" } } },
  });
  const saved = applyPositionEdit(data, input);
  expect(
    AssetTrackerDataSchema.safeParse({ ...saved, accounts: [cash] }).success,
  ).toBe(false);
  const updated = AssetTrackerDataSchema.parse({
    ...saved,
    ownership: {
      accounts: { home: { kind: "personal", memberId: "primary" } },
    },
  });
  expect(() =>
    applyPositionEdit(updated, { ...input, previous: updated.positions?.[0] }),
  ).toThrow(/solely/);
  for (const memberId of ["primary", "second"]) {
    const scoped = {
      ...updated,
      household: {
        ...updated.household,
        activeScope: { kind: "member" as const, memberId },
      },
    };
    const repo = buildRepository(scopeAssetTrackerData(scoped));
    expect(withPositions(repo, scoped)).toBe(repo);
    expect(() => applyPositionEdit(scoped, input)).toThrow(
      /Switch to the household/,
    );
  }
});

const allocation = {
  ...loan,
  kind: "equity" as const,
  propertyKey: home.id,
  creditor: "second",
  debtor: "primary",
  entries: [
    { date: payment.date, kind: "balance" as const, amountPence: 50_000 },
  ],
};

const ownerView = {
  household: {
    members: [
      { id: "primary", displayName: "Alex" },
      { id: "second", displayName: "Sam" },
    ],
    activeScope: { kind: "member", memberId: "primary" },
  },
  ownership: {
    accounts: {
      home: { kind: "personal", memberId: "primary" },
      cash: { kind: "personal", memberId: "primary" },
    },
  },
  positions: [allocation],
};

it.each(["GBP", "USD"])(
  "nets the owner's allocation from its effective date with %s cash",
  (currency) => {
    const data = AssetTrackerDataSchema.parse({
      ...ownerView,
      accounts: [home, { ...cash, currency }],
      snapshots: [
        { accountId: home.id, date: advance.date, balance: 1000 },
        {
          accountId: cash.id,
          date: advance.date,
          balance: currency === "USD" ? 125 : 100,
        },
      ],
      exchangeRateObservations:
        currency === "USD"
          ? [advance.date, payment.date].map((date) => ({
              id: `usd-gbp-${date}`,
              fromCurrency: "USD",
              toCurrency: "GBP",
              rate: 0.8,
              validAt: date,
              acceptedAt: `${date}T12:00:00Z`,
              source: { kind: "manual", id: "test" },
            }))
          : [],
    });
    const repo = withPositions(
      buildRepository(scopeAssetTrackerData(data)),
      data,
    );
    expect(getTotalByAssetType(repo)).toContainEqual({
      assetType: "property",
      total: 500,
    });
    expect(getNetWorthTimeSeries(repo).at(-1)?.total).toBe(600);
    expect(getAssetAllocationTimeSeries(repo)).toEqual([
      {
        date: advance.date,
        property: 1000 / 1100,
        cash: 100 / 1100,
        totalAssets: 1100,
      },
      {
        date: payment.date,
        property: 500 / 600,
        cash: 100 / 600,
        totalAssets: 600,
      },
    ]);
  },
);

it("nets mortgages and allocated equity per home before excluding negative equity", () => {
  const closedAt = "2024-03-01";
  const data = AssetTrackerDataSchema.parse({
    ...ownerView,
    accounts: [
      home,
      cash,
      { ...home, id: "flat", name: "Flat" },
      {
        ...home,
        id: "mortgage",
        name: "Mortgage",
        assetType: "mortgage",
        linkedAccountId: home.id,
        closedAt,
      },
    ],
    ownership: {
      accounts: Object.fromEntries(
        ["home", "flat", "cash", "mortgage"].map((id) => [
          id,
          { kind: "personal", memberId: "primary" },
        ]),
      ),
    },
    snapshots: [
      { accountId: home.id, date: payment.date, balance: 1000 },
      { accountId: "flat", date: payment.date, balance: 400 },
      { accountId: "mortgage", date: payment.date, balance: -600 },
      { accountId: cash.id, date: payment.date, balance: 100 },
      { accountId: cash.id, date: closedAt, balance: 100 },
    ],
  });
  const repo = withPositions(
    buildRepository(scopeAssetTrackerData(data)),
    data,
  );
  expect(getAssetAllocationTimeSeries(repo)).toEqual([
    { date: payment.date, property: 0.8, cash: 0.2, totalAssets: 500 },
    { date: closedAt, property: 0.9, cash: 0.1, totalAssets: 1000 },
  ]);
  expect(getNetWorthTimeSeries(repo).map((point) => point.total)).toEqual([
    400, 1000,
  ]);
});
