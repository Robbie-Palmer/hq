import {
  forecastMonths,
  type HouseholdPlan,
  type SavingOption,
  savingPlan,
  scheduledTargets,
  subscriptionYear,
} from "finance-portfolio";
import {
  directSippQuote,
  ruleDataset,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { type AllocationChoice, equivalentSacrifice } from "./allocationStudy";
import type { SacrificeOffer } from "./savingTradeoffs";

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

function payrollWindow(
  { plan, today }: Inputs,
  id: string,
  owner: string,
  offer: Pick<SacrificeOffer, "employee" | "employer">,
) {
  const job = plan.work.find(
    (w) =>
      w.memberId === owner &&
      w.pensionAccountId === id &&
      w.startDate.slice(0, 7) <= today.slice(0, 7) &&
      (!w.endDate || w.endDate.slice(0, 7) > today.slice(0, 7)),
  );
  if (
    !job ||
    Math.abs(job.annualPension - offer.employee - offer.employer) > 0.07
  )
    return;
  return {
    until: job.endDate === plan.retirementDate ? undefined : job.endDate,
  };
}

function plannedPension({ plan, today }: Inputs, ids: string[]) {
  const year = ukTaxYearForDate(today);
  let total = 0;
  for (const f of allFlows(plan)) {
    if (
      f.accountId &&
      ids.includes(f.accountId) &&
      f.date > today &&
      ukTaxYearForDate(f.date) === year
    )
      total += f.fromAccountId
        ? (f.received ?? Math.abs(f.amount))
        : Math.max(0, f.amount);
  }
  return total;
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
  const matched = payrollWindow(input, id, owner, offer);
  if (!matched) return "Scenario pension differs from current payroll";
  const { until } = matched;
  const planned = plannedPension(input, pensionIds);
  const quotes = new Map<number, SavingTargetQuote>();
  function quote(cost: number) {
    if (!quotes.has(cost)) {
      const q =
        offer &&
        equivalentSacrifice(offer, (Math.round(cost * 100) * 12) / 100);
      quotes.set(
        cost,
        q && q.pensionRoom >= planned && owner
          ? {
              memberId: owner,
              sacrifice: q.pension - q.employerExtra,
              gross: Math.round((q.pension * 100) / 12) / 100,
              until,
            }
          : undefined,
      );
    }
    return quotes.get(cost);
  }
  return { id, quote };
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
  const matched = payrollWindow(input, workplaceId, memberId, offer);
  if (!matched) return "Scenario pension differs from current payroll";
  const { until } = matched;
  const planned = plannedPension(input, workplace.pensionIds);
  const quotes = new Map<string, SavingTargetQuote>();
  return {
    id: choice.id,
    direct: true,
    quote(cost, prior) {
      const joint = prior?.find((t) => t.id === workplaceId)?.pension;
      const key = cost + "/" + (joint?.sacrifice ?? 0);
      if (!quotes.has(key)) {
        const sacrifice = joint?.sacrifice ?? 0;
        const q = directSippQuote(
          {
            ...offer,
            employee: offer.employee + sacrifice,
            employer: offer.employer + (joint?.gross ?? 0) * 12 - sacrifice,
          },
          cost,
          planned,
        );
        quotes.set(
          key,
          q && {
            ...q,
            memberId,
            workplaceId,
            until,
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
  if (!input.cashIds.length)
    throw new Error(
      "Include accessible cash in your reserve plan or remove monthly saving.",
    );
  const budget = savings.targets.reduce((sum, t) => sum + t.amount, 0);
  const plan = pensionPlan(input);
  const { options, skipped } = savingOptions(input, plan);
  for (const t of savings.targets) {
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
    scheduledTargets(options, savings.targets),
    savings.transfers,
  );
}
