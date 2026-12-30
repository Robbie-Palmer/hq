import { parameters } from "../../../scripts/testing/financeProperties";
import { reconcilePayPeriod } from "../src/ledger";
import fc from "fast-check";
import { expect, it } from "vitest";
import {
  earliestRetirement, householdFundingTest, type HouseholdPlan, type HouseholdMonth,
  projectHousehold, retirementLedger, simulateHousehold,
} from "../src";

import {
  account, date, type Example, type Generated, household, money, planFor, rate, startDate, timing,
} from "./generatedHousehold";

const months = [1, 2, 3, 4, 5, 6];

// Full sign-off also runs the regular suite with the larger fuzz sample.
const householdOptions = parameters.numRuns > 100 ? { timeout: 180_000 } : {};

it.each([
  [99.995001, true], [99.995, false], [99.994999, false],
] as const)("checks half-penny funding boundaries with a balance of %s", (cash, funded) => {
  const plan = planFor({ cash, pot: 0, budget: 100, salary: 100, pension: 0, growth: 0,
    stop: 1, tax: 0, unlock: 7 });
  plan.endDate = date(1);
  const exact = projectHousehold(plan);
  expect(exact[1]?.shortfall).toBeCloseTo(100 - cash, 9);
  expect(simulateHousehold(plan)[1]?.shortfall).toBeCloseTo(exact[1]?.shortfall ?? -1, 9);
  expect(householdFundingTest(plan, "simulation")({})).toBe(funded);
  expect(earliestRetirement(plan)).toBe(funded ? date(1) : null);
});

// Independent cash budget. No production posting, withdrawal or date helpers.
it("funds bills from pay, savings, unlocked pension and finally credit in that order", householdOptions, () => {
  fc.assert(fc.property(household, money, (e, transfer) => {
    const plan = planFor(e);
    plan.shortfallBorrowingRate = 0.07;
    plan.flows = months.map(i => ({
      label: "Save", fromAccountId: "bank", accountId: "pot", date: date(i),
      amount: transfer, untilRetirement: true,
    }));
    const rows = projectHousehold(plan);
    checkBudget(e, transfer, rows);
    checkBudget(e, transfer, simulateHousehold(plan));
  }), parameters);
});

function checkBudget(e: Example, transfer: number, rows: ReturnType<typeof projectHousehold>) {
  let { cash, pot } = e;
  let debt = 0;
  let capital = cash + pot;
  for (const i of months) {
    const row = rows[i];
    if (!row) throw new Error("Missing monthly statement");
    if (i === e.stop) capital = cash + pot - debt;
    const working = i < e.stop;
    const pay = working ? e.salary : 0;
    const saved = working ? Math.min(cash + pay, transfer) : 0;
    pot = pot * (1 + e.growth) ** (1 / 12) + saved + (working ? e.pension : 0);
    const remaining = cash + pay - saved - e.budget;
    cash = Math.max(0, remaining);
    const need = Math.max(0, -remaining);
    const draw = i < e.unlock ? 0 : Math.min(pot, need / (0.99 - e.tax));
    pot -= draw;
    const gap = need - draw * (0.99 - e.tax);
    debt = debt * 1.07 ** (1 / 12) + gap;
    expect(row.balances.bank).toBeCloseTo(cash, 6);
    expect(row.balances.pot).toBeCloseTo(pot, 6);
    expect(row.shortfall).toBeCloseTo(gap, 6);
    expect(row.tax).toBeCloseTo(draw * e.tax, 6);
    expect(row.fees).toBeCloseTo(draw * 0.01, 6);
    expect(row.netWorth).toBeCloseTo(cash + pot - debt, 6);
  }
  if (e.stop <= 6)
    expect(retirementLedger(planFor(e), rows).startingPortfolio).toBeCloseTo(capital, 6);
}

it("finds the first affordable stop by comparison with every full projection", householdOptions, () => {
  fc.assert(fc.property(household, timing, fc.integer({ min: -5000, max: 5000 }),
    fc.boolean(), fc.boolean(), (e, when, amount, shock, untilRetirement) => {
    const plan = planFor(e);
    if (shock) plan.retirementShock = -0.3;
    plan.flows = [{ date: date(when), amount, label: "Bill or receipt", untilRetirement }];
    const funded = householdFundingTest(plan);
    const candidates = months.map(date).filter(d => d >= date(e.stop));
    const affordable = candidates.filter(retirementDate => {
      const rows = projectHousehold({ ...plan, retirementDate });
      const covered = rows.every(row => row.shortfall < 0.005);
      expect(funded({ retirementDate })).toBe(covered);
      return covered;
    });
    expect(earliestRetirement(plan, date(e.stop))).toBe(affordable[0] ?? null);
  }), parameters);
});

it("coasts without drawing on investments or saving payments after payoff", () => {
  fc.assert(fc.property(household, money, money, (e, debt, principal) => {
    const plan = planFor(e);
    plan.retirementDate = date(7);
    plan.accounts = [
      { ...account("pot", "pension", e.pot), accessibleFrom: null },
      { ...account("loan", "debt", -debt), isMortgage: true },
    ];
    plan.work = [{ startDate, annualNetPay: e.budget * 12, annualPension: 0,
      pauseSaving: true, coverInstalments: true }];
    plan.flows = months.map(i => ({
      label: "Loan", date: date(i), amount: -(principal + 3), fees: 1, principal, debtId: "loan",
    }));
    for (const row of projectHousehold(plan).slice(1)) {
      const due = debt > 0 ? Math.min(debt, principal) + 3 : 0;
      debt = Math.max(0, debt - principal);
      expect(row.earnings).toBeCloseTo(e.budget + due, 6);
      expect(row.shortfall).toBeCloseTo(0, 6);
      expect(row.unallocated).toBeCloseTo(0, 6);
      expect(row.netWorth).toBeCloseTo(e.pot - debt, 6);
    }
  }), parameters);
});

// Final payment schedules are expressed to pennies. A binary rounding
// residual must never trigger another month of interest or fees.
it("closes a loan exactly after the last scheduled penny", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 100_000 }), (pence) => {
    const plan = planFor({ cash: 10_000, budget: 0, pot: 0, growth: 0, pension: 0,
      salary: 0, tax: 0, unlock: 7, stop: 1 });
    plan.accounts.push({ ...account("loan", "debt", -(3 * pence) / 100), isMortgage: true });
    plan.flows = months.map(i => ({
      date: date(i), debtId: "loan", amount: -(pence + 100) / 100,
      principal: pence / 100, label: "Mortgage",
    }));
    const rows = projectHousehold(plan);
    expect(rows[3]?.balances.loan).toBe(0);
    expect(rows[4]?.instalments ?? 0).toBe(0);
    expect(rows.at(-1)?.netWorth).toBeCloseTo(9997 - (3 * pence) / 100, 6);
  }), { ...parameters, examples: [[17_940]] });
});

const sum = (values: Record<string, number>) => Object.values(values).reduce((n, v) => n + v, 0);

// Replay projected cash through the historical reconciler. Interest on
// outstanding borrowing belongs with returns, new credit with funding.
function verifyPayPeriod(
  previous: HouseholdMonth,
  row: HouseholdMonth,
  input: { annualRealReturn: number; borrowing?: number; income: number; charges: number },
) {
  const { annualRealReturn, borrowing, income, charges } = input;
  const credit = borrowing == null ? 0 : row.shortfall;
  const net = sum(row.deposits) - sum(row.withdrawals) + sum(row.transfers) - credit;
  const history = reconcilePayPeriod({
    openingNetWorth: previous.netWorth, closingNetWorth: row.netWorth, income,
  }, [
    { kind: "personalSaving", amount: net },
    { kind: "debtPrincipal", amount: row.principal.loan ?? 0 },
  ], "recorded-flows");
  const invested = (previous.balances.isa ?? 0) + (previous.balances.p ?? 0);
  const growth = invested * ((1 + annualRealReturn) ** (1 / 12) - 1);
  const interest = (previous.shortfallDebt ?? 0) * ((1 + (borrowing ?? 0)) ** (1 / 12) - 1);
  const bills = row.date <= date(2) ? 150 : 100;
  expect(history.valuationGain, row.date).toBeCloseTo(growth - interest, 6);
  expect(history.currentExpenditure, row.date).toBeCloseTo(
    bills + charges - (row.shortfall - credit), 6,
  );
}

const year = fc.record({
  cash: fc.oneof(fc.constantFrom(0, 250, 1500), money),
  annualRealReturn: fc.oneof(fc.constantFrom(-0.12, 0, 0.08), rate),
  stop: fc.integer({ min: 1, max: 12 }),
  firstStop: timing,
  access: fc.option(fc.integer({ min: 1, max: 12 }).map(date)),
  borrowing: fc.option(fc.constantFrom(0, 0.07, 0.15), { nil: undefined }),
  property: money,
});

function verifyYear(rows: HouseholdMonth[], input: Generated<typeof year>) {
  const { cash, annualRealReturn, stop, firstStop, access, borrowing } = input;
  expect(rows).toHaveLength(13);
  for (const [index, row] of rows.slice(1).entries()) {
    const i = index + 1;
    const first = Number(i < stop && i < firstStop);
    const second = Number(i < stop);
    const salary = first * 200 + second * 100;
    const pension = first * 10 + second * 20;
    expect([row.earnings, row.pensionContributions]).toEqual([salary, pension]);
    expect(row.property).toBe(input.property);
    const draw = row.withdrawals.p ?? 0;
    if (!access || row.date < access) expect(draw).toBe(0);
    const fee = i === 1 ? Math.min(1, (cash + salary) / 51) : 0;
    expect(row.fees).toBeCloseTo(fee + draw * 0.01, 6);
    expect(row.tax).toBeCloseTo(draw * 0.2, 6);
    const previous = rows[index];
    if (!previous) throw new Error("Missing opening balances");
    verifyPayPeriod(previous, row, { annualRealReturn, borrowing,
      income: salary + pension, charges: fee + draw * 0.21 });
  }
}

// Two earners, a transfer with a fee, and two mortgage instalments.
// Replay the projected movements as historical observations for the full year.
it("reconciles household pay, capital flows and returns with history", householdOptions, () => {
  fc.assert(fc.property(year, input => {
    const { cash, annualRealReturn, stop, firstStop, access, borrowing, property } = input;
    const plan: HouseholdPlan = {
      startDate, endDate: "2028-01-01", retirementDate: date(stop), shortfallBorrowingRate: borrowing,
      annualSpending: 1200, annualInflation: 0, withdrawalRate: 0.04,
      accounts: [
        account("bank", "cash", cash),
        { ...account("isa", "isa", 35), annualRealReturn },
        { ...account("p", "pension", 600), accessibleFrom: access, annualRealReturn, taxRate: 0.2, feeRate: 0.01 },
        account("home", "property", property),
        { ...account("loan", "debt", -70), isMortgage: true },
      ],
      withdrawalOrder: ["bank", "isa", "p"],
      work: [
        { memberId: "one", startDate, endDate: date(firstStop), annualNetPay: 2400, annualPension: 120 },
        { memberId: "two", startDate, annualNetPay: 1200, annualPension: 240 },
      ],
      flows: [
        { date: date(1), label: "Invest", amount: 50, fromAccountId: "bank", accountId: "isa", fees: 1 },
        ...[1, 2].map(i => ({ date: date(i), label: "Mortgage", debtId: "loan", amount: -50, principal: 35 })),
      ],
    };
    verifyYear(projectHousehold(plan), input);
  }), parameters);
});

it("caps a debt transfer at the available cash and outstanding principal", () => {
  fc.assert(fc.property(household, money, money, (e, debt, floor) => {
    const row = projectHousehold({
      ...planFor(e), endDate: date(1), work: [], annualSpending: 0,
      accounts: [account("bank", "cash", e.cash), account("card", "debt", -debt)],
      flows: [{ date: date(1), label: "Card", fromAccountId: "bank", accountId: "card",
        debtId: "card", amount: 0, minimumPayment: { floor, percentOfBalance: 0.1 } }],
    })[1];
    const paid = Math.min(debt, e.cash, Math.max(floor, debt / 10));
    expect(row?.balances.card).toBeCloseTo(paid - debt, 6);
    expect(row?.balances.bank).toBeCloseTo(e.cash - paid, 6);
    expect(row?.netWorth).toBeCloseTo(e.cash - debt, 6);
  }), parameters);
});
