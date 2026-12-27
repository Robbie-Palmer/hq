import { applyBasisPoints, minorUnits } from "finance-money";
import { incrementalIncomeTaxPence } from "./householdTax";
import { ukTaxYearForDate } from "./payrollPeriods";
import type { Jurisdiction } from "./schema";

// DWP weekly pence, April 2027 proposed rates held flat thereafter.
// https://www.gov.uk/government/publications/benefit-and-pension-rates-2027-to-2028/proposed-benefit-and-pension-rates-2027-to-2028
const current = { ssp: 12325, young: 7565, basic: 9555, support: 5035 };
const proposed = { ssp: 12755, young: 7830, basic: 9890, support: 5210 };

type Sickness = {
  annualPay: number;
  weeklyEarnings: number;
  jurisdiction: Jurisdiction;
  otherIncome?: number;
  esa: "none" | "year" | "support" | "credits";
  weeklyPension?: number;
  creditSsp?: boolean;
};
type Claim = Sickness & {
  incident: string;
  months: number;
  untilStop: number;
  untilEsaEnd: number;
  pensionOffset?: number;
  until25?: number;
};

// Hold the last reviewed Income Tax bands fixed even when benefit rates change.
const frozenIncomeTaxYear = "2026-27";
const sspWeeks = 28;

// Approximate a new claim from the first day after SSP. A benefit year
// starts on the first Sunday in January. Linked claims can differ.
// https://www.legislation.gov.uk/nia/2007/2/schedule/1
// https://www.legislation.gov.uk/ukpga/1992/7/section/21
export function esaContributionYears(incident: string, stop: string) {
  const start = new Date(incident);
  start.setUTCDate(start.getUTCDate() + 7 * sspWeeks);
  const claim = new Date(Math.min(start.valueOf(), Date.parse(stop)));
  const year = claim.getUTCFullYear();
  const jan = new Date(Date.UTC(year, 0, 1));
  jan.setUTCDate(1 + ((7 - jan.getUTCDay()) % 7));
  const benefitYear = year - Number(claim < jan);
  return [benefitYear - 3, benefitYear - 2].map((y) => ukTaxYearForDate(`${y}-04-06`));
}

// A full month represents 13 thirds of a week. Split the transition month
// between benefits and settle once per run of identical monthly entitlements.
// https://www.gov.uk/statutory-sick-pay/what-youll-get
// https://www.gov.uk/employment-support-allowance/what-youll-get
// https://www.nidirect.gov.uk/articles/employment-and-support-allowance
function entitlement(c: Claim & { earningsCap: number }, i: number, rates: typeof current) {
  const from = 13 * i;
  const to = from + 13;
  const duration = (start: number, end: number) =>
    Math.max(0, Math.min(to, end) - Math.max(from, start));
  // If employment ends during SSP, the ESA scenario starts at that earlier
  // boundary. Count both benefits in thirds of weeks to avoid a gap.
  const sspEnd = Math.min(13 * c.untilStop, sspWeeks * 3);
  const assessmentEnd = sspEnd + 13 * 3;
  const sick = duration(0, sspEnd);
  const ssp = sick * Math.min(rates.ssp, c.earningsCap);
  const eligible = c.esa !== "none" && i < c.untilEsaEnd;
  const assessment = eligible ? duration(sspEnd, assessmentEnd) : 0;
  const supportEnd = c.esa === "year" ? sspEnd + 52 * 3 : Infinity;
  const main = eligible
    ? duration(assessmentEnd, supportEnd)
    : 0;
  const pension = weeklyPension(c, i);
  const offset = Math.round(Math.max(0, pension - 8500) / 2);
  const afterOffset = (rate: number) => Math.max(0, rate - offset);
  const assessmentRate = i < (c.until25 ?? 0) ? rates.young : rates.basic;
  const mainRate = rates.basic + (c.esa === "support" ? rates.support : 0);
  const esa =
    c.esa === "credits"
      ? 0
      : assessment * afterOffset(assessmentRate) +
        main * afterOffset(mainRate);
  // Conservative full months only. SSP credits require a separate application.
  const credited = (c.creditSsp ? sick : 0) + assessment + main === 13;
  return { ssp, esa, credited };
}

type Payment = { kind: "SSP" | "ESA"; from: number; months: number; net: number };

function weeklyPension(c: Claim, i: number) {
  return i >= (c.pensionOffset ?? Infinity) ? minorUnits(c.weeklyPension ?? 0) : 0;
}

function otherTaxablePay(c: Claim, first: number) {
  const end = first + 12;
  const before = Math.max(0, -first);
  const after = Math.max(0, Math.min(end, c.untilStop) - Math.max(first, c.months));
  const pensionMonths = Math.max(0, end - Math.max(first, c.pensionOffset ?? Infinity));
  return (
    minorUnits(c.otherIncome ?? 0) +
    Math.round(
      (minorUnits(c.annualPay) * (before + after) +
        minorUnits(c.weeklyPension ?? 0) * 52 * pensionMonths) /
        12,
    )
  );
}

function* runs(c: Claim, first: number, rates: typeof current) {
  const settings = { ...c, earningsCap: applyBasisPoints(minorUnits(c.weeklyEarnings), 8000) };
  const end = Math.min(first + 12, c.months);
  for (let i = Math.max(0, first); i < end; ) {
    const value = entitlement(settings, i, rates);
    let next = i + 1;
    while (next < end) {
      const v = entitlement(settings, next, rates);
      if (v.esa !== value.esa || v.ssp !== value.ssp || v.credited !== value.credited) break;
      next++;
    }
    yield { ...value, from: i, months: next - i };
    i = next;
  }
}

function period(
  payments: Payment[],
  kind: Payment["kind"],
  from: number,
  months: number,
  pence: number,
) {
  if (!pence || !months) return;
  const prev = payments.at(-1);
  if (prev?.kind === kind && prev.from + prev.months === from && prev.net === pence / 100)
    prev.months += months;
  else payments.push({ kind, from, months, net: pence / 100 });
}

type Totals = {
  thirds: Record<Payment["kind"], number>;
  tax: number;
  payments: Payment[];
  credits?: { first: number; last: number };
};
function settleYear(c: Claim, first: number, rates: typeof current, totals: Totals) {
  const income = otherTaxablePay(c, first);
  let taxable = 0,
    charged = 0;
  for (const run of runs(c, first, rates)) {
    const { from, months } = run;
    if (run.credited)
      totals.credits = { first: totals.credits?.first ?? from, last: from + months - 1 };
    for (const [kind, amount] of [
      ["SSP", run.ssp],
      ["ESA", run.esa],
    ] as const) {
      if (!amount) continue;
      // Carry fractional pennies across April for each benefit independently.
      // Only the tax calculation resets at the start of a new tax year.
      const before = Math.round(totals.thirds[kind] / 3);
      totals.thirds[kind] += amount * months;
      const gross = Math.round(totals.thirds[kind] / 3) - before;
      taxable += gross;
      const due = incrementalIncomeTaxPence(frozenIncomeTaxYear, c.jurisdiction, income, taxable);
      const net = gross - (due - charged);
      totals.tax += due - charged;
      charged = due;
      const extra = net % months;
      period(totals.payments, kind, from, extra, Math.floor(net / months) + 1);
      period(totals.payments, kind, from + extra, months - extra, Math.floor(net / months));
    }
  }
}

// Annual incremental tax, not the timing of PAYE deductions or refunds.
// Full SSP-only months are below the employee NI primary threshold.
export function sicknessSupport(c: Claim) {
  if (c.incident < "2026-04-01") throw new Error("UK sickness estimates start in April 2026.");
  if (!(c.annualPay > 0 && c.weeklyEarnings > 0))
    throw new Error("Check taxable pay and average weekly earnings.");
  const start = Number(c.incident.slice(5, 7));
  const year = Number(c.incident.slice(0, 4)) - Number(start < 4);
  const totals: Totals = { thirds: { SSP: 0, ESA: 0 }, tax: 0, payments: [] };
  const esaLimit = c.esa === "year" ? 19 : Infinity;
  const last = Math.max(
    Math.min(c.untilStop, 7),
    c.esa === "none" ? 0 : Math.min(c.untilEsaEnd, esaLimit),
  );
  for (
    let first = -((start + 8) % 12), y = year;
    first < Math.min(last, c.months);
    first += 12, y++
  )
    settleYear(c, first, y >= 2027 ? proposed : current, totals);
  const { thirds, tax, credits, payments } = totals;
  const ssp = Math.round(thirds.SSP / 3);
  const esa = Math.round(thirds.ESA / 3);
  return {
    ssp: ssp / 100,
    esa: esa / 100,
    tax: tax / 100,
    net: (ssp + esa - tax) / 100,
    credits,
    payments,
  };
}
