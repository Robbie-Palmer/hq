import type { AssetTrackerData } from "./assetTrackerData";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import {
  canEstimatePay,
  forecastPayroll,
  memberShare,
  withForecastPayroll,
} from "./datedPayroll";
import { salaryMemberId } from "./household";
import { taxJurisdiction } from "./jobMoveScenario";
import {
  getCurrentCompensationAmounts,
  getCurrentRecurringPayBasis,
} from "./portfolioReconciliation";
import type { RecurringFlow } from "./recurringFlow";
import { isOneOffPay, salaryForecastAmounts } from "./salaryCalculation";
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
  const salary = role && salaryForecastAmounts(role, asOfDate);
  return { role, annualGrossSalary, salary };
}

function payShare(data: AssetTrackerData, id: string, flow: RecurringFlow) {
  return flow.compensationKind === "sideIncome"
    ? 0
    : memberShare(data, id, flow);
}
export function employmentPayReferences(
  data: AssetTrackerData,
  repository: AssetTrackerRepository,
  asOfDate: string,
  changes = forecastPayroll(data, asOfDate),
) {
  const { members, activeScope } = data.household;
  const primaryId = members[0]?.id;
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
  const projected = {
    ...gbpRepository,
    recurringFlows: withForecastPayroll(gbpRepository.recurringFlows, changes),
  };
  const salaryHistory = currentSalaryHistory(repository.salaryHistory).filter(
    (record) =>
      !isOneOffPay(record) &&
      record.effectiveStart <= asOfDate &&
      (record.effectiveEnd == null || record.effectiveEnd >= asOfDate),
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
        return payShare(data, id, flow);
      };
      const amounts = getCurrentCompensationAmounts(
        projected,
        asOfDate,
        shareOf,
      );
      const recurring = getCurrentRecurringPayBasis(
        gbpRepository,
        asOfDate,
        shareOf,
      );
      const roles = salaryHistory.filter(
        (record) => salaryMemberId(record, members) === id,
      );
      const {
        role: currentRole,
        annualGrossSalary,
        salary,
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
        annualTakeHome:
          recurring.latestRecordedPayStart == null
            ? (salary?.annualTakeHome ?? null)
            : (amounts?.annualTakeHomeIncome ?? null),
        ...(gbpRepository.recurringFlows.some(
          (f) =>
            changes.has(f.id) &&
            f.compensationKind === "takeHomeIncome" &&
            shareOf(f) > 0,
        ) && {
          recordedTakeHome: getCurrentCompensationAmounts(
            gbpRepository,
            asOfDate,
            shareOf,
          )?.annualTakeHomeIncome,
        }),
        annualGrossSalary,
        annualRecordedGrossPay: recurring.annualRecordedGrossPay,
        annualOtherDeductions: salary?.annualOtherDeductions,
        unsupportedPayroll:
          currentRole && !canEstimatePay(currentRole, profile),
        salaryNewerThanTakeHome:
          currentRole != null &&
          recurring.latestRecordedPayStart != null &&
          currentRole.effectiveStart > recurring.latestRecordedPayStart,
        annualEmployeePension:
          amounts?.annualEmployeePensionContribution ||
          salary?.annualEmployeePension ||
          0,
        annualEmployerPension:
          amounts?.annualEmployerPensionContribution ||
          salary?.annualEmployerPension ||
          0,
        pensionMethod: salary?.pensionMethod ?? null,
        ...(salary && {
          employerPolicy: salary.employerPolicy,
          employeeBasis: salary.employeeBasis,
          pensionPayPeriod: salary.pensionPayPeriod,
          annualPensionablePayPence: salary.annualPensionablePayPence,
        }),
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
