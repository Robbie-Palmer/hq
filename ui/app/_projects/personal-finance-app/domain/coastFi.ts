import {
  addMonths,
  addYears,
  differenceInCalendarDays,
  format,
  parseISO,
} from "date-fns";
import {
  buildFiProjection,
  FI_PROJECTION_MAX_YEARS,
  type PortfolioFinancialIndependence,
} from "./portfolioReconciliation";

export type CoastFiInputs = Pick<
  PortfolioFinancialIndependence,
  | "expectedRealReturn"
  | "fiCapital"
  | "fiAnnualSavings"
  | "mortgageCashFlow"
  | "mortgagePaymentsInTodaysMoney"
  | "mortgageReserve"
  | "scheduledCashFlows"
  | "projection"
  | "target"
>;

const DAYS_PER_YEAR = 365.2425;

export function retirementDateFromAges(
  referenceDate: string,
  currentAge: string,
  retirementAge: string,
  birthMonth?: string,
): string | null {
  if (currentAge.trim() === "" || retirementAge.trim() === "") return null;
  const now = Number(currentAge);
  const target = Number(retirementAge);
  if (
    !Number.isInteger(now) ||
    !Number.isInteger(target) ||
    now < 0 ||
    target < now ||
    target > 120
  ) {
    return null;
  }
  if (birthMonth && target > now)
    return format(addYears(parseISO(`${birthMonth}-01`), target), "yyyy-MM-dd");
  return format(addYears(parseISO(referenceDate), target - now), "yyyy-MM-dd");
}

/** Roll the opening balance to the last completed projection period. Never
 * credit a partial month's saving or an unconfirmed receipt in the gap. */
export function coastPlanAsOf<T extends CoastFiInputs>(
  finance: T,
  valuationDate: string,
  today: string,
) {
  if (valuationDate >= today)
    return { finance, start: valuationDate, balanceDate: valuationDate };
  const latest = finance.projection.findLast(
    (p) => p.date <= today && p.date > valuationDate,
  );
  const balanceDate = latest?.date ?? valuationDate;
  const opening = latest?.projected ?? finance.fiCapital;
  const payments = (finance.scheduledCashFlows ?? []).reduce(
    (sum, f) =>
      f.date > balanceDate && f.date <= today && f.amount < 0
        ? sum + f.amount
        : sum,
    0,
  );
  return {
    start: today,
    balanceDate,
    finance: {
      ...finance,
      fiCapital: opening == null ? null : opening + payments,
      projection: finance.projection.filter((p) => p.date > today),
    },
  };
}

function coastSavingsProjection(
  finance: CoastFiInputs,
  valuationDate: string,
  throughDate: string,
) {
  const { expectedRealReturn, fiCapital, fiAnnualSavings, target } = finance;
  // The FI chart stops after its target is reached. With a negative real return,
  // the portfolio may need to keep growing after that to coast to a later date.
  return expectedRealReturn != null &&
    expectedRealReturn < 0 &&
    fiCapital != null &&
    target != null &&
    fiAnnualSavings != null
    ? buildFiProjection({
        startDate: valuationDate,
        currentNetWorth: fiCapital,
        target,
        annualSavings:
          fiAnnualSavings +
          (finance.mortgageCashFlow?.annualRequiredCashFlow ?? 0),
        expectedRealReturn,
        payments: finance.mortgagePaymentsInTodaysMoney ?? [],
        mortgageReserve: finance.mortgageReserve ?? 0,
        scheduled: finance.scheduledCashFlows,
        throughDate,
      }).projection
    : finance.projection;
}

export function retirementFundsNeeded(
  finance: Pick<
    CoastFiInputs,
    "mortgagePaymentsInTodaysMoney" | "mortgageReserve"
  >,
  retirementDate: string,
  target: number,
) {
  const retirementMortgageReserve =
    finance.mortgagePaymentsInTodaysMoney?.reduce(
      (total, payment) =>
        payment.date >= retirementDate ? total + payment.amount : total,
      0,
    ) ??
    finance.mortgageReserve ??
    0;
  const retirementTarget =
    target - (finance.mortgageReserve ?? 0) + retirementMortgageReserve;
  return { retirementMortgageReserve, retirementTarget };
}

function prepareCoastFi(
  finance: CoastFiInputs,
  valuationDate: string,
  throughDate: string,
) {
  const { expectedRealReturn, fiCapital, target } = finance;
  if (
    target == null ||
    !Number.isFinite(target) ||
    target <= 0 ||
    fiCapital == null ||
    !Number.isFinite(fiCapital) ||
    expectedRealReturn == null ||
    !Number.isFinite(expectedRealReturn) ||
    expectedRealReturn <= -1
  ) {
    return null;
  }

  const start = parseISO(valuationDate);
  if (!Number.isFinite(start.getTime())) return null;
  const yearsFromValuation = (date: string) =>
    differenceInCalendarDays(parseISO(date), start) / DAYS_PER_YEAR;
  const growthFactor = (years: number) => (1 + expectedRealReturn) ** years;
  // The savings projection includes bookings through the stop date. Reserve
  // only later payments, including those due after retirement. Future receipts
  // do not fund coasting until they have actually entered the projection.
  const payments = (finance.scheduledCashFlows ?? [])
    .filter((f) => f.amount < 0 && f.date > valuationDate)
    .map((f) => ({
      date: f.date,
      value: -f.amount / growthFactor(yearsFromValuation(f.date)),
    }));
  const reserveAfter = (date: string) =>
    payments.reduce((sum, p) => (p.date > date ? sum + p.value : sum), 0);
  const commitmentReserve = reserveAfter(valuationDate);
  const candidates = coastSavingsProjection(finance, valuationDate, throughDate)
    .filter(({ date }) => date > valuationDate)
    .map(({ date, projected }) => ({
      date,
      openingEquivalent:
        projected / growthFactor(yearsFromValuation(date)) - reserveAfter(date),
    }));

  const retirementThreshold = (retirementDate: string) => {
    const years = yearsFromValuation(retirementDate);
    if (!Number.isFinite(years) || years < 0) return null;

    const { retirementMortgageReserve, retirementTarget } =
      retirementFundsNeeded(finance, retirementDate, target);
    const required = retirementTarget / growthFactor(years);
    const projectedAtRetirement =
      (fiCapital - commitmentReserve) * growthFactor(years);
    if (
      required <= 0 ||
      !Number.isFinite(required) ||
      !Number.isFinite(projectedAtRetirement)
    ) {
      return null;
    }

    return {
      required,
      projectedAtRetirement,
      retirementTarget,
      retirementMortgageReserve,
    };
  };

  const forRetirement = (retirementDate: string) => {
    const threshold = retirementThreshold(retirementDate);
    if (!threshold) return null;
    const { required, ...retirement } = threshold;
    const coastTarget = required + commitmentReserve;
    const reached = fiCapital >= coastTarget;
    const projectedCoastDate = reached
      ? valuationDate
      : (candidates.find(
          ({ date, openingEquivalent }) =>
            date < retirementDate && openingEquivalent >= required,
        )?.date ?? null);

    return {
      currentAssets: fiCapital,
      ...retirement,
      commitmentReserve,
      coastTarget,
      reached,
      projectedCoastDate,
      shortfall: Math.max(coastTarget - fiCapital, 0),
    };
  };
  return {
    retirementThreshold,
    forRetirement,
    candidates: [
      { date: valuationDate, openingEquivalent: fiCapital - commitmentReserve },
      ...candidates,
    ],
  };
}

export function calculateCoastFi(
  finance: CoastFiInputs,
  valuationDate: string,
  retirementDate: string,
) {
  const calculate = prepareCoastFi(finance, valuationDate, retirementDate);
  return calculate?.forRetirement(retirementDate) ?? null;
}

export function coastFiRetirementSchedule(
  finance: CoastFiInputs,
  valuationDate: string,
): Array<{ coastDate: string; retirementDate: string | null }> {
  const start = parseISO(valuationDate);
  if (!Number.isFinite(start.getTime())) return [];
  const months = FI_PROJECTION_MAX_YEARS * 12;
  const throughDate = format(addMonths(start, months), "yyyy-MM-dd");
  const plan = prepareCoastFi(finance, valuationDate, throughDate);
  if (!plan) return [];

  // Compare each savings balance and each retirement target in valuation-date
  // pounds. Search forwards because rates may be negative and payments end.
  const targets = Array.from({ length: months + 1 }, (_, month) => {
    const date = format(addMonths(start, month), "yyyy-MM-dd");
    return {
      date,
      required: plan.retirementThreshold(date)?.required ?? Infinity,
    };
  });
  const schedule = [];
  for (const { date: coastDate, openingEquivalent } of plan.candidates) {
    if (coastDate > throughDate) break;
    const retirementDate =
      targets.find(
        ({ date, required }) =>
          date >= coastDate && openingEquivalent >= required,
      )?.date ?? null;
    schedule.push({ coastDate, retirementDate });
    // Once the portfolio is sufficient there is no coasting period left.
    if (retirementDate === coastDate) break;
  }
  return schedule;
}
