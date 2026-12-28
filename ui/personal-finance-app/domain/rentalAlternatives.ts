import { format, parseISO } from "date-fns";
import { type HouseholdPlan, rentalIds, withRental } from "finance-portfolio";
import type { RentalProperty } from "personal-finance-contracts/planner-drafts";
import { scenarioProjection } from "./scenarioComparison";
import { monthAt } from "./workSpending";

const month = (date: string) => date.slice(0, 7);

function comparisonSaleDate(
  plan: HouseholdPlan,
  rental: RentalProperty,
): string | undefined {
  const start = rental.existing ? plan.startDate : rental.start;
  const fallback = monthAt(start, 120);
  const preferred =
    rental.saleDate ??
    (month(fallback) < month(plan.endDate) ? fallback : plan.endDate);
  if (!plan.periods) return preferred;
  if (rental.saleDate)
    return plan.periods.find(
      (period) => month(period.date) === month(rental.saleDate ?? ""),
    )?.date;
  return plan.periods.findLast(
    (period) =>
      month(period.date) > month(start) &&
      month(period.date) <= month(preferred),
  )?.date;
}

export function rentalAlternatives(
  plan: HouseholdPlan,
  rental: RentalProperty,
) {
  const ids = new Set<string>(Object.values(rentalIds));
  const base = {
    ...plan,
    rental: undefined,
    accounts: plan.accounts.filter((account) => !ids.has(account.id)),
  };
  const hold = { ...rental, saleDate: undefined };
  const saleDate = comparisonSaleDate(plan, rental);
  const sale = saleDate
    ? {
        ...rental,
        saleDate,
        resetDate:
          rental.resetDate && rental.resetDate < saleDate
            ? rental.resetDate
            : undefined,
      }
    : undefined;
  const candidates = [
    {
      key: "hold",
      label: "Hold",
      plan: rental.saleDate ? withRental(base, hold) : plan,
    },
    {
      key: "invest",
      label: rental.existing ? "Sell now and invest" : "Invest instead",
      plan: withRental(base, rental, "invest"),
    },
    {
      key: "stress",
      label: "Stressed let",
      plan: withRental(base, rental, "stress"),
    },
  ];
  if (
    sale &&
    month(sale.saleDate) >
      month(rental.existing ? plan.startDate : rental.start)
  )
    candidates.splice(1, 0, {
      key: "sale",
      label: `Sell ${format(parseISO(sale.saleDate), "MMM yyyy")}`,
      plan: rental.saleDate ? plan : withRental(base, sale),
    });
  return candidates.map((candidate) => ({
    ...candidate,
    ...scenarioProjection(candidate.plan),
  }));
}
