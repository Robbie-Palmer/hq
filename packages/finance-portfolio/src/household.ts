import { propertyTaxForInvestor, rentalCalculator, rentalIds, type RentalMonth, type RecordedProperty, type RentalSchedule } from "./rental";
import { monthlySaver, type MonthlySavingPolicy, reserveCash } from "./monthlySaving";
import { investorFundTax, type monthlyFundTax, type FundTaxProfile } from "finance-tax-rules/taxable-fund";
import { Decimal, scaleAmount, sumAmounts } from "finance-money";
import { minimumPayment } from "./ledger";
import { canDraw, type MonthlyLedger, type PostedFlow, propertySale, reconcileMonth } from "./householdLedger";
import {
  type StatePensionForecast,
  type MemberStatePension,
  statePensionEstimates,
} from "./statePension";

/** Amounts are in today's base currency. Rates are fractions, dates ISO 8601. */
export type PlanAccount = {
  id: string;
  name: string;
  kind: "cash" | "isa" | "taxable" | "pension" | "property" | "debt";
  /** Economic exposure is independent of the account's tax wrapper. */
  assetClass?: "stocks" | "bonds" | "cash" | "other";
  balance: number;
  annualRealReturn: number;
  accessibleFrom: string | null;
  /** Property requires explicit permission as well as a withdrawal date. */
  allowPropertyWithdrawals?: boolean;
  /** Skip automatic deposits without changing withdrawals or explicitly routed receipts. */
  excludeFromSurplus?: boolean;
  taxRate: number;
  feeRate: number;
  ownerId?: string;
  fundTax?: FundTaxProfile;
  isMortgage?: boolean;
  /** Optional exclusion for illiquid non-retirement holdings. */
  excludeFromFi?: boolean;
  /** Unscheduled debt accrues its own rate. Scheduled debt uses the principal ledger. */
  accrueInterest?: boolean;
  drawPriority?: number;
  returnChanges?: { date: string; annualRealReturn: number }[];
};

export type WorkPeriod = {
  memberId?: string;
  startDate: string;
  endDate?: string;
  annualNetPay: number;
  countsForStatePension?: boolean;
  /** Net pay overrides indexed from the first forecast month. */
  monthlyNetPay?: readonly number[];
  /** Suspend planned savings transfers during this work period. */
  pauseSaving?: boolean;
  /** Coasting income covers the mortgage actually due, including early payoff. */
  coverInstalments?: boolean;
  annualPension: number;
  payAccountId?: string;
  pensionAccountId?: string;
  /** A decimal string preserves ratios derived from exact annual contributions. */
  pensionShares?: { accountId: string; share: number | string }[];
};

export type HousingRelease = {
  id: string;
  date: string;
  sourcePropertyAccountId: string;
  destinationAccountId: string;
  grossProceeds: number;
  retainedHousingValue: number;
  tax: number;
  fees: number;
  liabilitySettlements: Array<{ accountId: string; amount: number }>;
};

export type PlanFlow = {
  date: string;
  amount: number;
  accountId?: string;
  label: string;
  principal?: number;
  /** A negative rate reduces cash due without reducing the principal repaid. */
  mortgageInterest?: number;
  /** Keep the scheduled payment, adjusting interest on the reduced balance. */
  overpayment?: { monthlyRate: number; extra: number };
  debtId?: string;
  fees?: number;
  fromAccountId?: string;
  housingRelease?: HousingRelease;
  replacement?:{id:string;value:number;tax:number;fees:number};
  /** Amount in base currency credited after FX conversion, before any cap. */
  received?: number;
  minimumPayment?: { floor: number; percentOfBalance: number };
  untilRetirement?: boolean;
};

/** Explicit statement boundaries for dated forecasts, including an optional opening payment. */
export type StatementPeriod = {
  date: string;
  flows: PlanFlow[];
  spending?: number;
  /** Match actual instalments with earnings on their due dates up to this exclusive cutoff. */
  coverInstalmentsUntil?: string;
  /** Available on the statement date, before bills due that day. */
  netIncome?: number;
  /** Leave unused income outside the projection when savings are explicitly budgeted. */
  surplusIncome?: "save" | "unallocated";
  /** Fixed payment instructions. Preserve account deficits so the user can see where to move money. */
  bookings?: PlanFlow[];
  /** Reserve calendar commitments on their funding accounts before allocating flexible spending. */
  bookingsBeforeSpending?: boolean;
};

export type PensionSwitch = {
  memberId:string; from:string; to:string; start:string; intervalMonths:number;
  transferAmount:number; fee:number; cashMonth:boolean; workplaceFee:number; sippFee:number;
};

export type HouseholdPlan = {
  properties?:RecordedProperty[];
  rental?: RentalSchedule;
  pensionSwitches?: PensionSwitch[];
  periods?: StatementPeriod[];
  /** Optional effective annual nominal rate for borrowing to cover spending gaps. No repayments. */
  shortfallBorrowingRate?: number;
  startDate: string;
  endDate: string;
  retirementDate: string;
  accounts: PlanAccount[];
  withdrawalOrder: string[];
  preRetirementOrder?: string[];
  /** Optional post-retirement priority for saving unused statement income. */
  surplusIncomeOrder?: string[];
  annualSpending: number;
  annualSpendingGrowth?: number;
  retirementShock?: number;
  work: WorkPeriod[];
  statePension?: StatePensionForecast;
  statePensions?: MemberStatePension[];
  flows: PlanFlow[];
  surplusAccountId?: string;
  savingPolicy?: MonthlySavingPolicy;
  annualInflation: number;
  withdrawalRate: number;
  /** Keep cash at its account rate during investment-only stress tests. */
  preserveCashReturns?: boolean;
  monthlyRealReturns?: readonly (number | undefined)[];
  monthlySpendingFactors?: readonly (number | undefined)[];
};

export type HouseholdMonth = {
  propertyMonths?:RentalMonth[];
  rental?: RentalMonth;
  ledger: MonthlyLedger;
  fundTaxes?: Record<string, ReturnType<ReturnType<typeof monthlyFundTax>>>;
  openingSnapshot?: boolean;
  saving?: { spare: number; reserved: number; costs: Record<string, number> };
  date: string;
  accessible: number;
  restrictedPension: number;
  restrictedOther: number;
  property: number;
  liabilities: number;
  netWorth: number;
  shortfall: number;
  /** Outstanding borrowing, kept separate from real accounts. Shortfall still flags reliance on credit. */
  shortfallDebt?: number;
  /** Unpaid completion costs carried at constant real value when borrowing is disabled. */
  unfundedSales?: number;
  saleFunding?: Array<ReturnType<typeof propertySale> & { propertyId: string; gap: number }>;
  tax: number;
  fees: number;
  spending: number;
  earnings: number;
  statePension?: number;
  pensionContributions: number;
  unallocated: number;
  balances: Record<string, number>;
  withdrawals: Record<string, number>;
  returns: Record<string, number>;
  deposits: Record<string, number>;
  transfers: Record<string, number>;
  principal: Record<string, number>;
  interest: number;
  instalments?: number;
  incomeRemaining?: number;
  releases?: Array<HousingRelease & { netReleasedCapital: number }>;
};

type WithdrawalTax = (
  account: PlanAccount,
  date: string,
  gross: number,
  commit: boolean,
) => number;
const month = (date: string) => date.slice(0, 7);

function post(row: HouseholdMonth, kind: PostedFlow["kind"], flow: PlanFlow, amount = flow.amount, fee = 0) {
  row.ledger.movements.push({ date: flow.date, label: flow.label, kind, amount, fee, accountId: flow.accountId, debtId: flow.debtId });
}

function emptyMonth(
  date: string,
  balances: Record<string, number>,
  shortfallDebt?: number,
): HouseholdMonth {
  return {
    date,
    balances,
    ledger: { firstDebit: {}, movements: [], withdrawalCosts: {}, netIncome: 0, transferChange: 0, unpostedIncome: 0 },
    accessible: 0,
    restrictedPension: 0,
    restrictedOther: 0,
    property: 0,
    liabilities: 0,
    netWorth: 0,
    shortfall: 0,
    shortfallDebt,
    tax: 0,
    fees: 0,
    spending: 0,
    earnings: 0,
    pensionContributions: 0,
    unallocated: 0,
    withdrawals: {},
    deposits: {},
    returns: {},
    transfers: {},
    principal: {},
    interest: 0,
  };
}

export function forecastMonths(
  plan: Pick<HouseholdPlan, "startDate" | "endDate">,
) {
  const dates: string[] = [];
  const date = new Date(`${month(plan.startDate)}-01T00:00:00Z`);
  for (
    date.setUTCMonth(date.getUTCMonth() + 1);
    date.toISOString().slice(0, 7) <= month(plan.endDate);
    date.setUTCMonth(date.getUTCMonth() + 1)
  ) {
    dates.push(date.toISOString().slice(0, 10));
  }
  return dates;
}

function prepare(plan: HouseholdPlan) {
  const accounts = new Map(plan.accounts.map((a) => [a.id, a]));
  if (accounts.size !== plan.accounts.length) throw new Error("Duplicate household account");
  const ordered = (ids: string[]) => Array.from(
    new Set([...ids, ...accounts.keys()]),
  ).flatMap((id) => accounts.get(id) ?? []);
  const order = ordered(plan.withdrawalOrder);
  const preOrder = plan.preRetirementOrder ? ordered(plan.preRetirementOrder) : order;
  const surplusOrder = plan.surplusIncomeOrder && ordered(plan.surplusIncomeOrder);
  const surplus =
    plan.surplusAccountId ??
    preOrder.find((a) => a.kind === "cash" && !a.excludeFromSurplus && canDraw(a, plan.startDate))?.id;
  const pension = preOrder.find((a) => a.kind === "pension")?.id;
  const flows = new Map<string, PlanFlow[]>();
  for (const flow of [...plan.flows].sort((a, b) =>
    a.date.localeCompare(b.date),
  )) {
    const key = month(flow.date);
    if (!flows.has(key)) flows.set(key, []);
    flows.get(key)?.push(flow);
  }
  return {
    accounts,
    order,
    preOrder,
    surplusOrder,
    savingCash: plan.periods && plan.savingPolicy ? reserveCash(plan, plan.savingPolicy.cashIds) : undefined,
    surplus,
    pension,
    flows,
    dates: plan.periods?.map((p) => p.date) ?? forecastMonths(plan),
    rental: plan.rental || plan.properties?.length ? rentalCalculator(plan):undefined,
    initial: Object.fromEntries(plan.accounts.map((a) => [a.id, a.balance])),
  };
}

function mortgagePayment(flow: PlanFlow, row: HouseholdMonth, saving: boolean): PlanFlow {
  if (!flow.overpayment || !flow.debtId) return flow;
  const balance = Math.max(0, -(row.balances[flow.debtId] ?? 0));
  const interest = scaleAmount(balance, flow.overpayment.monthlyRate);
  const payment = sumAmounts(-flow.amount, saving ? flow.overpayment.extra : 0);
  const principal = Math.min(balance, Math.max(0, sumAmounts(payment, -(flow.fees ?? 0), -interest)));
  return { ...flow, principal, amount: -sumAmounts(principal, interest, flow.fees ?? 0) };
}

function validateContributions(work: readonly WorkPeriod[]) {
  for (const { annualPension, pensionShares } of work) {
    if (!Number.isFinite(annualPension) || annualPension < 0)
      throw new RangeError("Workplace pension contributions must be non-negative");
    if (!pensionShares?.length || !annualPension) continue;
    const shares = pensionShares.map(({ share }) => new Decimal(share));
    if (shares.some(s => !s.isFinite() || s.lt(0)) ||
        Decimal.sum(...shares).minus(1).abs().gt("1e-9"))
      throw new RangeError("Pension allocations must be non-negative and total 100%");
  }
}

function grossBeforeCharges(needed: number, account: PlanAccount) {
  if (!account.feeRate && !account.taxRate) return needed;
  const netRate = new Decimal(1).minus(account.feeRate).minus(account.taxRate);
  return netRate.gt(0) ? new Decimal(needed).div(netRate).toNumber() : 0;
}

// An integer input already has an exact representation. Fractional annual
// amounts must be divided before converting the result to a number.
function monthlyAmount(annual: number) {
  return Number.isSafeInteger(annual) ? annual / 12 : new Decimal(annual).div(12).toNumber();
}

function investmentReturn(balance: number, rate: number, shock: number) {
  if (shock === 0) return scaleAmount(balance, rate);
  return new Decimal(rate).plus(1).times(new Decimal(shock).plus(1)).minus(1).times(balance).toNumber();
}

// The arithmetic is local to each projection. Neither path changes the
// settlement rules for transfers, mortgage payments or pension allocations.
const precise = { sum: sumAmounts, scale: scaleAmount, grossBeforeCharges, investmentReturn, monthlyAmount };
type Arithmetic = typeof precise;
const simulation: Arithmetic = {
  sum(...amounts) {
    let total = 0;
    for (const amount of amounts) total += amount;
    return total;
  },
  scale: (amount, factor) => amount * factor,
  grossBeforeCharges(needed, account) {
    const net = 1 - account.feeRate - account.taxRate;
    return net > 0 ? needed / net : 0;
  },
  investmentReturn: (balance, rate, shock) =>
    balance * (shock === 0 ? rate : (1 + rate) * (1 + shock) - 1),
  monthlyAmount: annual => annual / 12,
};

function record(
  math: Arithmetic,
  row: HouseholdMonth,
  field: "returns" | "deposits" | "transfers" | "principal" | "withdrawals",
  id: string,
  amount: number,
  date: string | null = row.date,
) {
  if (date && (field === "withdrawals" || (field === "transfers" && amount < 0))) {
    const first = row.ledger.firstDebit[id];
    if (!first || date < first) row.ledger.firstDebit[id] = date;
  }
  row[field][id] = math.sum(row[field][id] ?? 0, amount);
  row.balances[id] =
    math.sum(row.balances[id] ?? 0, field === "withdrawals" ? -amount : amount);
}

function total(math: Arithmetic, row: HouseholdMonth, accounts: PlanAccount[]) {
  row.liabilities = math.sum(-(row.shortfallDebt ?? 0), -(row.unfundedSales ?? 0));
  for (const a of accounts) {
    const balance = row.balances[a.id] ?? 0;
    if (canDraw(a, row.date)) row.accessible = math.sum(row.accessible, balance);
    else if (a.kind === "pension") row.restrictedPension = math.sum(row.restrictedPension, balance);
    else if (a.kind === "property") row.property = math.sum(row.property, balance);
    else if (a.kind === "debt") row.liabilities = math.sum(row.liabilities, balance);
    else row.restrictedOther = math.sum(row.restrictedOther, balance);
  }
  row.netWorth = math.sum(row.accessible, row.restrictedPension, row.restrictedOther, row.property, row.liabilities);
  return row;
}

function grossDraw(
  math: Arithmetic,
  account: PlanAccount,
  row: HouseholdMonth,
  needed: number,
  tax?: WithdrawalTax,
) {
  const available = Math.max(0, row.balances[account.id] ?? 0);
  if (!available) return 0;
  if (!tax) return Math.min(available, math.grossBeforeCharges(needed, account));
  const net = (value: number) =>
    math.sum(value, -math.scale(value, account.feeRate), -tax(account, row.date, value, false));
  const flat = math.grossBeforeCharges(needed, account);
  if (flat > 0 && flat <= available && Math.abs(net(flat) - needed) <= 1e-8) return flat;
  return quotedDraw(needed, available, net, account.feeRate);
}

// Charges are non-decreasing, but net proceeds can fall when tax rounds
// up a penny. Each deficit is a lower bound on the extra gross required.
// Start below the solution so we cannot skip a smaller, fully funded draw.
function quotedDraw(needed: number, available: number, net: (gross: number) => number, feeRate: number) {
  const retained = 1 - feeRate;
  if (retained <= 0) return 0;
  let gross = Math.min(needed / retained, available);
  let best = 0;
  let proceeds = 0;
  // Bound work for pathological quotes where fees and marginal tax absorb
  // almost all of each increase. Never report an unverified funding gap.
  for (let attempt = 0; attempt < 256; attempt++) {
    const value = net(gross);
    if (value > proceeds) {
      best = gross;
      proceeds = value;
    }
    const gap = needed - value;
    if (gap <= 1e-8 || gross === available) return best;
    const next = Math.min(available, sumAmounts(gross, gap / retained));
    if (next === gross) return best;
    gross = next;
  }
  if (!best && net(available) <= 0) return 0;
  throw new RangeError("Check withdrawal tax and fees. The draw estimate did not converge.");
}

function spend(
  math: Arithmetic,
  row: HouseholdMonth,
  order: PlanAccount[],
  needed: number,
  tax?: WithdrawalTax,
) {
  if (row.incomeRemaining) {
    const used = Math.min(row.incomeRemaining, needed);
    needed = math.sum(needed, -used);
    row.incomeRemaining = math.sum(row.incomeRemaining, -used);
  }
  for (const a of order) {
    if (needed < 0.00001) break;
    if (!canDraw(a, row.date)) continue;
    const gross = grossDraw(math, a, row, needed, tax);
    if (!gross) continue;
    const cost = tax ? tax(a, row.date, gross, true) : math.scale(gross, a.taxRate);
    const fee = math.scale(gross, a.feeRate);
    const charges = row.ledger.withdrawalCosts[a.id] ?? { tax: 0, fee: 0 };
    row.ledger.withdrawalCosts[a.id] = charges;
    charges.tax = math.sum(charges.tax, cost);
    charges.fee = math.sum(charges.fee, fee);
    row.tax = math.sum(row.tax, cost);
    row.fees = math.sum(row.fees, fee);
    record(math, row, "withdrawals", a.id, gross);
    needed = math.sum(needed, -gross, cost, fee);
  }
  return recordShortfall(math, row, needed < 1e-7 ? 0 : needed);
}

function recordShortfall(math: Arithmetic, row: HouseholdMonth, gap: number) {
  row.shortfall = math.sum(row.shortfall, gap);
  if (row.shortfallDebt == null) return gap;
  // Borrowing pays the entire bill. Returning an unpaid amount would leave
  // mortgage principal outstanding while also adding it to the new loan.
  row.shortfallDebt = math.sum(row.shortfallDebt, gap);
  return 0;
}

function credit(math: Arithmetic, row: HouseholdMonth, id: string | undefined, amount: number) {
  if (id && Object.hasOwn(row.balances, id))
    record(math, row, "deposits", id, amount);
  else {
    row.ledger.unpostedIncome = math.sum(row.ledger.unpostedIncome, amount);
    row.unallocated = math.sum(row.unallocated, amount);
  }
}

function paymentAmount(flow: PlanFlow, debt: number) {
  const rule = flow.minimumPayment;
  if (rule) return minimumPayment(debt, rule);
  return Math.abs(flow.amount);
}

function transfer(math: Arithmetic, row: HouseholdMonth, flow: PlanFlow, from: string, source?: PlanAccount) {
  const to = flow.accountId;
  if (
    !to ||
    !source || !canDraw(source, flow.date) ||
    !Object.hasOwn(row.balances, to) ||
    !Object.hasOwn(row.balances, from)
  ) {
    row.unallocated = math.sum(row.unallocated, Math.abs(flow.amount));
    return;
  }
  const debt = Math.max(0, -(row.balances[to] ?? 0));
  const amount = paymentAmount(flow, debt);
  const received = flow.received ?? amount;
  const cost = math.sum(amount, flow.fees ?? 0);
  if (!cost || !received) return;
  const cap = flow.debtId ? Decimal.min(1, new Decimal(debt).div(received)) : new Decimal(1);
  const available = Math.max(0, row.balances[from] ?? 0);
  const ratio = Decimal.min(cap, new Decimal(available).div(cost));
  const fee = ratio.times(flow.fees ?? 0).toNumber();
  const sent = ratio.times(cost).toNumber();
  const credited = ratio.times(received).toNumber();
  if (ratio.gt(0)) post(row, "transfer", flow, ratio.times(-amount).toNumber(), fee);
  row.ledger.transferChange = math.sum(row.ledger.transferChange, credited, -sent);
  record(math, row, "transfers", from, -sent);
  record(math, row, "transfers", to, credited);
  row.fees = math.sum(row.fees, fee);
  row.unallocated = math.sum(row.unallocated, cap.minus(ratio).times(cost).toNumber());
}

function fundSale(
  math: Arithmetic, row: HouseholdMonth, propertyId: string,
  sale: ReturnType<typeof propertySale>, order: PlanAccount[], tax?: WithdrawalTax,
) {
  if (!sale.cashRequired) return;
  const before = row.shortfall;
  const unpaid = spend(math, row, order, sale.cashRequired, tax);
  if (unpaid) row.unfundedSales = math.sum(row.unfundedSales ?? 0, unpaid);
  row.saleFunding ??= [];
  row.saleFunding.push({ ...sale, propertyId, gap: math.sum(row.shortfall, -before) });
}

function releaseHousing(
  math: Arithmetic, row: HouseholdMonth, sale: HousingRelease, order: PlanAccount[], tax?: WithdrawalTax,
) {
  const property = row.balances[sale.sourcePropertyAccountId];
  if (
    property == null ||
    !Object.hasOwn(row.balances, sale.destinationAccountId)
  )
    throw new Error("Housing release references a missing account");
  if (property <= 0)
    throw new Error(
      `Housing release "${sale.id}" cannot be applied after the property has been fully released`,
    );
  let loan = 0;
  const liabilitySettlements = sale.liabilitySettlements.map(
    ({ accountId, amount }) => {
      const balance = row.balances[accountId];
      if (balance == null)
        throw new Error("Housing release references a missing liability");
      const paid = Math.min(amount, Math.max(-balance, 0));
      record(math, row, "principal", accountId, paid);
      loan = math.sum(loan, paid);
      return { accountId, amount: paid };
    },
  );
  const settlement = propertySale(sale.grossProceeds, loan, sale.fees, sale.tax, sale.retainedHousingValue);
  const netReleasedCapital = settlement.releasedCapital;
  fundSale(math, row, sale.sourcePropertyAccountId, settlement, preferredDraws(order, sale.destinationAccountId), tax);
  record(
    math,
    row,
    "transfers",
    sale.sourcePropertyAccountId,
    math.sum(sale.retainedHousingValue, -property),
    null, // A sale disposes of property outside ordinary withdrawal access.
  );
  record(math, row, "transfers", sale.destinationAccountId, netReleasedCapital);
  row.ledger.transferChange = math.sum(row.ledger.transferChange, sale.retainedHousingValue, -property, netReleasedCapital);
  row.ledger.movements.push({ date: row.date, label: sale.id, kind: "release", amount: settlement.proceeds });
  row.tax = math.sum(row.tax, sale.tax);
  row.fees = math.sum(row.fees, sale.fees);
  row.releases ??= [];
  row.releases.push({
    ...sale,
    liabilitySettlements,
    netReleasedCapital: settlement.proceeds,
  });
}

function preferredDraws(order: PlanAccount[], accountId?: string) {
  const source = order.find(a => a.id === accountId);
  return source ? [source, ...order.filter(a => a !== source)] : order;
}

// Net income can cover bills directly when there is no current account.
// Only the surplus needs an investment destination. Never assume a pension
// can receive ordinary cash or charge withdrawal tax on take-home pay.
function netIncome(math: Arithmetic, row: HouseholdMonth, id: string | undefined, amount: number) {
  if (id) credit(math, row, id, amount);
  else row.incomeRemaining = math.sum(row.incomeRemaining ?? 0, amount);
}

function receive(math: Arithmetic, row: HouseholdMonth, flow: PlanFlow, surplus?: string) {
  const debt = flow.debtId && flow.debtId === flow.accountId
    ? Math.max(0, -(row.balances[flow.debtId] ?? 0)) : undefined;
  const amount = debt == null ? flow.amount : Math.min(debt, paymentAmount(flow, debt));
  post(row, "receipt", flow, amount);
  netIncome(math, row, flow.accountId ?? surplus, amount);
}

function buyReplacement(
  math: Arithmetic,
  row: HouseholdMonth,
  flow: PlanFlow,
  order: PlanAccount[],
  tax?: WithdrawalTax,
) {
  if (!flow.replacement) return;
  const { id, value, tax: charges, fees } = flow.replacement;
  row.tax = math.sum(row.tax, charges);
  row.fees = math.sum(row.fees, fees);
  row.ledger.movements.push({
    kind: "payment",
    date: flow.date,
    label: flow.label,
    amount: flow.amount,
    tax: charges,
    fee: fees,
  });
  spend(math, row, preferredDraws(order, flow.accountId), -flow.amount, tax);
  if (value) {
    record(math, row, "transfers", id, value);
    row.ledger.transferChange = math.sum(row.ledger.transferChange, value);
  }
}

function instalmentAmounts(math: Arithmetic, flow: PlanFlow, debt: number) {
  // A sub-micro currency residual from summing instalments must not
  // trigger another full month of interest and fees.
  const scheduled = flow.principal ?? 0;
  const principal = scheduled > 0 && debt - scheduled < 1e-7 ? debt : scheduled;
  const interest = flow.mortgageInterest == null
    ? Math.max(0, math.sum(-flow.amount, -scheduled, -(flow.fees ?? 0)))
    : Math.max(-principal, flow.mortgageInterest);
  return { principal, interest };
}

function applyFlow(
  math: Arithmetic,
  row: HouseholdMonth,
  flow: PlanFlow,
  order: PlanAccount[],
  surplus: string | undefined,
  instalmentIncome: "work" | "statement" | undefined,
  tax?: WithdrawalTax,
) {
  if(flow.replacement)return buyReplacement(math,row,flow,order,tax);
  if (flow.housingRelease) return releaseHousing(math, row, flow.housingRelease, order, tax);
  if (flow.fromAccountId) return transfer(math, row, flow, flow.fromAccountId, order.find(a => a.id === flow.fromAccountId));
  if (flow.amount >= 0 && flow.mortgageInterest == null) return receive(math, row, flow, surplus);
  const draws = preferredDraws(order, flow.accountId);
  if (!flow.debtId) {
    post(row, "payment", flow);
    spend(math, row, draws, -flow.amount, tax);
    return;
  }
  const debt = -(row.balances[flow.debtId] ?? 0);
  if (debt <= 0) return;
  const { principal, interest } = instalmentAmounts(math, flow, debt);
  row.fees = math.sum(row.fees, flow.fees ?? 0);
  const due = math.sum(principal, interest, flow.fees ?? 0);
  row.instalments = math.sum(row.instalments ?? 0, due);
  post(row, "instalment", flow, -due, flow.fees);
  if (instalmentIncome) {
    if (instalmentIncome === "work") row.earnings = math.sum(row.earnings, due);
    else row.ledger.netIncome = math.sum(row.ledger.netIncome, due);
    netIncome(math, row, undefined, due);
  }
  const gap = spend(math, row, draws, due, tax);
  row.interest = math.sum(row.interest, interest);
  record(math, row, "principal", flow.debtId, Math.max(0, math.sum(principal, -gap)));
}

function depositPension(math: Arithmetic, row: HouseholdMonth, job: WorkPeriod, pension?: string) {
  const monthly = math.monthlyAmount(job.annualPension);
  if (!monthly) return;
  row.pensionContributions = math.sum(row.pensionContributions, monthly);
  if (!job.pensionShares?.length) return credit(math, row, job.pensionAccountId ?? pension, monthly);
  for (const { accountId, share } of job.pensionShares) credit(math, row, accountId, new Decimal(job.annualPension).times(share).div(12).toNumber());
}

function payJob(
  math: Arithmetic,
  row: HouseholdMonth,
  job: WorkPeriod,
  index: number,
  surplus?: string,
  pension?: string,
) {
  const pay = job.monthlyNetPay?.[index] ?? math.monthlyAmount(job.annualNetPay);
  row.earnings = math.sum(row.earnings, pay);
  netIncome(math, row, job.payAccountId ?? (job.coverInstalments ? undefined : surplus), pay);
  depositPension(math, row, job, pension);
}

// Dated plans pay retained jobs on the statement date. Callers may instead
// fold pay into period.netIncome and clear work when they do not need the
// original employment windows.
function statementJobs(plan: HouseholdPlan): WorkPeriod[] | undefined {
  return plan.periods ? [] : undefined;
}

function applyWork(
  math: Arithmetic,
  plan: HouseholdPlan,
  row: HouseholdMonth,
  index: number,
  surplus: string | undefined,
  pension: string | undefined,
) {
  const active = { saving: false, coverInstalments: false, onStatement: statementJobs(plan) };
  if (month(row.date) >= month(plan.retirementDate)) return active;
  active.saving = true;
  for (const job of plan.work) {
    if (
      month(row.date) < month(job.startDate) ||
      (job.endDate && month(row.date) >= month(job.endDate))
    )
      continue;
    if (job.pauseSaving) active.saving = false;
    if (job.coverInstalments) active.coverInstalments = true;
    if (active.onStatement) active.onStatement.push(job);
    else payJob(math, row, job, index, surplus, pension);
  }
  return active;
}

function monthlyRate(
  a: PlanAccount,
  date: string,
  rates: Map<PlanAccount, number>,
) {
  for (const change of a.returnChanges ?? []) {
    if (change.date <= date)
      rates.set(a, (1 + change.annualRealReturn) ** (1 / 12) - 1);
  }
  return rates.get(a) ?? 0;
}

function isShockMonth(plan: HouseholdPlan, date: string, index: number) {
  return (
    month(date) === month(plan.retirementDate) ||
    (index === 0 && month(plan.retirementDate) <= month(plan.startDate))
  );
}

export function investmentMix(accounts: readonly PlanAccount[]) {
  let stocks = 0, bonds = 0, other = 0;
  for (const a of accounts) {
    if (a.balance <= 0 || !usesMarketPath(a, { preserveCashReturns: true })) continue;
    if (a.assetClass === "stocks") stocks += a.balance;
    else if (a.assetClass === "bonds") bonds += a.balance;
    else other += a.balance;
  }
  const known = stocks + bonds;
  const unclassified = other ? undefined : 0;
  return {
    stockPercent: known ? Math.round(100 * stocks / known) : unclassified,
    coverage: known + other ? known / (known + other) : null,
  };
}

function usesMarketPath({kind, assetClass}: PlanAccount, plan: Pick<HouseholdPlan, "preserveCashReturns">) {
  return kind !== "property" && kind !== "debt" && !((kind === "cash" || assetClass === "cash") && plan.preserveCashReturns);
}

// Apply incremental costs to both strategies. In sampled markets the two funds
// share the shock, retaining the relative growth assumed in the account rates.
function pensionReturn(plan:HouseholdPlan, a:PlanAccount, date:string, index:number, path:number, rates:Map<PlanAccount,number>) {
  const pair = plan.pensionSwitches?.find(t => date >= t.start && (t.from === a.id || t.to === a.id));
  if (!pair) return path;
  const destination = pair.to === a.id;
  const fee = destination ? pair.sippFee : pair.workplaceFee;
  const source = destination && plan.monthlyRealReturns?.[index]!=null &&
    usesMarketPath(a,plan) && plan.accounts.find(x=>x.id === pair.from && usesMarketPath(x,plan));
  const relative = source ? (1+monthlyRate(a,date,rates))/(1+monthlyRate(source,date,rates)) : 1;
  return (1+path)*relative*(1-fee/100)**(1/12)-1;
}

function pensionGain(math: Arithmetic, plan: HouseholdPlan, balance: number, net: number, drop: number, held = 0) {
  if (!held) return math.investmentReturn(balance,net,drop);
  const idle=Math.min(balance,held);
  return math.sum(math.investmentReturn(balance-idle,net,drop),
    math.investmentReturn(idle,(1+plan.annualInflation)**(-1/12)-1,0));
}

function marketRate(a:PlanAccount, plan:HouseholdPlan, index:number, rate:number) {
  return usesMarketPath(a,plan) ? plan.monthlyRealReturns?.[index] ?? rate : rate;
}

function applyReturns(
  math: Arithmetic,
  plan: HouseholdPlan,
  row: HouseholdMonth,
  index: number,
  rates: Map<PlanAccount, number>,
  transit?: Map<string,number>,
) {
  const shock = isShockMonth(plan, row.date, index)
    ? (plan.retirementShock ?? 0)
    : 0;
  for (const a of plan.accounts) {
    const balance = row.balances[a.id] ?? 0;
    if (a.kind !== "debt" && balance < 0) continue;
    const rate =
      a.kind === "debt" && !a.accrueInterest
        ? (1 + plan.annualInflation) ** (-1 / 12) - 1
        : monthlyRate(a, row.date, rates);
    const path = marketRate(a,plan,index,rate);
    const drop = usesMarketPath(a, { preserveCashReturns: true }) ? shock : 0;
    const change = transit && a.kind==="pension"
      ? pensionGain(math, plan, balance, pensionReturn(plan, a, row.date, index, path, rates), drop, transit.get(a.id))
      : math.investmentReturn(balance,path,drop);
    record(math, row, "returns", a.id, change);
  }
}

export function monthlySpending(plan: HouseholdPlan, index: number) {
  return spendingAt(precise, plan, index);
}

function spendingAt(math: Arithmetic, plan: HouseholdPlan, index: number) {
  const growth = (1 + (plan.annualSpendingGrowth ?? 0)) ** (index / 12);
  return math.scale(math.monthlyAmount(plan.annualSpending), growth * (plan.monthlySpendingFactors?.[index] ?? 1));
}

function drawOrder(order: PlanAccount[], balances: HouseholdMonth["balances"]) {
  return order[0]?.drawPriority == null
    ? order
    : [...order].sort(
        (a, b) =>
          (a.drawPriority ?? 0) - (b.drawPriority ?? 0) ||
          (balances[b.id] ?? 0) - (balances[a.id] ?? 0),
      );
}

// Draw only from the nominated account. With borrowing enabled, finance
// the remainder outside the account so it accrues interest exactly once.
function bookingAmount(math: Arithmetic, row: HouseholdMonth, id: string, flow: PlanFlow) {
  if (flow.amount >= 0) return flow.amount;
  const available = Math.max(0, row.balances[id] ?? 0);
  const gap = math.sum(-flow.amount, -available);
  if (gap <= 0) return flow.amount;
  if (recordShortfall(math, row, gap) === 0) {
    post(row, "payment", flow, -gap);
    return -available;
  }
  // A cash calendar without a loan shows the deficit on its source account.
  row.ledger.bookingOverdraft = math.sum(row.ledger.bookingOverdraft ?? 0, gap);
  return flow.amount;
}

function bookAccountFlow(math: Arithmetic, row: HouseholdMonth, id: string, flow: PlanFlow) {
  const amount = bookingAmount(math, row, id, flow);
  if (amount === 0) return;
  post(row, "booking", flow, amount);
  record(math, row, amount < 0 ? "withdrawals" : "deposits", id, Math.abs(amount), flow.date);
}

function applyBookings(
  math: Arithmetic,
  row: HouseholdMonth,
  accounts: Map<string, PlanAccount>,
  period: StatementPeriod | undefined,
  phase: "before-spending" | "after-spending",
) {
  if ((phase === "before-spending") !== Boolean(period?.bookingsBeforeSpending)) return;
  for (const flow of period?.bookings ?? []) {
    const account = flow.accountId && accounts.get(flow.accountId);
    if (account && (flow.amount >= 0 || canDraw(account, flow.date))) {
      bookAccountFlow(math, row, account.id, flow);
    } else if (flow.amount < 0) {
      // A fixed bill is still due when its nominated account is locked.
      // Never silently reroute the debit or omit it from the funding test.
      post(row, "payment", flow);
      recordShortfall(math, row, -flow.amount);
    } else row.unallocated = math.sum(row.unallocated, flow.amount);
  }
}

function updateRentalEquity(math:Arithmetic,row:HouseholdMonth,r:RentalMonth) {
  const {property,mortgage}=rentalIds;
  if (!r.invest || r.sale) {
    const change = math.sum(r.sale?0:r.value,-(row.balances[property] ?? 0));
    const field = r.purchase || r.sale ? "transfers" : "returns";
    record(math,row,field,property,change,null);
    if (field==="transfers") row.ledger.transferChange=math.sum(row.ledger.transferChange,change);
    record(math,row,"principal",mortgage,math.sum(r.sale?0:-r.loan,-(row.balances[mortgage] ?? 0)));
  }
}
function settleRental(math:Arithmetic,row:HouseholdMonth,r:RentalMonth,draws:PlanAccount[],surplus?:string,tax?:WithdrawalTax) {
  if(r.property)return settleRecorded(math,row,r,r.property,draws,surplus,tax);
  row.rental=r;
  updateRentalEquity(math,row,r);
  const charges=math.sum(r.duty,r.incomeTax,r.cgt);
  row.tax=math.sum(row.tax,charges);
  row.interest=math.sum(row.interest,r.interest);
  row.ledger.movements.push({kind:"rental",date:r.date,label:r.invest?"Investment alternative":"Rental property",
    amount:math.sum(r.cashFlow,r.purchase?r.investment:0),tax:charges});
  if (r.sale && r.proceeds < 0) {
    if (r.netRent > 0) netIncome(math, row, surplus, r.netRent);
    if (r.netRent < 0) spend(math, row, draws, -r.netRent, tax);
    fundSale(math, row, rentalIds.property, propertySale(r.value, r.loan, r.saleFees, r.cgt), draws, tax);
  } else if (r.cashFlow<0) spend(math,row,draws,-r.cashFlow,tax);
  else if (!r.invest) netIncome(math,row,surplus,r.cashFlow);
  if (r.investment) credit(math,row,rentalIds.fund,r.investment);
}

function settleRecorded(
  math: Arithmetic,
  row: HouseholdMonth,
  r: RentalMonth,
  p: RecordedProperty,
  draws: PlanAccount[],
  surplus?: string,
  tax?: WithdrawalTax,
) {
  const value = row.balances[p.id] ?? 0;
  const loan = p.mortgageIds.reduce((total, id) => math.sum(total, -(row.balances[id] ?? 0)), 0);
  const charges = math.sum(r.incomeTax, r.cgt);
  const settlement = r.sale ? propertySale(value, loan, r.saleFees, r.cgt) : undefined;
  const proceeds = settlement?.proceeds ?? 0;
  const costs = math.sum(r.management, r.repairs, r.insurance, r.incomeTax);
  row.tax = math.sum(row.tax, charges);
  if (r.sale) {
    record(math, row, "transfers", p.id, -value, null);
    row.ledger.transferChange = math.sum(row.ledger.transferChange, -value);
    for (const id of p.mortgageIds) record(math, row, "principal", id, -(row.balances[id] ?? 0));
    if (proceeds > 0) netIncome(math, row, p.receiptId ?? surplus, proceeds);
  }
  const order = preferredDraws(draws, p.expenseId);
  if (costs) spend(math, row, order, costs, tax);
  if (settlement) fundSale(math, row, p.id, settlement, order, tax);
  // Loan payments already have their own instalment postings.
  row.ledger.movements.push({
    kind: "rental",
    date: r.date,
    label: p.id,
    amount: math.sum(r.rent, -costs, proceeds),
    tax: charges,
  });
  row.propertyMonths ??= [];
  row.propertyMonths.push({
    ...r,
    value,
    loan,
    proceeds,
    cashFlow: math.sum(r.netRent, proceeds),
    equity: r.sale ? 0 : value - loan,
  });
}

function incomingRent(math: Arithmetic, row: HouseholdMonth, entries: RentalMonth[], surplus?: string) {
  for (const r of entries)
    if (r.property && r.rent) netIncome(math, row, r.property.receiptId ?? surplus, r.rent);
}

function settleSurplusIncome(
  math: Arithmetic,
  row: HouseholdMonth,
  order: PlanAccount[],
  policy: StatementPeriod["surplusIncome"],
) {
  if (!row.incomeRemaining) return;
  const destination = policy === "unallocated"
    ? undefined
    : order.find((a) => a.kind !== "pension" && !a.excludeFromSurplus && canDraw(a, row.date));
  credit(math, row, destination?.id, row.incomeRemaining);
  row.incomeRemaining = 0;
}

function recordEarlyShortfall(math: Arithmetic, row: HouseholdMonth, statementDate: string, previousGap: number) {
  if (row.date < statementDate && row.shortfall > previousGap)
    row.ledger.earlyShortfall = math.sum(row.ledger.earlyShortfall ?? 0, row.shortfall, -previousGap);
}

function instalmentIncome(coveredByWork: boolean, date: string, until?: string) {
  if (coveredByWork) return "work";
  if (until && date < until) return "statement";
  return undefined;
}

// Dated statements can contain bills on both sides of the stop date.
// Month-only plans use the same boundary as their employment income.
function withdrawalOrderAt(plan: HouseholdPlan, input: ReturnType<typeof prepare>, date: string, afterStop = input.order) {
  const beforeStop = plan.periods
    ? date < plan.retirementDate
    : month(date) < month(plan.retirementDate);
  return beforeStop ? input.preOrder : afterStop;
}

function statementDraws(plan: HouseholdPlan, input: ReturnType<typeof prepare>, row: HouseholdMonth) {
  const order = withdrawalOrderAt(plan, input, row.date);
  const draws = drawOrder(order, row.balances);
  function forPayment(date: string) {
    if (!plan.periods) return draws;
    const paymentOrder = withdrawalOrderAt(plan, input, date);
    return paymentOrder === order ? draws : drawOrder(paymentOrder, row.balances);
  }
  const surplusOrder = input.surplusOrder ? withdrawalOrderAt(plan, input, row.date, input.surplusOrder) : order;
  return { draws, forPayment, surplusOrder };
}

function settlePeriod(
  math: Arithmetic,
  plan: HouseholdPlan,
  input: ReturnType<typeof prepare>,
  row: HouseholdMonth,
  i: number,
  work: ReturnType<typeof applyWork>,
  { rentals, tax }: { rentals?: RentalMonth[]; tax?: WithdrawalTax },
) {
  const { flows, surplus } = input;
  const { date } = row;
  const period = plan.periods?.[i];
  const { draws, forPayment, surplusOrder } = statementDraws(plan, input, row);
  // Credit rent before settling the existing scheduled mortgage.
  if(rentals)incomingRent(math,row,rentals,surplus);
  const statementIncome = period?.netIncome ?? 0;
  row.ledger.netIncome = statementIncome;
  let pending = !!period;
  function settleIncome() {
    if (!pending) return;
    pending = false;
    row.date = date;
    for (const job of work.onStatement ?? []) payJob(math, row, job, i, undefined, input.pension);
    if (statementIncome) netIncome(math, row, undefined, statementIncome);
  }
  for (const flow of period?.flows ?? flows.get(month(date)) ?? []) {
    if (flow.untilRetirement && !work.saving) continue;
    if (flow.date >= date) settleIncome();
    row.date = flow.date;
    const payment = mortgagePayment(flow, row, work.saving);
    const previousGap = row.shortfall;
    const income = instalmentIncome(work.coverInstalments, flow.date, period?.coverInstalmentsUntil);
    applyFlow(math, row, payment, forPayment(flow.date), surplus, income, tax);
    recordEarlyShortfall(math, row, date, previousGap);
  }
  row.date = date;
  settleIncome();
  for(const rental of rentals??[]) {
    settleRental(math,row,rental,draws,surplus,tax);
  }
  applyBookings(math, row, input.accounts, period, "before-spending");
  row.spending = period?.spending ?? spendingAt(math, plan, i);
  spend(math, row, draws, row.spending, tax);
  // A withdrawal preference for investments must not bypass the cash reserve.
  const cash = input.savingCash;
  const destination = work.saving && cash?.length && plan.savingPolicy && date >= plan.savingPolicy.start
    ? cash : surplusOrder;
  settleSurplusIncome(math, row, destination, period?.surplusIncome);
  applyBookings(math, row, input.accounts, period, "after-spending");
}

// Only outstanding borrowing accrues interest. Express the next opening
// balance in today's money, like the rest of the household projection.
function shortfallAccrual(math: Arithmetic, plan: HouseholdPlan) {
  if (plan.shortfallBorrowingRate == null) return () => undefined;
  const factor =
    ((1 + plan.shortfallBorrowingRate) / (1 + plan.annualInflation)) ** (1 / 12);
  return (outstanding = 0) => math.scale(outstanding, factor);
}

function applyStatePensions(math: Arithmetic, row: HouseholdMonth, pensions: ReturnType<typeof statePensionEstimates>) {
  for (const pension of pensions) {
    if (month(row.date) < month(pension.startDate)) continue;
    const payment = math.monthlyAmount(pension.annualNet);
    row.statePension = math.sum(row.statePension ?? 0, payment);
    row.incomeRemaining = math.sum(row.incomeRemaining ?? 0, payment);
  }
}

function needsReplay(math: Arithmetic, row: HouseholdMonth) {
  return math === simulation && Math.abs(row.shortfall - 0.005) < 1e-7;
}

function fundMovements(row: HouseholdMonth, id: string) {
  const movement = row.transfers[id] ?? 0;
  return {
    closing: row.balances[id] ?? 0,
    purchases: (row.deposits[id] ?? 0) + Math.max(0, movement),
    disposals: (row.withdrawals[id] ?? 0) + Math.max(0, -movement),
  };
}

function fundSettlements(
  math: Arithmetic,
  plan: HouseholdPlan,
  input: ReturnType<typeof prepare>,
  rents: Map<string, RentalMonth[]> | undefined,
  tax?: WithdrawalTax,
) {
  const investors = new Map<string, { id: string; profile: FundTaxProfile }[]>();
  for (const a of input.order) {
    if (!a.fundTax) continue;
    if (a.kind !== "taxable" || a.taxRate || !canDraw(a, plan.startDate))
      throw new Error("Linked funds require an accessible taxable account without a flat tax charge");
    const owner = a.ownerId ?? a.id;
    const group = investors.get(owner) ?? [];
    group.push({ id: a.id, profile: a.fundTax });
    investors.set(owner, group);
  }
  if (!investors.size) return;
  const groups = Array.from(investors, ([owner, funds]) => {
    // A member may stop earning before the rest of the household.
    const jobs = plan.work.filter((job) => job.memberId === owner);
    const stop = jobs.reduce((last, job) => {
      const end = job.endDate ?? plan.retirementDate;
      return end > last ? end : last;
    }, plan.startDate);
    const retirement = jobs.length && stop < plan.retirementDate ? stop : plan.retirementDate;
    return { funds, assess: investorFundTax(funds, retirement), property: rents && propertyTaxForInvestor(rents, owner) };
  });
  const offset = input.dates[0] === plan.startDate ? 0 : 1;
  return (row: HouseholdMonth, opening: HouseholdMonth["balances"], i: number) => {
    const results = groups.flatMap(({ funds, assess, property }) =>
      assess({
        property: property?.(row.date),
        date: row.date,
        priceIndex: (1 + plan.annualInflation) ** ((i + offset) / 12),
        accrueIncome: row.date !== plan.startDate,
        movements: new Map(
          funds.map(({ id }) => [id, { opening: opening[id] ?? 0, ...fundMovements(row, id) }]),
        ),
      }),
    );
    for (const result of results) {
      const { id } = result;
      row.fundTaxes ??= {};
      row.fundTaxes[id] = result;
      if (result.sale) record(math, row, "withdrawals", id, result.sale);
      row.tax = math.sum(row.tax, result.tax);
      row.ledger.withdrawalCosts[id] ??= { tax: 0, fee: 0 };
      const charges = row.ledger.withdrawalCosts[id];
      charges.tax = math.sum(charges.tax, result.tax);
      const unpaid = math.sum(result.tax, -result.sale);
      if (unpaid > 0)
        spend(
          math,
          row,
          withdrawalOrderAt(plan, input, row.date).filter((a) => !a.fundTax),
          unpaid,
          tax,
        );
      if (unpaid < 0) record(math, row, "deposits", input.surplus ?? id, -unpaid);
    }
  };
}

function workingInScheme(plan:HouseholdPlan, t:PensionSwitch, date:string) {
  return date>=t.start && date<plan.retirementDate && plan.work.some(w=>
    w.memberId===t.memberId && w.pensionAccountId===t.from && !w.pauseSaving &&
    month(w.startDate)<=month(date) && (!w.endDate || month(date)<month(w.endDate)));
}

function pensionTransfers(math:Arithmetic, plan:HouseholdPlan, accounts:Map<string,PlanAccount>) {
  if (!plan.pensionSwitches?.length) return;
  const used = new Set<string>();
  const pairs = plan.pensionSwitches.map(t => {
    for (const id of [t.from,t.to]) {
      const a = accounts.get(id);
      if (used.has(id) || a?.kind !== "pension" || a.ownerId !== t.memberId || !a.accessibleFrom)
        throw new Error("Choose two separate pensions owned by the same person.");
      used.add(id);
    }
    if (!Number.isInteger(t.intervalMonths) || t.intervalMonths < 1 || t.fee < 0 ||
      !Number.isFinite(t.transferAmount + t.fee) || (t.transferAmount !== 0 && t.transferAmount <= t.fee) ||
      ![t.workplaceFee,t.sippFee].every(f => f >= 0 && f <= 10))
      throw new Error("Check pension transfer amounts, interval and fees.");
    return {...t,elapsed:0};
  });
  const transit = new Map<string,number>();
  function book(row:HouseholdMonth) {
    transit.clear();
    for (const t of pairs) {
      const {from,to,transferAmount:sent,fee} = t;
      if (!sent || !workingInScheme(plan,t,row.date)) continue;
      // Skip unaffordable transfers. Never empty or close the workplace pot.
      if (++t.elapsed % t.intervalMonths || (row.balances[from] ?? 0) < sent + 0.01) continue;
      const received = math.sum(sent,-fee);
      record(math,row,"transfers",from,-sent,null);
      record(math,row,"transfers",to,received);
      row.ledger.transferChange = math.sum(row.ledger.transferChange,-fee);
      row.fees = math.sum(row.fees,fee);
      row.ledger.pensionTransfers ??= [];
      row.ledger.pensionTransfers.push({from,to,sent,fee});
      post(row,"transfer",{date:row.date,label:"Partial pension transfer",accountId:to,amount:-sent},-sent,fee);
      if (t.cashMonth) transit.set(to,received);
    }
  }
  return {transit,book};
}

function savingBookings(math: Arithmetic, plan: HouseholdPlan, accounts: Map<string, PlanAccount>) {
  if (!plan.savingPolicy) return;
  const save = monthlySaver(plan, plan.savingPolicy);
  return (row: HouseholdMonth, opening: HouseholdMonth["balances"], i: number, saving: boolean) => {
    if (!saving) return;
    const date = row.date;
    save(row, opening, i,
      (id, amount) => record(math, row, "transfers", id, -amount),
      (id, cost, gross) => {
        record(math, row, "transfers", id, cost);
        post(row, "transfer", { date, label: "Monthly saving", amount: -cost, accountId: id });
        if (accounts.get(id)?.kind === "pension") {
          record(math, row, "deposits", id, math.sum(gross, -cost));
          row.earnings = math.sum(row.earnings, -cost);
          row.pensionContributions = math.sum(row.pensionContributions, gross);
        }
      });
  };
}

function run(
  math: Arithmetic,
  plan: HouseholdPlan,
  input: ReturnType<typeof prepare>,
  tax?: WithdrawalTax,
  checkOnly = false,
): HouseholdMonth[] | null {
  const { surplus, pension, dates, initial } = input;
  const rents = input.rental?.(plan);
  const save = savingBookings(math, plan, input.accounts);
  const transfers = pensionTransfers(math,plan,input.accounts);
  const settleTaxes = fundSettlements(math, plan, input, rents, tax);
  const rates = new Map(
    plan.accounts.map((a) => [a, (1 + a.annualRealReturn) ** (1 / 12) - 1]),
  );
  let opening = initial;
  const accrueDebt = shortfallAccrual(math, plan);
  let debt: number | undefined;
  let unfundedSales: number | undefined;
  validateContributions(plan.work);
  const pensions = statePensionEstimates(plan);
  const rows: HouseholdMonth[] =
    checkOnly || dates[0] === plan.startDate
      ? []
      : [total(math, { ...emptyMonth(plan.startDate, { ...initial }), openingSnapshot: true }, plan.accounts)];
  for (const [i, date] of dates.entries()) {
    const openingDebt = accrueDebt(debt);
    const row = emptyMonth(date, { ...opening }, openingDebt);
    row.unfundedSales = unfundedSales;
    if (date !== plan.startDate) applyReturns(math, plan, row, i, rates, transfers?.transit);
    const work = applyWork(math, plan, row, i, surplus, pension);
    applyStatePensions(math, row, pensions);
    settlePeriod(math, plan, input, row, i, work, { rentals: rents?.get(date), tax });
    save?.(row, opening, i, work.saving);
    settleTaxes?.(row, opening, i);
    transfers?.book(row);
    total(math, row, plan.accounts);
    reconcileMonth(plan, opening, row, openingDebt, math.sum);
    // Recheck the whole path when floating-point noise could change a funding decision.
    if (needsReplay(math, row))
      return run(precise, plan, input, tax, checkOnly);
    debt = row.shortfallDebt;
    unfundedSales = row.unfundedSales;
    opening = row.balances;
    if (checkOnly && row.shortfall >= 0.005) return null;
    if (!checkOnly) rows.push(row);
  }
  return rows;
}

/** Exploratory paths only. Always replay a selected path with projectHousehold. */
export function marketReplay(plan:HouseholdPlan) {
  const input=prepare(plan);
  return (monthlyRealReturns: HouseholdPlan["monthlyRealReturns"]) =>
    run(simulation,{...plan,monthlyRealReturns},input) ?? [];
}

export function simulateHousehold(plan: HouseholdPlan): HouseholdMonth[] {
  return run(simulation, plan, prepare(plan)) ?? [];
}

export function projectHousehold(
  plan: HouseholdPlan,
  withdrawalTax?: WithdrawalTax,
): HouseholdMonth[] {
  return run(precise, plan, prepare(plan), withdrawalTax) ?? [];
}

/** Compare trials against the same accounts, dated cash flows and horizon. */
export function householdFundingTest(plan: HouseholdPlan, mode: "search" | "simulation" = "search") {
  const input = prepare(plan);
  return (
    changes: Partial<
      Pick<
        HouseholdPlan,
        | "retirementDate"
        | "monthlyRealReturns"
        | "monthlySpendingFactors"
        | "work"
      >
    >,
  ) => {
    const trial = { ...plan, ...changes };
    if (!run(simulation, trial, input, undefined, true)) return false;
    return mode === "simulation" || run(precise, trial, input, undefined, true) !== null;
  };
}

// For retirement searches extend only roles ending at the last household
// stop. Keep earlier departures, breaks and job changes as entered.
export function extendFinalRoles(plan: HouseholdPlan): HouseholdPlan {
  const stop = month(plan.retirementDate);
  return {
    ...plan,
    work: plan.work.map(w => w.endDate && month(w.endDate) === stop
      ? { ...w, endDate: undefined } : w),
  };
}

// Retirement choices use month keys. Only offer months actually covered
// by a statement, even when the forecast ends partway through a month.
export function retirementMonths(plan: HouseholdPlan) {
  if (!plan.periods) return forecastMonths(plan);
  return plan.periods.map(p => month(p.date) + "-01").filter(date => date > plan.startDate);
}

export function spendingPeriods(plan: HouseholdPlan, factor: number, start = plan.startDate) {
  if (factor === 1) return plan.periods;
  return plan.periods?.map(p => p.date < start || p.spending == null
    ? p : { ...p, spending: scaleAmount(p.spending, factor) });
}

export function retirementStressTests(plan: HouseholdPlan, start: string) {
  const dates = plan.periods?.map(p => p.date) ?? forecastMonths(plan);
  return {
    higherSpending: {
      ...plan,
      periods: spendingPeriods(plan, 1.1, start),
      monthlySpendingFactors: dates.map((date, i) =>
        (plan.monthlySpendingFactors?.[i] ?? 1) * (date >= start ? 1.1 : 1)),
    },
    shock: { ...plan, retirementShock: -0.25 },
  };
}

/** Dated costs, receipts and retirement shocks can break monotonicity. */
export function earliestRetirement(
  plan: HouseholdPlan,
  noEarlierThan = plan.startDate,
): string | null {
  const input = prepare(plan);
  const first = input.dates.findIndex(
    (date) => month(date) >= month(noEarlierThan),
  );
  if (first < 0) return null;
  const { dates } = input;
  const test = (math: Arithmetic) => (retirementDate: string) =>
    run(math, { ...plan, retirementDate }, input, undefined, true) !== null;
  const index = firstFunded(plan, dates, first, test(simulation));
  const winner = dates[index];
  const previous = index > first ? dates[index - 1] : undefined;
  const verify = test(precise);
  if ((winner && !verify(winner)) || (previous && verify(previous)))
    return dates[firstFunded(plan, dates, first, verify)] ?? null;
  return winner ?? null;
}

function firstFunded(plan: HouseholdPlan, dates: string[], first: number, funded: (date: string) => boolean) {
  // Without retirement-specific losses or changes in draw order, keeping
  // non-negative income for an extra month cannot reduce funding.
  if (
    !plan.retirementShock &&
    !plan.preRetirementOrder &&
    // Working another month can trigger a fee or change market exposure.
    !plan.pensionSwitches?.some(t => t.transferAmount > 0) &&
    // Working longer can raise tax on earlier sales in the same tax year.
    !plan.properties?.length &&
    !plan.rental?.owners.some(o=>o.income!==o.laterIncome) &&
    !plan.accounts.some(a => a.fundTax && a.fundTax.incomePence !== a.fundTax.retirementIncomePence) &&
    !plan.periods &&
    !plan.flows.some((f) => f.fromAccountId || (f.untilRetirement && f.amount < 0) || f.overpayment) &&
    plan.work.every((w) => w.annualNetPay >= 0 && w.annualPension >= 0 &&
      !w.monthlyNetPay?.some((pay) => pay < 0))
  ) {
    let low = first,
      high = dates.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const retirementDate = dates[mid];
      if (retirementDate && funded(retirementDate)) high = mid;
      else low = mid + 1;
    }
    return low;
  }
  for (let i = first; i < dates.length; i++) {
    const date = dates[i];
    if (date && funded(date)) return i;
  }
  return dates.length;
}

function leastWholeAmount(trial: (amount: number) => HouseholdPlan, limit = 1e10) {
  const test = (math: Arithmetic) => (amount: number) => {
    const plan = trial(amount);
    return run(math, plan, prepare(plan), undefined, true) !== null;
  };
  const candidate = searchAmount(test(simulation), limit);
  const verify = test(precise);
  if (candidate && (!verify(candidate) || (candidate > 1 && verify(candidate - 1))))
    return searchAmount(verify, limit);
  return candidate;
}

function searchAmount(passes: (amount: number) => boolean, limit: number) {
  if (limit < 1) return null;
  let low = 0,
    high = 1;
  while (!passes(high)) {
    low = high;
    if (high >= limit) return null;
    high = Math.min(high * 2, limit);
  }
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (passes(mid)) high = mid;
    else low = mid;
  }
  return high;
}

/** First eligible pension access strictly after stopping work. */
export function nextPensionAccess(plan: {
  retirementDate: string;
  accounts: readonly Pick<PlanAccount, "kind" | "accessibleFrom">[];
}) {
  const pensionDates = plan.accounts
    .flatMap((a) =>
      a.kind === "pension" &&
      a.accessibleFrom &&
      a.accessibleFrom > plan.retirementDate
        ? [a.accessibleFrom]
        : [],
    )
    .sort((a, b) => a.localeCompare(b));
  return pensionDates[0] ?? null;
}

export function pensionBridge(plan: HouseholdPlan, rows = projectHousehold(plan)) {
  const bridgeEnd = nextPensionAccess(plan);
  const bridge = rows.filter(
    (row) =>
      month(row.date) >= month(plan.retirementDate) && (!bridgeEnd || row.date < bridgeEnd),
  );
  const bridgeLow = bridge.reduce<HouseholdMonth | undefined>(
    (a, b) => (a && a.accessible <= b.accessible ? a : b),
    undefined,
  );
  const gap = sumAmounts(...bridge.map(row => row.shortfall));
  return { bridgeEnd, bridgeLow, gap };
}

// Only change future months. Keep spending on dated commitments and all
// mortgage instalments intact. Test each alternative independently.
export function fundingOptions({
  plan,
  today,
}: {
  plan: HouseholdPlan;
  today: string;
}) {
  const dates = plan.periods?.map((period) => period.date) ?? forecastMonths(plan);
  const future = dates.filter((d) => d >= today);
  const original = projectHousehold(plan);
  const gap = (rows: HouseholdMonth[]) =>
    rows.find((row) => row.shortfall >= 0.005);
  const stressed = !gap(original);
  const trial = stressed ? { ...plan, retirementShock: -0.25 } : plan;
  const rows = stressed ? projectHousehold(trial) : original;
  const first = gap(rows);
  if (!first) {
    const retired = rows.filter(
      (r) => !r.openingSnapshot && month(r.date) >= month(plan.retirementDate),
    );
    const low = retired.reduce<HouseholdMonth | undefined>(
      (a, b) => (a && a.accessible <= b.accessible ? a : b),
      undefined,
    );
    return {
      stressed: rows.some((r, i) => r.netWorth !== original[i]?.netWorth),
      lowest: low && { date: low.date, accessible: low.accessible },
    };
  }
  const bridge = pensionBridge(trial, rows);
  const problem = {
    date: first.date,
    amount: first.shortfall,
    locked: first.restrictedPension,
    beforeStop: month(first.date) < month(plan.retirementDate),
    bridgeEnd: bridge.bridgeEnd,
    bridgeGap: bridge.gap,
  };
  const start = future[0];
  if (!start || first.date < start) return { stressed, problem };
  const earning = future.filter((date) =>
    plan.periods
      ? date < plan.retirementDate
      : month(date) < month(plan.retirementDate),
  );
  const destination = prepare(trial).surplus;
  const cash = trial.accounts.some(
    (a) => a.id === destination && a.kind === "cash" && canDraw(a, start),
  );
  const extra =
    cash && earning.length
      ? leastWholeAmount(
          (amount) => {
            const receipts = new Set(earning);
            return {
              ...trial,
              periods: trial.periods?.map((period) => {
                if (!receipts.has(period.date)) return period;
                const receipt = {
                  date: period.date,
                  amount,
                  label: "Extra net income",
                };
                const at = period.flows.findIndex(
                  (flow) => flow.date >= period.date,
                );
                const index = at < 0 ? period.flows.length : at;
                return {
                  ...period,
                  flows: [
                    ...period.flows.slice(0, index),
                    receipt,
                    ...period.flows.slice(index),
                  ],
                };
              }),
              flows: trial.periods
                ? trial.flows
                : [
                    ...trial.flows,
                    ...earning.map((date) => ({
                      date,
                      amount,
                      label: "Extra net income",
                    })),
                  ],
            };
          },
          1_000_000_000,
        )
      : null;
  const monthly = trial.annualSpending / 12;
  const reduction = leastWholeAmount(
    (amount) => {
      const factor = 1 - amount / monthly;
      return {
        ...trial,
        periods: spendingPeriods(trial, factor, start),
        monthlySpendingFactors: dates.map((date, i) => {
          const current = trial.monthlySpendingFactors?.[i] ?? 1;
          return date < start ? current : current * factor;
        }),
      };
    },
    Math.floor(monthly),
  );
  return {
    stressed,
    problem,
    start,
    extra,
    lastPay: earning.at(-1),
    reduction,
    redirected: redirectPensionSaving(trial, rows, start),
  };
}

function redirectPensionSaving(
  plan: HouseholdPlan,
  rows: HouseholdMonth[],
  start: string,
) {
  const policy = plan.savingPolicy;
  if (!policy?.targets.some((t) => t.pension)) return;
  const targets = policy.targets.flatMap((t) => {
    if (!t.pension || (t.until && month(t.until) <= month(start))) return [t];
    return t.from && month(t.from) >= month(start)
      ? []
      : [{ ...t, until: start }];
  });
  const alternative = projectHousehold({
    ...plan,
    savingPolicy: { ...policy, targets },
  });
  const atStop = (path: HouseholdMonth[]) =>
    path.findLast((r) => month(r.date) < month(plan.retirementDate));
  const before = atStop(rows),
    after = atStop(alternative);
  if (!before || !after || after.accessible <= before.accessible) return;
  return {
    accessible: sumAmounts(after.accessible, -before.accessible),
    worth: sumAmounts(after.netWorth, -before.netWorth),
    firstGap: alternative.find((r) => r.shortfall >= 0.005)?.date,
    bridgeGap: pensionBridge(plan, alternative).gap,
  };
}

/** Extra cash held without real growth, drawn last, or level monthly net income. */
export function fundingNeeds(
  plan: HouseholdPlan,
  rows = projectHousehold(plan),
) {
  const firstGap = rows.find((row) => row.shortfall >= 0.005);
  const first = rows[0];
  if (!first) throw new RangeError("Funding needs require at least one projected month");
  const lowest = rows.reduce((a, b) => (a.accessible <= b.accessible ? a : b), first);
  const { bridgeEnd, bridgeLow } = pensionBridge(plan, rows);
  // A missed principal payment changes the next bill. Replay with a
  // zero-real-cost backstop to measure what would actually have been due.
  const covered = firstGap && plan.shortfallBorrowingRate == null && rows.some(row => row.instalments)
    ? projectHousehold({ ...plan, shortfallBorrowingRate: plan.annualInflation })
    : rows;
  const cash = Math.ceil(sumAmounts(...covered.map(row => row.shortfall)) - 1e-6);
  const extraId = `${plan.accounts.map((a) => a.id).join("-")}-extra`;
  const extra: PlanAccount = {
    id: extraId,
    name: "Additional income",
    kind: "cash",
    balance: 0,
    annualRealReturn: 0,
    accessibleFrom: plan.startDate,
    taxRate: 0,
    feeRate: 0,
  };
  const { dates, surplus } = prepare(plan);
  const monthly = firstGap
    ? leastWholeAmount((amount) => {
        const pay = (date: string) => ({ date, label: "Additional net pay", amount, accountId: extraId });
        return {
          ...plan,
          accounts: [...plan.accounts, extra],
          surplusAccountId: surplus,
          withdrawalOrder: [extraId, ...plan.withdrawalOrder],
          periods: plan.periods?.map((period) => ({
            ...period, flows: [pay(period.date), ...period.flows],
          })),
          flows: plan.periods ? [] : [...dates.map(pay), ...plan.flows],
        };
      })
    : 0;
  return {
    firstGap,
    lowest,
    bridgeEnd,
    bridgeLow,
    cash: Math.max(0, cash),
    monthly,
  };
}
