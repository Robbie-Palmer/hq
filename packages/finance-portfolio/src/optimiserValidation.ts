import type { HouseholdMonth, HouseholdPlan, PlanAccount } from "./household";
import { reserveCash } from "./monthlySaving";
import { extendFinalRoles, retirementMonths, marketReplay, nextPensionAccess } from "./household";

export type Markets = readonly NonNullable<HouseholdPlan["monthlyRealReturns"]>[];
export type Tick = (done: number, total: number) => Promise<void>;

function cashAt(cash: PlanAccount[], row?: HouseholdMonth) {
  return cash.reduce((sum, a) => sum + (row?.balances[a.id] ?? 0), 0);
}

function firstShortfall(rows: HouseholdMonth[], retirement: string, access: string | null) {
  const gap = rows.find(row => row.shortfall >= 0.005);
  if (!gap) return "funded";
  if (gap.date < retirement) return "beforeRetirement";
  return access && gap.date < access ? "beforeAccess" : "later";
}

function reserveGone(rows: HouseholdMonth[], cash: PlanAccount[], reserve: number, start: string) {
  if (!reserve) return false;
  const opening = rows.findLast((row) => row.date < start);
  let full = cashAt(cash, opening) + 0.005 >= reserve;
  for (const row of rows) {
    if (row.date < start) continue;
    const total = cashAt(cash, row);
    if (total + 0.005 >= reserve) full = true;
    if (full && total < 0.005) return row.date;
  }
  return false;
}

function bridgeExhausted(rows: HouseholdMonth[], stop: string, access: string | null) {
  return (
    access &&
    rows.some((r) => r.date >= stop && r.date < access && (r.shortfall >= 0.005 || r.accessible < 0.005))
  );
}

// Holdout results never feed back into allocation or date selection.
export async function validateRetirement(
  plan: HouseholdPlan,
  paths: Markets,
  cash: PlanAccount[],
  tick: Tick,
  onPath?: (index: number, success: boolean) => void,
) {
  const { reserve = 0, start = plan.startDate } = plan.savingPolicy ?? {};
  const bridgeEnd = nextPensionAccess(plan);
  const replay = marketReplay(plan);
  const wealth: number[] = [];
  const counts = {funded:0, beforeRetirement:0, beforeAccess:0, later:0};
  let belowReserve = 0,
    exhausted = 0,
    depleted = 0,
    emptiedBeforeStop = 0;
  for (const [i, monthlyRealReturns] of paths.entries()) {
    await tick(i, paths.length);
    const rows = replay(monthlyRealReturns);
    const stop = rows.findLast((r) => r.date < plan.retirementDate);
    wealth.push(stop?.netWorth ?? 0);
    const outcome = firstShortfall(rows, plan.retirementDate, bridgeEnd);
    onPath?.(i, outcome === "funded");
    counts[outcome]++;
    if (cashAt(cash, stop) + 0.005 < reserve) belowReserve++;
    if (bridgeExhausted(rows, plan.retirementDate, bridgeEnd)) exhausted++;
    const empty = reserveGone(rows, cash, reserve, start);
    if (empty) depleted++;
    if (empty && empty < plan.retirementDate) emptiedBeforeStop++;
  }
  return {
    ...distribution(wealth, counts.funded, exhausted, depleted, emptiedBeforeStop, bridgeEnd, reserve),
    ...counts, belowReserve: reserve ? belowReserve : undefined,
  };
}

function distribution(
  wealth: number[],
  funded: number,
  exhausted: number,
  depleted: number,
  emptiedBeforeStop: number,
  bridgeEnd: string | null,
  reserve: number,
) {
  wealth.sort((a, b) => a - b);
  const percent = (count: number) => (100 * count) / wealth.length;
  return {
    trials: wealth.length,
    rate: percent(funded),
    bridgeEnd,
    exhausted: bridgeEnd ? percent(exhausted) : undefined,
    depleted: reserve ? percent(depleted) : undefined,
    beforeStop: percent(emptiedBeforeStop),
    median: wealth[Math.ceil(wealth.length * 0.5) - 1] ?? 0,
    adverse: wealth[Math.ceil(wealth.length * 0.1) - 1] ?? 0,
  };
}

// Compare on the same paths and stop month. The allocation search never sees
// these outcomes. Changing the selected month reuses the same market draws.
export async function compareRetirementMonth(
  choices: { key: string; plan: HouseholdPlan }[],
  reference: string,
  retirementDate: string,
  paths: Markets,
  tick: Tick,
) {
  const baseline = choices.find(c => c.key === reference);
  if (!baseline || !paths.length) throw new Error("Choose a reference plan and market paths.");
  const { startDate, endDate } = baseline.plan;
  if (!retirementMonths(baseline.plan).includes(retirementDate))
    throw new Error("Choose a retirement month within the projection.");
  const funded = new Uint8Array(paths.length);
  const ordered = [baseline, ...choices.filter(c => c !== baseline)];
  const rows = [];
  for (const [i, { key, plan }] of ordered.entries()) {
    if (plan.startDate !== startDate || plan.endDate !== endDate ||
        plan.periods?.length !== baseline.plan.periods?.length ||
        plan.periods?.some((p, i) => p.date !== baseline.plan.periods?.[i]?.date))
      throw new Error("Use matching forecast dates.");
    const trial = { ...extendFinalRoles(plan), retirementDate, preserveCashReturns: true };
    const cash = reserveCash(plan, plan.savingPolicy?.cashIds ?? []);
    let gained = 0, lost = 0;
    const stats = await validateRetirement(trial, paths, cash,
      n => tick(i * paths.length + n, paths.length * ordered.length),
      (n, success) => {
        if (i === 0) funded[n] = Number(success);
        else if (success && !funded[n]) gained++;
        else if (!success && funded[n]) lost++;
      },
    );
    rows.push({ key, gained, lost, ...stats });
  }
  await tick(1,1);
  return { retirementDate, rows };
}
