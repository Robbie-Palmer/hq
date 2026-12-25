import { format, parseISO, subDays } from "date-fns";
import { minorUnits } from "finance-money";
import {
  type HouseholdPlan,
  type PlanAccount,
  type PlanFlow,
  projectHousehold,
  type StatementPeriod,
} from "finance-portfolio";
import { withOpeningFundPurchase } from "finance-tax-rules/taxable-fund";
import {
  advanceMortgageTerms,
  buildMortgageSchedule,
  type MortgageRateChange,
  type MortgageTerms,
} from "./mortgage";
import { roundMoney } from "./mortgageInvestmentSimulation";
import { remainingOverpaymentRoom } from "./nextSaving";
import {
  atTarget,
  firstSavingDate,
  plannedDeposits,
  type SavingPlan,
} from "./savingPlan";
import type { sacrificeQuote } from "./savingTradeoffs";

type Mortgage = {
  mortgageTerms: MortgageTerms;
  expectedAnnualReturn: number;
  expectedReturnChanges?: MortgageRateChange[];
};
type Quote = NonNullable<ReturnType<typeof sacrificeQuote>>;
export type SavingChoice = {
  label: string;
  accountId?: string;
  loan?: Mortgage;
};
export type Allocation = {
  plan: SavingPlan;
  cashId: string;
  quote: Quote;
  choices: SavingChoice[];
};

type DatedPlan = HouseholdPlan & {
  periods: StatementPeriod[];
  working?: StatementPeriod[];
};
type Budget = Pick<Quote, "cost" | "pension" | "pensionRoom" | "isaRoom">;

// Keep each instalment on its actual due date, including in short months.
function recast<T extends DatedPlan>(
  plan: T,
  account: PlanAccount,
  loan: Mortgage,
) {
  const payments = buildMortgageSchedule({
    openingBalance: account.balance,
    initialAnnualRate: loan.expectedAnnualReturn,
    rateChanges: loan.expectedReturnChanges,
    // The opening balance precedes any instalment due on the valuation day.
    terms: advanceMortgageTerms(
      loan.mortgageTerms,
      format(subDays(parseISO(plan.startDate), 1), "yyyy-MM-dd"),
    ),
  });
  const replace = (periods: StatementPeriod[]) => {
    let index = 0;
    return periods.map((period) => {
      const flows = period.flows.filter((f) => f.debtId !== account.id);
      while (index < payments.length) {
        const row = payments[index];
        if (!row || row.date > period.date) break;
        index++;
        const flow: PlanFlow = {
          date: row.date,
          label: account.name,
          debtId: account.id,
          amount: -row.totalDue,
          principal: row.principal,
          mortgageInterest: row.interest,
          fees: row.fees + row.overpaymentCharge,
        };
        const before = flows.findIndex(
          (f) => f.date > row.date || (f.date === row.date && f.amount < 0),
        );
        flows.splice(before < 0 ? flows.length : before, 0, flow);
      }
      return { ...period, flows };
    });
  };
  return {
    ...plan,
    ...(plan.working && { working: replace(plan.working) }),
    periods: replace(plan.periods),
  };
}

function mortgageIssue(
  plan: DatedPlan,
  account: PlanAccount,
  cost: number,
  loan?: Mortgage,
) {
  if (
    !loan ||
    !account.isMortgage ||
    !plan.periods.some((p) => p.flows.some((f) => f.debtId === account.id))
  )
    return "Mortgage terms missing";
  if (cost > -account.balance) return "Above outstanding balance";
  const room = remainingOverpaymentRoom(loan.mortgageTerms, plan.startDate);
  if (room != null && cost > room) return "Above penalty-free allowance";
  return null;
}

export function remainingIsaRoom(
  plan: Pick<SavingPlan, "periods" | "isaIds">,
  quote: Pick<Quote, "isaRoom" | "taxYear" | "date">,
) {
  return roundMoney(
    quote.isaRoom -
      plannedDeposits(plan, quote.taxYear, quote.date, plan.isaIds),
  );
}

export function allocateCash(
  { plan, cashId, quote }: Allocation,
  choice: SavingChoice,
) {
  return allocateOpeningCash(plan, cashId, choice, {
    ...quote,
    isaRoom: remainingIsaRoom(plan, quote),
  });
}

function creditOpeningBalance(destination: PlanAccount, amount: number) {
  const updated = {
    ...destination,
    balance: roundMoney(destination.balance + amount),
  };
  if (destination.kind === "taxable" && destination.fundTax)
    updated.fundTax = withOpeningFundPurchase(
      destination.fundTax,
      minorUnits(amount),
    );
  return updated;
}

export function allocateOpeningCash<T extends DatedPlan>(
  plan: T,
  cashId: string,
  { accountId, loan }: SavingChoice,
  quote: Budget,
) {
  const cash = plan.accounts.find((a) => a.id === cashId && a.kind === "cash");
  const destination = plan.accounts.find((a) => a.id === accountId);
  if (!destination || destination.id === cashId) return "No matching account";
  if (
    !cash?.accessibleFrom ||
    cash.accessibleFrom > plan.startDate ||
    cash.taxRate > 0 ||
    cash.feeRate > 0 ||
    quote.cost > cash.balance
  )
    return "Not enough available cash";
  if (destination.kind === "isa" && quote.cost > quote.isaRoom)
    return "ISA allowance exceeded";
  if (destination.kind === "pension" && quote.pensionRoom < 0)
    return "Pension allowance exceeded";
  if (destination.kind === "debt") {
    const issue = mortgageIssue(plan, destination, quote.cost, loan);
    if (issue) return issue;
  }
  const amount = destination.kind === "pension" ? quote.pension : quote.cost;
  const updated = creditOpeningBalance(destination, amount);
  const next =
    destination.kind === "debt" && loan ? recast(plan, updated, loan) : plan;
  const accounts = plan.accounts.map((a) => {
    if (a === cash)
      return { ...cash, balance: roundMoney(cash.balance - quote.cost) };
    return a === destination ? updated : a;
  });
  return { next: { ...next, accounts }, amount };
}

async function savingOutcome(
  next: SavingPlan,
  amount: number,
  step: () => Promise<void>,
) {
  const months = projectHousehold(atTarget(next));
  const retirement =
    months.find((m) => m.date >= next.retirementDate) ?? months.at(-1);
  const debt = next.accounts
    .filter((a) => a.kind === "debt")
    .reduce((sum, a) => sum - (retirement?.balances[a.id] ?? 0), 0);
  const afterTax =
    (retirement?.netWorth ?? 0) -
    next.accounts.reduce(
      (sum, a) =>
        sum +
        Math.max(0, retirement?.balances[a.id] ?? 0) * (a.taxRate + a.feeRate),
      0,
    );
  return {
    debt,
    afterTax,
    amount,
    accessible: retirement?.accessible ?? 0,
    earliest: await firstSavingDate(next, step),
    shortfall: months.find((m) => m.shortfall >= 0.005),
    pension: retirement?.restrictedPension ?? 0,
  };
}

export async function compareAllocations(
  input: Allocation,
  step: (done: number, total: number) => Promise<void>,
) {
  const rows = [];
  for (const [i, choice] of input.choices.entries()) {
    const allocation = allocateCash(input, choice);
    const value =
      typeof allocation === "string"
        ? allocation
        : await savingOutcome(allocation.next, allocation.amount, () =>
            step(i, input.choices.length),
          );
    rows.push({ label: choice.label, value });
  }
  return rows;
}
