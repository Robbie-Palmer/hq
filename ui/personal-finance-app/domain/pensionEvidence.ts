import { Decimal, minorUnits } from "finance-money";
import { type HouseholdPlan, statePensionMonth } from "finance-portfolio";
import { ruleDataset } from "finance-tax-rules/dataset";
import { ukTaxYearForDate } from "finance-tax-rules/historical-salary";
import { esaContributionYears } from "finance-tax-rules/sickness";
import type { AssetTrackerData } from "./assetTrackerData";
import { incomeOwner, salaryMemberId } from "./household";
import { taxJurisdiction } from "./jobMoveScenario";
import {
  currentSalaryHistory,
  type SalaryHistoryRecord,
} from "./salaryHistory";
import { monthAt } from "./workSpending";

type EvidenceData = Pick<
  AssetTrackerData,
  "household" | "ownership" | "incomeHistory" | "salaryHistory"
>;
type YearEvidence = { year: string; basis: "salary" | "income" | "partial" };

// NI rates change within some years, but the earnings limits in those years stay the same.
const limits = new Map(
  ruleDataset.nationalInsurance.map((rule) => [rule.taxYear, rule.thresholds]),
);

function ownIncome(data: EvidenceData, memberId: string) {
  return data.incomeHistory.filter((row) => {
    const owner = incomeOwner(data, row);
    return (
      owner.kind === "personal" &&
      owner.memberId === memberId &&
      row.amount > 0 &&
      row.currency === "GBP"
    );
  });
}

// currentSalaryHistory orders changes by effective date. A later rate replaces
// an earlier one for the same job, even if the new rate has since expired.
function monthlySalary(
  records: SalaryHistoryRecord[],
  from: string,
  to: string,
) {
  const jobs = new Map<string, SalaryHistoryRecord>();
  for (const record of records) {
    if (record.effectiveStart <= to && record.amountKind === "annualSalary") {
      jobs.set(record.employmentId, record);
    }
  }
  let annual = 0;
  for (const job of jobs.values()) {
    if (job.currency !== "GBP" || !isUk(job.jurisdiction)) continue;
    if (
      job.effectiveStart > from ||
      (job.effectiveEnd && job.effectiveEnd < to)
    )
      continue;
    annual = Math.max(annual, job.grossPay ?? 0);
  }
  return new Decimal(annual).div(12);
}

// Stored pay can exceed the safe integer range in pence. Apply the NI
// ceiling first, including the remaining allowance for later receipts.
function cappedPence(pounds: number | Decimal, limitPence: number) {
  return minorUnits(Decimal.min(pounds, limitPence / 100));
}

function isUk(jurisdiction: string) {
  return (
    jurisdiction.trim().toUpperCase() === "UK" ||
    taxJurisdiction(jurisdiction) != null
  );
}

function boundary(year: string, month: number, day: number) {
  return new Date(Date.UTC(Number(year.slice(0, 4)), 3 + month, day))
    .toISOString()
    .slice(0, 10);
}

// Approximate the qualifying earnings factor in tax months (6th to 5th).
// https://www.gov.uk/government/publications/decision-makers-guide-vol-12-pensions-staff-guide
function evidenceForYear(
  year: string,
  thresholds: (typeof ruleDataset.nationalInsurance)[number]["thresholds"],
  after: string,
  salaries: SalaryHistoryRecord[],
  income: EvidenceData["incomeHistory"],
): YearEvidence | undefined {
  const { lowerEarningsLimitPence: lower, upperEarningsLimitPence: upper } =
    thresholds;
  const limit = lower.weekly * 52;
  const credit = (pence: number) => (pence < lower.monthly ? 0 : pence);
  let salary = 0;
  let receipts = 0;
  let hasPay = false;
  for (let i = 0; i < 12; i++) {
    const from = boundary(year, i, 6);
    if (from.slice(0, 7) <= after) continue;
    const to = boundary(year, i + 1, 5);
    const gross = cappedPence(monthlySalary(salaries, from, to), upper.monthly);
    const paid = income
      .filter((r) => r.date >= from && r.date <= to)
      .reduce((sum, r) => sum + cappedPence(r.amount, upper.monthly - sum), 0);
    hasPay ||= gross > 0 || paid > 0;
    salary += credit(gross);
    receipts += credit(paid);
  }
  // Test the sources independently. Receipts can be the same salary after tax.
  if (salary >= limit) return { year, basis: "salary" };
  if (receipts >= limit) return { year, basis: "income" };
  if (hasPay) return { year, basis: "partial" };
}

function completedYears(
  birthMonth: string,
  untilDate: string,
  salaries: SalaryHistoryRecord[],
  income: EvidenceData["incomeHistory"],
) {
  const years: YearEvidence[] = [];
  // With only a birth month, start after the sixteenth birthday month.
  const birthday = `${Number(birthMonth.slice(0, 4)) + 16}-${birthMonth.slice(5)}`;
  const until = ukTaxYearForDate(untilDate);
  for (const [year, thresholds] of limits) {
    if (year < "2016-17" || year >= until) continue;
    const evidence = evidenceForYear(
      year,
      thresholds,
      birthday,
      salaries,
      income,
    );
    if (evidence) years.push(evidence);
  }
  return years;
}

export function pensionEvidence(data: EvidenceData, today: string) {
  const roles = currentSalaryHistory(data.salaryHistory);
  const { members } = data.household;
  return members.flatMap((member) => {
    const { birthMonth, id } = member;
    if (!birthMonth || member.statePension) return [];
    const date = statePensionMonth(birthMonth);
    if (!date) return [];
    const salaries = roles.filter((r) => salaryMemberId(r, members) === id);
    const income = ownIncome(data, id);
    const years = completedYears(
      birthMonth,
      today < date.startDate ? today : date.startDate,
      salaries,
      income,
    );
    if (!years.length) return [];
    return [
      {
        ...date,
        memberId: id,
        asOfDate: today,
        years,
        qualifyingYears: years.filter((y) => y.basis !== "partial").length,
      },
    ];
  });
}
export type PensionEvidence = ReturnType<typeof pensionEvidence>[number];

const evidenceDetail = {
  salary: "Salary evidence",
  income: "Income only",
  partial: "Partial earnings evidence",
} as const;

function plannedContributionMonths(
  plan: HouseholdPlan,
  memberId: string,
  first: string,
) {
  const roles = plan.work.filter((work) => work.memberId === memberId);
  const credits = plan.statePensions?.find(
    (pension) => pension.memberId === memberId,
  )?.creditPeriods;
  let paid = 0;
  let credited = 0;
  for (let index = 0; index < 12; index++) {
    const key = monthAt(`${first}-01`, index).slice(0, 7);
    if (
      roles.some(
        (work) =>
          work.startDate.slice(0, 7) <= key &&
          (!work.endDate || key < work.endDate.slice(0, 7)) &&
          (work.countsForStatePension ?? work.annualNetPay > 0),
      )
    )
      paid++;
    else if (
      credits?.some(
        (period) =>
          period.from.slice(0, 7) <= key && key <= period.through.slice(0, 7),
      )
    )
      credited++;
  }
  return { paid, credited };
}

// Earnings evidence cannot prove how many weeks were paid or credited. Keep
// that evidence separate from the eventual benefit decision.
export function esaEvidence(
  plan: HouseholdPlan,
  memberId: string,
  incident: string,
  stop: string,
  evidence?: PensionEvidence,
) {
  if (!incident || !stop) return [];
  const years = esaContributionYears(
    `${incident.slice(0, 7)}-01`,
    `${stop.slice(0, 7)}-01`,
  );
  return years.map((year) => {
    const saved =
      evidence?.memberId === memberId
        ? evidence.years.find((row) => row.year === year)
        : undefined;
    if (saved)
      return {
        year,
        detail: evidenceDetail[saved.basis],
      };
    const first = `${year.slice(0, 4)}-04`;
    if (first <= plan.startDate.slice(0, 7))
      return { year, detail: "Check NI record" };
    const { paid, credited } = plannedContributionMonths(plan, memberId, first);
    const gap = 12 - paid - credited;
    return {
      year,
      detail: [
        `${paid} mo planned work`,
        credited ? `${credited} mo credits` : "",
        gap ? `${gap} mo gap` : "",
      ]
        .filter(Boolean)
        .join(" · "),
    };
  });
}
