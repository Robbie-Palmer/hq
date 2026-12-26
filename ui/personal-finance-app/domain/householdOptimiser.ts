import { sumAmounts } from "finance-money";
import {
  compareRetirementMonth,
  extendFinalRoles,
  forecastMonths,
  type HouseholdPlan,
  optimiseHousehold,
  rankSavingChoices,
  retirementStressTests,
  type SavingOption,
  savingPlan,
  scheduledTargets,
  subscriptionYear,
  timingChoices,
} from "finance-portfolio";
import {
  directSippQuote,
  ruleDataset,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import type {
  HouseholdScenario,
  RiskMix,
} from "personal-finance-contracts/planner-drafts";
import {
  type AllocationChoice,
  equivalentSacrifice,
  payrollRole,
} from "./allocationStudy";
import { checkpoint, type Progress } from "./comparisonProgress";
import { commonMarketPaths } from "./pairedRisk";
import { payrollBreakdown, policyEmployer } from "./projectedPayroll";
import type { SacrificeOffer } from "./savingTradeoffs";
import { statementPayroll } from "./scenarioComparison";
export type SavingSettings = NonNullable<HouseholdScenario["optimiser"]>;
type Inputs = {
  plan: HouseholdPlan;
  choices: AllocationChoice[];
  cashIds: string[];
  today: string;
  members?: HouseholdScenario["members"];
};

function allFlows(plan: HouseholdPlan) {
  return [...plan.flows, ...(plan.periods?.flatMap((p) => p.flows) ?? [])];
}

// Allowances are shared by all ISA wrappers belonging to the same person.
function subscriptionRoom(
  { plan, choices, today }: Inputs,
  owner: string,
  usedPence: number,
) {
  const year = ukTaxYearForDate(today);
  const rules = ruleDataset.householdTax.filter(
    (r) => r.legalStatus === "enacted",
  );
  const current = rules.find((r) => r.taxYear === year);
  if (!current) return;
  const ordered = rules.toSorted((a, b) => b.taxYear.localeCompare(a.taxYear));
  const ids = new Set(
    choices.filter((c) => c.owner === owner).flatMap((c) => c.isaIds),
  );
  const dates = plan.periods?.map((p) => p.date) ?? forecastMonths(plan);
  const taxYear = (date: string) => subscriptionYear(date, !!plan.periods);
  const room: Record<number, number> = {};
  for (const date of dates) {
    if (date < today) continue;
    const y = taxYear(date);
    const limit =
      ordered.find((r) => Number(r.taxYear.slice(0, 4)) <= y) ?? current;
    room[y] =
      (limit.isaAnnualAllowancePence -
        (year.startsWith(String(y)) ? usedPence : 0)) /
      100;
  }
  for (const f of allFlows(plan)) {
    if (
      !f.accountId ||
      !ids.has(f.accountId) ||
      f.date <= today ||
      (!f.fromAccountId && f.amount <= 0)
    )
      continue;
    const y = taxYear(f.date);
    room[y] = (room[y] ?? 0) - (f.received ?? Math.abs(f.amount));
  }
  return { owner, room };
}

function loanOption(
  plan: HouseholdPlan,
  today: string,
  { id, loan }: AllocationChoice,
): SavingOption | string {
  if (!loan || loan.mortgageTerms.overpaymentAllowance?.chargeRate)
    return "Check the mortgage terms and early repayment charges";
  if (
    !allFlows(plan).some((f) => f.debtId === id && f.date > today) ||
    allFlows(plan).some((f) =>
      f.housingRelease?.liabilitySettlements.some((l) => l.accountId === id),
    )
  )
    return "Needs a continuing mortgage schedule";
  return { id };
}

function destination(
  input: Inputs,
  choice: AllocationChoice,
): SavingOption | string {
  const { plan, today } = input;
  const { id, owner } = choice;
  const a = plan.accounts.find((a) => a.id === id);
  if (!a || (a.excludeFromFi && !a.isMortgage))
    return "Excluded from retirement funding";
  if (a.isMortgage) return loanOption(plan, today, choice);
  if (a.kind === "taxable")
    return a.fundTax ? { id } : "Link a taxable fund and its acquisition cost";
  if (a.kind === "isa") {
    if (!a.accessibleFrom || a.accessibleFrom > today)
      return "Restricted access";
    const isa =
      owner &&
      choice.isaUsedPence != null &&
      subscriptionRoom(input, owner, choice.isaUsedPence);
    return isa
      ? { id, isa }
      : "Check the owner and current ISA subscriptions in UK Tax";
  }
  return pensionOption(input, choice);
}

function reductionQuote(owner: string, offer: SacrificeOffer) {
  const { date, gross, jurisdiction, employee, employer, policy } = offer;
  if (employee < 1200) return;
  const reduced = employee - 1200;
  const nextEmployer = policy
    ? policyEmployer(date, gross, reduced, policy, offer)
    : employer;
  if (nextEmployer == null) return;
  const net = (e: number, r: number) =>
    payrollBreakdown(
      date,
      jurisdiction,
      gross,
      e,
      r,
      offer.annualOtherDeductions,
    )?.takeHomePayPence;
  const before = net(employee, employer);
  const after = net(reduced, nextEmployer);
  if (before == null || after == null || after <= before) return;
  return {
    owner,
    extraPay: (after - before) / 100,
    pensionLost: 1200 + employer - nextEmployer,
    fixedEmployer: !policy,
  };
}

function verifiedPayroll(
  { plan, today }: Inputs,
  id: string,
  owner: string,
  offer: Pick<SacrificeOffer, "employee" | "employer">,
) {
  const job = payrollRole(plan, owner, id, today, true);
  if (
    !job ||
    Math.abs(job.annualPension - offer.employee - offer.employer) > 0.07
  )
    return;
  return { annualNetPay: job.annualNetPay, annualPension: job.annualPension };
}

// Keep the quote on today's annual payroll terms. A dated deposit only
// reduces the room for extra payments in its own subscription year.
function plannedPension({ plan, today }: Inputs, ids: string[]) {
  const totals = new Map<number, number>();
  for (const f of allFlows(plan)) {
    if (!f.accountId || !ids.includes(f.accountId) || f.date <= today) continue;
    const amount = f.fromAccountId
      ? (f.received ?? Math.abs(f.amount))
      : f.amount;
    if (amount <= 0) continue;
    const year = subscriptionYear(f.date, !!plan.periods);
    totals.set(year, sumAmounts(totals.get(year) ?? 0, amount));
  }
  return (fits: (deposit: number) => boolean) =>
    Array.from(totals)
      .filter(([, total]) => !fits(total))
      .map(([year]) => year);
}

function pensionOption(
  input: Inputs,
  { id, owner, offer, pensionIds }: AllocationChoice,
): SavingOption | string {
  const { plan } = input;
  if (
    !offer ||
    !owner ||
    !plan.accounts.find((a) => a.id === id)?.accessibleFrom
  )
    return "Needs workplace salary sacrifice terms and pension access date";
  const payroll = verifiedPayroll(input, id, owner, offer);
  if (!payroll) return "Scenario pension differs from current payroll";
  const blockedByDeposits = plannedPension(input, pensionIds);
  const quotes = new Map<number, SavingTargetQuote>();
  function quote(cost: number) {
    if (!quotes.has(cost)) {
      const q =
        offer &&
        equivalentSacrifice(offer, (Math.round(cost * 100) * 12) / 100);
      quotes.set(
        cost,
        q && q.pensionRoom >= 0 && owner
          ? {
              memberId: owner,
              sacrifice: q.pension - q.employerExtra,
              gross: Math.round((q.pension * 100) / 12) / 100,
              payroll,
              excludedYears: blockedByDeposits(
                (amount) => amount <= q.pensionRoom,
              ),
            }
          : undefined,
      );
    }
    return quotes.get(cost);
  }
  return { id, quote, reduction: reductionQuote(owner, offer) };
}
type SavingTargetQuote = ReturnType<NonNullable<SavingOption["quote"]>>;

function directOption(
  input: Inputs,
  choice: AllocationChoice,
  workplaceId: string,
): SavingOption | string {
  const workplace = input.choices.find(
    (c) => c.id === workplaceId && c.owner === choice.owner,
  );
  const offer = workplace?.sippPayroll ?? workplace?.offer;
  const memberId = choice.owner;
  if (!offer || !memberId || !workplace)
    return "Confirm current payroll terms and earnings first";
  const payroll = verifiedPayroll(input, workplaceId, memberId, offer);
  if (!payroll) return "Scenario pension differs from current payroll";
  const blockedByDeposits = plannedPension(input, workplace.pensionIds);
  const quotes = new Map<string, SavingTargetQuote>();
  return {
    id: choice.id,
    direct: true,
    quote(cost, prior) {
      const joint = prior?.find((t) => t.id === workplaceId)?.pension;
      const key = cost + "/" + (joint?.sacrifice ?? 0);
      if (!quotes.has(key)) {
        const sacrifice = joint?.sacrifice ?? 0;
        const combined = {
          ...offer,
          employee: offer.employee + sacrifice,
          employer: offer.employer + (joint?.gross ?? 0) * 12 - sacrifice,
        };
        const q = directSippQuote(combined, cost);
        quotes.set(
          key,
          q && {
            ...q,
            memberId,
            workplaceId,
            payroll,
            excludedYears: blockedByDeposits(
              (amount) => !!directSippQuote(combined, cost, amount),
            ),
            requiresWorkplace: !!joint,
          },
        );
      }
      return quotes.get(key);
    },
  };
}

function pensionPlan(input: Inputs): HouseholdPlan {
  const { plan, today, choices } = input;
  const pensionSwitches = input.members?.flatMap(
    ({ memberId, pensionAccountId: from, sipp }) => {
      if (!sipp) return [];
      const { accountId: to, ...settings } = sipp;
      const eligible = (id: string) =>
        choices.some((c) => c.owner === memberId && c.id === id) &&
        plan.accounts.some(
          (a) =>
            a.id === id &&
            a.kind === "pension" &&
            !a.excludeFromFi &&
            a.accessibleFrom &&
            (!a.ownerId || a.ownerId === memberId),
        );
      if (!from || !eligible(from) || !eligible(to))
        throw new Error(
          "Check SIPP and workplace ownership, inclusion and pension access dates.",
        );
      return [{ ...settings, memberId, from, to, start: today }];
    },
  );
  if (!pensionSwitches?.length) return plan;
  return {
    ...plan,
    pensionSwitches,
    accounts: plan.accounts.map((a) =>
      a.kind === "pension"
        ? {
            ...a,
            ownerId: a.ownerId ?? choices.find((c) => c.id === a.id)?.owner,
          }
        : a,
    ),
  };
}

function savingOptions(input: Inputs, plan: HouseholdPlan) {
  const { choices } = input;
  const skipped: string[] = [];
  const options = choices.flatMap((c) => {
    const from = plan.pensionSwitches?.find((t) => t.to === c.id)?.from;
    const option = from ? directOption(input, c, from) : destination(input, c);
    if (typeof option !== "string") return [option];
    skipped.push(`${c.name} · ${option}`);
    return [];
  });
  return { options, skipped };
}

export function applyScenarioSavings(
  input: Inputs,
  savings: NonNullable<HouseholdScenario["savings"]>,
) {
  const { plan: base, today } = input;
  const dates = base.periods?.map((p) => p.date) ?? forecastMonths(base);
  const first = dates.find((date) => date >= today);
  if (!first || first.slice(0, 7) >= base.retirementDate.slice(0, 7))
    return base;
  const targets = savings.targets.filter(
    (t) => !t.until || t.until.slice(0, 7) > first.slice(0, 7),
  );
  // A deliberately empty schedule routes surplus to reserve cash. Expired payments do not.
  if (savings.targets.length && !targets.length && !savings.transfers)
    return base;
  if (!input.cashIds.length)
    throw new Error(
      "Include accessible cash in your reserve plan or remove monthly saving.",
    );
  const budget = targets.reduce((sum, t) => sum + t.amount, 0);
  const plan = pensionPlan(input);
  const { options, skipped } = savingOptions(input, plan);
  for (const t of targets) {
    if (!options.some((o) => o.id === t.accountId)) {
      const name = input.choices.find((c) => c.id === t.accountId)?.name;
      throw new Error(
        (name && skipped.find((reason) => reason.startsWith(name + " · "))) ||
          "Check the account for monthly saving.",
      );
    }
  }
  return savingPlan(
    {
      plan,
      start: input.today,
      cashIds: input.cashIds,
      reserve: savings.reserve,
      budget,
    },
    scheduledTargets(options, targets),
    savings.transfers,
  );
}

type Study = Inputs & {
  mix: RiskMix;
  settings: SavingSettings;
  excluded?: string[];
};
function prepareStudy(input: Study) {
  const { settings, cashIds, today, mix } = input;
  const plan = pensionPlan(input);
  const { options, skipped } = savingOptions(input, plan);
  const { paths } = commonMarketPaths(plan, mix, 100, 362047, 5);
  return {
    skipped,
    request: {
      plan: statementPayroll(plan, true),
      options,
      cashIds,
      start: today,
      paths,
      budget: settings.monthlyBudget,
      reserve: settings.essentialMonthly * settings.reserveMonths,
      minimumSuccess: settings.minimumSuccess,
    },
  };
}

type TimingStudy = Study & { split: NonNullable<HouseholdScenario["savings"]> };
function timingInputs(input: TimingStudy) {
  const { request } = prepareStudy(input);
  const { targets, transfers } = input.split;
  return [
    request,
    scheduledTargets(request.options, targets),
    !!transfers,
  ] as const;
}

export async function compareTiming(
  input: TimingStudy,
  signal: AbortSignal,
  progress: Progress,
) {
  return rankSavingChoices(
    ...timingInputs(input),
    checkpoint(signal, progress),
  );
}

export function independentPaths(
  plan: HouseholdPlan,
  mix: RiskMix,
  trials = 1000,
) {
  if (!Number.isInteger(trials) || trials < 1000 || trials > 10000)
    throw new Error("Use 1,000 to 10,000 validation paths.");
  return commonMarketPaths(plan, mix, trials, 918721, 5).paths;
}

type MonthStudy =
  | TimingStudy
  | {
      candidates: { key: string; plan: HouseholdPlan }[];
      mix: RiskMix;
      today: string;
      trials?: number;
    };

function monthChoices(study: MonthStudy, retirementDate: string) {
  if ("candidates" in study)
    return {
      choices: study.candidates.map(({ key, plan }) => ({
        key,
        // Fold pay into each dated statement only after choosing the stop.
        plan:
          plan.periods && !plan.savingPolicy
            ? statementPayroll({ ...extendFinalRoles(plan), retirementDate })
            : statementPayroll(plan),
      })),
      trials: study.trials,
      reference: "baseline",
    };
  const { choices } = timingChoices(...timingInputs(study));
  return {
    choices,
    trials: study.settings.validationTrials,
    reference: "cash",
  };
}

export async function checkRetirementMonth(
  {
    study,
    date,
    stress,
  }: {
    study: MonthStudy;
    date: string;
    stress: "now" | keyof ReturnType<typeof retirementStressTests>;
  },
  signal: AbortSignal,
  progress: Progress,
) {
  signal.throwIfAborted();
  const { choices, trials, reference } = monthChoices(study, date);
  const first = choices[0]?.plan;
  if (!first || date < study.today)
    throw new Error("Choose a future retirement month.");
  const paths = independentPaths(first, study.mix, trials);
  return compareRetirementMonth(
    choices.map(({ key, plan }) => ({
      key,
      plan:
        stress === "now"
          ? plan
          : retirementStressTests(plan, study.today)[stress],
    })),
    reference,
    date,
    paths,
    checkpoint(signal, progress),
  );
}

export async function optimiseScenario(
  input: Study,
  signal: AbortSignal,
  progress: Progress,
) {
  const { request, skipped } = prepareStudy(input);
  const validationPaths = independentPaths(
    request.plan,
    input.mix,
    input.settings.validationTrials,
  );
  const result = await optimiseHousehold(
    { ...request, validationPaths },
    checkpoint(signal, progress),
  );
  return { ...result, skipped: [...(input.excluded ?? []), ...skipped] };
}
