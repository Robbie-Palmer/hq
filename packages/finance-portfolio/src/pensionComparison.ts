import { format, parseISO, subMonths } from "date-fns";
import { sumAmounts } from "finance-money";
import { earliestRetirement, type HouseholdPlan, projectHousehold } from "./household";
import { grossWithdrawals, retirementLedger } from "./householdLedger";
import { statePensionEstimates } from "./statePension";

// Search both paths over the same horizon. Re-running the chosen stop is
// important because its NI entitlement may differ from the original trial.
export function pensionComparison(plan: HouseholdPlan, from: string) {
  const without = earliestRetirement(
    { ...plan, statePensions: undefined, statePension: undefined },
    from,
  );
  return { without, ...pensionOutcome(plan, from) };
}

export function pensionOutcome(
  plan: HouseholdPlan,
  from: string,
  withPension = earliestRetirement(plan, from),
) {
  if (withPension == null) {
    // Identify an earlier liquidity problem even if the person keeps working.
    const continued = { ...plan, retirementDate: "9999-12-01" };
    const gap = projectHousehold(continued).find((r) => r.shortfall >= 0.005);
    return {
      withPension,
      gap,
      pensions: statePensionEstimates(continued),
    };
  }
  const chosen = { ...plan, retirementDate: withPension };
  const pensions = statePensionEstimates(chosen);
  const first = pensions
    .filter((p) => p.annualNet > 0)
    .map((p) => p.startDate.slice(0, 7))
    .sort((a, b) => a.localeCompare(b))[0];
  const rows = projectHousehold(chosen);
  const retirement = retirementLedger(chosen, rows);
  const retirementRows = retirement.months;
  const earlier = format(subMonths(parseISO(withPension), 1), "yyyy-MM-01");
  const previousGap =
    earlier.slice(0, 7) >= from.slice(0, 7)
      ? projectHousehold({ ...plan, retirementDate: earlier }).find(
          (r) => r.shortfall >= 0.005,
        )
      : undefined;
  const bridge = retirementRows.filter(
    (r) => first && r.date.slice(0, 7) < first,
  );
  return {
    withPension,
    pensions,
    previousGap: previousGap && {
      stop: earlier,
      date: previousGap.date,
      shortfall: previousGap.shortfall,
    },
    receipts: sumAmounts(...retirementRows.map(r => r.statePension ?? 0)),
    months: bridge.length,
    withdrawals: grossWithdrawals(bridge),
    startingPortfolio: retirement.startingPortfolio,
    retirementWithdrawals: retirement.grossWithdrawals,
    retirementMonths: retirementRows.length,
    first,
  };
}
