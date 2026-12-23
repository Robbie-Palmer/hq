import { format, parseISO, subMonths } from "date-fns";
import { minorUnits } from "finance-money";
import {
  type PlanAccount,
  type PlanFlow,
  pensionBridge,
  type StatementPeriod,
} from "finance-portfolio";
import { ukTaxYearForDate } from "finance-tax-rules/historical-salary";
import type { SavingScenario } from "personal-finance-contracts/planner-drafts";
import { checkpoint, type Progress } from "./comparisonProgress";
import { roundMoney } from "./mortgageInvestmentSimulation";
import { taxYearSalary } from "./nextSaving";
import type { SalaryHistoryRecord } from "./salaryHistory";
import {
  atTarget,
  firstSavingDate,
  plannedDeposits,
  type SavingPlan,
} from "./savingPlan";
import { type SacrificeOffer, sacrificeQuote } from "./savingTradeoffs";

const month = (date: string) => date.slice(0, 7);
export type PathInput = {
  plan: SavingPlan;
  scenario: SavingScenario;
  offer: SacrificeOffer;
  history: SalaryHistoryRecord[];
  accounts: PlanAccount[];
  cappedLoans: Set<string>;
};

// Monthly statements start at the forecast, but regular pay may predate
// both the forecast and the first extra contribution in this tax year.
function regularPayroll(input: PathInput, year: string, lastPay: string) {
  const { offer, scenario: s } = input;
  const current = year === ukTaxYearForDate(offer.date);
  const last = parseISO(lastPay);
  let pays = 1;
  while (
    pays < 12 &&
    ukTaxYearForDate(format(subMonths(last, pays), "yyyy-MM-dd")) === year
  )
    pays++;
  const salaryCutoff = pays < 12 ? lastPay : undefined;
  const salary = current
    ? taxYearSalary(offer, input.history, salaryCutoff)
    : null;
  const earned = (annual: number) => roundMoney((annual * pays) / 12);
  const employee = earned(salary?.employee ?? offer.employee);
  const employer = earned(offer.employer);
  const remaining = input.plan.working.filter(
    (p) =>
      p.date > s.allowanceDate &&
      p.date <= lastPay &&
      ukTaxYearForDate(p.date) === year,
  ).length;
  const pension =
    current && s.pensionPaid != null
      ? s.pensionPaid + ((offer.employee + offer.employer) * remaining) / 12
      : employee + employer;
  return {
    gross: earned(salary?.gross ?? offer.gross),
    employee,
    employer,
    pension,
    dated: !!salary,
  };
}

function quoteYear(input: PathInput, year: string, dates: string[]) {
  const { scenario: s, offer } = input;
  const current = year === ukTaxYearForDate(offer.date);
  const regular = regularPayroll(input, year, dates.at(-1) ?? offer.date);
  const count = dates.length;
  const full = sacrificeQuote(
    {
      ...offer,
      isaUsed: 0,
      employeeBasis: s.tiers.length ? "gross-pay" : offer.employeeBasis,
      policy: s.tiers.length
        ? {
            kind: "matching",
            basis: "gross-pay",
            tiers: s.tiers,
            schemeMinimumRateBasisPoints: 0,
          }
        : offer.policy,
    },
    s.annualExtra,
  );
  if (!full)
    throw new Error("Check the gross salary, pension match and contribution.");
  const extra = roundMoney((s.annualExtra * count) / 12);
  // Price the affected pays together against this year's total income. Tiers
  // apply to the new regular pay, not the blended salary before the raise.
  const base = {
    ...offer,
    gross: regular.gross,
    employee: regular.employee,
    employer: regular.employer,
    policy: undefined,
    employerMatch: 0,
    isaUsed: current ? s.isaUsed : 0,
  };
  const pension = roundMoney((full.pension * count) / 12);
  const plannedPension = plannedDeposits(
    input.plan,
    year,
    s.allowanceDate,
    input.plan.ownedPensionIds,
  );
  const plannedIsa = plannedDeposits(
    input.plan,
    year,
    s.allowanceDate,
    input.plan.isaIds,
  );
  const quote = sacrificeQuote(
    base,
    extra,
    regular.pension + pension + plannedPension,
  );
  // Income tax depends on total earnings. NI is assessed on each changed
  // payslip at the regular monthly rate, even in a short working year.
  const niSaving = Math.round((full.niSavingPence * count) / 12);
  const cost = quote
    ? (minorUnits(extra) - quote.taxSavingPence - niSaving) / 100
    : 0;
  if (!quote || extra <= 0 || cost <= 0)
    throw new Error("Check the salary sacrifice amount.");
  return {
    year,
    dates,
    extra,
    pension,
    cost,
    isaRoom: roundMoney(quote.isaRoom - plannedIsa - cost),
    pensionRoom: quote.pensionRoom,
    dated: regular.dated,
  };
}

export function staleAllowances(
  allowanceDate: string,
  opening: string,
  today: string,
) {
  // Future valuations can only refresh from records available today.
  const through = opening < today ? opening : today;
  return (
    allowanceDate < through ||
    ukTaxYearForDate(allowanceDate) !== ukTaxYearForDate(today)
  );
}

export function savingYears(input: PathInput) {
  const { plan, scenario: s, offer } = input;
  if (staleAllowances(s.allowanceDate, plan.startDate, offer.date))
    throw new Error("Refresh the allowance figures for this tax year.");
  if (
    month(s.retirementDate) <= month(s.startDate) ||
    s.retirementDate > (plan.periods.at(-1)?.date ?? plan.startDate)
  )
    throw new Error(
      "Choose a retirement month after contributions start and within the plan.",
    );
  const dates = plan.working
    .map((p) => p.date)
    .filter((d) => d >= s.startDate && d > offer.date && d < s.retirementDate);
  if (!dates[0] || month(dates[0]) >= month(s.retirementDate))
    throw new Error("Allow at least one future pay before retiring.");
  const groups = Map.groupBy(dates, ukTaxYearForDate);
  return [...groups].map(([year, periods]) => quoteYear(input, year, periods));
}
type Years = ReturnType<typeof savingYears>;

function distribute(total: number, dates: string[], i: number) {
  const portion = (n: number) =>
    Math.round((minorUnits(total) * n) / dates.length);
  return (portion(i + 1) - portion(i)) / 100;
}

// Derive the lender's rate from the original schedule. Keep scheduled bills
// separate from the extra principal paid once on each statement date.
function adjustLoan(periods: StatementPeriod[], account: PlanAccount) {
  let balance = -account.balance;
  return periods.map((p) => ({
    ...p,
    flows: p.flows.map((f) => {
      if (f.debtId !== account.id || balance <= 0) return f;
      const monthlyRate = (f.mortgageInterest ?? 0) / balance;
      balance -= f.principal ?? 0;
      return {
        ...f,
        mortgageInterest: undefined,
        overpayment: { monthlyRate, extra: 0 },
      };
    }),
  }));
}

function paymentSchedule(years: Years, account: PlanAccount) {
  const payments = new Map<string, { cost: number; flow: PlanFlow }>();
  for (const year of years) {
    if (account.kind === "isa" && year.isaRoom < 0)
      return `ISA allowance exceeded in ${year.year}`;
    if (account.kind === "pension" && year.pensionRoom < 0)
      return `Pension allowance exceeded in ${year.year}`;
    year.dates.forEach((date, i) => {
      const cost = distribute(year.cost, year.dates, i);
      const base = { date, label: "Additional savings" };
      const amount =
        account.kind === "pension"
          ? distribute(year.pension, year.dates, i)
          : cost;
      const flow =
        account.kind === "debt"
          ? {
              ...base,
              debtId: account.id,
              amount: -cost,
              overpayment: { monthlyRate: 0, extra: 0 },
            }
          : { ...base, accountId: account.id, amount };
      payments.set(date, { cost, flow });
    });
  }
  return payments;
}

function mortgageStatements(plan: SavingPlan, account: PlanAccount) {
  const bills = plan.periods.flatMap((p) =>
    p.flows.filter((f) => f.debtId === account.id),
  );
  if (
    !bills.length ||
    account.balance >= 0 ||
    bills.some((f) => (f.mortgageInterest ?? 0) < 0)
  )
    return "A repayment schedule with non-negative interest is required.";
  return {
    periods: adjustLoan(plan.periods, account),
    working: adjustLoan(plan.working, account),
  };
}

export function applySavingPath(
  input: PathInput,
  years: Years,
  account: PlanAccount,
): SavingPlan | string {
  const { plan } = input;
  const loan = account.kind === "debt";
  if (loan && input.cappedLoans.has(account.id))
    return "Check early repayment charges before comparing this mortgage.";
  const payments = paymentSchedule(years, account);
  if (typeof payments === "string") return payments;
  const schedule = loan ? mortgageStatements(plan, account) : plan;
  if (typeof schedule === "string") return schedule;
  const { periods, working: statements } = schedule;
  return redirectPay(plan, statements, periods, payments, loan);
}

function redirectPay(
  plan: SavingPlan,
  statements: StatementPeriod[],
  periods: StatementPeriod[],
  payments: Map<string, { cost: number; flow: PlanFlow }>,
  loan: boolean,
) {
  const working = [];
  for (const [i, p] of statements.entries()) {
    const payment = payments.get(p.date);
    if (!payment) {
      working.push(p);
      continue;
    }
    const income = p.netIncome ?? 0;
    if (payment.cost > roundMoney(income - (periods[i]?.netIncome ?? 0)))
      return "Contribution exceeds take-home pay.";
    // An overpayment draws cash via the loan ledger. Other options redirect
    // net pay straight into the chosen account before same-day spending.
    const flows = loan
      ? [...p.flows, payment.flow]
      : [payment.flow, ...p.flows].sort((a, b) => a.date.localeCompare(b.date));
    working.push({
      ...p,
      netIncome: loan ? income : roundMoney(income - payment.cost),
      flows,
    });
  }
  return { ...plan, working, periods };
}

async function milestones(
  plan: SavingPlan,
  from: string,
  step: () => Promise<void>,
) {
  const full = await firstSavingDate(plan, step, false, from);
  const coast = await firstSavingDate(plan, step, true, from);
  const { gap, bridgeEnd } = pensionBridge(atTarget(plan));
  return { full, coast, bridge: { gap, bridgeEnd } };
}

export async function compareSavingPaths(
  input: PathInput,
  signal: AbortSignal,
  progress: Progress,
) {
  const { scenario, accounts } = input;
  const plan = { ...input.plan, retirementDate: scenario.retirementDate };
  const years = savingYears(input);
  const next = checkpoint(signal, progress);
  const rows = [];
  const unavailable: string[] = [];
  for (const [i, account] of [undefined, ...accounts].entries()) {
    const trial = account
      ? applySavingPath({ ...input, plan }, years, account)
      : plan;
    const label = account?.name ?? "Current plan";
    if (typeof trial === "string") {
      unavailable.push(`${label} · ${trial}`);
      continue;
    }
    const step = () => next(i, accounts.length + 1);
    const result = await milestones(trial, input.offer.date, step);
    const stress = scenario.shockPercent
      ? await milestones(
          { ...trial, retirementShock: -scenario.shockPercent / 100 },
          input.offer.date,
          step,
        )
      : result;
    rows.push({
      label,
      id: account?.id,
      ...result,
      stress,
      stressedBridge: stress.bridge,
    });
  }
  rows.sort(
    (a, b) =>
      (a.stress.full ?? "9999").localeCompare(b.stress.full ?? "9999") ||
      (a.full ?? "9999").localeCompare(b.full ?? "9999") ||
      a.stressedBridge.gap - b.stressedBridge.gap,
  );
  progress(accounts.length + 1, accounts.length + 1);
  return { rows, unavailable, years };
}
