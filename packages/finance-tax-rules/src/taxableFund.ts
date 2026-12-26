import { Decimal } from "finance-money";
import { taxYearStart, ukTaxYearForDate } from "./payrollPeriods";
import { ruleDataset } from "./data";
import { annualIncomeTaxes } from "./householdTax";
import type { Jurisdiction } from "./schema";

/** One UK resident, one pooled accumulation holding, one set of annual allowances.
 * Income is the amount before Personal Allowance and after salary sacrifice. */
export type EquityFundPlan = {
  taxYear: string;
  rules?: "reviewed" | "start-year";
  jurisdiction: Jurisdiction;
  incomePence: number;
  otherDividendsPence: number;
  interestPence: number;
  otherGainsPence: number;
  fund: "uk-accumulation" | "offshore-reporting-accumulation";
  totalReturn: number;
  /** Fraction of opening market value included in total return. For an offshore
   * reporting accumulation class use ERI deemed received in this tax year. */
  incomeYield: number;
  marketPence: number;
  pooledCostPence: number;
  isaPence: number;
  workingYears: number;
  retirementYears: number;
  retirementIncomePence: number;
  annualDrawPence: number;
  withdrawal: "isa-first" | "taxable-first";
  migration: "none" | "exempt" | "room";
  firstIsaRoomPence: number;
  laterIsaRoomPence: number;
};

function checked(value: number) {
  if (!Number.isSafeInteger(value)) throw new RangeError("Fund projection exceeds penny precision");
  return value;
}

function pennies(value: Decimal) {
  return checked(value.round().toNumber());
}

function validate(plan: EquityFundPlan) {
  if (
    ![plan.marketPence, plan.pooledCostPence, plan.isaPence, plan.incomePence,
      plan.otherDividendsPence, plan.interestPence, plan.otherGainsPence,
      plan.retirementIncomePence, plan.annualDrawPence, plan.firstIsaRoomPence,
      plan.laterIsaRoomPence, plan.workingYears, plan.retirementYears,
    ].every(v => Number.isSafeInteger(v) && v >= 0) ||
    plan.workingYears + plan.retirementYears < 1 ||
    plan.workingYears + plan.retirementYears > 100 ||
    (!plan.marketPence && plan.pooledCostPence) ||
    !Number.isFinite(plan.totalReturn) || plan.totalReturn <= -1 || plan.totalReturn > 1 ||
    !Number.isFinite(plan.incomeYield) || plan.incomeYield < 0 || plan.incomeYield > 1 ||
    !["uk-accumulation", "offshore-reporting-accumulation"].includes(plan.fund)
  ) throw new RangeError("Check fund type, amounts, returns and years");
  return fundRules(plan.taxYear, plan.jurisdiction, plan.rules != null);
}

// Select an entire reviewed year together. Never combine a later income band
// with a stale set of allowances, or backfill history with a future rule.
export function fundRules(year: string, jurisdiction: Jurisdiction, carryForward = true) {
  if (taxYearStart(year) === null) throw new RangeError("Invalid tax year");
  const available = ruleDataset.householdTax
    .filter(r => (r.taxYear === year || (carryForward && r.taxYear < year)) && r.legalStatus === "enacted")
    .sort((a,b) => b.taxYear.localeCompare(a.taxYear));
  for (const household of available) {
    const income = ruleDataset.incomeTax.find(r =>
      r.taxYear === household.taxYear && r.jurisdictions.includes(jurisdiction) && r.legalStatus === "enacted");
    if (!income || jurisdiction === "scotland") continue;
    // Finance Act 2026 s.5 https://www.legislation.gov.uk/ukpga/2026/11/section/5/enacted
    // Apply this dated change even when a complete later UK rule set is unavailable.
    if (year >= "2027-28" && household.taxYear < "2027-28") {
      const rates = { basicBasisPoints: 2200, higherBasisPoints: 4200, additionalBasisPoints: 4700 };
      return { income, household: { ...household, savings: { ...household.savings, rates } }, savingsYear: "2027-28" };
    }
    return { income, household, savingsYear: household.taxYear };
  }
  throw new RangeError("No reviewed combined income and investment tax calculation for this year and region");
}

type FundPosition = { isin?: string; amountPence: number; pooledCostPence: number; incomeYield: number };

export type FundTaxProfile = Pick<EquityFundPlan, "jurisdiction" | "taxYear" | "rules" |
  "incomePence" | "retirementIncomePence" | "pooledCostPence" | "incomeYield" |
  "otherDividendsPence" | "interestPence" | "otherGainsPence"> & {
    isin?: string;
    policy?: TaxPolicy;
    positions?: readonly FundPosition[];
  };

function taxForYear(plan: FundTaxProfile, rules: ReturnType<typeof validate>, income: number, distribution: number) {
  const taxes = (extra: number) => annualIncomeTaxes(
    rules.income, rules.household, income, plan.interestPence, plan.otherDividendsPence + extra,
  );
  const before = taxes(0);
  const after = distribution ? taxes(distribution) : before;
  // Dividends can also change tax on earnings, savings and unrelated disposals.
  const incomeTax = after.incomeTaxPence - before.incomeTaxPence +
    after.savingsTaxPence - before.savingsTaxPence +
    after.dividendTaxPence - before.dividendTaxPence;
  const baseline = before.capitalGainsTax(plan.otherGainsPence);
  return {
    incomeTax,
    capitalTax: (gain: number) => after.capitalGainsTax(gain) - baseline,
    exempt: rules.household.capitalGains.annualExemptAmountPence,
  };
}

function allocatedCost(market: number, cost: number, gross: number) {
  if (!gross) return 0;
  if (gross === market) return cost;
  return new Decimal(cost).times(gross).div(market).round().toNumber();
}

function byShareClass(a: { isin?: string }, b: { isin?: string }) {
  return (a.isin ?? "").localeCompare(b.isin ?? "");
}

/** An opening purchase is already in the balance. Seed its cost once using
 * the same share-class weights and penny rounding as subsequent purchases. */
export function withOpeningFundPurchase(profile: FundTaxProfile, purchasePence: number): FundTaxProfile {
  const pooledCostPence = checked(profile.pooledCostPence + purchasePence);
  if (!profile.positions) return { ...profile, pooledCostPence };
  const total = profile.positions.reduce((sum, p) => sum + p.amountPence, 0);
  let cursor = 0;
  const positions = profile.positions.toSorted(byShareClass).map(p => {
    const previous = allocatedCost(total, purchasePence, cursor);
    cursor += p.amountPence;
    const cost = allocatedCost(total, purchasePence, cursor) - previous;
    return { ...p, pooledCostPence: checked(p.pooledCostPence + cost) };
  });
  return { ...profile, pooledCostPence, positions };
}

/** All sales at one year-end price. This avoids allocating the same exempt
 * amount twice to withdrawals and Bed and ISA. No same-day or 30-day GIA buys. */
function sales(market: number, cost: number, losses: number, otherGains: number, tax: ReturnType<typeof taxForYear>) {
  function sell(gross: number) {
    const costSold = allocatedCost(market, cost, gross);
    const gain = gross - costSold;
    const netGain = otherGains + gain;
    const used = Math.min(losses, Math.max(0, netGain - tax.exempt));
    const cgt = tax.capitalTax(netGain - used);
    return {
      gross, costSold, gain, cgt,
      losses: losses - used + Math.max(0, -netGain),
      net: gross - cgt - tax.incomeTax,
    };
  }
  const full = sell(market);
  const spare = Math.max(0, tax.exempt - otherGains + losses);
  const exemptLimit = full.gain <= spare ? market :
    new Decimal(market).times(spare).div(full.gain).floor().toNumber();
  // Gross up a net cash requirement, including tax on the units sold to pay tax.
  function raise(target: number) {
    if (target > full.net) return full;
    let low = 0, high = market;
    if (sell(low).net >= target) return sell(low);
    // The tax-only case often needs no further gross-up.
    const guess = target - sell(0).net;
    if (guess > 0 && guess < market && sell(guess).net >= target) high = guess;
    while (high - low > 1) {
      const middle = low + Math.floor((high - low) / 2);
      if (sell(middle).net >= target) high = middle;
      else low = middle;
    }
    return sell(high);
  }
  return { full, sell, exemptNet: sell(exemptLimit).net, raise };
}

type Holdings = { market: Decimal; cost: number; isa: Decimal; losses: number; cash: number };

function fundYear(plan: EquityFundPlan, rules: ReturnType<typeof validate>, opening: Holdings, year: number) {
  const retired = year > plan.workingYears;
  const income = retired ? plan.retirementIncomePence : plan.incomePence;
  const draw = retired ? plan.annualDrawPence : 0;
  const factor = new Decimal(1).plus(plan.totalReturn);
  const distribution = pennies(opening.market.times(plan.incomeYield));
  const fundValue = opening.market.times(factor);
  const isaValue = opening.isa.times(factor);
  const market = pennies(fundValue);
  const change = market - pennies(opening.market);
  const cost = checked(opening.cost + distribution);
  const isa = pennies(isaValue);
  const tax = taxForYear(plan, rules, income, distribution);
  const { full, exemptNet, raise } = sales(market, cost, opening.losses, plan.otherGainsPence, tax);
  const need = Math.max(0, draw - opening.cash);
  const requested = plan.withdrawal === "isa-first" ? Math.max(0, need - isa) : need;
  const room = Math.min(year === 1 ? plan.firstIsaRoomPence : plan.laterIsaRoomPence,
    rules.household.isaAnnualAllowancePence);
  const capacity = plan.migration === "exempt" ? exemptNet : full.net;
  const move = plan.migration === "none" ? 0 : Math.max(0, Math.min(room, capacity - requested));
  const sale = raise(requested + move);
  const transfer = Math.min(move, sale.gross);
  const available = opening.cash + sale.net - transfer;
  const isaDraw = Math.min(isa, Math.max(0, draw - available));
  const paid = Math.max(0, Math.min(draw, available + isaDraw));
  const closing = {
    market: market - sale.gross,
    cost: cost - sale.costSold,
    isa: isa - isaDraw + transfer,
    losses: sale.losses,
    // Keep any tax credit or unfunded liability separate from the investment.
    cash: available + isaDraw - paid,
  };
  const row = {
    year, retired, closing, distribution, appreciation: change - distribution,
    incomeTax: tax.incomeTax, capitalTax: sale.cgt, salePence: sale.gross,
    gain: sale.gain, isaDraw, transfer, paid, shortfall: draw - paid,
    // Alternative full disposal in the SAME year, replacing the actual sale.
    liquidated: checked(isa + opening.cash + full.net - paid),
    liquidationCapitalTax: full.cgt,
  };
  // Keep fractional values invested between settlements. A full sale clears
  // any fraction, and worker results contain only settled, serialisable amounts.
  const next = {
    ...closing,
    market: market && !closing.market ? new Decimal(0) : fundValue.minus(sale.gross),
    isa: isa && isaDraw === isa ? new Decimal(transfer) : isaValue.minus(isaDraw).plus(transfer),
  };
  return { row, next };
}

export function projectEquityFund(plan: EquityFundPlan) {
  const first = validate(plan);
  let opening = { market: new Decimal(plan.marketPence), cost: plan.pooledCostPence, isa: new Decimal(plan.isaPence), losses: 0, cash: 0 };
  const years = [];
  for (let year = 1; year <= plan.workingYears + plan.retirementYears; year++) {
    const taxYear = ukTaxYearForDate(`${Number(plan.taxYear.slice(0,4)) + year - 1}-04-06`);
    const rules = year === 1 || plan.rules === "start-year" ? first : fundRules(taxYear, plan.jurisdiction);
    const { row, next } = fundYear(plan, rules, opening, year);
    years.push({ ...row, taxYear, ruleYear: rules.household.taxYear, savingsYear: rules.savingsYear });
    opening = next;
  }
  return years;
}

type FundMonth = {
  date: string;
  opening: number;
  purchases: number;
  disposals: number;
  closing: number;
  priceIndex: number;
  accrueIncome: boolean;
};

export type TaxPolicy = {
  kind: "indexed" | "frozen" | "higher";
  baseYear: string;
  inflation: number;
};

// These counterfactuals never change the reviewed dataset. Income grows with
// prices under all three paths. Only the indexed path raises allowances too.
function policyFactor(policy: TaxPolicy, year: string) {
  const start = taxYearStart(policy.baseYear);
  const end = taxYearStart(year);
  if (start === null || end === null) throw new RangeError("Invalid tax year");
  const factor = (1 + policy.inflation) ** Math.max(0, end - start);
  if (!Number.isFinite(policy.inflation) || policy.inflation <= -1 ||
      !Number.isFinite(factor) || factor <= 0)
    throw new RangeError("Invalid inflation factor");
  return factor;
}

function policyRules(year: string, jurisdiction: Jurisdiction, policy: TaxPolicy) {
  const rules = fundRules(year, jurisdiction);
  const { income, household: h } = rules;
  const factor = policy.kind === "indexed" ? policyFactor(policy, year) : 1;
  const bump = policy.kind === "higher" && year > policy.baseYear ? 200 : 0;
  const index = (v: number) => checked(Math.round(v * factor));
  const rates = (r: typeof h.dividendRates) => ({
    basicBasisPoints: r.basicBasisPoints + bump,
    higherBasisPoints: r.higherBasisPoints + bump,
    additionalBasisPoints: r.additionalBasisPoints + bump,
  });
  const psa = h.savings.personalSavingsAllowancePence;
  return {
    ...rules,
    income: {
      ...income,
      standardPersonalAllowancePence: index(income.standardPersonalAllowancePence),
      personalAllowanceTaper: {
        ...income.personalAllowanceTaper,
        adjustedNetIncomeStartsAtPence: index(income.personalAllowanceTaper.adjustedNetIncomeStartsAtPence),
      },
      bands: income.bands.map((b) => ({
        ...b,
        widthPence: b.widthPence === null ? null : index(b.widthPence),
        rateBasisPoints: b.rateBasisPoints + bump,
      })),
    },
    household: {
      ...h,
      savings: {
        ...h.savings,
        rates: rates(h.savings.rates),
        startingRateLimitPence: index(h.savings.startingRateLimitPence),
        personalSavingsAllowancePence: {
          basic: index(psa.basic),
          higher: index(psa.higher),
          additional: index(psa.additional),
        },
      },
      dividendAllowancePence: index(h.dividendAllowancePence),
      dividendRates: rates(h.dividendRates),
      capitalGains: {
        ...h.capitalGains,
        annualExemptAmountPence: index(h.capitalGains.annualExemptAmountPence),
        basicRateBasisPoints: h.capitalGains.basicRateBasisPoints + bump,
        higherRateBasisPoints: h.capitalGains.higherRateBasisPoints + bump,
      },
    },
  };
}

export function policyIncomeTaxChange(
  policy: TaxPolicy,
  year: string,
  jurisdiction: Jurisdiction,
  payPence: number,
) {
  const factor = policyFactor(policy, year);
  const base = fundRules(policy.baseYear, jurisdiction);
  const next = policyRules(year, jurisdiction, policy);
  const original = annualIncomeTaxes(base.income, base.household, payPence, 0, 0).incomeTaxPence;
  const future = annualIncomeTaxes(
    next.income,
    next.household,
    checked(Math.round(payPence * factor)),
    0,
    0,
  ).incomeTaxPence;
  return checked(Math.round(future / factor)) - original;
}

function annualPosition(profile: FundTaxProfile, year: string, retirementDate: string) {
  const ruleYear = profile.rules === "start-year" ? profile.taxYear : year;
  const rules = profile.policy
    ? policyRules(year, profile.jurisdiction, profile.policy)
    : fundRules(ruleYear, profile.jurisdiction);
  const factor = profile.policy ? policyFactor(profile.policy, year) : 1;
  const months = Math.max(
    0,
    Math.min(
      12,
      (Number(retirementDate.slice(0, 4)) - Number(year.slice(0, 4))) * 12 +
        Number(retirementDate.slice(5, 7)) -
        4,
    ),
  );
  const income = Math.round(
    (factor * (months * profile.incomePence + (12 - months) * profile.retirementIncomePence)) / 12,
  );
  const other = {
    ...profile,
    interestPence: Math.round(profile.interestPence * factor),
    otherGainsPence: Math.round(profile.otherGainsPence * factor),
    otherDividendsPence: Math.round(profile.otherDividendsPence * factor),
  };
  return { year, rules, income, other, dividends: 0, gains: 0, assessed: 0 };
}

type Holding = { id: string; profile: FundTaxProfile };
type Movement = Pick<FundMonth, "opening" | "purchases" | "disposals" | "closing">;
type Month = Omit<FundMonth, keyof Movement> & {
  movements: Map<string, Movement>;
  /** Owner's annual rental profit and this period's nominal disposals and CGT. */
  property?: { taxableProfitPence: number; gainPence: number; paidPence: number };
};
type Pool = { cost: number; market: number };

// Opening market values determine the split. All funds earn the account's
// projected return. A tax-funded sale changes the following month's weights.
function createPositions(funds: Holding[], pools: Map<string, Pool>) {
  return funds.map(({ id, profile }) => {
    const positions = profile.positions ?? [{ ...profile, amountPence: 1 }];
    if (
      !positions.length ||
      positions.some((p) => !Number.isSafeInteger(p.amountPence) || p.amountPence <= 0)
    )
      throw new Error("Each linked position needs a positive opening value");
    if (
      positions.length > 1 &&
      (positions.some((p) => !p.isin) || new Set(positions.map((p) => p.isin)).size !== positions.length)
    )
      throw new Error("Mixed accounts need distinct share classes");
    const parts = positions.map((p) => {
      const key = p.isin ?? `account:${id}`;
      const pool = pools.get(key) ?? { cost: 0, market: 0 };
      pool.cost = checked(pool.cost + p.pooledCostPence);
      pools.set(key, pool);
      return { key, isin: p.isin, yieldRate: p.incomeYield, initial: p.amountPence, value: p.amountPence };
    });
    // Use a stable order for tax sales and penny allocation across reloads.
    parts.sort(byShareClass);
    return { id, parts };
  });
}

function postMovements(
  accounts: ReturnType<typeof createPositions>,
  pools: Map<string, Pool>,
  period: Month,
) {
  const scale = new Decimal(period.priceIndex).times(100);
  const nominal = (pounds: number) => pennies(scale.times(Math.max(0, pounds)));
  return accounts.flatMap(({ id, parts }) => {
    const movement = period.movements.get(id);
    if (!movement) throw new Error("Missing linked fund movement");
    const total = parts.reduce((sum, p) => sum + p.value, 0);
    const basis = total || parts.reduce((sum, p) => sum + p.initial, 0);
    let cursor = 0;
    const bought = nominal(movement.purchases);
    const sold = nominal(movement.disposals);
    const closing = nominal(movement.closing);
    return parts.map((part) => {
      const pool = pools.get(part.key);
      if (!pool) throw new Error("Missing cost pool");
      const start = cursor;
      cursor += total ? part.value : part.initial;
      // Differences of cumulative allocations conserve even a one-penny flow.
      const share = (amount: number) =>
        allocatedCost(basis, amount, cursor) - allocatedCost(basis, amount, start);
      const distribution = period.accrueIncome
        ? pennies(
            scale
              .times(Math.max(0, movement.opening))
              .times(cursor - start)
              .div(basis)
              .times(part.yieldRate)
              .div(12),
          )
        : 0;
      const remaining = share(closing),
        disposal = share(sold);
      pool.cost = checked(pool.cost + share(bought) + distribution);
      pool.market = checked(pool.market + disposal + remaining);
      return { id, part, pool, distribution, sold: disposal, remaining, gain: 0, sale: 0 };
    });
  });
}

// Apportion each remaining cost pool across brokers for reporting only.
// Preserve the investor's pooled cost for future disposals.
function summariseAccounts(rows: ReturnType<typeof postMovements>, pools: Map<string, Pool>) {
  const reports = new Map<Pool, Pool>();
  for (const pool of pools.values()) reports.set(pool, { ...pool });
  const results = new Map<
    string,
    {
      sale: number;
      costPence: number;
      gainPence: number;
      distributionPence: number;
      positions: { isin?: string; costPence: number; gainPence: number; distributionPence: number }[];
    }
  >();
  for (const row of rows) {
    const report = reports.get(row.pool);
    if (!report) throw new Error("Missing cost pool");
    // A pool with no quoted pennies can still have a historical basis.
    const costPence = report.market ? allocatedCost(report.market, report.cost, row.remaining) : report.cost;
    report.market -= row.remaining;
    report.cost -= costPence;
    const account = results.get(row.id) ?? {
      sale: 0,
      costPence: 0,
      gainPence: 0,
      distributionPence: 0,
      positions: [],
    };
    account.sale += row.sale;
    account.costPence += costPence;
    account.gainPence += row.gain;
    account.distributionPence += row.distribution;
    account.positions.push({
      isin: row.part.isin,
      costPence,
      gainPence: row.gain,
      distributionPence: row.distribution,
    });
    results.set(row.id, account);
  }
  return results;
}

function settleFundSales(
  rows: ReturnType<typeof postMovements>,
  state: ReturnType<typeof annualPosition>,
  losses: number,
  property: Month["property"],
) {
  // Settle the combined liability less CGT already paid from sale proceeds.
  // Signed gains also let a later loss reverse an earlier assessment.
  if (property) {
    state.gains = checked(state.gains + property.gainPence);
    state.assessed = checked(state.assessed + property.paidPence);
  }
  for (const row of rows) {
    const basis = allocatedCost(row.pool.market, row.pool.cost, row.sold);
    row.pool.cost -= basis;
    row.pool.market -= row.sold;
    row.gain = row.sold - basis;
    state.gains += row.gain;
    state.dividends += row.distribution;
  }
  const income = checked(state.income + (property?.taxableProfitPence ?? 0));
  const tax = taxForYear(state.other, state.rules, income, state.dividends);
  let nextLosses = losses;
  let paid = 0,
    due = 0;
  for (const row of rows) {
    // Fund the joint bill in withdrawal order. Each extra sale changes
    // this year's liability, including possible credits on a loss.
    const options = sales(
      row.pool.market,
      row.pool.cost,
      losses,
      state.gains + state.other.otherGainsPence,
      { ...tax, incomeTax: tax.incomeTax - state.assessed - paid },
    );
    const target = options.raise(0);
    const sale = target.gross > row.remaining ? options.sell(row.remaining) : target;
    row.pool.cost -= sale.costSold;
    row.pool.market -= sale.gross;
    row.remaining -= sale.gross;
    row.sale = sale.gross;
    row.gain += sale.gain;
    paid += sale.gross;
    state.gains += sale.gain;
    nextLosses = sale.losses;
    due = tax.incomeTax + sale.cgt - state.assessed;
    if (paid >= due) break;
  }
  state.assessed += due;
  return { paid, due, nextLosses };
}

/** One investor, one annual tax position. Current losses first offset all
 * realised gains. Only the excess above the exemption uses earlier losses. */
export function investorFundTax(funds: Holding[], retirementDate: string) {
  const profile = funds[0]?.profile;
  if (!profile) throw new Error("Missing investor");
  let committed = new Map<string, Pool>();
  const accounts = createPositions(funds, committed);
  let annual: ReturnType<typeof annualPosition> | undefined;
  let openingLosses = 0, closingLosses = 0;
  return (period: Month) => {
    if (!Number.isFinite(period.priceIndex) || period.priceIndex <= 0)
      throw new RangeError("Invalid price index");
    // Stage all accounts and the annual assessment together so a failed
    // month can be corrected and retried without duplicating a purchase.
    const year = ukTaxYearForDate(period.date);
    const state = annual?.year === year ? { ...annual } : annualPosition(profile, year, retirementDate);
    const losses = annual?.year === year ? openingLosses : closingLosses;
    const pools = new Map<string, Pool>();
    for (const [key, pool] of committed) pools.set(key, { cost: pool.cost, market: 0 });
    const rows = postMovements(accounts, pools, period);
    const { paid, due, nextLosses } = settleFundSales(rows, state, losses, period.property);
    const real = (v: number) => v / 100 / period.priceIndex;
    const results = summariseAccounts(rows, pools);
    const assessment = Array.from(results, ([id, account], i) => ({
      ...account,
      id,
      tax: real(account.sale + (i === 0 ? due - paid : 0)),
      sale: Math.min(Math.max(0, period.movements.get(id)?.closing ?? 0), real(account.sale)),
      taxYear: year,
      ruleYear: state.rules.household.taxYear,
      savingsYear: state.rules.savingsYear,
    }));
    for (const row of rows) row.part.value = row.remaining;
    committed = pools;
    annual = state;
    openingLosses = losses;
    closingLosses = nextLosses;
    return assessment;
  };
}

export function monthlyFundTax(profile: FundTaxProfile, retirementDate: string) {
  const assess = investorFundTax([{ id: "single", profile }], retirementDate);
  return (period: FundMonth) => {
    const [result] = assess({ ...period, movements: new Map([["single", period]]) });
    if (!result) throw new Error("Missing fund assessment");
    return result;
  };
}
