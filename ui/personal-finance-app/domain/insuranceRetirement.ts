import { sumAmounts } from "finance-money";
import {
  type HouseholdPlan,
  householdFundingTest,
  projectHousehold,
  statePensionEstimates,
} from "finance-portfolio";
import type { RiskMix } from "personal-finance-contracts/planner-drafts";
import { checkpoint, type Progress } from "./comparisonProgress";
import {
  type book,
  cashEvents,
  options,
  overlay,
  type Study,
  supportCases,
} from "./insuranceOptions";
import { commonMarketPaths } from "./pairedRisk";
import { statementPayroll } from "./scenarioComparison";
import { monthAt, monthDistance } from "./workSpending";

// Keep the claimant's break and every other role fixed, even if both people
// originally had the same stop date. A final career break is not a paid job.
function extend(plan: HouseholdPlan, id: string, stop: string, date: string) {
  if (date === stop) return plan;
  const role = plan.work.find(
    (w) => w.memberId === id && w.endDate?.slice(0, 7) === stop.slice(0, 7),
  );
  if (
    !role ||
    !(role.annualNetPay > 0 || role.monthlyNetPay?.some((v) => v > 0))
  )
    throw new Error(
      "Choose someone with a paid role through their planned retirement.",
    );
  return {
    ...plan,
    work: plan.work.map((w) => (w === role ? { ...w, endDate: date } : w)),
    retirementDate: date > plan.retirementDate ? date : plan.retirementDate,
  };
}

function supportImpact(
  plan: HouseholdPlan,
  term: ReturnType<typeof book>[number],
  memberId: string,
) {
  if (!term.sickness) return;
  const { ssp, esa, net, tax } = term.sickness;
  const path = overlay(plan, term.shared);
  // Hold the absence fixed and remove just the new credit period.
  const estimate = (p: HouseholdPlan) =>
    statePensionEstimates({
      ...path,
      statePension: undefined,
      statePensions: p.statePensions?.filter((r) => r.memberId === memberId),
    })[0];
  const before = estimate(plan),
    after = estimate(path);
  const credit =
    before?.total != null && after?.total != null
      ? {
          years: after.total - before.total,
          pensionGain: sumAmounts(after.annualNet, -before.annualNet),
        }
      : undefined;
  return { ssp, esa, net, tax, credit };
}

type Request = Study & {
  memberId: string;
  until: string;
  market?: { mix: RiskMix; trials: number };
};
export async function insuranceRetirement(
  input: Request,
  signal: AbortSignal,
  progress: Progress,
) {
  const { plan, policy, memberId, until, market } = input;
  const { stop, months, trials } = validate(input);
  const paths = market
    ? commonMarketPaths(plan, market.mix, trials, 765408, 5).paths
    : [];
  const cases = supportCases(input);
  const choices = options(policy);
  const step = checkpoint(signal, progress);
  const each = months + 1 + trials;
  const branches = [];
  for (const [k, { esa, terms }] of cases.entries()) {
    const rows = [];
    for (const [index, choice] of choices.entries()) {
      const tick = (n: number) =>
        step(
          (k * choices.length + index) * each + n,
          cases.length * choices.length * each,
        );
      const path = overlay(
        plan,
        cashEvents(terms, choice.indices, true).events,
      );
      const outcome = await compare(path, memberId, stop, months, paths, tick);
      rows.push({
        ...choice,
        ...outcome,
        claimPremiums: sumAmounts(
          0,
          ...choice.indices.map((i) => terms[i]!.premiums),
        ),
        fullPremiums: sumAmounts(
          0,
          ...choice.indices.map((i) => terms[i]!.fullPremiums),
        ),
      });
    }
    const support = supportImpact(plan, terms[0]!, policy.memberId);
    branches.push({ esa, rows, support, net: support?.net });
  }
  const { rows, support } = branches.find(
    (b) => b.esa === policy.sickness?.esa,
  )!;
  const baseline = rows[0]?.extra;
  return {
    stop,
    until,
    months,
    trials,
    support,
    branches: branches.length > 1 ? branches : undefined,
    rows: rows.map((row) => ({
      ...row,
      saved:
        baseline != null && row.extra != null
          ? baseline - row.extra
          : undefined,
    })),
  };
}
function validate({ s, plan, policy, memberId, until, market }: Request) {
  const stop = s.members.find((m) => m.memberId === memberId)?.stopDate;
  if (
    !stop ||
    memberId === policy.memberId ||
    (policy.type === "Redundancy" && policy.both)
  )
    throw new Error("Choose a different earner who stays in work.");
  const months = monthDistance(stop, until);
  if (
    !Number.isInteger(months) ||
    months < 0 ||
    monthDistance(until, plan.endDate) < 0
  )
    throw new Error(
      "Choose a date from planned retirement to the end of the forecast.",
    );
  const trials = market?.trials ?? 0;
  if (!Number.isInteger(trials) || trials < 0 || trials > 2000)
    throw new Error("Choose up to 2,000 trials.");
  return { stop, months, trials };
}
async function compare(
  path: HouseholdPlan,
  memberId: string,
  stop: string,
  months: number,
  paths: ReturnType<typeof commonMarketPaths>["paths"],
  tick: (n: number) => Promise<void>,
) {
  const prepared = statementPayroll(path, true);
  const at = (n: number) => extend(prepared, memberId, stop, monthAt(stop, n));
  const selected = at(months);
  const ledger = projectHousehold(selected);
  if (ledger.some((r) => r.ledger.unpostedIncome >= 0.005))
    throw new Error("Choose an accessible account for surplus income.");
  const gap = ledger.find((r) => r.shortfall >= 0.005)?.date;
  const test = householdFundingTest(prepared);
  let extra: number | undefined;
  // A timed expense or shock can make later dates worse. Scan in order.
  for (let n = 0; n <= months; n++) {
    await tick(n);
    const { work, retirementDate } = at(n);
    if (n === months ? !gap : test({ work, retirementDate })) {
      extra = n;
      break;
    }
  }
  let failures = 0;
  const funded = householdFundingTest(
    { ...selected, preserveCashReturns: true },
    "simulation",
  );
  for (const [i, monthlyRealReturns] of paths.entries()) {
    await tick(months + 1 + i);
    if (!funded({ monthlyRealReturns })) failures++;
  }
  return {
    extra,
    gap,
    date: extra == null ? null : monthAt(stop, extra),
    failures,
    skipped: ledger.some((r) => r.unallocated >= 0.005),
  };
}
