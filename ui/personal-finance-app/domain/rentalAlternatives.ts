import { format, parseISO } from "date-fns";
import { type HouseholdPlan, rentalIds, withRental } from "finance-portfolio";
import type { RentalProperty } from "personal-finance-contracts/planner-drafts";
import { scenarioProjection } from "./scenarioComparison";
import { monthAt } from "./workSpending";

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
  const fallback = monthAt(
    rental.existing ? plan.startDate : rental.start,
    120,
  );
  const saleDate =
    rental.saleDate ?? (fallback < plan.endDate ? fallback : plan.endDate);
  const sale = {
    ...rental,
    saleDate,
    resetDate:
      rental.resetDate && rental.resetDate < saleDate
        ? rental.resetDate
        : undefined,
  };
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
    saleDate.slice(0, 7) >
    (rental.existing ? plan.startDate : rental.start).slice(0, 7)
  )
    candidates.splice(1, 0, {
      key: "sale",
      label: `Sell ${format(parseISO(saleDate), "MMM yyyy")}`,
      plan: rental.saleDate ? plan : withRental(base, sale),
    });
  return candidates.map((candidate) => ({
    ...candidate,
    ...scenarioProjection(candidate.plan),
  }));
}
