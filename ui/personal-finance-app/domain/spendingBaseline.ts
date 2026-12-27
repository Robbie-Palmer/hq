import type { SpendingBaseline } from "personal-finance-contracts/forecast-inputs";

export {
  type SaveSpendingBaselineInput,
  SaveSpendingBaselineInputSchema,
  SPENDING_BASELINE_SERIES_ID,
  type SpendingBaseline,
  SpendingBaselineSchema,
  type SpendingBaselineSource,
  SpendingBaselineSourceSchema,
} from "personal-finance-contracts/forecast-inputs";

export function annualOrdinarySpending(
  baseline: Pick<
    SpendingBaseline,
    "annualEssentialSpending" | "annualDiscretionarySpending"
  >,
): number {
  return (
    baseline.annualEssentialSpending + baseline.annualDiscretionarySpending
  );
}

export function annualCurrentSpending(
  baseline: Pick<
    SpendingBaseline,
    | "annualEssentialSpending"
    | "annualDiscretionarySpending"
    | "annualDebtCashFlow"
  >,
): number {
  return annualOrdinarySpending(baseline) + baseline.annualDebtCashFlow;
}

export function activeSpendingBaseline(
  baselines: readonly SpendingBaseline[],
  date: string,
): SpendingBaseline | null {
  return (
    baselines
      .filter(
        (baseline) =>
          baseline.status === "active" && baseline.effectiveDate <= date,
      )
      .toSorted(
        (left, right) =>
          right.effectiveDate.localeCompare(left.effectiveDate) ||
          right.version - left.version,
      )[0] ?? null
  );
}
