import { Decimal, sumAmounts } from "finance-money";

/** All values in a period use the same currency and price basis. Transfers,
 * returns and principal reductions are signed. Withdrawals are positive. */
type BalanceMovements = {
  deposits?: number;
  withdrawals?: number;
  returns?: number;
  principal?: number;
  transfers?: number;
  fees?: number;
  taxes?: number;
};

function balance(opening: number, movements: BalanceMovements, closing = 0, sum = sumAmounts) {
  const {
    deposits = 0,
    withdrawals = 0,
    returns = 0,
    principal = 0,
    transfers = 0,
    fees = 0,
    taxes = 0,
  } = movements;
  return sum(opening, returns, deposits, principal, transfers, -withdrawals, -fees, -taxes, -closing);
}

export function closingBalance(opening: number, movements: BalanceMovements, sum = sumAmounts) {
  return balance(opening, movements, 0, sum);
}

/** Only the unexplained change is available for attribution to performance. */
export function residual(opening: number, closing: number, movements: BalanceMovements) {
  const difference = balance(opening, movements, closing);
  return difference === 0 ? 0 : -difference;
}

export function minimumPayment(debt: number, rule: { floor: number; percentOfBalance: number }) {
  const outstanding = Math.max(0, debt);
  return Math.min(outstanding, Math.max(rule.floor, new Decimal(outstanding).times(rule.percentOfBalance).toNumber()));
}

export function fundWithdrawal(available: number, requested: number) {
  const withdrawals = Math.min(Math.max(available, 0), requested);
  return { withdrawals, shortfall: sumAmounts(requested, -withdrawals) };
}

/** Signed savings allow an explicit deficit in net capital projections. */
export function growBalance(opening: number, rate: number, netSaving = 0) {
  return new Decimal(rate).plus(1).times(opening).plus(netSaving).toNumber();
}

/** A funded account cannot borrow. Rates apply to this period, and fees
 * apply after growth. Tax here is the calculator's flat rate on net gains. */
export function projectFund(input: {
  opening: number;
  rate: number;
  feeRate: number;
  taxRate: number;
  deposits: number;
  requested: number;
  timing: "beginning" | "end";
}) {
  const { opening, rate, feeRate, taxRate, deposits, requested, timing } = input;
  const before = timing === "beginning";
  const available = new Decimal(opening).plus(deposits);
  const capital = before ? Decimal.max(0, available.minus(requested)) : new Decimal(opening);
  const growth = capital.times(rate);
  const fees = Decimal.max(capital.plus(growth), 0).times(feeRate);
  const taxes = Decimal.max(growth.minus(fees), 0).times(taxRate);
  const proceeds = available.plus(growth).minus(fees).minus(taxes);
  const withdrawals = Decimal.min(Decimal.max(0, before ? available : proceeds), requested);
  const closing = proceeds.minus(withdrawals);
  if (!closing.isFinite() || closing.lt(-0.005))
    throw new RangeError("Invalid projected fund balance");
  return {
    withdrawals: withdrawals.toNumber(), shortfall: new Decimal(requested).minus(withdrawals).toNumber(),
    growth: growth.toNumber(), fees: fees.toNumber(), taxes: taxes.toNumber(),
    closing: Decimal.max(0, closing).toNumber(),
  };
}

export type CapitalMovement = {
  kind: "personalSaving" | "debtPrincipal" | "external";
  amount: number;
};

export type PayPeriod = {
  openingNetWorth: number;
  closingNetWorth: number;
  income: number;
  /** Observed across several months without dates for allocation to pay. */
  cumulativePrincipal?: number;
};

export function savingAfterRepayments(period: {
  personalCapitalFlow: number;
  debtPrincipalFlow: number;
}) {
  return sumAmounts(period.personalCapitalFlow, -period.debtPrincipalFlow);
}

/** Pay windows can be irregular. Without flow evidence the whole change
 * is an estimate, never evidence of an investment return. */
export function reconcilePayPeriod(
  period: PayPeriod,
  flows: readonly CapitalMovement[],
  source: "recorded-flows" | "balance-change" | "mixed",
) {
  const { openingNetWorth, closingNetWorth, income, cumulativePrincipal = 0 } = period;
  let personal = new Decimal(0);
  let principal = new Decimal(0);
  let external = new Decimal(0);
  for (const { kind, amount } of flows) {
    if (kind === "external") external = external.plus(amount);
    else personal = personal.plus(amount);
    if (kind === "debtPrincipal") principal = principal.plus(amount);
  }
  if (!flows.length) personal = new Decimal(closingNetWorth).minus(openingNetWorth).minus(cumulativePrincipal);
  const personalCapitalFlow = personal.toNumber();
  const debtPrincipalFlow = principal.toNumber();
  const externalCapitalFlow = external.toNumber();
  const netCapitalFlow = personal.plus(external).plus(cumulativePrincipal).toNumber();
  const valuationGain = flows.length
    ? residual(openingNetWorth, closingNetWorth, { deposits: netCapitalFlow })
    : 0;
  const expenditure = sumAmounts(income, -personalCapitalFlow);
  const currentExpenditure =
    sumAmounts(income, -personalCapitalFlow, debtPrincipalFlow);
  const discrepancy = residual(openingNetWorth, closingNetWorth, {
    deposits: sumAmounts(income, externalCapitalFlow),
    withdrawals: currentExpenditure,
    principal: sumAmounts(debtPrincipalFlow, cumulativePrincipal),
    returns: valuationGain,
  });
  if (!Number.isFinite(discrepancy) || Math.abs(discrepancy) >= 0.005)
    throw new Error("Pay and capital movements do not reconcile to closing net worth");
  return {
    ...period,
    personalCapitalFlow,
    debtPrincipalFlow,
    externalCapitalFlow,
    netCapitalFlow,
    retainedIncomeSource: flows.length ? source : ("balance-change" as const),
    valuationGain,
    expenditure,
    currentExpenditure,
  };
}

/** Allocate pennies once, in owner order. Opposite signs cancel exactly. */
export function memberAmount(
  owner: { kind: "personal"; memberId: string } |
    { kind: "shared"; shares: readonly { memberId: string; share: number }[] },
  memberId: string,
) {
  const shares = owner.kind === "shared" ? owner.shares : [{ memberId: owner.memberId, share: 1 }];
  const index = shares.findIndex(s => s.memberId === memberId);
  if (index < 0) return () => 0;
  const before = shares.slice(0, index).reduce((n, s) => n.plus(s.share), new Decimal(0));
  const through = index === shares.length - 1 ? new Decimal(1) : before.plus(shares[index]?.share ?? 0);
  return (amount: number) => {
    const pennies = new Decimal(amount).times(100).round();
    const portion = pennies.times(through).round().minus(pennies.times(before).round());
    return portion.isZero() ? 0 : portion.div(100).toNumber();
  };
}
