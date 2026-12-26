import { addMonths, differenceInCalendarMonths, format, parseISO } from "date-fns";
import { minorUnits, settle, sumAmounts } from "finance-money";
import {
  landlordTax,
  type PurchaseRegion,
  purchaseDuty,
  residenceRelief,
  ukTaxYearForDate,
} from "finance-tax-rules/rental";
import type { HouseholdPlan, PlanAccount } from "./household";
import { propertySale } from "./householdLedger";
import { buildMortgageSchedule } from "./mortgage";

type Owner = {
  memberId: string;
  share: number;
  income: number;
  laterIncome: number;
  laterIncomeDate?: string;
};
export type Let = {
  existing: boolean;
  start: string;
  value: number;
  costBasis: number;
  region: PurchaseRegion;
  additional: boolean;
  purchaseFees: number;
  saleFees: number;
  rent: number;
  vacancy: number;
  management: number;
  insurance: number;
  repairs: number;
  growth: number;
  loan: number;
  interestOnly: boolean;
  years: number;
  rate: number;
  resetDate?: string;
  resetRate: number;
  resetFee: number;
  saleDate?: string;
  benchmarkRate: number;
  owners: Owner[];
};
type Strategy = "plan" | "invest" | "stress";
export const rentalIds = {
  property: "rental:property",
  mortgage: "rental:mortgage",
  fund: "rental:fund",
};
const month = (date: string) => date.slice(0, 7);
const distance = (end: string, start: string) =>
  differenceInCalendarMonths(parseISO(end), parseISO(start));
const shift = (date: string, months: number) => format(addMonths(parseISO(date), months), "yyyy-MM-01");

export function rentalEntry(r: Let) {
  const duty = r.existing ? 0 : purchaseDuty(r.value, r.region, r.additional);
  const deposit = sumAmounts(r.value, -r.loan);
  const fees = r.existing ? 0 : r.purchaseFees;
  const basis = r.existing ? r.costBasis : sumAmounts(r.value, duty, fees);
  const cash = r.existing ? 0 : sumAmounts(deposit, duty, fees);
  const gross = r.rent * 12;
  const net = gross * (1 - r.vacancy / 100) * (1 - r.management / 100) - r.repairs - r.insurance;
  return {
    duty,
    deposit,
    fees,
    basis,
    cash,
    grossYield: (gross * 100) / r.value,
    netYield: (net * 100) / r.value,
  };
}

function mortgage(r: Let, start: string, stress: boolean) {
  const reset = r.resetDate ? shift(r.resetDate, 0) : undefined;
  if (reset && (!r.loan || distance(reset, start) > r.years * 12 || distance(reset, start) <= 0))
    throw new Error("Choose a rate reset within the rental loan term.");
  // Payments settle the prior accrual period. A first-payment reset must
  // still accrue from the opening rate, as for all later payments.
  const rateChanges = reset ? [{ date: reset, rate: (r.resetRate + (stress ? 2 : 0)) / 100 }] : [];
  const terms = {
    firstPaymentDate: shift(start, 1),
    remainingTermMonths: r.years * 12,
    fees: reset ? [{ date: reset, amount: r.resetFee }] : [],
    overpayments: [],
    termChanges: [],
  };
  return buildMortgageSchedule({
    openingBalance: r.loan,
    initialAnnualRate: (r.rate + (stress && !reset ? 2 : 0)) / 100,
    repaymentType: r.interestOnly ? "interest-only" : "repayment",
    rateChanges,
    terms,
    accrualStartDate: reset === terms.firstPaymentDate ? shift(start, 0) : undefined,
  });
}

function letting(
  r: Pick<Let, "rent" | "vacancy" | "management" | "repairs" | "insurance">,
  age: number,
  stress: boolean,
) {
  const rent = age <= 0 || (stress && age <= 3) ? 0 : settle(r.rent * (1 - r.vacancy / 100));
  const management = settle((rent * r.management) / 100);
  const shock = age === 1 && stress ? 5000 : 0;
  const repairs = age <= 0 ? 0 : settle(r.repairs / 12) + shock;
  const insurance = age <= 0 ? 0 : settle(r.insurance / 12);
  return {
    rent,
    management,
    repairs,
    insurance,
    profit: sumAmounts(rent, -management, -repairs, -insurance),
  };
}

function loanMonth(
  payment: ReturnType<typeof mortgage>[number] | undefined,
  inflation: number,
  opening: number,
) {
  return {
    loan: (payment?.closingBalance ?? opening) / inflation,
    interest: (payment?.interest ?? 0) / inflation,
    principal: (payment?.principal ?? 0) / inflation,
    resetFee: (payment?.fees ?? 0) / inflation,
  };
}

function scheduleDates(
  plan: HouseholdPlan,
  first: number,
  last: number,
) {
  if (!plan.periods)
    return Array.from({ length: last - first + 1 }, (_, index) => ({
      date: shift(plan.startDate, first + index),
      index: first + index,
    }));
  return plan.periods.flatMap((period) => {
    const index = distance(period.date, plan.startDate);
    return index >= first && index <= last
      ? [{ date: period.date, index }]
      : [];
  });
}

function schedule(plan: HouseholdPlan, r: Let, strategy: Strategy) {
  const start = r.existing ? plan.startDate : r.start;
  const offset = distance(start, plan.startDate);
  if (!r.existing && offset < 1)
    throw new Error("Buy after the opening valuation or select an existing rental.");
  if (r.saleDate && distance(r.saleDate, start) < 1)
    throw new Error("Choose a sale after the opening valuation.");
  const invest = strategy === "invest";
  const stress = strategy === "stress";
  const factor = (1 + plan.annualInflation) ** (offset / 12);
  const payments = mortgage({ ...r, loan: settle(r.loan * factor) }, start, stress);
  const end = invest ? Math.max(1, offset) : distance(r.saleDate ?? plan.endDate, plan.startDate);
  const entry = rentalEntry({
    ...r,
    value: r.value * factor,
    purchaseFees: r.purchaseFees * factor,
    loan: r.loan * factor,
  });
  const duty = invest ? 0 : entry.duty;
  const sell = invest ? r.existing : !!r.saleDate;
  const saleIndex = sell ? end : -1;
  return scheduleDates(plan, Math.max(1, offset), end).map(
    ({ date, index: i }) => {
      const age = invest ? 0 : i - offset;
      const sale = i === saleIndex;
      const inflation = (1 + plan.annualInflation) ** (i / 12);
      const value = settle(r.value * (1 + r.growth / 100) ** (age / 12));
      const purchase = !r.existing && age === 0;
      const saleFees = sale ? r.saleFees : 0;
      return {
        date,
        inflation,
        ...letting(r, age, stress),
        value,
        ...loanMonth(
          payments[age - 1],
          inflation,
          age === 0 ? r.loan * factor : 0,
        ),
        purchase,
        duty: purchase ? duty / inflation : 0,
        sale,
        saleFees,
        gain: sale ? (value - saleFees) * inflation - entry.basis : 0,
        openingCost: purchase ? entry.cash / inflation : 0,
        invest,
        year: ukTaxYearForDate(month(date) + "-15"),
      };
    },
  );
}

export type UsePeriod = Pick<Let, "rent" | "management" | "vacancy" | "insurance" | "repairs"> & {
  date: string;
  use: "home" | "rental" | "second" | "vacant";
};
export type RecordedProperty = {
  id: string;
  mortgageIds: string[];
  receiptId?: string;
  expenseId?: string;
  basis: number;
  owners: Owner[];
  history: UsePeriod[];
  share: number;
  sale?: { date: string; fees: number };
};
type RentalRow = ReturnType<typeof schedule>[number] & {
  property?: RecordedProperty;
  use?: UsePeriod["use"];
  relief?: number;
};
export type RentalSchedule = { owners: Owner[]; rows: RentalRow[] };

function instalments(plan: HouseholdPlan, p: RecordedProperty) {
  // Dated plans post the payment on the statement that contains its due date.
  const flows = plan.periods
    ? plan.periods.flatMap((period) => period.flows.map((f) => ({ ...f, date: period.date })))
    : plan.flows;
  const payments = flows.filter((f) => f.debtId && p.mortgageIds.includes(f.debtId));
  let loan = plan.accounts.reduce((n, a) => (p.mortgageIds.includes(a.id) ? n - a.balance : n), 0);
  return (date: string, inflation: number) => {
    let principal = 0,
      interest = 0,
      resetFee = 0;
    for (const f of payments) {
      if (month(f.date) !== month(date)) continue;
      principal += f.principal ?? 0;
      resetFee += f.fees ?? 0;
      interest += Math.max(0, -f.amount - (f.principal ?? 0) - (f.fees ?? 0));
    }
    loan = Math.max(0, loan - principal * inflation);
    return { principal, interest, resetFee, loan: loan / inflation };
  };
}

export function monthlyLetting(h: UsePeriod, share: number) {
  const terms = {
    ...h,
    rent: h.rent * share,
    repairs: h.repairs * share,
    insurance: h.insurance * share,
  };
  return letting(terms, h.use === "rental" ? 1 : 0, false);
}

function recordedMonth(
  plan: HouseholdPlan,
  p: RecordedProperty,
  h: UsePeriod,
  value: number,
  { i, date, sale }: { i: number; date: string; sale: boolean },
  payments: ReturnType<typeof instalments>,
): RentalRow {
  const inflation = (1 + plan.annualInflation) ** (i / 12);
  const saleFees = sale ? (p.sale?.fees ?? 0) * p.share : 0;
  const relief = sale && p.sale ? residenceRelief(p.history, p.sale.date) : 0;
  const gain = sale ? ((value - saleFees) * inflation - p.basis) * (1 - relief) : 0;
  return {
    property: p,
    date,
    inflation,
    value,
    use: h.use,
    relief,
    ...monthlyLetting(h, p.share),
    ...payments(date, inflation),
    purchase: false,
    duty: 0,
    sale,
    saleFees,
    gain,
    openingCost: 0,
    invest: false,
    year: ukTaxYearForDate(sale && p.sale ? p.sale.date : month(date) + "-15"),
  };
}
function recordedDates(plan: HouseholdPlan, end: string) {
  if (plan.periods)
    return plan.periods
      .map((period) => period.date)
      .filter((date) => date > plan.startDate && month(date) <= month(end));
  return Array.from({ length: distance(end, plan.startDate) }, (_, i) => shift(plan.startDate, i + 1));
}

function recordedSchedule(plan: HouseholdPlan, p: RecordedProperty): RentalSchedule {
  const account = plan.accounts.find((a) => a.id === p.id && a.kind === "property");
  if (!account) throw new Error("Missing property valuation.");
  const rows: RentalRow[] = [];
  const payments = instalments(plan, p);
  let value = account.balance;
  let rate = account.annualRealReturn;
  for (const date of recordedDates(plan, p.sale?.date ?? plan.endDate)) {
    const i = rows.length + 1;
    const sale = !!p.sale && month(date) === month(p.sale.date);
    const h = p.history.findLast((h) => month(h.date) <= month(date));
    if (!h) throw new Error("Enter property use from acquisition.");
    for (const change of account.returnChanges ?? [])
      if (change.date <= date) rate = change.annualRealReturn;
    value *= (1 + rate) ** (1 / 12);
    rows.push(recordedMonth(plan, p, h, value, { i, date, sale }, payments));
  }
  return { rows, owners: p.owners };
}
export function withRental(plan: HouseholdPlan, r: Let, strategy: Strategy = "plan"): HouseholdPlan {
  const account = { annualRealReturn: 0, taxRate: 0, feeRate: 0, accessibleFrom: null, balance: 0 };
  const accounts: PlanAccount[] = [...plan.accounts];
  if (strategy !== "invest" || r.existing)
    accounts.push(
      {
        ...account,
        id: rentalIds.property,
        name: "Rental property",
        kind: "property",
        balance: r.existing ? r.value : 0,
        annualRealReturn: r.growth / 100,
      },
      {
        ...account,
        id: rentalIds.mortgage,
        name: "Rental mortgage",
        kind: "debt",
        isMortgage: true,
        balance: r.existing ? -r.loan : 0,
      },
    );
  if (strategy === "invest")
    accounts.push({
      ...account,
      id: rentalIds.fund,
      name: "Investment alternative",
      kind: "taxable",
      assetClass: "stocks",
      accessibleFrom: plan.startDate,
      annualRealReturn: r.benchmarkRate / 100,
    });
  return { ...plan, accounts, rental: { rows: schedule(plan, r, strategy), owners: r.owners } };
}

// Apportion annual other income month by month. Delayed income can start after
// work ends, leaving part of a tax year with neither source.
function annualOtherIncome(plan: HouseholdPlan, owner: Owner, year: string) {
  const roles = plan.work.filter(
    (w) => w.memberId === owner.memberId || !w.memberId,
  );
  let workingMonths = 0;
  let laterIncomeMonths = 0;
  for (let i = 0; i < 12; i++) {
    const date =
      String(Number(year.slice(0, 4)) + Number(i >= 9)) +
      "-" +
      String(((i + 3) % 12) + 1).padStart(2, "0");
    const working =
      date < month(plan.retirementDate) &&
      (date < month(plan.startDate) ||
        roles.some(
          (w) =>
            date >= month(w.startDate) &&
            (!w.endDate || date < month(w.endDate)),
        ));
    if (working) workingMonths++;
    if (owner.laterIncomeDate) {
      if (date >= month(owner.laterIncomeDate)) laterIncomeMonths++;
    } else if (!working) laterIncomeMonths++;
  }
  return (
    (owner.income * workingMonths + owner.laterIncome * laterIncomeMonths) / 12
  );
}

// Keep the nominal owner allocations from the annual assessment. The ledger
// uses their real equivalents, while tax reports can group the original pence.
type OwnerTax = { memberId: string; fraction: number; incomeTax: number; cgt: number; taxableProfitPence: number };
function settleRent(row: RentalRow, ownerTaxes: OwnerTax[]) {
  const reserve = sumAmounts(...ownerTaxes.map(o => o.incomeTax));
  const disposal = sumAmounts(...ownerTaxes.map(o => o.cgt));
  const incomeTax = reserve / row.inflation;
  const cgt = row.sale ? disposal / row.inflation : 0;
  const proceeds = row.sale ? propertySale(row.value, row.loan, row.saleFees, cgt).proceeds : 0;
  const netRent = sumAmounts(row.profit, -row.interest, -row.principal, -row.resetFee, -incomeTax);
  const investment = row.invest ? Math.max(0, row.openingCost || proceeds) : 0;
  const cashFlow = sumAmounts(netRent, proceeds, -row.openingCost);
  return {
    ...row,
    ownerTaxes,
    proceeds,
    incomeTax,
    cgt,
    netRent,
    investment,
    cashFlow,
    equity: row.sale ? 0 : row.value - row.loan,
  };
}
export type RentalMonth = ReturnType<typeof settleRent>;

/** Rental profits are annual. Add each disposal and its prepaid CGT once,
 * in the first fund assessment on or after the sale in the same UK tax year.
 * An April ledger row can precede the actual sale on or after 6 April. */
export function propertyTaxForInvestor(calendar: Map<string, RentalMonth[]>, owner: string) {
  type Sale = { date: string; gain: number; tax: number };
  type Year = { taxableProfitPence: number; sales: Sale[]; gain: number };
  const years = new Map<string, Year>();
  for (const entries of calendar.values()) {
    for (const row of entries) {
      const share = row.ownerTaxes.find(o => o.memberId === owner);
      if (!share) continue;
      const year: Year = years.get(row.year) ?? { taxableProfitPence: share.taxableProfitPence, sales: [], gain: 0 };
      years.set(row.year, year);
      if (row.sale) year.sales.push({ date: row.date, gain: row.gain * share.fraction, tax: share.cgt });
    }
  }
  for (const year of years.values()) year.sales.sort((a, b) => a.date.localeCompare(b.date));
  return (date: string) => {
    const year = years.get(ukTaxYearForDate(date));
    if (!year) return;
    const prior = year.gain;
    let paidPence = 0;
    while (year.sales[0] && year.sales[0].date <= date) {
      const sale = year.sales[0];
      year.sales.shift();
      year.gain = sumAmounts(year.gain, sale.gain);
      paidPence += minorUnits(sale.tax);
    }
    // Round the cumulative ownership share once, as in the annual property assessment.
    const gainPence = prior === year.gain ? 0 : minorUnits(year.gain) - minorUnits(prior);
    return { taxableProfitPence: year.taxableProfitPence, gainPence, paidPence };
  };
}

type Carry = Map<string, ReturnType<typeof landlordTax>["carry"]>;
type RowShare = { row: RentalRow; fraction: number };
type Business = { owner: Owner; rows: RowShare[] };
function groupBusinesses(schedules: RentalSchedule[]) {
  const years = new Map<string, Map<string, Business>>();
  for (const { owners, rows } of schedules)
    for (const row of rows) {
      if (row.use && row.use !== "rental" && !row.sale) continue;
      const people = years.get(row.year) ?? new Map<string, Business>();
      years.set(row.year, people);
      for (const owner of owners) {
        const business = people.get(owner.memberId) ?? { owner, rows: [] as RowShare[] };
        business.rows.push({ row, fraction: owner.share / 100 });
        people.set(owner.memberId, business);
      }
    }
  return [...years.entries()].sort(([a], [b]) => a.localeCompare(b));
}

// Allocate a single owner assessment to the contributing properties, keeping
// rounding remainders in the final payment. No extra allowance per dwelling.
function allocateTax(
  result: Map<RentalRow, number>,
  amount: number,
  shares: RowShare[],
  weight: (r: RentalRow) => number,
) {
  if (!amount) return;
  let remaining = shares.reduce((s, { row, fraction }) => s + weight(row) * fraction, 0);
  let left = minorUnits(amount);
  for (const { row, fraction } of shares) {
    const part = weight(row) * fraction;
    if (!part) continue;
    const pennies = remaining - part < 1e-7 ? left : Math.round((left * part) / remaining);
    result.set(row, (result.get(row) ?? 0) + pennies / 100);
    remaining -= part;
    left -= pennies;
  }
}
const rented = (r: RentalRow) => !r.use || r.use === "rental";
function assessBusiness(year: string, { owner, rows }: Business, plan: HouseholdPlan, carry: Carry) {
  const other = annualOtherIncome(plan, owner, year);
  const sum = (fn: (m: RentalRow) => number) =>
    sumAmounts(...rows.map(({ row, fraction }) => fn(row) * fraction));
  const first = rows[0];
  if (!first) throw new RangeError("A rental assessment requires at least one month");
  const inflation = rows.reduce((m, r) => (r.row.date > m.row.date ? r : m), first).row.inflation;
  const tax = landlordTax(
    year,
    other * inflation,
    sum((m) => m.profit * m.inflation),
    sum((m) => (rented(m) ? (m.interest + m.resetFee) * m.inflation : 0)),
    sum((m) => m.gain),
    carry.get(owner.memberId),
  );
  carry.set(owner.memberId, tax.carry);
  return tax;
}

function taxCalendar(
  plan: HouseholdPlan,
  businesses: ReturnType<typeof groupBusinesses>,
  schedules: RentalSchedule[],
) {
  const allocations = new Map<RentalRow, OwnerTax[]>();
  const carry: Carry = new Map();
  for (const [year, people] of businesses)
    for (const business of people.values()) {
      const reserve = new Map<RentalRow, number>();
      const disposals = new Map<RentalRow, number>();
      const tax = assessBusiness(year, business, plan, carry);
      allocateTax(reserve, tax.incomeTax, business.rows, (m) => Math.max(0, m.profit * m.inflation));
      allocateTax(disposals, tax.cgt, business.rows, (m) => Math.max(0, m.gain));
      for (const { row, fraction } of business.rows) {
        const owners = allocations.get(row) ?? [];
        owners.push({
          memberId: business.owner.memberId,
          fraction,
          taxableProfitPence: tax.taxableProfitPence,
          incomeTax: reserve.get(row) ?? 0,
          cgt: disposals.get(row) ?? 0,
        });
        allocations.set(row, owners);
      }
    }
  const result = new Map<string, RentalMonth[]>();
  for (const { rows } of schedules)
    for (const row of rows) {
      const entries = result.get(row.date) ?? [];
      entries.push(settleRent(row, allocations.get(row) ?? []));
      result.set(row.date, entries);
    }
  return result;
}
// With one dated history per dwelling we cannot infer different residence
// elections for joint owners. Refuse a conflicting exemption on disposal.
function checkResidences(properties: RecordedProperty[]) {
  const periods = new Map<string, { from: string; to: string }[]>();
  for (const p of properties)
    for (const o of p.owners) {
      const homes = periods.get(o.memberId) ?? [];
      for (const [i, h] of Array.from(p.history.entries()).filter(([,period])=>period.use==="home")) {
        const end = p.history[i + 1]?.date ?? p.sale?.date ?? "9999-12-31";
        if (homes.some((b) => h.date < b.to && end > b.from))
          throw new Error("Check overlapping main homes for the same owner before selling.");
        homes.push({ from: h.date, to: end });
      }
      periods.set(o.memberId, homes);
    }
}
export function rentalCalculator(base: HouseholdPlan) {
  if (base.properties?.some((p) => p.sale)) checkResidences(base.properties);
  const schedules = (base.properties ?? []).map((p) => recordedSchedule(base, p));
  if (base.rental) schedules.push(base.rental);
  const businesses = groupBusinesses(schedules);
  const cache = new Map<string, Map<string, RentalMonth[]>>();
  return (plan: HouseholdPlan) => {
    const key =
      plan.retirementDate + JSON.stringify(plan.work.map((w) => [w.memberId, w.startDate, w.endDate]));
    const cached = cache.get(key);
    if (cached) return cached;
    const result = taxCalendar(plan, businesses, schedules);
    if (cache.size >= 4) cache.clear();
    cache.set(key, result);
    return result;
  };
}
