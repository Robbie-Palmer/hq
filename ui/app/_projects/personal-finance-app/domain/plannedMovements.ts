import {
  type FutureCashFlow,
  forecastCashFlowAccountId,
  futureCashFlowForecastItems,
} from "./futureCashFlow";

export type PlannedMovement = {
  label: string;
  date: string;
  accountId: string;
  amount: number;
};

export function plannedMovements(
  records: readonly FutureCashFlow[],
  baseCurrency: string,
  startDate: string,
): PlannedMovement[] {
  return futureCashFlowForecastItems(records)
    .filter((item) => item.date > startDate && item.currency === baseCurrency)
    .map((item) => ({
      label: item.name,
      date: item.date,
      accountId: forecastCashFlowAccountId(item),
      amount: item.direction === "receipt" ? item.amount : -item.amount,
    }));
}
