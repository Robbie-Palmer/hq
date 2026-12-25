import { settle, sumAmounts } from "finance-money";
import { residual, savingAfterRepayments } from "finance-portfolio/ledger";
import type {
  NetWorthConversionDetail,
  NetWorthDataPoint,
} from "./assetTrackerViews";
import type { Currency } from "./currency";
import {
  observedPounds,
  type PerformanceSeries,
} from "./historicalPerformance";
import type { PortfolioReconciliationPeriod } from "./portfolioReconciliation";

function fxEffects(
  opening: NetWorthConversionDetail,
  closing: NetWorthConversionDetail,
  currency: Currency,
) {
  const prior = new Map(opening.accounts.map((a) => [a.accountId, a]));
  const currencyChanges = new Map<string, number>();
  for (const account of closing.accounts) {
    if (
      account.nativeCurrency == null ||
      account.nativeCurrency === currency ||
      account.convertedValue == null ||
      account.nativeValue == null
    )
      continue;
    const before = prior.get(account.accountId);
    if (
      !before?.nativeValue ||
      before.convertedValue == null ||
      before.nativeCurrency !== account.nativeCurrency
    )
      continue;
    const effect =
      account.convertedValue -
      (account.nativeValue * before.convertedValue) / before.nativeValue;

    currencyChanges.set(account.accountId, effect);
  }
  return currencyChanges;
}
// Use group boundary flows (including estimated cash deposits), never
// an account's balance change on its own. A missing endpoint or a new
// holding cannot substantiate a gain. Leave it in the residual.
function groupGain(
  group: PerformanceSeries,
  period: PortfolioReconciliationPeriod,
  currencyChanges: Map<string, number>,
) {
  // A zero opening balance can predate the first linked return. Flows
  // before that first point are absent from the performance series.
  const first = group.points[0];
  if (!first || first.date > period.startDate) return 0;
  if (
    group.closureDates?.some(
      (date) => date >= period.startDate && date <= period.endDate,
    )
  )
    return 0;
  const from = group.balances.find((p) => p.date === period.startDate);
  const to = group.balances.find((p) => p.date === period.endDate);
  if (!from || !to) return 0;
  const capital = group.externalFlows
    .filter((f) => f.date > period.startDate && f.date <= period.endDate)
    .reduce((sum, f) => sumAmounts(sum, f.amount), 0);
  const groupFx = sumAmounts(
    ...group.accountIds.map((id) => currencyChanges.get(id) ?? 0),
  );
  return residual(from.balance, to.balance, {
    deposits: capital,
    returns: groupFx,
  });
}
function periodEffects(
  groups: readonly PerformanceSeries[],
  period: PortfolioReconciliationPeriod,
  currencyChanges: Map<string, number>,
) {
  let cash = 0,
    investments = 0,
    property = 0;
  const fx = sumAmounts(...currencyChanges.values());
  for (const group of groups) {
    if (group.group === "financial") continue;
    const gain = groupGain(group, period, currencyChanges);
    if (group.group === "cash") cash += gain;
    else if (group.group === "property") property += gain;
    else investments = sumAmounts(investments, gain);
  }
  return { fx, cash, investments, property };
}
function exchangeChanges(
  opening: NetWorthDataPoint | undefined,
  closing: NetWorthDataPoint | undefined,
  currency: Currency,
) {
  if (opening?.total == null || closing?.total == null) return null;
  // A native-currency snapshot history doesn't need conversion metadata.
  if (!opening.conversion && !closing.conversion)
    return new Map<string, number>();
  if (
    opening.conversion?.status !== "complete" ||
    closing.conversion?.status !== "complete"
  )
    return null;
  return fxEffects(opening.conversion, closing.conversion, currency);
}

export function wealthBridge(
  periods: readonly PortfolioReconciliationPeriod[],
  history: readonly NetWorthDataPoint[],
  groups: readonly PerformanceSeries[],
  currency: Currency,
) {
  const first = periods[0];
  const last = periods.at(-1);
  if (!first || !last) return null;
  const totals = {
    saving: 0,
    funding: 0,
    principal: 0,
    external: 0,
    cash: 0,
    investments: 0,
    property: 0,
    fx: 0,
  };
  let uncertain = 0,
    gaps = 0;
  const values = new Map(history.map((row) => [row.date, row]));
  for (const [i, period] of periods.entries()) {
    const previous = periods[i - 1];
    if (previous && previous.endDate !== period.startDate) gaps++;
    // Even mixed periods retain separately documented debt and outside funds.
    totals.principal = sumAmounts(
      totals.principal,
      period.cumulativePrincipal ?? 0,
      period.debtPrincipalFlow,
    );
    totals.external = sumAmounts(totals.external, period.externalCapitalFlow);
    if (period.retainedIncomeSource !== "recorded-flows") {
      uncertain++;
      continue;
    }
    const deposit = period.propertyFunding ?? 0;
    totals.funding = sumAmounts(totals.funding, deposit);
    totals.saving = sumAmounts(
      totals.saving,
      savingAfterRepayments(period),
      -deposit,
    );
    const opening = values.get(period.startDate);
    const closing = values.get(period.endDate);
    const currencyChanges = exchangeChanges(opening, closing, currency);
    if (!currencyChanges) {
      uncertain++;
      continue;
    }
    const effects = periodEffects(groups, period, currencyChanges);
    totals.fx = sumAmounts(totals.fx, effects.fx);
    totals.cash = sumAmounts(totals.cash, effects.cash);
    totals.property = sumAmounts(totals.property, effects.property);
    totals.investments = sumAmounts(totals.investments, effects.investments);
  }
  const {
    saving,
    funding,
    principal,
    external,
    cash,
    investments,
    property,
    fx,
  } = totals;
  const steps = [
    { label: "Opening net worth", amount: first.openingNetWorth },
    { label: "Saving after repayments", amount: saving },
    ...(funding ? [{ label: "Property contributions", amount: funding }] : []),
    { label: "Debt principal", amount: principal },
    { label: "Other contributions", amount: external },
    { label: "Cash interest (estimated)", amount: cash },
    { label: "Investment gains", amount: investments },
    { label: "Property revaluation", amount: property },
    { label: "Exchange rates", amount: fx },
  ].map(({ label, amount }) => ({ label, amount: settle(amount) }));
  // Reconcile the displayed amounts down to the penny.
  const closing = settle(last.closingNetWorth);
  const remainder = sumAmounts(closing, ...steps.map((step) => -step.amount));
  steps.push({ label: "Unattributed", amount: remainder });
  let balance = 0;
  const rows = steps.map(({ label, amount }) => {
    const from = balance;
    balance = sumAmounts(balance, amount);
    return { label, amount, from, to: balance };
  });
  rows.push({
    label: "Closing net worth",
    amount: closing,
    from: 0,
    to: closing,
  });
  return { rows, uncertain, gaps };
}

export function purchasingPower(
  periods: readonly PortfolioReconciliationPeriod[],
  currency: Currency,
) {
  const reference = periods.findLast(
    (p) => observedPounds(1, p.endDate, p.endDate, currency) != null,
  )?.endDate;
  const points = periods.map((p) => {
    const factor = reference
      ? observedPounds(1, p.endDate, reference, currency)
      : null;
    if (factor == null)
      return { date: p.endDate, gap: "No observed GBP inflation" };
    if (p.partialPayPeriod || p.days <= 0)
      return { date: p.endDate, gap: "Incomplete opening pay period" };
    const scale = (factor * 365.2425) / 12 / p.days;
    // A deposit can be funded by earlier savings. An unmatched balance
    // increase also cannot establish how much of this pay was spent.
    if (p.propertyFunding || p.currentExpenditure < 0) {
      return {
        date: p.endDate,
        income: p.income * scale,
        gap: p.propertyFunding
          ? "Property funding"
          : "Balance increase exceeds income",
        funding: p.propertyFunding,
      };
    }
    return {
      date: p.endDate,
      income: p.income * scale,
      spending: p.currentExpenditure * scale,
      saved: savingAfterRepayments(p) * scale,
      change:
        p.retainedIncomeSource === "recorded-flows"
          ? p.valuationGain * scale
          : undefined,
    };
  });
  return { reference, points };
}
