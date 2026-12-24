import { dueInMonth } from "finance-portfolio";
import {
  createSalaryBreakdownCalculator,
  type Jurisdiction,
} from "finance-tax-rules/historical-salary";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import {
  calculateJobMoveCompensation,
  type JobMoveScenario,
} from "./jobMoveScenario";
import type { scenarioProjection } from "./scenarioComparison";
import { consultancyReport, consultancyTaxes } from "./scenarioTimeline";

type Pay = {
  id: string;
  annualTakeHome?: number | null;
  annualGrossSalary?: number | null;
  annualRecordedGrossPay?: number | null;
  annualEmployeePension?: number;
  annualPension?: number | null;
  annualEmployerPension?: number;
  annualOtherDeductions?: number;
  unsupportedPayroll?: boolean;
  jurisdiction?: Jurisdiction | null;
  pensionMethod?: string | null;
};
function totalPension(pay: Pay | undefined) {
  if (pay?.annualEmployeePension == null || pay.annualEmployerPension == null)
    return pay?.annualPension;
  return pay.annualEmployeePension + pay.annualEmployerPension;
}
export const pensionMethods = new Map<
  string,
  "salary-sacrifice" | "net-pay" | "relief-at-source"
>([
  ["salarySacrifice", "salary-sacrifice"],
  ["netPay", "net-pay"],
  ["reliefAtSource", "relief-at-source"],
  ["none", "net-pay"],
]);
// An editable illustration at four fifths of current contracted pay.
// Re-run payroll rather than scaling the take-home figure.
export function fourDayPay(pay: Pay | undefined, date: string) {
  const annualPension = totalPension(pay);
  const gross = pay?.annualGrossSalary ?? pay?.annualRecordedGrossPay;
  const pensionMethod = pensionMethods.get(pay?.pensionMethod ?? "");
  if (
    !pay?.jurisdiction ||
    pay.unsupportedPayroll ||
    !gross ||
    !pensionMethod ||
    pay.annualEmployeePension == null ||
    annualPension == null
  )
    return;
  const scaled = (n: number) => Math.round(n * 80) / 100;
  const result = createSalaryBreakdownCalculator(date, pay.jurisdiction, {
    pensionMethod,
    annualOtherDeductions: pay.annualOtherDeductions,
    annualEmployeePension: scaled(pay.annualEmployeePension),
    annualEmployerPension: scaled(annualPension - pay.annualEmployeePension),
  })?.(scaled(gross));
  if (!result) return;
  return {
    monthlyTakeHome: Math.round(result.takeHomePayPence / 12) / 100,
    monthlyPension: Math.round((scaled(annualPension) * 100) / 12) / 100,
  };
}
export function matchingSalary(
  pay: Pay | undefined,
  date: string,
  net: number,
  pension: number,
) {
  const annualPension = totalPension(pay);
  const gross = pay?.annualGrossSalary ?? pay?.annualRecordedGrossPay;
  const pensionMethod = pensionMethods.get(pay?.pensionMethod ?? "");
  if (
    !pay?.jurisdiction ||
    pay.unsupportedPayroll ||
    !gross ||
    !pensionMethod ||
    pay.annualTakeHome == null ||
    annualPension == null ||
    pay.annualEmployeePension == null ||
    Math.abs(pay.annualTakeHome - net) > 0.07 ||
    Math.abs(annualPension - pension) > 0.07
  )
    return;
  const payroll = {
    pensionMethod,
    annualOtherDeductions: pay.annualOtherDeductions,
    annualEmployeePension: pay.annualEmployeePension,
    annualEmployerPension: annualPension - pay.annualEmployeePension,
  };
  // The plan rounds monthly pay to pennies and funds extra sacrifice separately.
  const baseline = createSalaryBreakdownCalculator(
    date,
    pay.jurisdiction,
    payroll,
  )?.(gross);
  if (
    !baseline ||
    Math.round(baseline.takeHomePayPence / 12) !== Math.round((net * 100) / 12)
  )
    return;
  return { baseline, gross, jurisdiction: pay.jurisdiction, payroll };
}

function salary(
  pay: Pay | undefined,
  date: string,
  net: number,
  pension: number,
  extra: number,
) {
  const match = matchingSalary(pay, date, net, pension);
  if (!match) return;
  const { baseline, gross, jurisdiction, payroll } = match;
  const result = extra
    ? createSalaryBreakdownCalculator(date, jurisdiction, {
        ...payroll,
        annualEmployeePension: payroll.annualEmployeePension + extra,
      })?.(gross)
    : baseline;
  if (result)
    return {
      personal: result.incomeTaxPence / 100,
      ni: result.employeeNationalInsurancePence / 100,
      employer: 0,
      company: 0,
    };
}

type Projection = ReturnType<typeof scenarioProjection>;
type Role = Projection["plan"]["work"][number];
const month = (d: string) => d.slice(0, 7);

function breakdown(
  w: Role,
  s: HouseholdScenario,
  jobs: readonly JobMoveScenario[],
  pay: Pay[],
  date: string,
) {
  const event = s.events
    ?.filter(
      (e) =>
        "memberId" in e &&
        e.memberId === w.memberId &&
        e.kind !== "break" &&
        month(e.date) <= month(w.startDate),
    )
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (event?.kind === "consultancy") {
    const taxes = consultancyTaxes(consultancyReport(event));
    return () => taxes;
  }
  if (event?.kind === "job") {
    const job = jobs.find((j) => j.id === event.jobId);
    const result = job && calculateJobMoveCompensation(job);
    const p =
      result?.calculation.kind === "tax-derived" ? result.payroll : undefined;
    return () =>
      p && { personal: p.incomeTax, ni: p.employeeNI, employer: 0, company: 0 };
  }
  const source = !event ? pay.find((p) => p.id === w.memberId) : undefined;
  const cache = new Map<number, ReturnType<typeof salary>>();
  return (extra: number) => {
    if (!cache.has(extra))
      cache.set(
        extra,
        salary(source, date, w.annualNetPay, w.annualPension, extra),
      );
    return cache.get(extra);
  };
}

// Report only taxes already embedded in the actual net-pay periods.
// A break splits a role but does not create a second tax year or more pay.
export function scenarioTaxes(
  { plan, rows }: Projection,
  s: HouseholdScenario,
  jobs: readonly JobMoveScenario[],
  pay: Pay[],
  date: string,
) {
  const totals = {
    personal: 0,
    ni: 0,
    employer: 0,
    company: 0,
    missing: 0,
    known: 0,
  };
  for (const w of plan.work) {
    if (!w.annualNetPay && !w.annualPension) continue;
    const quote = breakdown(w, s, jobs, pay, date);
    const targets =
      plan.savingPolicy?.targets.filter(
        (t) => t.pension?.memberId === w.memberId,
      ) ?? [];
    for (const row of rows) {
      const m = month(row.date);
      if (
        row.openingSnapshot ||
        m < month(w.startDate) ||
        m >= month(w.endDate ?? plan.retirementDate) ||
        m >= month(plan.retirementDate)
      )
        continue;
      const active = targets.filter(
        (t) => row.saving?.costs[t.id] && dueInMonth(t, row.date),
      );
      const tax = quote(
        active.reduce((n, t) => n + (t.pension?.sacrifice ?? 0), 0),
      );
      if (!tax) {
        totals.missing++;
        continue;
      }
      totals.known++;
      totals.personal +=
        tax.personal / 12 -
        active.reduce((n, t) => n + (t.pension?.claimedRelief ?? 0), 0);
      totals.ni += tax.ni / 12;
      totals.company += tax.company / 12;
      totals.employer += tax.employer / 12;
    }
  }
  return totals;
}
