import { differenceInCalendarDays, parseISO } from "date-fns";
import { sumAmounts } from "finance-money";
import type { Account } from "./account";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import {
  advanceMortgageTerms,
  buildMortgageSchedule,
  type MortgageCashFlowSummary,
  type MortgageScheduleRow,
  summarizeMortgageCashFlow,
} from "./mortgage";
import { convertAccountAmountAtDate } from "./portfolioValuation";
import type { ProjectedMortgagePayment } from "./retirementCapital";

export type TrackedMortgage = {
  accountId: string;
  annualRequiredCashFlow: number;
  annualPrincipal: number;
  payments: (Omit<ProjectedMortgagePayment, "accountId"> & {
    openingBalance: number;
  })[];
};

export type ConvertedMortgagePayment = ProjectedMortgagePayment & {
  accountId: string;
  openingBalance: number;
};

export type ConvertedMortgageSchedule = {
  accountId: string;
  payments: ConvertedMortgagePayment[];
};

function trackedMortgage(
  accountId: string,
  schedule: readonly MortgageScheduleRow[],
  summary: MortgageCashFlowSummary | null,
): TrackedMortgage {
  // A stale negative statement can outlive the final instalment. An empty
  // schedule tells the planner to clear that balance at the valuation.
  return {
    accountId,
    annualRequiredCashFlow: summary?.annualRequiredCashFlow ?? 0,
    annualPrincipal: summary?.annualPrincipal ?? 0,
    payments: schedule.map(
      ({
        date,
        openingBalance,
        principal,
        interest,
        fees,
        overpaymentCharge,
      }) => ({
        date,
        openingBalance,
        principal,
        interest,
        fees: sumAmounts(fees, overpaymentCharge),
      }),
    ),
  };
}

function upcomingPayments(
  repository: AssetTrackerRepository,
  account: Account,
  asOfDate: string,
) {
  if (
    account.assetType !== "mortgage" ||
    account.closedAt != null ||
    !account.mortgageTerms
  )
    return null;
  const latest = repository.snapshots
    .filter((s) => s.accountId === account.id && s.date <= asOfDate)
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .at(-1);
  if (!latest || latest.balance >= 0) return null;
  const schedule = buildMortgageSchedule({
    openingBalance: latest.balance,
    initialAnnualRate: account.expectedAnnualReturn,
    rateChanges: account.expectedReturnChanges,
    terms: advanceMortgageTerms(account.mortgageTerms, latest.date),
  }).filter((row) => row.date >= asOfDate);
  return schedule;
}

function scheduledMortgage(
  repository: AssetTrackerRepository,
  account: Account,
  asOfDate: string,
) {
  const schedule = upcomingPayments(repository, account, asOfDate);
  if (!schedule) return null;
  const domestic = account.currency === repository.settings.baseCurrency;
  const exchange = convertAccountAmountAtDate(
    repository,
    account.id,
    1,
    asOfDate,
  );
  if (exchange == null) return null;
  const summary = summarizeMortgageCashFlow(schedule, asOfDate);
  const converted = schedule.map((row) => ({
    accountId: account.id,
    date: row.date,
    openingBalance: row.openingBalance * exchange,
    principal: row.principal * exchange,
    interest: row.interest * exchange,
    fees: sumAmounts(row.fees, row.overpaymentCharge) * exchange,
  }));
  // The portfolio uses converted loans. The retirement planner only services loans in the plan currency.
  return {
    tracked: domestic ? trackedMortgage(account.id, schedule, summary) : null,
    opening: -(schedule[0]?.openingBalance ?? 0) * exchange,
    converted,
    cashFlow: summary && {
      annualRequiredCashFlow: summary.annualRequiredCashFlow * exchange,
      annualEconomicCost: summary.annualEconomicCost * exchange,
      annualPrincipal: summary.annualPrincipal * exchange,
      payoffDate: summary.payoffDate,
    },
  };
}

export function portfolioMortgagePlan(
  repository: AssetTrackerRepository,
  asOfDate: string,
) {
  const mortgages: TrackedMortgage[] = [];
  const mortgageSchedules: ConvertedMortgageSchedule[] = [];
  const summaries: MortgageCashFlowSummary[] = [];
  const mortgagePayments: ConvertedMortgagePayment[] = [];
  const openingBalances = new Map<string, number>();
  const scheduledPrincipalAccounts = new Set<string>();
  for (const account of repository.accounts.values()) {
    const loan = scheduledMortgage(repository, account, asOfDate);
    if (!loan) continue;
    if (loan.tracked) mortgages.push(loan.tracked);
    mortgageSchedules.push({ accountId: account.id, payments: loan.converted });
    openingBalances.set(account.id, loan.opening);
    mortgagePayments.push(...loan.converted);
    if (!loan.cashFlow) continue;
    summaries.push(loan.cashFlow);
    // Principal may be recorded against the loan or as equity in its home.
    scheduledPrincipalAccounts.add(account.id);
    if (account.linkedAccountId)
      scheduledPrincipalAccounts.add(account.linkedAccountId);
  }
  mortgagePayments.sort((a, b) => a.date.localeCompare(b.date));
  const start = parseISO(asOfDate);
  const payments = mortgagePayments.map(
    ({ date, principal, interest, fees }) => ({
      date,
      amount:
        sumAmounts(principal, interest, fees) /
        (1 + repository.settings.expectedAnnualInflation) **
          (differenceInCalendarDays(parseISO(date), start) / 365.2425),
    }),
  );
  return {
    openingBalances,
    mortgagePayments,
    payments,
    mortgages,
    mortgageSchedules,
    mortgageCashFlow: combinedCashFlow(summaries),
    scheduledPrincipalAccounts,
  };
}

function combinedCashFlow(
  summaries: MortgageCashFlowSummary[],
): MortgageCashFlowSummary | null {
  const payoffDate = summaries
    .map((s) => s.payoffDate)
    .sort((a, b) => a.localeCompare(b))
    .at(-1);
  if (!payoffDate) return null;
  return {
    annualRequiredCashFlow: sumAmounts(
      ...summaries.map((s) => s.annualRequiredCashFlow),
    ),
    annualEconomicCost: sumAmounts(
      ...summaries.map((s) => s.annualEconomicCost),
    ),
    annualPrincipal: sumAmounts(...summaries.map((s) => s.annualPrincipal)),
    payoffDate,
  };
}
