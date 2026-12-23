import { Decimal, sumAmounts } from "finance-money";
import { closingBalance as accountBalance } from "./ledger";
import type { HouseholdMonth, HouseholdPlan, PlanAccount } from "./household";

/** Signed amounts in today's money. A transfer is the amount sent before fees. */
export type PostedFlow = {
  date: string;
  label: string;
  accountId?: string;
  debtId?: string;
  amount: number;
  fee?: number;
  tax?: number;
  kind: "rental" | "transfer" | "payment" | "receipt" | "instalment" | "release" | "booking";
};

export type MonthlyLedger = {
  movements: PostedFlow[];
  /** Part of the month's shortfall due before statement-day income arrives. */
  earlyShortfall?: number;
  /** New funding gaps already reflected in negative account balances. */
  bookingOverdraft?: number;
  pensionTransfers?: {from:string; to:string; sent:number; fee:number}[];
  firstDebit: Record<string, string>;
  withdrawalCosts: Record<string, { tax: number; fee: number }>;
  /** External income with no destination, distinct from unfulfilled transfers. */
  unpostedIncome: number;
  /** Expected net of both transfer legs after conversion, charges and housing settlements. */
  transferChange: number;
  netIncome: number;
};

function check(date: string, subject: string, actual: number, expected: number) {
  if (!Number.isFinite(actual - expected) || Math.abs(actual - expected) >= 0.005)
    throw new Error(`Household ledger cannot reconcile ${subject} on ${date}`);
}

/** Mortgage shortfall is distinct from the cash needed for costs or a replacement. */
export function propertySale(price: number, loan: number, fees: number, tax: number, replacement = 0) {
  const equity = sumAmounts(price, -loan);
  const proceeds = sumAmounts(equity, -fees, -tax, -replacement);
  return {
    price, loan, fees, tax, replacement, proceeds,
    negativeEquity: Math.max(0, -equity),
    cashRequired: Math.max(0, -proceeds),
    releasedCapital: Math.max(0, proceeds),
  };
}

export function canDraw(account: PlanAccount, date: string) {
  return account.kind !== "debt" &&
    (account.kind !== "property" || account.allowPropertyWithdrawals === true) &&
    account.accessibleFrom != null && account.accessibleFrom <= date;
}

function closingBalance(account: PlanAccount, opening: Record<string, number>, row: HouseholdMonth, sum: typeof sumAmounts) {
  const id = account.id;
  const draw = row.withdrawals[id] ?? 0;
  const first = row.ledger.firstDebit[id];
  const rolled = row.ledger.pensionTransfers?.find(t => t.from === id)?.sent ?? 0;
  const debited = draw > 0 || (account.kind !== "property" && (row.transfers[id] ?? 0) < -rolled);
  if ((first && !canDraw(account, first)) || (!first && debited))
    throw new Error(`Household ledger has an invalid debit on ${row.date}`);
  const balance = row.balances[id] ?? Number.NaN;
  check(row.date, "account balance", balance,
    accountBalance(opening[id] ?? 0, {
      deposits: row.deposits[id] ?? 0, returns: row.returns[id] ?? 0,
      principal: row.principal[id] ?? 0, transfers: row.transfers[id] ?? 0, withdrawals: draw,
    }, sum));
  return balance;
}

function reconcileAccounts(plan: HouseholdPlan, opening: Record<string, number>, row: HouseholdMonth, sum: typeof sumAmounts) {
  const { date, ledger } = row;
  let taxes = 0;
  let fees = 0;
  let accessible = 0;
  let closing = sum(-(row.shortfallDebt ?? 0), -(row.unfundedSales ?? 0));
  let transfers = 0;
  let netDraw = 0;
  for (const account of plan.accounts) {
    const { id } = account;
    const draw = row.withdrawals[id] ?? 0;
    const cost = ledger.withdrawalCosts[id];
    const movement = row.transfers[id] ?? 0;
    const balance = closingBalance(account, opening, row, sum);
    if (canDraw(account, date)) accessible = sum(accessible, balance);
    if (cost) {
      taxes = sum(taxes, cost.tax);
      fees = sum(fees, cost.fee);
    }
    netDraw = sum(netDraw, draw, -(row.deposits[id] ?? 0));
    transfers = sum(transfers, movement);
    closing = sum(closing, balance);
  }
  check(date, "internal transfers", transfers, ledger.transferChange);
  check(date, "net worth", row.netWorth, closing);
  check(date, "accessible capital", row.accessible, accessible);
  check(date, "balance categories", closing, sum(row.accessible, row.restrictedPension, row.restrictedOther, row.property, row.liabilities));
  return { netDraw: sum(netDraw, -taxes, -fees), taxes, fees };
}

/** Verify both the source of funding and the change in each account, before display. */
export function reconcileMonth(
  plan: HouseholdPlan,
  opening: Record<string, number>,
  row: HouseholdMonth,
  openingDebt = 0,
  sum = sumAmounts,
) {
  const { date, ledger } = row;
  const outsideAccounts = sum(row.shortfall, -(ledger.bookingOverdraft ?? 0));
  if (plan.shortfallBorrowingRate != null) {
    check(date, "borrowing", row.shortfallDebt ?? Number.NaN, sum(openingDebt, outsideAccounts));
  }
  const totals = reconcileAccounts(plan, opening, row, sum);
  let { taxes, fees } = totals;
  if (date.slice(0, 7) >= plan.retirementDate.slice(0, 7)) {
    check(date, "employment income after retirement", row.earnings, 0);
    check(date, "workplace contributions after retirement", row.pensionContributions, 0);
  }
  let external = sum(row.earnings, row.pensionContributions, row.statePension ?? 0,
    ledger.netIncome, -ledger.unpostedIncome);
  for (const movement of ledger.movements) {
    taxes = sum(taxes, movement.tax ?? 0);
    fees = sum(fees, movement.fee ?? 0);
    // Positive releases are internal transfers. A deficit is paid via withdrawals.
    if (movement.kind !== "transfer" && (movement.kind !== "release" || movement.amount < 0))
      external = sum(external, movement.amount);
  }
  for (const release of row.releases ?? []) {
    fees = sum(fees, release.fees);
    taxes = sum(taxes, release.tax);
  }
  check(date, "tax", row.tax, taxes);
  check(date, "fees", row.fees, fees);
  check(date, "spending and income", sum(totals.netDraw, external, outsideAccounts), row.spending);
}

/** Signed financial balances less any borrowing outside the accounts. */
export function financialCapital(
  balances: Readonly<Record<string, number>>,
  ids: readonly string[],
  shortfallDebt = 0,
) {
  return sumAmounts(-shortfallDebt, ...ids.map(id => balances[id] ?? 0));
}

/** Stock before the first retirement month, then flows only within retirement. */
export function retirementLedger(plan: HouseholdPlan, rows: readonly HouseholdMonth[]) {
  const stop = plan.retirementDate.slice(0, 7);
  const opening = rows.findLast(r => r.date.slice(0, 7) < stop);
  // Housing is budgeted via future instalments. All other outstanding
  // borrowing reduces financial wealth, including earlier spending gaps.
  const ids = plan.accounts.filter(a => !a.isMortgage && a.kind !== "property" && !a.excludeFromFi)
    .map(a => a.id);
  const initial = opening?.balances ?? Object.fromEntries(plan.accounts.map(a => [a.id, a.balance]));
  const startingPortfolio = financialCapital(initial, ids, opening?.shortfallDebt);
  const months = rows.filter(r => !r.openingSnapshot && r.date.slice(0, 7) >= stop);
  return { startingPortfolio, months, grossWithdrawals: grossWithdrawals(months) };
}

export function grossWithdrawals(rows: readonly HouseholdMonth[]) {
  let total = new Decimal(0);
  for (const row of rows) {
    for (const amount of Object.values(row.withdrawals)) total = total.plus(amount);
  }
  return total.toNumber();
}
