import { sumAmounts } from "finance-money";
import {
  type HouseholdMonth,
  type HouseholdPlan,
  propertySale,
  type RentalMonth,
  rentalIds,
} from "finance-portfolio";
import { ukTaxYearForDate } from "finance-tax-rules/rental";

type Completion = ReturnType<typeof propertySale> & {
  gap: number;
  manualTax: boolean;
};

export type PropertyPeriod = {
  id: string;
  name: string;
  date: string;
  year: string;
  rental?: RentalMonth;
  sale?: Completion;
  purchase?: {
    price: number;
    loan: number;
    fees: number;
    cash: number;
    tax: number;
    manualTax: boolean;
  };
};

function lettings(row: HouseholdMonth) {
  const entries = [...(row.propertyMonths ?? [])];
  if (row.rental) entries.push(row.rental);
  return entries.filter(
    (rental) =>
      !rental.invest && (!rental.use || rental.use === "rental" || rental.sale),
  );
}

function purchases(plan: HouseholdPlan): PropertyPeriod[] {
  return [
    ...plan.flows,
    ...(plan.periods?.flatMap((period) => period.flows) ?? []),
  ].flatMap(({ replacement, date, label }) =>
    replacement
      ? [
          {
            id: replacement.id,
            name: label,
            date,
            year: ukTaxYearForDate(date),
            purchase: {
              price: replacement.value,
              loan: 0,
              cash: sumAmounts(
                replacement.value,
                replacement.fees,
                replacement.tax,
              ),
              tax: replacement.tax,
              fees: replacement.fees,
              manualTax: true,
            },
          },
        ]
      : [],
  );
}

function purchase(rental: RentalMonth) {
  if (!rental.purchase) return;
  return {
    price: rental.value,
    loan: rental.loan,
    cash: rental.openingCost,
    tax: rental.duty,
    fees: sumAmounts(
      rental.openingCost,
      rental.loan,
      -rental.value,
      -rental.duty,
    ),
    manualTax: false,
  };
}

export function propertyPeriods(plan: HouseholdPlan, rows: HouseholdMonth[]) {
  const names = new Map(
    plan.accounts.map((account) => [account.id, account.name]),
  );
  const periods: PropertyPeriod[] = [];
  for (const row of rows) {
    const gap = (id: string) =>
      row.saleFunding?.find((funding) => funding.propertyId === id)?.gap ?? 0;
    for (const rental of lettings(row)) {
      const id = rental.property?.id ?? rentalIds.property;
      periods.push({
        id,
        name: names.get(id) ?? id,
        date: rental.date,
        year: rental.year,
        rental,
        purchase: purchase(rental),
        sale: rental.sale
          ? {
              ...propertySale(
                rental.value,
                rental.loan,
                rental.saleFees,
                rental.cgt,
              ),
              gap: gap(id),
              manualTax: false,
            }
          : undefined,
      });
    }
    for (const move of row.releases ?? []) {
      const id = move.sourcePropertyAccountId;
      const loan = sumAmounts(
        ...move.liabilitySettlements.map((settlement) => settlement.amount),
      );
      periods.push({
        id,
        name: names.get(id) ?? id,
        date: move.date,
        year: ukTaxYearForDate(move.date),
        sale: {
          ...propertySale(
            move.grossProceeds,
            loan,
            move.fees,
            move.tax,
            move.retainedHousingValue,
          ),
          gap: gap(id),
          manualTax: true,
        },
      });
    }
  }
  return [...periods, ...purchases(plan)];
}

// Keep the cash flow and tax views in the same money as the scenario ledger.
export function propertyTaxes(
  periods: PropertyPeriod[],
  year: string,
  members?: readonly string[],
) {
  const owners = new Map<
    string,
    {
      rent: number;
      profit: number;
      incomeTax: number;
      gain: number;
      cgt: number;
    }
  >();
  for (const { rental } of periods) {
    if (!rental || rental.year !== year) continue;
    for (const owner of rental.ownerTaxes) {
      if (members && !members.includes(owner.memberId)) continue;
      const amounts = owners.get(owner.memberId) ?? {
        rent: 0,
        profit: 0,
        incomeTax: 0,
        gain: 0,
        cgt: 0,
      };
      amounts.rent += rental.rent * owner.fraction;
      amounts.profit += rental.profit * owner.fraction;
      amounts.incomeTax += owner.incomeTax / rental.inflation;
      amounts.gain += (rental.gain * owner.fraction) / rental.inflation;
      amounts.cgt += owner.cgt / rental.inflation;
      owners.set(owner.memberId, amounts);
    }
  }
  return [...owners].map(([id, amounts]) => ({ id, ...amounts }));
}
