import { differenceInCalendarMonths, parseISO } from "date-fns";
import { sumAmounts } from "finance-money";
import type { HouseholdMonth, HouseholdPlan, PlanAccount, StatementPeriod } from "./household";
import { canDraw } from "./householdLedger";

export type SavingTarget = {
  id: string;
  cost: number;
  from?: string;
  until?: string;
  /** Remaining subscription room after existing subscriptions, by April tax year. */
  isa?: { owner: string; room: Record<number, number> };
  /** A partial payment could cross a different tax band. Relief amounts are monthly. */
  pension?: {
    memberId: string;
    gross: number;
    until?: string;
    /** Only resume a quote for the same pay and pension after a break. */
    payroll?: { annualNetPay: number; annualPension: number };
    excludedYears?: number[];
    /** For personal contributions, the payroll used to calculate relief. */
    workplaceId?: string;
    /** Annual salary forgone, excluding any employer match. */
    sacrifice?: number;
    providerRelief?: number;
    claimedRelief?: number;
    requiresWorkplace?: boolean;
  };
};
export type MonthlySavingPolicy = {
  start: string;
  cashIds: string[];
  budget: number;
  reserve: number;
  targets: SavingTarget[];
};

export function reserveCash(plan: HouseholdPlan, ids: string[]) {
  return plan.accounts.filter(a => ids.includes(a.id) && a.kind === "cash" &&
    canDraw(a, plan.startDate) && !a.feeRate && !a.taxRate && !a.excludeFromFi);
}

// Month-only plans treat April as the first payroll of the new year.
export const subscriptionYear = (date: string, dated = false) =>
  Number(date.slice(0, 4)) - Number(date.slice(5) < (dated ? "04-06" : "04"));

const pennies = (amount: number) => Math.floor(Math.max(0, amount) * 100 + 1e-7) / 100;

function spareCash(row: HouseholdMonth, opening: HouseholdMonth["balances"], cash: PlanAccount[], policy: MonthlySavingPolicy) {
  let balance = 0, growth = 0;
  for (const { id } of cash) {
    balance += row.balances[id] ?? 0;
    growth += (row.balances[id] ?? 0) - (opening[id] ?? 0) - (row.returns[id] ?? 0);
  }
  // Exclude windfalls and transfers back from investments. Reserve existing
  // contributions even when a receipt happens to cover them in the same month.
  const bills = row.ledger.movements.reduce((n, m) =>
    m.kind === "payment" || m.kind === "instalment" ? n - m.amount : n, 0);
  const commitments = Object.entries(row.transfers).reduce((n, [id, amount]) =>
    amount > 0 && !cash.some(a => a.id === id) ? n + amount : n, 0);
  const spare = pennies(Math.min(growth, row.earnings - row.spending - bills - commitments));
  const available = pennies(Math.min(spare, balance - policy.reserve));
  return { available, spare };
}

function payrollFits(plan: HouseholdPlan, target: SavingTarget, date: string, index: number) {
  const { pension, cost, id } = target;
  if (!pension || (pension.until && date >= pension.until)) return false;
  if (pension.excludedYears?.includes(subscriptionYear(date, !!plan.periods))) return false;
  const { payroll } = pension;
  return plan.work.some(w => {
    if (w.memberId !== pension.memberId || w.pensionAccountId !== (pension.workplaceId ?? id)) return false;
    if (!dueInMonth({ from: w.startDate, until: w.endDate }, date)) return false;
    const pay = w.monthlyNetPay?.[index] ?? w.annualNetPay / 12;
    if (payroll && (w.annualNetPay !== payroll.annualNetPay || w.annualPension !== payroll.annualPension ||
      Math.round(pay * 100) !== Math.round(payroll.annualNetPay * 100 / 12))) return false;
    return pay >= cost;
  });
}

export function dueInMonth(target: Pick<SavingTarget,"from"|"until">, date:string) {
  const month=date.slice(0,7);
  return (!target.from || target.from.slice(0,7)<=month) && (!target.until || month<target.until.slice(0,7));
}

function contribution(plan: HouseholdPlan, used: Map<string, number>, target: SavingTarget,
  row: HouseholdMonth, index: number, available: number) {
  const quote=target.pension;
  if (quote?.requiresWorkplace && !row.saving?.costs[quote.workplaceId ?? ""]) return 0;
  if (!dueInMonth(target,row.date)) return 0;
  const { id, cost, isa, pension } = target;
  if (pension) return available >= cost && payrollFits(plan, target, row.date, index) ? cost : 0;
  const amount = Math.min(available, cost);
  if (isa) {
    const year = subscriptionYear(row.date, !!plan.periods);
    const key = `${year}:${isa.owner}`;
    const paid = used.get(key) ?? 0;
    const payment = pennies(Math.min(amount, (isa.room[year] ?? 0) - paid));
    used.set(key, paid + payment);
    return payment;
  }
  return plan.accounts.find(a=>a.id===id)?.isMortgage
    ? pennies(Math.min(amount, -(row.balances[id] ?? 0))) : amount;
}

function validTarget(accounts: PlanAccount[], target: SavingTarget) {
  const a = accounts.find(account => account.id === target.id);
  if (!a || !Number.isFinite(target.cost) || target.cost <= 0) return false;
  if (target.isa) return a.kind === "isa" && !target.pension;
  if (target.pension) return a.kind === "pension" && Number.isFinite(target.pension.gross) && target.pension.gross > 0;
  return a.kind === "debt" && a.isMortgage || a.kind === "taxable" && a.fundTax;
}

function debitCash(row: HouseholdMonth, cash: PlanAccount[], amount: number,
  debit: (id: string, amount: number) => void) {
  let remaining = amount;
  for (const source of cash) {
    const part = Math.min(remaining, Math.max(0, row.balances[source.id] ?? 0));
    if (part > 0) debit(source.id, part);
    remaining -= part;
    if (remaining <= 0) break;
  }
}

// Each replay needs fresh allowance counters, even for repeated runs of the same plan.
export function monthlySaver(plan: HouseholdPlan, policy: MonthlySavingPolicy) {
  const cash = reserveCash(plan, policy.cashIds);
  const used = new Map<string, number>();
  if (!policy.targets.every(t => validTarget(plan.accounts,t)))
    throw new Error("Invalid monthly saving destination");
  return (row: HouseholdMonth, opening: HouseholdMonth["balances"], index: number,
    debit: (id: string, amount: number) => void, invest: (id: string, cost: number, gross: number) => void) => {
    if (row.date < policy.start || row.shortfall || !cash.length) return;
    let { available, spare } = spareCash(row, opening, cash, policy);
    const costs: Record<string, number> = {};
    row.saving = { spare, reserved: pennies(spare - available), costs };
    available = Math.min(available, policy.budget);
    for (const target of policy.targets) {
      if (available < 0.005) break;
      const { id, pension } = target;
      const amount = contribution(plan, used, target, row, index, available);
      if (amount <= 0) continue;
      debitCash(row, cash, amount, debit);
      invest(id, amount, pension?.gross ?? amount);
      costs[id] = amount;
      available = pennies(available - amount);
    }
  };
}

// Derive the lender's rate from the original schedule. Keep scheduled bills
// separate from the extra principal paid once on each statement date.
export function adjustLoan(periods: StatementPeriod[], account: PlanAccount) {
  let balance = -account.balance;
  return periods.map((p) => ({
    ...p,
    flows: p.flows.map((f) => {
      if (f.debtId !== account.id || balance <= 0) return f;
      const interest = f.mortgageInterest ?? Math.max(0, sumAmounts(-f.amount, -(f.principal ?? 0), -(f.fees ?? 0)));
      const monthlyRate = interest / balance;
      balance -= f.principal ?? 0;
      return {
        ...f,
        mortgageInterest: undefined,
        overpayment: { monthlyRate, extra: 0 },
      };
    }),
  }));
}

// Preserve the lender's scheduled payment. The engine charges each period's
// interest on the remaining principal, even after overpayments stop.
export function mortgagePath(
  plan: HouseholdPlan,
  account: PlanAccount,
  costs?: Map<string, number>,
) {
  let balance = -account.balance;
  if (plan.periods && !costs) {
    if (!plan.periods.some(p => p.flows.some(f => f.debtId === account.id))) return null;
    return { ...plan, periods: adjustLoan(plan.periods, account) };
  }
  let previous = plan.startDate;
  let matched = false;
  const flows = plan.flows
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .map((f) => {
      if (f.debtId !== account.id || balance <= 0) return f;
      const months = differenceInCalendarMonths(parseISO(f.date), parseISO(previous));
      balance /= (1 + plan.annualInflation) ** (months / 12);
      const principal = f.principal ?? 0;
      const rate = Math.max(0, -f.amount - principal - (f.fees ?? 0)) / balance;
      balance -= principal;
      previous = f.date;
      const extra = costs?.get(f.date.slice(0, 7)) ?? 0;
      matched ||= !costs || extra > 0;
      return { ...f, overpayment: { monthlyRate: rate, extra } };
    });
  return matched ? { ...plan, flows } : null;
}
