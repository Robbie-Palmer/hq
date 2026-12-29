import { settle } from "finance-money";
import { closingBalance, fundWithdrawal, projectFund, reconcilePayPeriod, savingAfterRepayments } from "../src/ledger";
import { describe, expect, it } from "vitest";
import {
  type HouseholdPlan,
  type PlanAccount,
  investmentMix,
  earliestRetirement,
  projectHousehold,
  retirementLedger,
  reconcileMonth,
  fundingNeeds,
  householdFundingTest,
} from "../src/index";
const startDate = "2026-01-01",
  feb = "2026-02-01",
  mar = "2026-03-01",
  apr = "2026-04-01";
const account = (
  id: string,
  balance: number,
  kind: PlanAccount["kind"] = "cash",
  accessibleFrom: string | null = startDate,
): PlanAccount => ({
  id,
  name: id,
  balance,
  kind,
  accessibleFrom,
  taxRate: 0,
  feeRate: 0,
  annualRealReturn: 0,
});
const base: HouseholdPlan = {
  startDate,
  retirementDate: feb,
  endDate: apr,
  accounts: [account("bank", 200)],
  withdrawalOrder: ["bank"],
  annualSpending: 1200,
  annualInflation: 0,
  withdrawalRate: 0.04,
  flows: [],
  work: [],
};
describe("monthly household funding", () => {
  it("reserves a dated booking before allocating flexible spending across accounts", () => {
    const rows = projectHousehold({
      ...base, accounts: [account("bank", 100), account("isa", 100, "isa")],
      withdrawalOrder: ["bank", "isa"],
      periods: [{ date: feb, flows: [], spending: 50, bookingsBeforeSpending: true,
        bookings: [{ date: "2026-01-15", accountId: "bank", label: "Train", amount: -90 }],
      }],
    });
    expect(rows[1]?.balances).toEqual({ bank: 0, isa: 60 });
    expect(rows[1]?.shortfall).toBe(0);
  });

  it("rejects a missing forecast instead of reporting a zero funding gap", () => {
    expect(() => fundingNeeds(base, [])).toThrow("at least one projected month");
  });

  it("keeps repaid principal and charges out of the next emergency withdrawal", () => {
    const period = reconcilePayPeriod(
      { openingNetWorth: 100, closingNetWorth: 150.30, income: 250 },
      [{ kind: "personalSaving", amount: 30.10 }, { kind: "debtPrincipal", amount: 20.20 }],
      "recorded-flows",
    );
    const deposits = savingAfterRepayments(period);
    expect(deposits).toBe(30.10);
    const available = closingBalance(100, { deposits, fees: 0.40, taxes: 0.05 });
    expect(available).toBe(129.65);
    expect(fundWithdrawal(available, 130)).toEqual({ withdrawals: 129.65, shortfall: 0.35 });
    expect(fundWithdrawal(available, 100)).toEqual({ withdrawals: 100, shortfall: 0 });
  });

  it("preserves half-pennies across pension contributions and taxed withdrawals", () => {
    const [, month] = projectHousehold({
      ...base, retirementDate: mar, endDate: feb,
      accounts: [account("bank", 0), { ...account("pot", 7380.49, "pension"), taxRate: 0.59, feeRate: 0.01 }],
      annualSpending: 21358.08,
      work: [{ startDate, annualNetPay: 11711.16, annualPension: 15232.56 }],
    });
    // £1,779.84 spending less £975.93 pay requires £803.91 net, or £2,009.775 gross.
    expect(month).toMatchObject({
      pensionContributions: 1269.38, withdrawals: { pot: 2009.775 },
      balances: { bank: 0, pot: 6640.095 }, shortfall: 0,
    });
    expect(settle(month?.balances.pot ?? 0)).toBe(6640.10);
  });

  it.each([0, 0.025, 0.07])("compounds debt for twelve months with inflation %s", (annualInflation) => {
    const rows = projectHousehold({
      ...base,
      annualInflation,
      shortfallBorrowingRate: 0.07,
      endDate: "2027-02-01",
      annualSpending: 0,
      flows: [{ date: feb, amount: -1200, label: "One-off cost" }],
    });
    expect(rows[1]?.shortfallDebt).toBe(1000);
    expect(rows.at(-1)?.shortfallDebt).toBeCloseTo(1070 / (1 + annualInflation), 6);
    expect(rows.at(-1)?.netWorth).toBeCloseTo(-1070 / (1 + annualInflation), 6);
  });

  it.each([
    { borrow: false, principal: -80, worth: 420, debt: undefined },
    { borrow: true, principal: 0, worth: 100, debt: 400 },
  ])("counts mortgage principal once with borrowing=$borrow", ({ borrow, principal, worth, debt }) => {
    const rows = projectHousehold({
      ...base,
      shortfallBorrowingRate: borrow ? 0 : undefined,
      accounts: [
        account("locked", 500, "pension", null),
        account("loan", -80, "debt"),
      ],
      flows: [
        { date: feb, label: "Mortgage", debtId: "loan", amount: -100, principal: 80 },
      ],
    });
    expect(rows[1]?.shortfall).toBe(200);
    expect(rows.at(-1)?.shortfallDebt).toBe(debt);
    expect(rows.at(-1)?.balances).toEqual({ locked: 500, loan: principal });
    expect(rows.at(-1)?.netWorth).toBe(worth);
  });
  it.each([
    { cash: 300, access: mar, gap: undefined },
    { cash: 50, access: mar, gap: feb },
    { cash: 200, access: null, gap: apr },
  ])(
    "equal capital, cash $cash and pension access $access",
    ({ cash, access, gap }) => {
      const plan = {
        ...base,
        accounts: [
          account("bank", cash),
          account("pension", 500 - cash, "pension", access),
        ],
      };
      const needs = fundingNeeds(plan);
      expect(needs.firstGap?.date).toBe(gap);
      expect(needs.cash).toBe(gap === feb ? 50 : gap ? 100 : 0);
      expect(needs.monthly).toBe(gap === feb ? 50 : gap ? 34 : 0);
    },
  );
  it("distinguishes a funded bridge from later failure", () => {
    const needs = fundingNeeds({
      ...base,
      accounts: [...base.accounts, account("p", 50, "pension", mar)],
    });
    expect(needs.bridgeLow?.accessible).toBe(100);
    expect(needs.firstGap?.date).toBe(apr);
  });
  it("keeps net surplus and pension once across a job change", () => {
    const work = { startDate, annualNetPay: 2400, annualPension: 1200 };
    const plan = {
      ...base,
      retirementDate: apr,
      work: [work],
      accounts: [...base.accounts, account("p", 0, "pension", null)],
    };
    const rows = projectHousehold(plan);
    expect(rows.at(-1)?.balances).toEqual({ bank: 300, p: 200 });
    expect(
      projectHousehold({
        ...plan,
        work: [
          { ...work, endDate: mar },
          { ...work, startDate: mar },
        ],
      }),
    ).toEqual(rows);
    expect(rows[0]?.balances.bank).toBe(200);
  });
  it("pays interest and principal separately, stops after payoff", () => {
    const plan = {
      ...base,
      annualSpending: 0,
      accounts: [...base.accounts, account("loan", -100, "debt")],
      flows: [feb, mar, apr].map((date) => ({
        date,
        amount: -65,
        label: "loan",
        debtId: "loan",
        principal: 60,
      })),
    };
    const rows = projectHousehold(plan);
    expect(rows.map((m) => m.netWorth)).toEqual([100, 95, 90, 90]);
    expect(rows.at(-1)?.balances).toEqual({ bank: 90, loan: 0 });
  });
  it.each(["other", "missing"])(
    "resolves transfer to %s without creating wealth",
    (accountId) => {
      const plan = {
        ...base,
        annualSpending: 0,
        accounts: [...base.accounts, account("other", 0)],
        flows: [
          {
            date: feb,
            amount: 100,
            label: "move",
            fromAccountId: "bank",
            accountId,
          },
        ],
      };
      const row = projectHousehold(plan)[1];
      expect(row?.netWorth).toBe(200);
      expect(row?.unallocated).toBe(accountId === "missing" ? 100 : 0);
      expect(row?.balances.other).toBe(accountId === "missing" ? 0 : 100);
    },
  );
  it("applies dated rate resets and accounts for gross, fees and tax", () => {
    const plan = {
      ...base,
      accounts: [
        {
          ...account("bank", 500),
          taxRate: 0.1,
          feeRate: 0.1,
          returnChanges: [{ date: mar, annualRealReturn: 1.01 ** 12 - 1 }],
        },
      ],
    };
    const rows = projectHousehold(plan);
    expect(rows[1]?.withdrawals.bank).toBe(125);
    expect(rows[2]?.returns.bank).toBeCloseTo(3.75);
    expect(rows[2]?.tax).toBe(12.5);
    expect(rows[2]?.fees).toBe(12.5);
  });
  it("applies retirement loss decades after the first projection month", () => {
    const rows = projectHousehold({
      ...base,
      annualSpending: 0,
      accounts: [account("bank", 200, "isa")],
      retirementDate: "2050-01-01",
      endDate: "2050-01-01",
      retirementShock: -0.5,
    });
    expect(rows.at(-2)?.netWorth).toBe(200);
    expect(rows.at(-1)?.netWorth).toBe(100);
  });
});

function expectedMonthlyFlows(date: string, monthlyState: number) {
  return {
    earnings: date === feb ? 50 : 0,
    contributions: date === feb ? 20 : 0,
    state: date >= "2026-07-01" ? monthlyState : 0,
    spending: 100 + (date === apr ? 90 : 0),
    debt: date < apr ? 80 : 0,
  };
}

describe("retirement cash-flow reconciliation", () => {
  it.each([
    { annualReturn: 0, monthlyState: 0 },
    { annualReturn: 0.04, monthlyState: 40 },
    { annualReturn: -0.10, monthlyState: 40 },
  ])("balances each month at $annualReturn real return and £$monthlyState State Pension", ({
    annualReturn, monthlyState,
  }) => {
    // February is the last payday. Accessible funds must cover March, then
    // private pension withdrawals are taxed at 20%. State Pension starts in July.
    const plan: HouseholdPlan = {
      ...base,
      retirementDate: mar,
      endDate: "2028-01-01",
      accounts: [
        account("bank", 0),
        { ...account("index", 180, "isa"), annualRealReturn: annualReturn },
        { ...account("workplace", 5000, "pension", apr), annualRealReturn: annualReturn, taxRate: 0.2 },
        account("loan", -80, "debt"),
      ],
      withdrawalOrder: ["bank", "index", "workplace"],
      work: [{ startDate, annualNetPay: 600, annualPension: 240 }],
      flows: [{ date: apr, label: "Final instalment", debtId: "loan", principal: 80, amount: -90 }],
      statePension: { annualNet: 12 * monthlyState, startDate: "2026-07-01", source: "Test forecast" },
    };
    const rows = projectHousehold(plan);
    expect(rows).toHaveLength(25);
    const factor = (1 + annualReturn) ** (1 / 12);
    let invested = 5180;
    for (const row of rows.slice(1)) {
      const { earnings, contributions, state, spending, debt } = expectedMonthlyFlows(row.date, monthlyState);
      const pensionDraw = row.withdrawals.workplace ?? 0;
      if (row.date < apr) expect(pensionDraw).toBe(0);
      const tax = pensionDraw * 0.2;
      expect(row.tax).toBeCloseTo(tax, 6);
      expect(row.earnings).toBe(earnings);
      expect(row.pensionContributions).toBe(contributions);
      expect(row.statePension ?? 0).toBe(state);
      expect(row.shortfall).toBeCloseTo(0, 6);
      // Rebuild wealth from external cash flows, independently of the
      // engine's return, withdrawal, deposit and principal ledgers.
      invested = invested * factor + earnings + contributions + state - spending - tax;
      expect(row.netWorth).toBeCloseTo(invested - debt, 6);
    }
  });
});

describe("household ledger from work through retirement", () => {
  // February earnings fund a capped transfer. The first member then stops work.
  // March pay is spent. Only the ISA can bridge April to May's pension access.
  const plan: HouseholdPlan = {
    ...base,
    retirementDate: apr,
    endDate: "2026-05-01",
    accounts: [
      account("bank", 0),
      account("isa", 20, "isa"),
      { ...account("pension", 100, "pension", "2026-05-01"), taxRate: 0.2 },
    ],
    work: [
      { memberId: "one", startDate, endDate: mar, annualNetPay: 1200, annualPension: 120 },
      { memberId: "two", startDate, annualNetPay: 1200, annualPension: 240 },
    ],
    flows: [
      { date: feb, label: "Invest", amount: 250, fromAccountId: "bank", accountId: "isa" },
      { date: apr, label: "After stop", amount: 10, fromAccountId: "isa", accountId: "bank", untilRetirement: true },
      { date: apr, label: "Locked", amount: 10, fromAccountId: "pension", accountId: "bank" },
    ],
  };

  it("conserves both people's funds, stops each payroll and posts only executed transfers", () => {
    const rows = projectHousehold(plan);
    expect(rows.map(r => [r.earnings, r.pensionContributions, r.netWorth])).toEqual([
      [0, 0, 120], [200, 30, 250], [100, 20, 270], [0, 0, 170], [0, 0, 50],
    ]);
    expect(rows[1]?.ledger.movements).toMatchObject([{ label: "Invest", amount: -200 }]);
    expect(rows[3]?.ledger.movements).toEqual([]);
    expect(rows[3]?.unallocated).toBe(10);
    expect(rows[4]?.ledger.withdrawalCosts.pension).toEqual({ tax: 20, fee: 0 });
    expect(retirementLedger(plan, rows)).toMatchObject({ startingPortfolio: 270, grossWithdrawals: 220 });
  });

  it("uses the whole retirement month even for a mid-month stop", () => {
    const midMonth = { ...plan, retirementDate: "2026-04-15" };
    const rows = projectHousehold(midMonth);
    const ledger = retirementLedger(midMonth, rows);
    expect(ledger.startingPortfolio).toBe(270);
    expect(ledger.months.map(m => m.date)).toEqual([apr, "2026-05-01"]);
    const previous = rows[2];
    const first = ledger.months[0];
    if (!previous || !first) throw new Error("Missing retirement statement");
    expect(() => reconcileMonth(midMonth, previous.balances, { ...first, earnings: 1 }))
      .toThrow("employment income after retirement");
  });

  it("refuses a balanced-looking statement with a missing transfer credit", () => {
    const [opening, row] = projectHousehold(plan);
    if (!opening || !row) throw new Error("Missing February statement");
    // The account and aggregate balances agree, but the two transfer legs do not.
    row.transfers.isa = 199;
    row.balances.isa = 119;
    row.netWorth = 249;
    expect(() => reconcileMonth(plan, opening.balances, row)).toThrow("internal transfers");
  });
});

describe("monthly projections checked against historical accounting", () => {
  it.each([undefined, 0.07])("keeps a bill before access visible with borrowing rate %s", (rate) => {
    const plan = {
      ...base, annualSpending: 0, shortfallBorrowingRate: rate,
      accounts: [account("p", 500, "pension", "2026-02-15")],
      periods: [{
        date: "2026-02-28", flows: [],
        bookings: ["2026-02-14", "2026-02-15"].map(date => ({
          date, accountId: "p", label: "Invoice", amount: -50,
        })),
      }],
    };
    const [opening, month] = projectHousehold(plan);
    if (!opening || !month) throw new Error("Missing pension statement");
    if (rate != null) {
      const corrupt = { ...month, shortfallDebt: 49 };
      expect(() => reconcileMonth(plan, opening.balances, corrupt)).toThrow("cannot reconcile borrowing");
    }
    expect(month.shortfall).toBe(50);
    expect(month.balances.p).toBe(450);
    expect(month.netWorth).toBe(rate == null ? 450 : 400);
    expect(earliestRetirement(plan)).toBeNull();
  });

  it.each([undefined, 0.07])("counts only new booking deficits with borrowing rate %s", (rate) => {
    const plan = {
      ...base, annualSpending: 0, shortfallBorrowingRate: rate,
      accounts: [account("bank", 100), account("other", 500)],
      periods: [{ date: feb, amount: -150 }, { date: mar, amount: -10 }, { date: apr, amount: 60 }]
        .map(({date, amount}) => ({
          date, flows: [], bookings: [{ date, accountId: "bank", label: "Bill", amount }],
        })),
    };
    const rows = projectHousehold(plan);
    if (rate == null) {
      expect(rows[1]).toMatchObject({ balances: { bank: -50, other: 500 }, netWorth: 450, shortfall: 50 });
      expect(rows[2]).toMatchObject({ balances: { bank: -60 }, netWorth: 440, shortfall: 10 });
      expect(rows[3]).toMatchObject({ balances: { bank: 0 }, netWorth: 500, shortfall: 0 });
    } else {
      const factor = (1 + rate) ** (1 / 12);
      const debt = (50 * factor + 10) * factor;
      expect(rows[1]).toMatchObject({ balances: { bank: 0, other: 500 }, netWorth: 450, shortfall: 50, shortfallDebt: 50 });
      expect(rows[2]).toMatchObject({ balances: { bank: 0 }, shortfall: 10 });
      expect(rows[2]?.shortfallDebt).toBeCloseTo(50 * factor + 10, 6);
      expect(rows[3]).toMatchObject({ balances: { bank: 60 }, shortfall: 0 });
      expect(rows[3]?.shortfallDebt).toBeCloseTo(debt, 6);
      expect(rows[3]?.netWorth).toBeCloseTo(560 - debt, 6);
    }
    expect(householdFundingTest(plan)({})).toBe(false);
    expect(fundingNeeds(plan, rows)).toMatchObject({ firstGap: { date: feb }, cash: 60 });
  });

  it("finds an affordable first month before a workplace transfer fee makes later stops fail", () => {
    const plan = {
      ...base, endDate: "2026-07-01",
      accounts: [account("bank", 500), ...["work", "sipp"].map(id => ({
        ...account(id, id === "work" ? 100 : 0, "pension"), ownerId: "one",
      }))],
      work: [{ memberId: "one", startDate, annualPension: 0, annualNetPay: 0, pensionAccountId: "work" }],
      pensionSwitches: [{
        memberId: "one", from: "work", to: "sipp", start: feb, intervalMonths: 1, transferAmount: 50,
        fee: 5, cashMonth: false, workplaceFee: 0, sippFee: 0,
      }],
    };
    const funded = householdFundingTest(plan);
    expect([feb, mar, apr].map(retirementDate => funded({ retirementDate }))).toEqual([true, false, false]);
    expect(earliestRetirement(plan)).toBe(feb);
  });

  it("finds the first feasible stop even when continuing work adds a cost", () => {
    const plan = {
      ...base, accounts: [account("bank", 300)],
      flows: [{ date: feb, amount: -1, label: "Commute", untilRetirement: true }],
    };
    expect(earliestRetirement(plan)).toBe(feb);
  });

  it("prices extra monthly income against actual statement periods", () => {
    const periods = [feb, mar, apr].map(date => ({ date, flows: [], netIncome: 10 }));
    expect(fundingNeeds({ ...base, periods })).toMatchObject({ cash: 70, monthly: 24 });
  });
});

describe("income and payment boundaries", () => {
  it("pays bills before investing a net salary when there is no current account", () => {
    const rows = projectHousehold({
      ...base, retirementDate: mar,
      accounts: [
        account("fixed", 1000, "cash", null),
        { ...account("invested", 0, "taxable"), taxRate: 0.2 },
      ],
      work: [{ startDate, annualNetPay: 1800, annualPension: 0 }],
    });
    expect(rows[1]).toMatchObject({ tax: 0, balances: { fixed: 1000, invested: 50 } });
    expect(rows[2]).toMatchObject({ tax: 10, shortfall: 60, balances: { fixed: 1000, invested: 0 } });
  });

  it("sizes the reserve for a missed instalment once even if the next bill repeats the principal", () => {
    const plan = {
      ...base, annualSpending: 0, accounts: [account("loan", -100, "debt")],
      flows: [feb, mar].map(date => ({ date, label: "Loan", amount: -100, debtId: "loan", principal: 100 })),
    };
    expect(fundingNeeds(plan)).toMatchObject({ cash: 100, monthly: 100 });
  });

  it.each([[-0.1, 1.1], [0.5, 0.6]])("rejects invalid pension shares %s and %s", (one, two) => {
    expect(() => projectHousehold({
      ...base, retirementDate: mar,
      accounts: [account("a", 1000, "pension", null), account("b", 0, "pension", null)],
      work: [{
        startDate, annualNetPay: 1200, annualPension: 120,
        pensionShares: [{ accountId: "a", share: one }, { accountId: "b", share: two }],
      }],
    })).toThrow("Pension allocations");
  });
});

it("keeps property locked unless withdrawals are explicitly allowed and access has begun", () => {
  const rows = projectHousehold({
    ...base,
    accounts: [
      account("home", 1000, "property"),
      { ...account("other", 500, "property", mar), allowPropertyWithdrawals: true },
    ],
    withdrawalOrder: ["home", "other"],
  });
  expect(rows[1]).toMatchObject({ shortfall: 100, withdrawals: {} });
  expect(rows[2]).toMatchObject({ shortfall: 0, balances: { home: 1000, other: 400 } });
});

it("funds retirement from a house sale after settling the loan, tax and fees", () => {
  const plan: HouseholdPlan = {
    ...base, retirementDate: startDate,
    accounts: [
      account("bank", 25), account("home", 1000, "property"),
      { ...account("loan", -200, "debt"), isMortgage: true },
      { ...account("reserved", 80, "cash", null), excludeFromFi: true },
    ],
    flows: [{ date: feb, label: "Downsize", amount: 0, housingRelease: {
      id: "sale", date: feb, sourcePropertyAccountId: "home", destinationAccountId: "bank",
      grossProceeds: 1000, retainedHousingValue: 100, tax: 10, fees: 5,
      liabilitySettlements: [{ accountId: "loan", amount: 200 }],
    } }],
  };
  const rows = projectHousehold(plan);
  const [opening, sale] = rows;
  if (!opening || !sale) throw new Error("Missing sale month");
  expect(retirementLedger(plan, rows)).toMatchObject({ startingPortfolio: 25, grossWithdrawals: 300 });
  expect(sale).toMatchObject({
    balances: { bank: 610, home: 100, loan: 0, reserved: 80 },
    accessible: 610, netWorth: 790, tax: 10, fees: 5,
  });
  for (const [field, reason] of [
    ["netWorth", "net worth"], ["accessible", "accessible capital"], ["property", "balance categories"],
    ["earnings", "employment income"], ["pensionContributions", "workplace contributions"],
    ["tax", "tax"], ["fees", "fees"], ["spending", "spending and income"],
  ] as const) {
    const corrupt = { ...sale, [field]: sale[field] + 0.01 };
    expect(() => reconcileMonth(plan, opening.balances, corrupt)).toThrow(`cannot reconcile ${reason}`);
  }
  const invalidDebits: Record<string, string>[] = [{}, { bank: "2025-12-01" }];
  for (const firstDebit of invalidDebits) {
    const corrupt = { ...sale, ledger: { ...sale.ledger, firstDebit } };
    expect(() => reconcileMonth(plan, opening.balances, corrupt)).toThrow("invalid debit");
  }
});

it("rejects invalid balances in projections and historical reconciliation", () => {
  expect(() => reconcilePayPeriod({
    openingNetWorth: 100, closingNetWorth: NaN, income: 0,
  }, [], "balance-change")).toThrow("do not reconcile");
  const fund = { opening: 100, deposits: 0, requested: 0, timing: "end" as const, feeRate: 0, taxRate: 0 };
  for (const rate of [NaN, -1.01]) {
    expect(() => projectFund({ ...fund, rate })).toThrow("Invalid projected fund balance");
  }
});

it("credits statement income once before same-day bills and after earlier bills", () => {
  const [, month] = projectHousehold({
    ...base,
    periods: [
      {
        date: feb,
        netIncome: 200,
        flows: [
          { date: "2026-01-20", label: "Repair", amount: -250 },
          { date: feb, label: "Insurance", amount: -50 },
          { date: feb, label: "Fees", amount: -25 },
        ],
      },
    ],
  });
  expect(month).toMatchObject({
    spending: 100,
    withdrawals: { bank: 200 },
    shortfall: 50,
    accessible: 25,
    ledger: { netIncome: 200, earlyShortfall: 50 },
  });
});

it("keeps multiple early gaps separate from bills due on the statement", () => {
  const [, month] = projectHousehold({
    ...base,
    periods: [{
      date: feb,
      flows: [
        { date: "2026-01-17", label: "Repair", amount: -210 },
        { date: "2026-01-20", label: "Fees", amount: -20 },
        { date: feb, label: "Insurance", amount: -50 },
      ],
    }],
  });
  expect(month).toMatchObject({ shortfall: 180, ledger: { earlyShortfall: 30 } });
});

it("lets a forecast apply income to spending without automatically investing the excess", () => {
  const [, budgeted, saved] = projectHousehold({
    ...base,
    periods: [
      { date: feb, flows: [], netIncome: 125, surplusIncome: "unallocated" },
      { date: mar, flows: [], netIncome: 125 },
    ],
  });
  expect(budgeted).toMatchObject({ spending: 100, unallocated: 25, accessible: 200, withdrawals: {} });
  expect(saved).toMatchObject({ spending: 100, unallocated: 0, accessible: 225, withdrawals: {} });
});

it("withdraws from a draw-only account but saves later income in the first eligible account", () => {
  const [, month] = projectHousehold({
    ...base,
    accounts: [
      account("pension", 500, "pension"),
      { ...account("isa", 80, "isa"), excludeFromSurplus: true },
      account("locked", 100, "cash", mar),
      account("bank", 0),
      account("other", 0),
    ],
    withdrawalOrder: ["isa", "pension", "locked", "bank", "other"],
    periods: [{
      date: feb,
      flows: [{ date: "2026-01-20", label: "Bill", amount: -50 }],
      netIncome: 125,
    }],
  });
  expect(month?.balances).toEqual({ isa: 30, pension: 500, locked: 100, bank: 25, other: 0 });
});

it("skips excluded cash accounts for default receipts but honours named destinations", () => {
  const [, month] = projectHousehold({
    ...base,
    annualSpending: 0,
    accounts: [
      { ...account("lisa", 0), excludeFromSurplus: true },
      account("bank", 0),
    ],
    withdrawalOrder: ["lisa", "bank"],
    flows: [
      { date: feb, label: "Refund", amount: 125 },
      { date: feb, label: "LISA bonus", amount: 25, accountId: "lisa" },
    ],
  });
  expect(month?.balances).toEqual({ lisa: 25, bank: 125 });
});

it("keeps spare pay unallocated when only a loan and locked pension remain", () => {
  const [, month] = projectHousehold({
    ...base,
    accounts: [account("loan", -300, "debt"), account("pension", 500, "pension", null)],
    periods: [{ date: feb, flows: [], netIncome: 125 }],
  });
  expect(month).toMatchObject({
    spending: 100, unallocated: 25, accessible: 0, liabilities: -300,
    restrictedPension: 500, netWorth: 200, ledger: { unpostedIncome: 25 },
  });
});

it("requires a debit date for a transfer even when there were no withdrawals", () => {
  const plan = {
    ...base, annualSpending: 0,
    accounts: [account("bank", 100), account("isa", 0, "isa")],
    flows: [{ date: feb, label: "Save", amount: 100, fromAccountId: "bank", accountId: "isa" }],
  };
  const [opening, month] = projectHousehold(plan);
  if (!opening || !month) throw new Error("Missing transfer statement");
  expect(month.balances).toEqual({ bank: 0, isa: 100 });
  expect(month.withdrawals).toEqual({});
  const noDate = { ...month, ledger: { ...month.ledger, firstDebit: {} } };
  expect(() => reconcileMonth(plan, opening.balances, noDate)).toThrow("invalid debit");
  const mismatch = { ...month, balances: { ...month.balances, bank: 0.005 } };
  expect(() => reconcileMonth(plan, opening.balances, mismatch)).toThrow("cannot reconcile account balance");
});

describe("linked taxable fund in a household", () => {
  const fundTax = {
    jurisdiction: "england-and-northern-ireland", taxYear: "2025-26", rules: "reviewed",
    incomePence: 6_000_000, retirementIncomePence: 6_000_000, pooledCostPence: 500_000,
    otherDividendsPence: 0, interestPence: 0, otherGainsPence: 0, incomeYield: 0,
  } as const;
  const plan = {
    ...base, accounts: [{...account("fund", 10000, "taxable"), fundTax}, account("bank", 1000)],
    withdrawalOrder: ["fund","bank"], annualSpending: 60000, endDate: mar,
  };
  it("uses one exemption across two draws, settles the final bill from cash and resets on replay", () => {
    // Each sale releases £2,500 profit. £2,000 of the total exceeds the exemption.
    const rows = projectHousehold(plan);
    expect(rows[1]).toMatchObject({tax:0, fundTaxes:{fund:{costPence:250000}}});
    expect(rows[2]).toMatchObject({tax:480, balances:{bank:520,fund:0},shortfall:0});
    expect(projectHousehold(plan)).toEqual(rows);
  });
  it("adds transfers to acquisition cost and grosses up a partial sale to fund its own tax", () => {
    const rows = projectHousehold({...plan, annualSpending:0, periods:[
      {date:feb, flows:[{date:feb, label:"buy", fromAccountId:"bank", accountId:"fund", amount:1000}]},
      {date:mar, flows:[], spending:8000},
    ]});
    expect(rows[1]?.fundTaxes?.fund?.costPence).toBe(600000);
    const last = rows.at(-1);
    if (!last) throw new Error("Missing final month");
    expect(last.tax).toBeGreaterThan(0);
    expect(last.withdrawals.fund).toBeCloseTo(8000 + last.tax, 2);
    expect(last.shortfall).toBe(0);
  });
});

describe("annual investor tax across linked providers", () => {
  const position = (
    id: string,
    ownerId: string,
    cost: number,
    isin?: string,
  ): PlanAccount & { fundTax: NonNullable<PlanAccount["fundTax"]> } => ({
    ...account(id, 5000, "taxable"),
    ownerId,
    fundTax: {
      isin,
      jurisdiction: "england-and-northern-ireland",
      taxYear: "2025-26",
      rules: "reviewed",
      incomePence: 6000000,
      retirementIncomePence: 6000000,
      pooledCostPence: cost * 100,
      incomeYield: 0,
      interestPence: 0,
      otherGainsPence: 0,
      otherDividendsPence: 0,
    },
  });
  it.each([
    // Property gain, fund gain, sale date, property owner, combined tax.
    [3000, 3000, feb, "person", 720],
    [3000, 3000, mar, "person", 720],
    [6000, 3000, mar, "person", 1440],
    [-2000, 5000, mar, "person", 0],
    [5000, -2000, feb, "person", 0],
    [3000, 3000, feb, "other", 0],
    [3000, 3000, "2026-04-05", "person", 720],
    [3000, 3000, "2026-04-06", "person", 0],
  ] as const)("shares gains and losses across a £%i property gain and £%i fund gain (%s, %s)", (
    propertyGain, fundGain, saleDate, memberId, expected,
  ) => {
    const rows = projectHousehold({
      ...base, endDate: "2026-05-01", annualSpending: 0,
      accounts: [position("fund", "person", 5000 - fundGain), account("bank", 1000), account("flat", 10000, "property", null)],
      withdrawalOrder: ["fund", "bank"], surplusAccountId: "bank",
      flows: [{ date: feb, amount: -5000, label: "Expense" }],
      properties: [{
        id: "flat", basis: 10000 - propertyGain, mortgageIds: [], share: 1,
        owners: [{ memberId, share: 100, income: 60000, laterIncome: 60000 }],
        history: [{ date: "2020-01-01", use: "second", rent: 0, repairs: 0, insurance: 0, vacancy: 0, management: 0 }],
        sale: { date: saleDate, fees: 0 },
      }],
    });
    if (saleDate === mar) expect(rows[1]?.tax).toBe(fundGain === 5000 ? 480 : 0);
    expect(rows.reduce((sum, row) => sum + row.tax, 0)).toBe(expected);
    expect(rows.at(-1)?.netWorth).toBe(11000 - expected);
  });

  it("uses only the investor's share of an April sale when the fund is sold in May", () => {
    const may = "2026-05-01";
    const rows = projectHousehold({
      ...base, endDate: may, annualSpending: 0,
      accounts: [position("fund", "person", 2000), account("bank", 0), account("flat", 10000, "property", null)],
      withdrawalOrder: ["fund", "bank"], surplusAccountId: "bank",
      flows: [{ date: may, amount: -5000, label: "Expense" }],
      properties: [{
        id: "flat", basis: 6000, mortgageIds: [], share: 1,
        owners: ["person", "other"].map(memberId => ({ memberId, share: 50, income: 60000, laterIncome: 60000 })),
        history: [{ date: "2020-01-01", use: "second", rent: 0, repairs: 0, insurance: 0, vacancy: 0, management: 0 }],
        sale: { date: "2026-04-06", fees: 0 },
      }],
    });
    // £2,000 from half the flat plus £3,000 from the fund, less one £3,000 exemption.
    expect(rows.at(-1)).toMatchObject({ tax: 480, netWorth: 9520 });
  });

  it("apportions a mixed account sale and adds each reinvested distribution to its own cost", () => {
    const mixed = position("a", "person", 3000);
    mixed.fundTax.positions = [
      { isin: "GB00BD3RZ582", amountPence: 300000, pooledCostPence: 100000, incomeYield: 0.04 },
      { isin: "GB00B3X7QG63", amountPence: 200000, pooledCostPence: 200000, incomeYield: 0.03 },
    ];
    const rows = projectHousehold({
      ...base,
      accounts: [mixed],
      withdrawalOrder: ["a"],
      annualSpending: 30000,
      endDate: mar,
    });
    // Half the account sold. Basis before sale is £1,010 and £2,005.
    expect(rows[1]).toMatchObject({
      balances: { a: 2500 },
      fundTaxes: {
        a: {
          costPence: 150750,
          distributionPence: 1500,
          gainPence: 99250,
          positions: [
            { isin: "GB00B3X7QG63", costPence: 100250, gainPence: -250, distributionPence: 500 },
            { isin: "GB00BD3RZ582", costPence: 50500, gainPence: 99500, distributionPence: 1000 },
          ],
        },
      },
    });
    expect(rows[2]?.fundTaxes?.a).toMatchObject({ costPence: 0, distributionPence: 750, gainPence: 98500 });
  });
  it.each([
    ["one exemption across two gains", "person", 2500, 2500, 480],
    ["separate exemptions for two people", "partner", 2500, 2500, 0],
    ["same-year loss offsets another sale", "person", 0, 6000, 240],
  ] as const)("%s", (_, owner, a, b, expected) => {
    const rows = projectHousehold({
      ...base,
      accounts: [position("a", "person", a), position("b", owner, b), account("bank", 1000)],
      withdrawalOrder: ["a", "b", "bank"],
      annualSpending: 120000,
      endDate: feb,
    });
    expect(rows.at(-1)).toMatchObject({ tax: expected, balances: { a: 0, b: 0, bank: 1000 - expected } });
  });
  it("finds a funded earlier stop when an extra pay month increases capital gains tax", () => {
    const fund = position("a", "person", 0);
    fund.fundTax.retirementIncomePence = 0;
    const plan = {
      ...base,
      accounts: [fund, account("bank", 470)],
      withdrawalOrder: ["a", "bank"],
      annualSpending: 0,
      flows: [{ date: feb, amount: -5000, label: "Final payment" }],
    };
    // £50k income leaves £270 in the basic band. £55k leaves none.
    expect(projectHousehold(plan)[1]?.tax).toBeCloseTo(463.8);
    expect(projectHousehold({ ...plan, retirementDate: mar })[1]?.tax).toBe(480);
    expect(earliestRetirement(plan)).toBe(feb);
  });
  it("pools the same share class across brokers before a disposal and preserves basis", () => {
    const plan = {
      ...base,
      accounts: [
        position("first", "person", 0, "GB00BD3RZ582"),
        position("next", "person", 5000, "GB00BD3RZ582"),
        account("bank", 1000),
      ],
      withdrawalOrder: ["first", "next", "bank"],
      annualSpending: 60000,
      endDate: mar,
    };
    const rows = projectHousehold(plan);
    expect(rows[1]).toMatchObject({
      tax: 0,
      fundTaxes: { first: { gainPence: 250000 }, next: { costPence: 250000 } },
    });
    expect(rows[2]).toMatchObject({ tax: 480, balances: { bank: 520 } });
  });
  it("charges one dividend allowance and sells from the next fund to pay a joint bill", () => {
    const a = position("first", "person", 5000),
      b = position("next", "person", 5000);
    const funds = [a, b].map((f) => ({ ...f, fundTax: { ...f.fundTax, incomeYield: 0.72 } }));
    // £300 per fund less the single £500 allowance, taxed at 33.75% for 2025-26.
    const rows = projectHousehold({
      ...base,
      accounts: funds,
      withdrawalOrder: ["first", "next"],
      annualSpending: 60000,
      endDate: feb,
    });
    expect(rows[1]).toMatchObject({ tax: 33.75, balances: { first: 0, next: 4966.25 } });
  });

  it("carries a prior loss across providers, preserving the annual exemption", () => {
    const may = "2026-05-01";
    const rows = projectHousehold({
      ...base,
      accounts: [position("a", "person", 6000), position("b", "person", 0), account("bank", 1000)],
      withdrawalOrder: ["a", "b", "bank"],
      annualSpending: 0,
      endDate: may,
      periods: [
        { date: feb, flows: [], spending: 5000 },
        { date: may, flows: [], spending: 5000 },
      ],
    });
    // £5,000 gain less £3,000 exemption and £1,000 previous loss.
    expect(rows.at(-1)).toMatchObject({ tax: 240, balances: { a: 0, b: 0, bank: 760 } });
  });
  it("uses the investor's own stop date when their partner continues working", () => {
    const fund = position("a", "person", 0);
    fund.fundTax.retirementIncomePence = 0;
    const may = "2026-05-01";
    const rows = projectHousehold({
      ...base,
      retirementDate: "2030-01-01",
      work: [
        { memberId: "person", startDate, endDate: feb, annualNetPay: 0, annualPension: 0 },
        { memberId: "partner", startDate, annualNetPay: 0, annualPension: 0 },
      ],
      accounts: [fund, account("bank", 1000)],
      withdrawalOrder: ["a", "bank"],
      annualSpending: 0,
      endDate: may,
      periods: [{ date: may, flows: [], spending: 5000 }],
    });
    expect(rows.at(-1)).toMatchObject({ tax: 360, balances: { a: 0, bank: 640 } });
  });
});

it("uses the underlying investments across wrappers and preserves cash during a market crash", () => {
  const accounts: PlanAccount[] = [
    { ...account("isa", 700, "isa"), assetClass: "stocks" },
    { ...account("work", 300, "pension"), assetClass: "bonds" },
    { ...account("reserve", 200, "pension"), assetClass: "cash" },
    account("bank", 500), account("house", 2000, "property"), account("loan", 300, "debt"),
  ];
  expect(investmentMix(accounts)).toEqual({stockPercent: 70, coverage: 1});
  expect(investmentMix([account("unclassified", 500, "isa")]).stockPercent).toBeUndefined();
  const [, first] = projectHousehold({ ...base, accounts, annualSpending: 0, endDate: feb,
    monthlyRealReturns: [-0.5], preserveCashReturns: true });
  expect(first?.balances).toMatchObject({ isa: 350, work: 150, reserve: 200, bank: 500, house: 2000 });
});

it.each([-1.2, -1200])("applies a mortgage interest credit of %s to cash only", mortgageInterest => {
  const rows = projectHousehold({
    ...base,
    annualSpending: 0,
    accounts: [account("bank", 2000), account("loan", -1200, "debt")],
    flows: [{ date: feb, label: "Mortgage", debtId: "loan", principal: 1200,
      amount: -(1200 + mortgageInterest), mortgageInterest }],
  });
  expect(rows[1]?.balances).toEqual({ bank: 800 - mortgageInterest, loan: 0 });
  expect(rows[1]?.interest).toBe(mortgageInterest);
});

it("keeps a fee between instalments separate from the outstanding loan", () => {
  const rows = projectHousehold({
    ...base, annualSpending: 0,
    accounts: [account("bank", 200), account("loan", -1200, "debt")],
    flows: [{ date: feb, label: "Fee", debtId: "loan", amount: -15, fees: 15 }],
  });
  expect(rows[1]?.balances).toEqual({ bank: 185, loan: -1200 });
  expect(rows[1]?.fees).toBe(15);
});

it("matches only actual instalments before the earnings cutoff within a statement", () => {
  const [, row] = projectHousehold({
    ...base,
    accounts: [account("bank", 200), account("loan", -100, "debt")],
    periods: [{
      date: feb,
      coverInstalmentsUntil: "2026-01-20",
      flows: [
        { date: "2026-01-15", label: "Repair", amount: -10 },
        { date: "2026-01-19", label: "Mortgage", debtId: "loan", principal: 80, amount: -90 },
        { date: "2026-01-20", label: "Final", debtId: "loan", principal: 20, amount: -25 },
      ],
    }],
  });
  expect(row).toMatchObject({
    earnings: 0, ledger: { netIncome: 90 }, instalments: 115, spending: 100, shortfall: 0, balances: { bank: 65, loan: 0 },
  });
});

it("uses the active order for surplus unless the comparison fixes its destination", () => {
  const plan = {
    ...base, retirementDate: "2026-03-15", annualSpending: 0,
    accounts: [account("bank", 500), account("isa", 500, "isa")],
    preRetirementOrder: ["bank", "isa"], withdrawalOrder: ["isa", "bank"],
    periods: [
      { date: "2026-03-10", flows: [], spending: 20 },
      { date: "2026-04-10", flows: [
        { date: "2026-03-14", amount: -50, label: "Before" },
        { date: "2026-03-15", amount: -30, label: "At retirement" },
      ], netIncome: 80, surplusIncome: "save" as const },
    ],
  };
  const rows = projectHousehold(plan);
  expect(rows[1]?.withdrawals).toEqual({ bank: 20 });
  expect(rows[2]?.withdrawals).toEqual({ bank: 50, isa: 30 });
  expect(rows[2]?.balances).toEqual({ bank: 430, isa: 550 });
  const fixed = projectHousehold({ ...plan, surplusIncomeOrder: ["bank", "isa"] });
  expect(fixed[2]?.balances).toEqual({ bank: 510, isa: 470 });
});

it("uses an exact flat quote or solves the quoted tax before committing a draw", () => {
  const plan = { ...base, endDate: feb, accounts: [account("bank", 1000)] };
  const flat = projectHousehold(plan, () => 0);
  expect(flat[1]?.withdrawals.bank).toBe(100);
  const committed: number[] = [];
  const adjusted = projectHousehold(plan, (_account, _date, gross, commit) => {
    if (commit) committed.push(gross);
    return Math.max(0, gross - 40) * 0.2;
  });
  expect(committed).toHaveLength(1);
  expect(committed[0]).toBeCloseTo(115, 7);
  expect(adjusted[1]?.balances.bank).toBeCloseTo(885, 7);
});

it("reserves an explicit surplus order for statements on or after retirement", () => {
  const rows = projectHousehold({
    ...base, annualSpending: 0, retirementDate: mar,
    accounts: [account("bank", 0), account("isa", 0, "isa")],
    surplusIncomeOrder: ["isa", "bank"],
    periods: [
      { date: feb, flows: [], netIncome: 20 },
      { date: mar, flows: [], netIncome: 30 },
    ],
  });
  expect(rows[2]?.balances).toEqual({ bank: 20, isa: 30 });
});

it("bounds a non-converging tax quote without committing a speculative draw", () => {
  const plan = { ...base, annualSpending: 12, accounts: [account("bank", 100000)] };
  const rows = projectHousehold(plan, (_a, _date, gross) => gross);
  expect(rows[1]?.withdrawals).toEqual({});
  expect(rows[1]?.shortfall).toBe(1);
  expect(() => projectHousehold(plan, (_a, _date, gross) => gross * 0.999)).toThrow(/did not converge/);
});
