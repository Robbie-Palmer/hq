import { type HouseholdPlan, reserveCash } from "finance-portfolio";
import { ukTaxYearForDate } from "finance-tax-rules/historical-salary";
import type { AllocationChoice } from "../domain/allocationStudy";
import { matchingSalary } from "../domain/scenarioTaxes";
import { planningMembers } from "../domain/statePension";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
export const allocationFields = selectAssetTrackerFields(
  "employmentPayReferences",
  "household",
  "householdAccounts",
  "accountDetails",
  "taxPosition",
  "taxEstimate",
  "emergencyFundAnalysis",
);
type Tracker = ReturnType<typeof allocationFields>;
export function reserveAccounts(plan: HouseholdPlan, t: Tracker) {
  const sources = t.emergencyFundAnalysis?.sources
    .filter(
      (s) => s.included && !s.policy.capitalRiskRate && !s.policy.withdrawalFee,
    )
    .map((s) => s.accountId);
  return reserveCash(plan, sources ?? plan.accounts.map((a) => a.id));
}
function payrollFor(
  plan: HouseholdPlan,
  t: Tracker,
  account: string,
  memberId: string,
  date: string,
) {
  const pay = t.employmentPayReferences.find((p) => p.id === memberId);
  const profile = t.taxPosition?.profiles.find((p) => p.memberId === memberId);
  if (
    !pay?.pensionMethod ||
    pay.pensionMethod === "other" ||
    pay.pensionMethod === "unknown" ||
    profile?.flexiblyAccessedPension
  )
    return;
  const month = date.slice(0, 7);
  const linked = plan.work.find(
    (w) =>
      w.memberId === memberId &&
      w.pensionAccountId === account &&
      w.startDate.slice(0, 7) <= month &&
      month < (w.endDate ?? plan.retirementDate).slice(0, 7),
  );
  if (!linked) return;
  const match = matchingSalary(
    pay,
    date,
    linked.annualNetPay,
    linked.annualPension,
  );
  if (!match) return;
  return {
    date,
    method: pay.pensionMethod,
    gross: match.gross,
    jurisdiction: match.jurisdiction,
    employee: match.payroll.annualEmployeePension,
    employer: match.payroll.annualEmployerPension,
    annualOtherDeductions: match.payroll.annualOtherDeductions,
    employerMatch: 0,
    isaUsed: 0,
    policy:
      pay.employerPolicy?.kind === "unknown" ? undefined : pay.employerPolicy,
    employeeBasis: pay.employeeBasis,
    pensionPayPeriod: pay.pensionPayPeriod,
    annualPensionablePayPence: pay.annualPensionablePayPence,
  };
}

function manualAmounts(
  kind: HouseholdPlan["accounts"][number]["kind"],
  amount: number | undefined,
) {
  if (kind === "isa") return { isaRoom: amount };
  if (kind === "pension") return { manualPension: amount };
  return {};
}

function isDestination(a: HouseholdPlan["accounts"][number]) {
  return (
    !a.excludeFromSurplus &&
    (a.isMortgage || ["isa", "pension", "taxable"].includes(a.kind))
  );
}
export function allocationOptions(
  plan: HouseholdPlan,
  t: Tracker,
  custom: ReadonlyMap<string, number> = new Map(),
  date = plan.startDate,
) {
  const owners = new Map(
    t.householdAccounts.map(({ id, ownership }) => [
      id,
      ownership.kind === "personal" ? ownership.memberId : undefined,
    ]),
  );
  const people = planningMembers(t.household);
  const tax =
    t.taxEstimate?.taxYear === ukTaxYearForDate(date)
      ? t.taxEstimate
      : undefined;
  const skipped: string[] = [];
  const choices = plan.accounts.flatMap<AllocationChoice>((a) => {
    if (!isDestination(a)) return [];
    const member = people.find((m) => m.id === owners.get(a.id));
    if (!member && !a.isMortgage) {
      skipped.push(`${a.name} · No individual owner in this view`);
      return [];
    }
    const personal = t.accountDetails.filter(
      (d) => owners.get(d.id) === member?.id,
    );
    const details = t.accountDetails.find((d) => d.id === a.id);
    const payroll =
      a.kind === "pension" && member
        ? payrollFor(plan, t, a.id, member.id, date)
        : undefined;
    const offer = payroll?.method === "salarySacrifice" ? payroll : undefined;
    return [
      {
        id: a.id,
        owner: member?.id,
        name: [member?.displayName, a.name].filter(Boolean).join(" · "),
        isaIds: personal
          .filter(
            (d) => d.taxWrapper === "isa" || d.taxWrapper === "lifetime-isa",
          )
          .map((d) => d.id),
        pensionIds: personal
          .filter((d) => d.taxWrapper === "pension")
          .map((d) => d.id),
        isaUsedPence: tax?.people.find((p) => p.memberId === member?.id)
          ?.allowances?.isaContributionsPence,
        offer,
        sippPayroll: payroll,
        ...manualAmounts(a.kind, offer ? undefined : custom.get(a.id)),
        loan: details?.mortgageTerms
          ? {
              mortgageTerms: details.mortgageTerms,
              expectedAnnualReturn: details.expectedAnnualReturn,
              expectedReturnChanges: details.expectedReturnChanges,
            }
          : undefined,
      },
    ];
  });
  return { choices, skipped };
}
