import type { AssetTrackerData } from "./assetTrackerData";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import { ownershipShare } from "./household";
import { taxJurisdiction } from "./jobMoveScenario";
import {
  getCurrentCompensationAmounts,
  getCurrentRecurringPayBasis,
} from "./portfolioReconciliation";
import type { RecurringFlow } from "./recurringFlow";
import {
  annualisedGrossPay,
  currentSalaryHistory,
  type SalaryHistoryRecord,
} from "./salaryHistory";

function currentSalaryFacts(roles: SalaryHistoryRecord[], asOfDate: string) {
  const latest = roles.at(-1);
  const role = roles.every(
    ({ employmentId }) => employmentId === latest?.employmentId,
  )
    ? latest
    : undefined;
  const annualGrossSalary =
    role?.currency === "GBP" ? annualisedGrossPay(role) : null;
  const pension = role?.employeePension;
  const pensionMethod =
    (pension?.effectiveStart != null && pension.effectiveStart > asOfDate) ||
    (pension?.effectiveEnd != null && pension.effectiveEnd < asOfDate)
      ? null
      : pension?.arrangement;
  return { role, annualGrossSalary, pensionMethod };
}

export function employmentPayReferences(
  data: AssetTrackerData,
  repository: AssetTrackerRepository,
  asOfDate: string,
) {
  const { members, activeScope } = data.household;
  const primaryId = members[0]?.id;
  const salaryMember = (person: string) => {
    const exact = members.find((member) => member.id === person);
    if (exact) return exact.id;
    const matches = members.filter(
      (member) => member.displayName.toLowerCase() === person.toLowerCase(),
    );
    return matches.length === 1 ? matches[0]?.id : undefined;
  };
  const visibleFlowIds = new Set(
    repository.recurringFlows.map((flow) => flow.id),
  );
  const gbpRepository = {
    ...repository,
    // Member views already scale amounts. Use original flows and apply ownership once.
    recurringFlows: data.recurringFlows.filter((flow) =>
      visibleFlowIds.has(flow.id),
    ),
    settings: { ...repository.settings, baseCurrency: "GBP" as const },
  };
  const salaryHistory = currentSalaryHistory(repository.salaryHistory).filter(
    ({ effectiveStart, effectiveEnd }) =>
      effectiveStart <= asOfDate &&
      (effectiveEnd == null || effectiveEnd >= asOfDate),
  );
  const savedComparisons = (data.jobMoveScenarios ?? [])
    .filter(
      ({ consultancyComparison }) =>
        consultancyComparison?.salariedRole === "current",
    )
    .toSorted(
      (left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
    );

  return members
    .filter(
      ({ id }) =>
        activeScope.kind === "household" || activeScope.memberId === id,
    )
    .map(({ id, displayName }) => {
      const shareOf = (flow: RecurringFlow) => {
        if (flow.compensationKind === "sideIncome") return 0;

        const ownership = data.ownership.recurringFlows[flow.id];
        return ownership == null
          ? Number(id === primaryId)
          : ownershipShare(ownership, id);
      };
      const amounts = getCurrentCompensationAmounts(
        gbpRepository,
        asOfDate,
        shareOf,
      );
      const recurring = getCurrentRecurringPayBasis(
        gbpRepository,
        asOfDate,
        shareOf,
      );
      const roles = salaryHistory.filter(
        ({ person }) => salaryMember(person) === id,
      );
      const {
        role: currentRole,
        annualGrossSalary,
        pensionMethod,
      } = currentSalaryFacts(roles, asOfDate);
      const profile = data.taxPosition?.profiles.find(
        ({ memberId }) => memberId === id,
      );
      const saved = savedComparisons.find(
        ({ householdMemberId, currentRole: baseline }) =>
          (householdMemberId ?? primaryId) === id &&
          (currentRole == null || baseline?.employer === currentRole.employer),
      )?.consultancyComparison;
      return {
        id,
        displayName,
        annualTakeHome: amounts?.annualTakeHomeIncome ?? null,
        annualGrossSalary,
        annualRecordedGrossPay: recurring.annualRecordedGrossPay,
        salaryNewerThanTakeHome:
          currentRole != null &&
          recurring.latestRecordedPayStart != null &&
          currentRole.effectiveStart > recurring.latestRecordedPayStart,
        annualEmployeePension: amounts?.annualEmployeePensionContribution ?? 0,
        pensionMethod,
        annualPension:
          amounts == null
            ? null
            : amounts.annualEmployeePensionContribution +
              amounts.annualEmployerPensionContribution,
        jurisdiction:
          profile?.jurisdiction ??
          taxJurisdiction(currentRole?.jurisdiction ?? ""),
        savedDaysOff:
          saved == null
            ? null
            : Math.round(
                saved.salariedWeeksOff * saved.workingDaysPerWeek * 100,
              ) / 100,
        savedWorkingDaysPerWeek: saved?.workingDaysPerWeek,
      };
    });
}
