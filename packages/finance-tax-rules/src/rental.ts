import { minorUnits } from "finance-money";
import { annualIncomeTaxes } from "./householdTax";
import { fundRules } from "./taxableFund";
export { ukTaxYearForDate } from "./payrollPeriods";

// Single freehold dwelling, resident individuals, current schedules held flat.
// https://www.gov.uk/stamp-duty-land-tax/residential-property-rates
// https://revenue.scot/taxes/land-buildings-transaction-tax/residential-property
// https://www.gov.wales/land-transaction-tax-rates-and-bands
const bands = {
  "england-ni": [
    [125000, 0],
    [250000, 2],
    [925000, 5],
    [1500000, 10],
    [Infinity, 12],
  ],
  scotland: [
    [145000, 0],
    [250000, 2],
    [325000, 5],
    [750000, 10],
    [Infinity, 12],
  ],
  wales: [
    [225000, 0],
    [400000, 6],
    [750000, 7.5],
    [1500000, 10],
    [Infinity, 12],
  ],
  higherWales: [
    [180000, 5],
    [250000, 8.5],
    [400000, 10],
    [750000, 12.5],
    [1500000, 15],
    [Infinity, 17],
  ],
} as const;

export type PurchaseRegion = Exclude<keyof typeof bands, "higherWales">;
export function purchaseDuty(price: number, region: PurchaseRegion, additional: boolean) {
  const higher = additional && price >= 40000;
  const supplement = higher ? { "england-ni": 5, scotland: 8, wales: 0 }[region] : 0;
  let lower = 0;
  let duty = price * supplement;
  for (const [upper, rate] of bands[higher && region === "wales" ? "higherWales" : region]) {
    duty += Math.max(0, Math.min(price, upper) - lower) * rate;
    lower = upper;
  }
  return Math.floor(duty / 100);
}

// One owner, one residential property business, amounts in nominal pounds.
// https://www.gov.uk/guidance/changes-to-tax-relief-for-residential-landlords-how-its-worked-out-including-case-studies
// https://www.legislation.gov.uk/ukpga/2026/11/section/7/enacted
// https://www.gov.uk/tax-sell-property/work-out-your-gain
const emptyCarry = { loss: 0, interest: 0 };

export function landlordTax(
  year: string,
  otherIncome: number,
  operatingProfit: number,
  financeCosts: number,
  gain: number,
  carry = emptyCarry,
) {
  const { income, household } = fundRules(year, "england-and-northern-ireland");
  const pay = minorUnits(otherIncome);
  const net = minorUnits(operatingProfit) - minorUnits(carry.loss);
  const profit = Math.max(0, net);
  const before = annualIncomeTaxes(income, household, pay, 0, 0);
  const after = annualIncomeTaxes(income, household, pay + profit, 0, 0);
  const taxable = Math.max(0, pay + profit - after.personalAllowance);
  const extra = year >= "2027-28" ? 2 : 0;
  const assessed = after.incomeTaxPence + Math.round((Math.min(profit, taxable) * extra) / 100);
  const interest = minorUnits(financeCosts) + minorUnits(carry.interest);
  const eligible = Math.min(interest, profit, taxable);
  const credit = Math.min(assessed, Math.round((eligible * (20 + extra)) / 100));
  return {
    incomeTax: (assessed - credit - before.incomeTaxPence) / 100,
    taxableProfitPence: profit,
    cgt: after.capitalGainsTax(minorUnits(gain)) / 100,
    carry: { loss: Math.max(0, -net) / 100, interest: (interest - eligible) / 100 },
  };
}

// Whole dwellings only. The history begins at acquisition and each use
// lasts up to the next change. Standard periods without gift hold-over relief.
// https://www.gov.uk/hmrc-internal-manuals/capital-gains-manual/cg64985
// https://www.gov.uk/tax-sell-home/let-out-part-of-home
function finalPeriodMonths(sold: string) {
  if (sold >= "2020-04-06") return 9;
  if (sold >= "2014-04-06") return 18;
  if (sold >= "2003-12-10") return 36;
  throw new RangeError("Unsupported historical disposal date.");
}

export function residenceRelief(history: readonly { date: string; use: string }[], sold: string) {
  const first = history[0];
  if (!first || sold <= first.date) throw new Error("Check the acquisition and sale dates.");
  const end = Date.parse(sold);
  const d = new Date(end);
  const month = d.getUTCMonth() - finalPeriodMonths(sold);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), month + 1, 0)).getUTCDate();
  const cutoff = Date.UTC(d.getUTCFullYear(), month, Math.min(lastDay, d.getUTCDate()));
  const start = Date.parse(first.date);
  const lived = history.filter((h) => h.date < sold);
  if (!lived.some((h) => h.use === "home")) return 0;
  let exempt = end - Math.max(start, cutoff);
  for (const [i, h] of lived.entries()) {
    const until = Date.parse(lived[i + 1]?.date ?? sold);
    if (h.use === "home") exempt += Math.max(0, Math.min(until, cutoff) - Date.parse(h.date));
  }
  return exempt / (end - start);
}
