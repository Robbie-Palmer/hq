import { sumAmounts } from "finance-money";
import {
  canDraw,
  earliestRetirement,
  extendFinalRoles,
  type HouseholdPlan,
  pensionBridge,
  projectHousehold,
  retirementStressTests,
} from "finance-portfolio";
import { checkpoint, type Progress } from "./comparisonProgress";

export function scenarioProjection(plan: HouseholdPlan) {
  const rows = projectHousehold(statementPayroll(plan));
  const bridge = pensionBridge(plan, rows);
  const cash = plan.accounts.filter((a) => a.kind === "cash");
  const cashBalances = rows.map((row) =>
    sumAmounts(
      ...cash
        .filter((a) => canDraw(a, row.date))
        .map((a) => row.balances[a.id] ?? 0),
    ),
  );
  const spending = rows.map((row) =>
    sumAmounts(
      row.spending,
      ...row.ledger.movements
        .filter((m) => m.kind === "payment" || m.kind === "instalment")
        .map((m) => -m.amount),
    ),
  );
  return {
    plan,
    rows,
    cashBalances,
    summary: {
      firstCashGap: cash.length
        ? rows.find((_, i) => (cashBalances[i] ?? 0) <= 0)?.date
        : undefined,
      shortfall: rows.find((r) => r.shortfall >= 0.005)?.date,
      bridgeEnd: bridge.bridgeEnd,
      bridgeGap: bridge.gap,
      netWorth: rows.at(-1)?.netWorth ?? 0,
      low: Math.min(...rows.map((r) => r.accessible)),
      tax: sumAmounts(...rows.map((r) => r.tax)),
      spending: sumAmounts(...spending),
      peakDebt: Math.max(...rows.map((r) => r.shortfallDebt ?? 0)),
    },
  };
}

type Candidate = {
  key: string;
  label: string;
  plan?: HouseholdPlan;
  error?: string;
};

export async function rankTimelines(
  { candidates, today }: Readonly<{ candidates: Candidate[]; today: string }>,
  signal: AbortSignal,
  progress: Progress,
) {
  const basis = candidates[0]?.plan;
  if (!basis) throw new Error("Check the draft before comparing plans.");
  const next = checkpoint(signal, progress);
  const rows = [];
  const excluded: string[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const { key, label, plan, error } = candidate;
    if (plan?.startDate !== basis.startDate || plan.endDate !== basis.endDate) {
      excluded.push(`${label} · ${error ?? "Check the forecast dates."}`);
      continue;
    }
    const prepared = statementPayroll(plan, true);
    const tests = retirementStressTests(prepared, today);
    const run = async (trial: HouseholdPlan, offset: number) => {
      await next(index * 3 + offset, 3 * candidates.length);
      return earliestRetirement(extendFinalRoles(trial), today);
    };
    rows.push({
      key,
      label,
      now: await run(prepared, 0),
      higherSpending: await run(tests.higherSpending, 1),
      shock: await run(tests.shock, 2),
    });
  }
  return { rows, excluded };
}

// Keep the salary and pension on the statement date. Crediting the entire
// month's earnings at the opening would fund bills that fall before payday.
export function statementPayroll(
  plan: HouseholdPlan,
  keepJobs = !!plan.savingPolicy || !!plan.properties?.length || !!plan.rental,
): HouseholdPlan {
  if (!plan.periods) return plan;
  // Savings and property tax need the original employment windows. Credit
  // these jobs on payday itself, after earlier bills in the same period.
  const work = keepJobs ? plan.work : [];
  const periods = plan.periods.map((period) => {
    const date = period.date;
    const month = date.slice(0, 7);
    const employees = keepJobs
      ? []
      : plan.work.filter(
          (w) =>
            w.startDate.slice(0, 7) <= month &&
            month < (w.endDate ?? plan.retirementDate).slice(0, 7),
        );
    const netIncome = sumAmounts(
      period.netIncome ?? 0,
      ...employees.map((w) => w.annualNetPay / 12),
    );
    const pensions = employees.flatMap((w) =>
      w.pensionAccountId && w.annualPension
        ? [
            {
              accountId: w.pensionAccountId,
              date,
              amount: w.annualPension / 12,
              label: "Pension contribution",
            },
          ]
        : [],
    );
    const changes = plan.flows.filter((flow) => flow.date === date);
    // Preserve the statement's ordering of sales, receipts and mortgage payments.
    const flows = [
      ...pensions,
      ...changes.filter((f) => f.amount >= 0),
      ...period.flows,
      ...changes.filter((f) => f.amount < 0),
    ].sort((a, b) => a.date.localeCompare(b.date));
    return { ...period, flows, netIncome };
  });
  return { ...plan, periods, work, flows: [] };
}
