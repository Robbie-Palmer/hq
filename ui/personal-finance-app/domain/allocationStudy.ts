import { minorUnits, settle } from "finance-money";
import type { HouseholdPlan, StatementPeriod } from "finance-portfolio";
import {
  ruleDataset,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import { checkpoint, type Progress } from "./comparisonProgress";
import {
  allocateOpeningCash,
  remainingIsaRoom,
  type SavingChoice,
} from "./savingAllocation";
import { plannedDeposits } from "./savingPlan";
import { type SacrificeOffer, sacrificeQuote } from "./savingTradeoffs";
import { scenarioProjection } from "./scenarioComparison";
import { fullRetirement } from "./timelineMilestones";

export type AllocationChoice = {
  id: string;
  name: string;
  owner?: string;
  isaIds: string[];
  pensionIds: string[];
  isaUsedPence?: number;
  offer?: SacrificeOffer;
  manualPension?: number;
  isaRoom?: number;
  loan?: NonNullable<SavingChoice["loan"]>;
};
type Study = {
  plan: HouseholdPlan;
  source: string;
  cost: number;
  earliest: string;
  choices: AllocationChoice[];
};

// Search in whole pennies for the largest contribution the household can afford.
export function equivalentSacrifice(offer: SacrificeOffer, cost: number) {
  let low = 0;
  let high = minorUnits(offer.gross - offer.employee);
  let best: ReturnType<typeof sacrificeQuote> = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const quote = sacrificeQuote(offer, mid / 100);
    if (!quote || quote.cost > cost) {
      high = mid - 1;
    } else {
      low = mid + 1;
      best = quote;
    }
  }
  return best?.cost === cost ? best : undefined;
}

function isaBudget(
  choice: AllocationChoice,
  periods: StatementPeriod[],
  date: string,
) {
  const taxYear = ukTaxYearForDate(date);
  const rule = ruleDataset.householdTax.find(
    (r) => r.taxYear === taxYear && r.legalStatus === "enacted",
  );
  const limit = rule
    ? (rule.isaAnnualAllowancePence - (choice.isaUsedPence ?? 0)) / 100
    : 0;
  const isaRoom = Math.min(choice.isaRoom ?? 0, limit);
  return remainingIsaRoom(
    { periods, isaIds: choice.isaIds },
    { date, taxYear, isaRoom },
  );
}

function pensionBudget(
  choice: AllocationChoice,
  periods: StatementPeriod[],
  cost: number,
) {
  const { offer, manualPension } = choice;
  if (!offer)
    return manualPension && manualPension === settle(manualPension)
      ? { pension: manualPension, pensionRoom: 0 }
      : "Enter confirmed gross contribution";
  const quote = equivalentSacrifice(offer, cost);
  if (!quote) return "Check salary sacrifice terms and remaining pay";
  const planned = plannedDeposits(
    { periods },
    quote.taxYear,
    quote.date,
    choice.pensionIds,
  );
  return {
    pension: quote.pension,
    pensionRoom: settle(quote.pensionRoom - planned),
  };
}

function path(
  { plan, source, cost, earliest }: Study,
  choice: AllocationChoice,
) {
  const { periods } = plan;
  if (!periods) throw new Error("Choose a forecast with dated statements.");
  const dest = plan.accounts.find((a) => a.id === choice.id);
  if (!dest || dest.excludeFromSurplus) return "No matching account";
  if (dest.kind === "taxable" && !dest.fundTax)
    return "Link a taxable fund first";
  if (dest.kind === "isa" && !choice.isaRoom)
    return "Enter unused ISA allowance";
  if (
    dest.kind === "debt" &&
    [...plan.flows, ...periods.flatMap((p) => p.flows)].some((f) =>
      f.housingRelease?.liabilitySettlements.some(
        (l) => l.accountId === choice.id,
      ),
    )
  )
    return "Mortgage settled in a home sale";
  const pension =
    dest.kind === "pension"
      ? pensionBudget(choice, periods, cost)
      : { pension: 0, pensionRoom: 0 };
  if (typeof pension === "string") return pension;
  return allocateOpeningCash(
    { ...plan, periods },
    source,
    { label: choice.name, accountId: choice.id, loan: choice.loan },
    {
      cost,
      ...pension,
      isaRoom: dest.kind === "isa" ? isaBudget(choice, periods, earliest) : 0,
    },
  );
}

async function outcome(
  plan: HouseholdPlan,
  earliest: string,
  tick: ReturnType<typeof checkpoint>,
) {
  const { rows, summary } = scenarioProjection(plan);
  const stop = rows.find(
    (r) =>
      !r.openingSnapshot &&
      r.date.slice(0, 7) >= plan.retirementDate.slice(0, 7),
  );
  return {
    fi: await fullRetirement(plan, earliest, tick),
    gap: summary.bridgeGap,
    firstGap: summary.shortfall,
    accessible: stop?.accessible,
    locked: stop?.restrictedPension,
    net: summary.netWorth,
  };
}

type Outcome = Awaited<ReturnType<typeof outcome>>;
function rank(a: Outcome, b: Outcome) {
  return (
    Number(!!a.firstGap) - Number(!!b.firstGap) ||
    a.gap - b.gap ||
    (a.fi ?? "9999").localeCompare(b.fi ?? "9999") ||
    b.net - a.net
  );
}

export async function allocationStudy(
  input: Study,
  signal: AbortSignal,
  progress: Progress,
) {
  const { plan, cost, earliest, choices } = input;
  if (!Number.isFinite(cost) || cost <= 0 || cost !== settle(cost))
    throw new Error("Enter a positive cash amount in pounds and pence.");
  const step = checkpoint(signal, progress);
  const project = (trial: HouseholdPlan, index: number) =>
    outcome(trial, earliest, (i, n) =>
      step(index * n + i, (choices.length + 1) * n),
    );
  const baseline = await project(plan, 0);
  const rows = [{ id: "", name: "Keep cash", amount: cost, ...baseline }];
  const skipped: string[] = [];
  for (const [i, choice] of choices.entries()) {
    signal.throwIfAborted();
    const allocation = path(input, choice);
    if (typeof allocation === "string") {
      skipped.push(`${choice.name} · ${allocation}`);
      continue;
    }
    rows.push({
      id: choice.id,
      name: choice.name,
      amount: allocation.amount,
      ...(await project(allocation.next, i + 1)),
    });
  }
  return { baseline, rows: rows.toSorted(rank), skipped };
}
