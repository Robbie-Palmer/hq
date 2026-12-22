import { sumAmounts } from "finance-money";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import {
  advanceMortgageTerms,
  buildMortgageSchedule,
  type MortgageCashFlowSummary,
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
  summary: MortgageCashFlowSummary,
) {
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

export function portfolioMortgagePlan(
  repository: AssetTrackerRepository,
  asOfDate: string,
) {
  const mortgages: TrackedMortgage[] = [];
  const summaries: MortgageCashFlowSummary[] = [];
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
    if (!summary) continue;
    // The portfolio summary includes converted loans. The retirement planner
    // only holds balances in the plan currency, so it cannot service those loans.
    if (account.currency !== repository.settings.baseCurrency) {
      const converted = convertedSummary(
        repository,
        account.id,
        asOfDate,
        summary,
      );
      if (converted) summaries.push(converted);
      continue;
    }
    summaries.push(summary);
    mortgages.push({
      accountId: account.id,
      annualRequiredCashFlow: summary.annualRequiredCashFlow,
      annualPrincipal: summary.annualPrincipal,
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
    });
  }
  return { mortgages, mortgageCashFlow: combinedCashFlow(summaries) };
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
