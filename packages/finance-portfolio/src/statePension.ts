import {
  addMonths,
  differenceInCalendarMonths,
  format,
  parseISO,
} from "date-fns";
import { Decimal, scaleAmount, sumAmounts } from "finance-money";
import type { HouseholdPlan } from "./household";

export type StatePensionForecast = {
  startDate: string;
  source: string;
  asOfDate?: string;
  /** In today's money. When modelling NI, this is the full annual net rate. */
  annualNet: number;
  /** Completed NI years through the opening month. Omit for a fixed forecast. */
  qualifyingYears?: number;
  /** Personal estimate earned so far, including any pre-2016 record. */
  accruedNet?: number;
  /** Full months qualifying independently of paid employment. */
  creditPeriods?: { from: string; through: string }[];
  /** Derived only. A personal net forecast never goes through tax again. */
  rateTable?: { gross: number; net: number }[];
};

type PensionPlan = Pick<HouseholdPlan, "startDate" | "retirementDate" | "work" | "statePension">;
type OpeningBasis = "month-end" | "exact-date";

function paidMonth(plan: PensionPlan, fiscalYear: number, offset: number) {
  const year = fiscalYear + Math.floor((offset + 3) / 12);
  const month = ((offset + 3) % 12) + 1;
  const key = [year, String(month).padStart(2, "0")].join("-");
  if (plan.statePension?.creditPeriods?.some(
    p => p.from.slice(0, 7) <= key && key <= p.through.slice(0, 7),
  )) return true;
  if (key >= plan.retirementDate.slice(0, 7)) return false;
  const index =
    (year - Number(plan.startDate.slice(0, 4))) * 12 +
    month -
    Number(plan.startDate.slice(5, 7)) -
    1;
  return plan.work.some(
    (job) =>
      job.startDate.slice(0, 7) <= key &&
      (!job.endDate || key < job.endDate.slice(0, 7)) &&
      (job.countsForStatePension ??
        (job.monthlyNetPay?.[index] ?? job.annualNetPay) > 0),
  );
}

const payrollMonths = Array.from({ length: 12 }, (_, i) => i);

// Assume every complete April–March year of paid work or credits qualifies. A later
// stop can only add years, preserving the retirement solver's ordering.
function additionalYears(plan: PensionPlan, pensionDate: string, openingBasis: OpeningBasis) {
  let years = 0;
  const recordDate = plan.statePension?.asOfDate ?? "";
  const from = plan.startDate > recordDate ? plan.startDate : recordDate;
  // Monthly projections begin after the opening month. A dated trial can
  // include the new tax year right up to its first day.
  const cutoff = openingBasis === "exact-date" ? "04-06" : "03-31";
  for (
    let y = Number(from.slice(0, 4));
    y < Number(pensionDate.slice(0, 4));
    y++
  ) {
    if (from > `${y}-${cutoff}`) continue;
    if (
      `${y + 1}-04-06` > pensionDate ||
      (!plan.statePension?.creditPeriods?.length && `${y + 1}-04` > plan.retirementDate.slice(0, 7))
    )
      break;
    if (payrollMonths.every((offset) => paidMonth(plan, y, offset))) years++;
  }
  return years;
}

/** https://www.gov.uk/new-state-pension/what-youll-get
 * https://www.gov.uk/hmrc-internal-manuals/national-insurance-manual/nim25023
 * Accrue 1/35 per qualifying year at a constant effective tax rate. Use the
 * individual's earned-to-date estimate for pre-2016 rights and protected pay.
 */
export function statePensionEstimate(plan: PensionPlan, openingBasis: OpeningBasis = "month-end"):
  | {
      startDate: string;
      annualNet: number;
      annualGross?: number;
      total?: number;
      earned?: number;
    }
  | undefined {
  const state = plan.statePension;
  if (!state?.source.trim() || !state.startDate || !Number.isFinite(state.annualNet) || state.annualNet <= 0)
    return;
  const { qualifyingYears, startDate, annualNet } = state;
  if (qualifyingYears == null) return { startDate, annualNet };
  if (
    !Number.isInteger(qualifyingYears) ||
    qualifyingYears < 0 ||
    qualifyingYears > 60
  )
    throw new Error("Enter 0 to 60 whole qualifying years.");
  return pensionAtYears(
    { ...state, qualifyingYears },
    additionalYears(plan, startDate, openingBasis),
  );
}

function pensionAtYears(
  state: StatePensionForecast & { qualifyingYears: number },
  earned: number,
) {
  const { startDate, annualNet, qualifyingYears } = state;
  const total = qualifyingYears + earned;
  const rate = state.rateTable?.[Math.min(total, 35)];
  if (rate)
    return {
      startDate,
      annualNet: rate.net,
      annualGross: rate.gross,
      total,
      earned,
    };
  const accrued =
    state.accruedNet ?? new Decimal(annualNet).times(Math.min(qualifyingYears, 35)).div(35).toNumber();
  const projected = Math.max(
    accrued,
    Math.min(annualNet, new Decimal(annualNet).times(earned).div(35).plus(accrued).toNumber()),
  );
  return { startDate, annualNet: total < 10 ? 0 : projected, total, earned };
}

export type MemberStatePension = StatePensionForecast & {
  memberId: string;
  name: string;
  // With combined pay, only current earners accrue years. Individual work
  // periods in household scenarios supersede this assumption.
  working: boolean;
  /** Other earners continue working while the person changing jobs takes a break. */
  continuousWork?: boolean;
};

export function statePensionEstimates(plan: HouseholdPlan) {
  const trial = statePensionEstimate(plan);
  if (trial) return [{ ...trial, name: "State Pension" }];
  const individual = plan.work.some((job) => job.memberId != null);
  return (plan.statePensions ?? []).flatMap((record) => {
    const work = individual
      ? plan.work.filter((job) => job.memberId === record.memberId)
      : qualifyingWork(plan, record);
    const estimate = statePensionEstimate({
      ...plan,
      work,
      statePension: record,
    });
    return estimate ? [{ ...estimate, name: record.name }] : [];
  });
}

function qualifyingWork(plan: HouseholdPlan, record: MemberStatePension) {
  if (!record.working) return [];
  if (!record.continuousWork) return plan.work;
  return [
    {
      startDate: plan.startDate,
      annualNetPay: 0,
      annualPension: 0,
      countsForStatePension: true,
    },
  ];
}

// https://www.gov.uk/government/publications/state-pension-age-timetable/state-pension-age-timetable
// Month-only profiles use the later date at a 6th-of-month boundary.
// Earlier cohorts need a personal forecast (including pre-2016 rights).
export function statePensionMonth(birthMonth: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(birthMonth) || birthMonth < "1954-11")
    return;
  const birth = parseISO(`${birthMonth}-01`);
  const firstRise = differenceInCalendarMonths(birth, new Date(1960, 3, 1));
  const secondRise = differenceInCalendarMonths(birth, new Date(1977, 3, 1));
  const extra = (offset: number) => Math.min(12, Math.max(0, offset + 1));
  const ageMonths = 66 * 12 + extra(firstRise) + extra(secondRise);
  return {
    startDate: format(addMonths(birth, ageMonths), "yyyy-MM-dd"),
    ageMonths,
  };
}

// Buy complete, otherwise empty, tax years after stopping. Compare the same
// outlays invested on the same dates, in real terms, at State Pension age.
export function voluntaryNiComparison(
  plan: HouseholdPlan,
  record: MemberStatePension,
  years: number,
  annualCost: number,
  realReturn: number,
) {
  if (
    record.qualifyingYears == null ||
    !Number.isInteger(years) ||
    years < 0 ||
    !Number.isFinite(annualCost) ||
    annualCost <= 0 ||
    !Number.isFinite(realReturn) ||
    realReturn <= -1
  )
    return;
  const [base] = statePensionEstimates({
    ...plan,
    statePension: undefined,
    statePensions: [record],
  });
  if (base?.earned == null) return;
  const from =
    [plan.retirementDate, plan.startDate, record.asOfDate ?? ""].sort((a, b) => a.localeCompare(b))[2] ??
    plan.retirementDate;
  const year = Number(from.slice(0, 4)) + Number(from.slice(5) > "04-06");
  const last =
    Number(record.startDate.slice(0, 4)) -
    Number(record.startDate.slice(5) < "04-06");
  const emptyYears = Array.from({ length: Math.max(0, last - year) }, (_, i) => year + i)
    .filter(y => !record.creditPeriods?.some(p => p.from.slice(0, 7) <= `${y + 1}-03` &&
      p.through.slice(0, 7) >= `${y}-04`));
  const available = emptyYears.length;
  const count = Math.min(years, available);
  const after = pensionAtYears(
    { ...record, qualifyingYears: record.qualifyingYears },
    base.earned + count,
  );
  const gain = sumAmounts(after.annualNet, -base.annualNet);
  let invested = 0;
  for (const emptyYear of emptyYears.slice(0, count)) {
    const months = differenceInCalendarMonths(
      parseISO(record.startDate),
      new Date(emptyYear + 1, 3, 6),
    );
    invested = sumAmounts(invested, scaleAmount(annualCost, (1 + realReturn) ** (months / 12)));
  }
  // Compare annual withdrawals equal to the extra pension, including growth
  // on the remaining invested balance. An indefinite balance never breaks even.
  let yearsToMatch = null;
  if (gain > 0 && gain > realReturn * invested) {
    yearsToMatch = realReturn === 0
      ? invested / gain
      : -Math.log1p((-realReturn * invested) / gain) / Math.log1p(realReturn);
  }
  return {
    year: emptyYears[0] ?? year,
    available,
    count,
    cost: scaleAmount(annualCost, count),
    invested,
    gain,
    yearsToMatch,
    base,
    after,
  };
}
