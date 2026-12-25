import type {
  ForecastAssumption,
  ForecastAssumptionSet,
} from "personal-finance-contracts/forecast-inputs";

export {
  type ForecastAmountRange,
  ForecastAmountRangeSchema,
  type ForecastAssumption,
  ForecastAssumptionBaseSchema,
  ForecastAssumptionSchema,
  type ForecastAssumptionSet,
  ForecastAssumptionSetSchema,
  type ForecastAssumptionSource,
  ForecastAssumptionSourceSchema,
} from "personal-finance-contracts/forecast-inputs";

export function forecastAssumptionIsActive(
  assumption: ForecastAssumption,
  date: string,
): boolean {
  return (
    assumption.startDate <= date &&
    (assumption.endDate == null || date <= assumption.endDate)
  );
}

export function activeForecastAssumptions(
  sets: readonly ForecastAssumptionSet[],
  date: string,
): ForecastAssumption[] {
  return sets
    .filter(({ status }) => status === "active")
    .flatMap(({ assumptions }) => assumptions)
    .filter((assumption) => forecastAssumptionIsActive(assumption, date));
}
