import { sumAmounts } from "finance-money";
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

function convertedSummary(
  repository: AssetTrackerRepository,
  accountId: string,
  date: string,
  summary: MortgageCashFlowSummary | null,
) {
  if (!summary) return null;
  const convert = (amount: number) =>
    convertAccountAmountAtDate(repository, accountId, amount, date);
  const annualRequiredCashFlow = convert(summary.annualRequiredCashFlow);
  const annualEconomicCost = convert(summary.annualEconomicCost);
  const annualPrincipal = convert(summary.annualPrincipal);
  if (
    annualRequiredCashFlow == null ||
    annualEconomicCost == null ||
    annualPrincipal == null
  )
    return null;
  return {
    annualRequiredCashFlow,
    annualEconomicCost,
    annualPrincipal,
    payoffDate: summary.payoffDate,
  };
}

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

export function portfolioMortgagePlan(
  repository: AssetTrackerRepository,
  asOfDate: string,
) {
  const mortgages: TrackedMortgage[] = [];
  const summaries: MortgageCashFlowSummary[] = [];
  const scheduledPrincipalAccounts = new Set<string>();
  for (const account of repository.accounts.values()) {
    if (
      account.assetType !== "mortgage" ||
      account.closedAt != null ||
      !account.mortgageTerms
    )
      continue;
    const latest = repository.snapshots
      .filter((s) => s.accountId === account.id && s.date <= asOfDate)
      .toSorted((a, b) => a.date.localeCompare(b.date))
      .at(-1);
    if (!latest || latest.balance >= 0) continue;
    const schedule = buildMortgageSchedule({
      openingBalance: latest.balance,
      initialAnnualRate: account.expectedAnnualReturn,
      rateChanges: account.expectedReturnChanges,
      terms: advanceMortgageTerms(account.mortgageTerms, latest.date),
    }).filter((row) => row.date >= asOfDate);
    const summary = summarizeMortgageCashFlow(schedule, asOfDate);
    // The portfolio summary includes converted loans. The retirement planner
    // only holds balances in the plan currency, so it cannot service those loans.
    const domestic = account.currency === repository.settings.baseCurrency;
    if (domestic)
      mortgages.push(trackedMortgage(account.id, schedule, summary));
    const cashFlow = domestic
      ? summary
      : convertedSummary(repository, account.id, asOfDate, summary);
    if (!cashFlow) continue;
    summaries.push(cashFlow);
    // Principal may be recorded against the loan or as equity in its home.
    scheduledPrincipalAccounts.add(account.id);
    if (account.linkedAccountId)
      scheduledPrincipalAccounts.add(account.linkedAccountId);
  }
  return {
    mortgages,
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
