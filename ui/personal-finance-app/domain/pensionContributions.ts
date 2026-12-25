import { monthlyReceivedAmount, type RecurringFlow } from "./recurringFlow";

export type PensionContributionPlan = {
  accountId: string;
  annualEmployeeGross: number;
  annualEmployer: number;
};

// The draft sets the totals. Recurring payments only determine their split.
export function allocatePensions(
  totals: Omit<PensionContributionPlan, "accountId">,
  pensions: readonly { id: string; estimatedOnlyPension?: boolean }[],
  flows: readonly RecurringFlow[],
  date: string,
): PensionContributionPlan[] {
  if (totals.annualEmployeeGross === 0 && totals.annualEmployer === 0)
    return [];
  const plans = pensions.map(({ id: accountId }) => ({
    accountId,
    annualEmployeeGross: 0,
    annualEmployer: 0,
  }));
  if (!plans.length)
    throw new Error("Pension contributions need a tracked pension account");
  // A forecast can identify locked capital without changing the sole
  // recorded destination for a contribution with no payment weights.
  const recorded = plans.filter((_, i) => !pensions[i]?.estimatedOnlyPension);
  const fallback = recorded.length === 1 ? recorded[0] : undefined;
  for (const [kind, field, source] of [
    ["employeePension", "annualEmployeeGross", "employee"],
    ["employerPension", "annualEmployer", "employer"],
  ] as const) {
    if (totals[field] === 0) continue;
    const active = flows.filter(
      (f) =>
        f.compensationKind === kind &&
        f.startDate <= date &&
        (!f.endDate || f.endDate >= date),
    );
    if (!active.length && fallback) {
      fallback[field] = totals[field];
      continue;
    }
    const sum = setPaymentWeights(plans, active, field);
    if (!sum)
      throw new Error(
        `Assign ${source} pension contributions to accounts in Cash flow for the projection start date.`,
      );
    for (const plan of plans) plan[field] = (totals[field] * plan[field]) / sum;
  }
  return plans.filter(
    (plan) => plan.annualEmployeeGross !== 0 || plan.annualEmployer !== 0,
  );
}

function setPaymentWeights(
  plans: PensionContributionPlan[],
  active: readonly RecurringFlow[],
  field: "annualEmployeeGross" | "annualEmployer",
) {
  let sum = 0;
  for (const flow of active) {
    const target = plans.find((plan) => plan.accountId === flow.toAccountId);
    if (!target)
      throw new Error(
        `Check the destination of “${flow.name}” in Cash flow. Choose an open pension with a balance in the plan currency.`,
      );
    const weight = monthlyReceivedAmount(flow);
    target[field] += weight;
    sum += weight;
  }
  return sum;
}
