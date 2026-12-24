import { minorUnits, settle, sumAmounts } from "finance-money";
import {
  adjustLoan,
  dueInMonth,
  type HouseholdPlan,
  type StatementPeriod,
  subscriptionYear,
} from "finance-portfolio";
import {
  ruleDataset,
  type SippPayroll,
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
  sippPayroll?: SippPayroll;
  manualPension?: number;
  isaRoom?: number;
  loan?: NonNullable<SavingChoice["loan"]>;
};
// Opening purchases need a current role. A monthly schedule can also be
// reopened during a break, before the next verified pay period begins.
export function payrollRole(
  plan: HouseholdPlan,
  memberId: string,
  account: string,
  date: string,
  monthly: boolean,
) {
  const month = date.slice(0, 7);
  return plan.work.find(
    (w) =>
      w.memberId === memberId &&
      w.pensionAccountId === account &&
      (monthly || w.startDate.slice(0, 7) <= month) &&
      month < (w.endDate ?? plan.retirementDate).slice(0, 7),
  );
}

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

// The opening purchase and subsequent payments share one owner's allowance.
// Each alternative gets its own counters so the reference path stays intact.
function reserveOpeningIsa(
  plan: HouseholdPlan,
  choice: AllocationChoice,
  cost: number,
) {
  const policy = plan.savingPolicy;
  if (!policy || !choice.owner) return policy;
  const year = subscriptionYear(plan.startDate, true);
  const targets = policy.targets.map((t) => {
    if (!t.isa || t.isa.owner !== choice.owner) return t;
    const room = t.isa.room;
    return {
      ...t,
      isa: {
        ...t.isa,
        room: {
          ...room,
          [year]: Math.max(0, settle((room[year] ?? 0) - cost)),
        },
      },
    };
  });
  return { ...policy, targets };
}

function overlappingPension(plan: HouseholdPlan, choice: AllocationChoice) {
  const policy = plan.savingPolicy;
  if (!policy || !choice.owner) return false;
  const year = ukTaxYearForDate(plan.startDate);
  return policy.targets.some(
    (t) =>
      t.pension?.memberId === choice.owner &&
      plan.periods?.some(
        (p) =>
          p.date >= policy.start &&
          ukTaxYearForDate(p.date) === year &&
          dueInMonth(t, p.date),
      ),
  );
}

function destinationIssue(
  plan: HouseholdPlan & { periods: StatementPeriod[] },
  choice: AllocationChoice,
  dest: HouseholdPlan["accounts"][number],
) {
  const { periods } = plan;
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
  if (dest.kind === "pension" && overlappingPension(plan, choice))
    return "Remove this person's monthly pension payments before quoting a separate top-up in the same tax year";
}

function path({ plan, source, cost }: Study, choice: AllocationChoice) {
  const { periods } = plan;
  if (!periods) throw new Error("Choose a forecast with dated statements.");
  const dest = plan.accounts.find((a) => a.id === choice.id);
  if (!dest || dest.excludeFromSurplus) return "No matching account";
  const issue = destinationIssue({ ...plan, periods }, choice, dest);
  if (issue) return issue;
  const pension =
    dest.kind === "pension"
      ? pensionBudget(choice, periods, cost)
      : { pension: 0, pensionRoom: 0 };
  if (typeof pension === "string") return pension;
  const allocation = allocateOpeningCash(
    { ...plan, periods },
    source,
    { label: choice.name, accountId: choice.id, loan: choice.loan },
    {
      cost,
      ...pension,
      isaRoom:
        dest.kind === "isa" ? isaBudget(choice, periods, plan.startDate) : 0,
    },
  );
  if (typeof allocation !== "string" && plan.savingPolicy)
    updateMonthlySaving(allocation.next, choice, cost);
  return allocation;
}

function updateMonthlySaving(
  next: HouseholdPlan & { periods: StatementPeriod[] },
  choice: AllocationChoice,
  cost: number,
) {
  const account = next.accounts.find((a) => a.id === choice.id);
  if (account?.kind === "isa")
    next.savingPolicy = reserveOpeningIsa(next, choice, cost);
  if (
    account?.isMortgage &&
    next.savingPolicy?.targets.some((t) => t.id === choice.id)
  )
    next.periods = adjustLoan(next.periods, account);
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
    payments: rows.map((row) => row.saving?.costs),
    fi: await fullRetirement(plan, earliest, tick),
    gap: summary.bridgeGap,
    firstGap: summary.shortfall,
    accessible: stop?.accessible,
    locked: stop?.restrictedPension,
    net: summary.netWorth,
  };
}

type Outcome = Omit<Awaited<ReturnType<typeof outcome>>, "payments">;
type Payments = Awaited<ReturnType<typeof outcome>>["payments"];

// All opening alternatives replay the same statements. Compare by account
// and month so a later payment cannot hide an earlier reduction.
function displacedSaving(before: Payments, after: Payments) {
  let total = 0;
  before.forEach((costs, i) => {
    if (!costs) return;
    for (const [id, cost] of Object.entries(costs)) {
      total = sumAmounts(total, Math.max(0, cost - (after[i]?.[id] ?? 0)));
    }
  });
  return settle(total);
}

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
  const { payments: original, ...baseline } = await project(plan, 0);
  const rows = [
    { id: "", name: "Keep cash", amount: cost, displaced: 0, ...baseline },
  ];
  const skipped: string[] = [];
  for (const [i, choice] of choices.entries()) {
    signal.throwIfAborted();
    const allocation = path(input, choice);
    if (typeof allocation === "string") {
      skipped.push(`${choice.name} · ${allocation}`);
      continue;
    }
    const { payments, ...trial } = await project(allocation.next, i + 1);
    rows.push({
      id: choice.id,
      name: choice.name,
      amount: allocation.amount,
      displaced: displacedSaving(original, payments),
      ...trial,
    });
  }
  return { baseline, rows: rows.toSorted(rank), skipped };
}
