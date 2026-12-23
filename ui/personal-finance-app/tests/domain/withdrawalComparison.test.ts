import type { HouseholdPlan, PlanAccount } from "finance-portfolio";
import { describe, expect, it } from "vitest";
import {
  compareWithdrawals,
  withdrawalComparison,
} from "../../domain/withdrawalComparison";

const date = "2026-01-01";
const region = "england-and-northern-ireland";
function account(
  kind: PlanAccount["kind"],
  balance: number,
  accessibleFrom: string | null = date,
): PlanAccount {
  return {
    id: kind,
    name: kind,
    kind,
    balance,
    accessibleFrom,
    taxRate: 0,
    annualRealReturn: 0,
    feeRate: 0,
  };
}
const plan: HouseholdPlan = {
  startDate: date,
  endDate: "2027-01-01",
  retirementDate: "2026-08-01",
  annualSpending: 12000,
  annualInflation: 0,
  withdrawalRate: 0.04,
  accounts: [account("cash", 3000)],
  withdrawalOrder: ["cash"],
  flows: [],
  work: [{ startDate: date, annualNetPay: 24000, annualPension: 0 }],
};
describe("withdrawal comparison", () => {
  const pension = {
    ...account("pension", 50000),
    feeRate: 0.01,
    taxRate: 0.15,
  };
  const drawPlan = {
    ...plan,
    retirementDate: date,
    accounts: [pension],
    withdrawalOrder: ["pension"],
    annualSpending: 0,
    flows: [
      { date: "2026-04-05", amount: -8000, label: "First" },
      { date: "2026-04-06", amount: -8000, label: "Second" },
    ],
  };
  const assumptions = {
    ownership: {
      pension: {
        kind: "shared" as const,
        shares: [
          { memberId: "a", share: 0.6 },
          { memberId: "b", share: 0.4 },
        ],
      },
    },
    people: [
      {
        memberId: "a",
        jurisdiction: region as typeof region,
        income: { "2025-26": 40000 },
      },
      { memberId: "b", jurisdiction: region as typeof region },
    ],
    freezeBandsAt: date,
  };
  it("consumes only committed draws against each member's separate tax year", () => {
    const result = withdrawalComparison(drawPlan, assumptions);
    expect(result.rows).toHaveLength(4);
    expect(result.rows.filter((row) => row.tax > 0)).toMatchObject([
      { memberId: "a", year: "2025-26" },
    ]);
    expect(result.rows.reduce((t, r) => t + r.net, 0)).toBeCloseTo(16000, 2);
    expect(result.rows.reduce((t, r) => t + r.tax, 0)).toBeCloseTo(
      result.tax,
      2,
    );
    expect(result.rows.reduce((t, r) => t + r.fee, 0)).toBeCloseTo(
      result.fees,
      2,
    );
    expect(result.remaining).toBeCloseTo(
      50000 - 16000 - result.tax - result.fees,
      2,
    );
  });
  it("falls back to explicit rates for missing rules", () => {
    const result = withdrawalComparison(drawPlan, {
      ...assumptions,
      freezeBandsAt: "2050-01-01",
    });
    expect(result.usedFallback).toBe(true);
    expect(result.tax).toBeCloseTo((16000 / 0.84) * 0.15, 2);
  });
  it("keeps pay and draws unchanged until the retirement month", () => {
    const draw = {
      ...plan,
      retirementDate: "2026-03-01",
      accounts: [account("cash", 3000), pension],
      preRetirementOrder: ["cash", "pension"],
      withdrawalOrder: ["pension", "cash"],
    };
    const normal = withdrawalComparison(
      { ...draw, withdrawalOrder: draw.preRetirementOrder },
      assumptions,
    );
    const reversed = withdrawalComparison(draw, assumptions);
    expect(reversed.months[1]).toEqual(normal.months[1]);
    expect(reversed.months[2]?.withdrawals.pension).toBeGreaterThan(1000);
    expect(normal.months[2]?.withdrawals.pension).toBeUndefined();
  });
  it("respects staggered access and shows a gap while pension wealth is locked", () => {
    const restricted = { ...pension, accessibleFrom: "2026-04-06" };
    const result = withdrawalComparison(
      { ...drawPlan, accounts: [account("cash", 500), restricted] },
      assumptions,
    );
    expect(result.shortfall?.shortfall).toBeCloseTo(7500, 2);
    expect(
      result.rows
        .filter((r) => r.accountId === "pension")
        .every((r) => r.year === "2026-27"),
    ).toBe(true);
  });
});

it("combines one owner's pension draws across pots without counting mortgage fees as withdrawal fees", () => {
  const first = { ...account("pension", 10000), ownerId: "a" };
  const second = { ...first, id: "second" };
  const result = withdrawalComparison(
    {
      ...plan,
      retirementDate: date,
      annualSpending: 0,
      accounts: [first, second, account("debt", -100)],
      withdrawalOrder: ["pension", "second"],
      flows: [
        { date: "2026-02-01", amount: -16000, label: "Expense" },
        {
          date: "2026-03-01",
          amount: -15,
          label: "Fee",
          debtId: "debt",
          fees: 15,
        },
      ],
    },
    {
      people: [{ memberId: "a", jurisdiction: region }],
      ownership: {},
      freezeBandsAt: date,
    },
  );
  expect(result.rows).toHaveLength(2);
  expect(result.rows[0]?.tax).toBe(0);
  expect(result.tax).toBeCloseTo((16015 - 12570) / 4, 2);
  expect(result.fees).toBe(0);
  expect(result.months[2]?.fees).toBe(15);
});

it("includes the linked fund's settled tax and sale once in the owner's ledger", () => {
  const fund: PlanAccount = {
    ...account("taxable", 10000),
    ownerId: "a",
    fundTax: {
      jurisdiction: region,
      taxYear: "2025-26",
      rules: "reviewed",
      incomePence: 6000000,
      retirementIncomePence: 6000000,
      pooledCostPence: 0,
      incomeYield: 0,
      interestPence: 0,
      otherGainsPence: 0,
      otherDividendsPence: 0,
    },
  };
  expect(() =>
    withdrawalComparison(
      { ...plan, accounts: [{ ...fund, ownerId: undefined }] },
      { people: [], ownership: {} },
    ),
  ).toThrow(/one matching owner/);
  const shared = {
    kind: "shared" as const,
    shares: [
      { memberId: "a", share: 0.5 },
      { memberId: "b", share: 0.5 },
    ],
  };
  for (const owner of [shared, { kind: "personal" as const, memberId: "b" }]) {
    expect(() =>
      withdrawalComparison(
        { ...plan, accounts: [fund] },
        { people: [], ownership: { taxable: owner } },
      ),
    ).toThrow(/one matching owner/);
  }
  const result = withdrawalComparison(
    {
      ...plan,
      work: [],
      annualSpending: 0,
      accounts: [fund],
      withdrawalOrder: ["taxable"],
      flows: [{ date: "2026-02-01", amount: -5000, label: "Expense" }],
    },
    { people: [], ownership: {} },
  );
  expect(result.tax).toBeGreaterThan(0);
  expect(result.tax).toBeCloseTo(
    result.months.reduce((total, m) => total + m.tax, 0),
    2,
  );
  expect(result.rows[0]).toMatchObject({ memberId: "a", year: "2025-26" });
  expect(result.rows[0]?.net).toBeCloseTo(5000, 2);
});

it("does not accumulate a false shortfall when cash covers the exact budget for 30 years", () => {
  const result = withdrawalComparison(
    {
      ...plan,
      retirementDate: date,
      endDate: "2056-01-01",
      work: [],
      accounts: [account("cash", 360000)],
    },
    { people: [], ownership: {} },
  );
  expect(result.months).toHaveLength(361);
  expect(result.shortfall).toBeUndefined();
  expect(result.remaining).toBeCloseTo(0, 2);
});

it.each([100.025, 200])(
  "funds an exact bill before the next penny of tax on a £%s pension",
  (balance) => {
    const result = withdrawalComparison(
      {
        ...plan,
        work: [],
        annualSpending: 0,
        retirementDate: date,
        accounts: [{ ...account("pension", balance), ownerId: "a" }],
        withdrawalOrder: ["pension"],
        flows: [{ date: "2026-02-01", label: "Bill", amount: -80.02 }],
      },
      {
        ownership: {},
        people: [
          { memberId: "a", jurisdiction: region, income: { "2025-26": 12570 } },
        ],
        freezeBandsAt: date,
      },
    );
    expect(result.shortfall).toBeUndefined();
    expect(result.rows[0]?.gross).toBeCloseTo(100.02, 7);
    expect(result.tax).toBe(20);
    expect(result.remaining).toBeCloseTo(balance - 100.02, 7);
  },
);

it("changes only withdrawals when the original plan already switches order at retirement", () => {
  const base = {
    ...plan,
    work: [],
    annualSpending: 0,
    retirementDate: "2026-03-01",
    accounts: [account("cash", 0), account("isa", 0)],
    preRetirementOrder: ["cash", "isa"],
    withdrawalOrder: ["isa", "cash"],
    periods: [
      { date: "2026-02-01", flows: [], netIncome: 10 },
      { date: "2026-03-01", flows: [], netIncome: 20 },
      { date: "2026-04-01", flows: [], spending: 15 },
    ],
  };
  const [current, trial] = compareWithdrawals({
    base,
    alt: ["cash", "isa"],
    options: { people: [], ownership: {} },
  });
  expect(current?.rows[0]?.accountId).toBe("isa");
  expect(trial?.rows).toMatchObject([
    { accountId: "cash", gross: 10 },
    { accountId: "isa", gross: 5 },
  ]);
  expect(trial?.remaining).toBe(15);
});
