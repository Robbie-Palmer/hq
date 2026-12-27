import {
  addMonths,
  differenceInCalendarMonths,
  format,
  parseISO,
} from "date-fns";
import type { HousingValue } from "finance-housing-indices/browser";
import { propertySale } from "finance-portfolio";
import { growBalance } from "finance-portfolio/ledger";
import { isLiability } from "./account";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import type { PortfolioFinancialIndependence } from "./portfolioReconciliation";
import { latestValuedBalances } from "./portfolioValuation";
import type {
  ConvertedMortgagePayment,
  ConvertedMortgageSchedule,
} from "./projectionMortgage";

export type HousingValueRange = {
  lower: number;
  upper: number;
};

export type HousingStrategyKind =
  | "stay"
  | "sell-and-rent"
  | "downsize"
  | "equity-release";

export type HousingMortgagePayment = ConvertedMortgagePayment;

export type HousingPlanningPosition = {
  asOfDate: string;
  totalNetWorth: number;
  withdrawalCapital: number;
  liquidCapital?: number;
  homeValue: number;
  homeValueRange?: HousingValueRange;
  propertyValueRanges?: Record<string, HousingValueRange>;
  mortgageBalance: number;
  homeEquity: number;
  homeEquityRange?: HousingValueRange;
  valuationBasis?: HousingValue[];
  annualNonHousingExpenditure: number;
  annualInvestableIncome: number;
  /** Mortgage interest and fees removed from the long-term spending basis. */
  annualMortgageExpenditureRemoved: number;
  annualMortgageCashRequired?: number;
  mortgagePayments?: readonly HousingMortgagePayment[];
  expectedRealReturn: number;
  withdrawalRate: number;
  mortgagePayoffDate: string | null;
};

export type HousingStrategyAssumptions = {
  kind: HousingStrategyKind;
  moveDate: string;
  salePrice: number;
  mortgageSettlement: number;
  transactionCosts: number;
  taxesAndFees: number;
  replacementHousingCost: number;
  annualRent: number;
  annualOwnershipCost: number;
  annualBorrowingCost: number;
  equityReleaseAdvance: number;
  equityReleaseAnnualRate?: number;
};

export type HousingStrategyTimelinePhase = {
  startDate: string;
  /** Exclusive boundary. The next phase starts on this date. */
  endDate: string | null;
  housingState: string;
};

export type HousingStrategyOutcome = HousingStrategyAssumptions & {
  label: string;
  releasedCapital: number;
  cashRequired: number;
  negativeEquity: number;
  retainedEquity: number;
  fundingShortfall: boolean;
  totalNetWorth: number;
  withdrawalCapital: number;
  annualExpenditure: number;
  annualSpendingAtStart: number | null;
  annualSavings: number;
  fiTarget: number;
  projectedFiDate: string | null;
  yearsToFi: number | null;
  timeline: HousingStrategyTimelinePhase[];
  valuationSensitivity: {
    homeEquity: HousingValueRange;
    totalNetWorth: HousingValueRange;
  };
};

const LABELS: Record<HousingStrategyKind, string> = {
  stay: "Stay",
  "sell-and-rent": "Sell and rent",
  downsize: "Downsize",
  "equity-release": "Equity release",
};

function monthsBetween(startDate: string, endDate: string): number {
  return Math.max(
    0,
    differenceInCalendarMonths(parseISO(endDate), parseISO(startDate)),
  );
}

export function mortgageBalanceAt(
  position: HousingPlanningPosition,
  date: string,
): number {
  if (position.mortgagePayments == null) return position.mortgageBalance;
  const balances = new Map<string, number>();
  for (const payment of position.mortgagePayments.toSorted((a, b) =>
    a.date.localeCompare(b.date),
  )) {
    if (payment.date < date || balances.has(payment.accountId)) continue;
    const principalDue = payment.date === date ? payment.principal : 0;
    balances.set(
      payment.accountId,
      Math.max(0, payment.openingBalance - principalDue),
    );
  }
  return [...balances.values()].reduce((total, balance) => total + balance, 0);
}

function projectCapital(
  openingCapital: number,
  annualSavings: number,
  annualReturn: number,
  months: number,
): number {
  const monthlyReturn = (1 + annualReturn) ** (1 / 12) - 1;
  let capital = openingCapital;
  for (let month = 0; month < months; month++) {
    capital = growBalance(capital, monthlyReturn, annualSavings / 12);
  }
  return capital;
}

function projectedFiDate(input: {
  startDate: string;
  openingCapital: number;
  target: number;
  annualSavings: number;
  annualReturn: number;
  withdrawalRate: number;
  temporaryMortgage?: {
    openingBalance: number;
    annualRate: number;
    annualPayment: number;
  };
}): { date: string | null; years: number | null } {
  let mortgageBalance = input.temporaryMortgage?.openingBalance ?? 0;
  const temporaryAnnualSpending =
    mortgageBalance > 0 ? (input.temporaryMortgage?.annualPayment ?? 0) : 0;
  if (
    input.openingCapital >=
    input.target + temporaryAnnualSpending / input.withdrawalRate
  ) {
    return { date: input.startDate, years: 0 };
  }
  let capital = input.openingCapital;
  const monthlyReturn = (1 + input.annualReturn) ** (1 / 12) - 1;
  for (let month = 1; month <= 1_200; month++) {
    let mortgagePayment = 0;
    if (mortgageBalance > 0 && input.temporaryMortgage != null) {
      const interest =
        (mortgageBalance * input.temporaryMortgage.annualRate) / 12;
      mortgagePayment = Math.min(
        mortgageBalance + interest,
        input.temporaryMortgage.annualPayment / 12,
      );
      mortgageBalance = Math.max(
        0,
        mortgageBalance + interest - mortgagePayment,
      );
    }
    capital = growBalance(
      capital,
      monthlyReturn,
      input.annualSavings / 12 - mortgagePayment,
    );
    const temporaryTarget =
      mortgageBalance > 0
        ? (input.temporaryMortgage?.annualPayment ?? 0) / input.withdrawalRate
        : 0;
    if (capital >= input.target + temporaryTarget) {
      return {
        date: format(addMonths(parseISO(input.startDate), month), "yyyy-MM-dd"),
        years: month / 12,
      };
    }
  }
  return { date: null, years: null };
}

function timelineFor(
  position: HousingPlanningPosition,
  assumptions: HousingStrategyAssumptions,
): HousingStrategyTimelinePhase[] {
  if (assumptions.kind === "stay") {
    if (
      position.mortgageBalance > 0 &&
      position.mortgagePayoffDate != null &&
      position.mortgagePayoffDate > position.asOfDate
    ) {
      return [
        {
          startDate: position.asOfDate,
          endDate: position.mortgagePayoffDate,
          housingState: "Own current home with mortgage",
        },
        {
          startDate: position.mortgagePayoffDate,
          endDate: null,
          housingState: "Own current home after mortgage payoff",
        },
      ];
    }
    return [
      {
        startDate: position.asOfDate,
        endDate: null,
        housingState: "Own current home",
      },
    ];
  }

  const beforeMove = {
    startDate: position.asOfDate,
    endDate: assumptions.moveDate,
    housingState: "Own current home until the move completes",
  };
  const afterMove: Record<Exclude<HousingStrategyKind, "stay">, string> = {
    "sell-and-rent": "Rent after sale and mortgage settlement",
    downsize: "Own replacement home after sale and mortgage settlement",
    "equity-release": "Own current home with equity-release borrowing",
  };
  const afterMovePhase = {
    startDate: assumptions.moveDate,
    endDate: null,
    housingState: afterMove[assumptions.kind],
  };
  return assumptions.moveDate <= position.asOfDate
    ? [afterMovePhase]
    : [beforeMove, afterMovePhase];
}

function housingSettlement(
  position: HousingPlanningPosition,
  assumptions: HousingStrategyAssumptions,
) {
  const selling =
    assumptions.kind === "sell-and-rent" || assumptions.kind === "downsize";
  const sale = propertySale(
    assumptions.salePrice,
    assumptions.mortgageSettlement,
    assumptions.transactionCosts,
    assumptions.taxesAndFees,
    assumptions.kind === "downsize" ? assumptions.replacementHousingCost : 0,
  );
  const equityReleaseCashRequired =
    assumptions.kind === "equity-release"
      ? Math.max(
          0,
          assumptions.transactionCosts +
            assumptions.taxesAndFees -
            assumptions.equityReleaseAdvance,
        )
      : 0;
  const cashRequired = selling ? sale.cashRequired : equityReleaseCashRequired;
  const negativeEquity = selling ? sale.negativeEquity : 0;
  let releasedCapital = 0;
  let retainedEquity = position.homeEquity;
  let netWorthAdjustment = 0;

  switch (assumptions.kind) {
    case "sell-and-rent":
    case "downsize":
      releasedCapital = sale.releasedCapital;
      retainedEquity = sale.replacement;
      netWorthAdjustment = sale.proceeds + retainedEquity - position.homeEquity;
      break;
    case "equity-release":
      releasedCapital = Math.max(
        assumptions.equityReleaseAdvance -
          assumptions.transactionCosts -
          assumptions.taxesAndFees,
        0,
      );
      retainedEquity = position.homeEquity - assumptions.equityReleaseAdvance;
      netWorthAdjustment =
        -assumptions.transactionCosts - assumptions.taxesAndFees;
      break;
    case "stay":
      break;
  }

  const invalidAdvance =
    assumptions.kind === "equity-release" && retainedEquity < 0;
  if (invalidAdvance) {
    releasedCapital = Math.max(releasedCapital, 0);
    retainedEquity = Math.max(retainedEquity, 0);
  }
  return {
    selling,
    releasedCapital,
    retainedEquity,
    cashRequired,
    negativeEquity,
    invalidAdvance,
    netWorthAdjustment,
  };
}

export function compareHousingStrategy(
  position: HousingPlanningPosition,
  assumptions: HousingStrategyAssumptions,
): HousingStrategyOutcome {
  const homeValueRange = position.homeValueRange ?? {
    lower: position.homeValue,
    upper: position.homeValue,
  };
  const {
    selling,
    releasedCapital,
    retainedEquity,
    cashRequired,
    negativeEquity,
    invalidAdvance,
    netWorthAdjustment,
  } = housingSettlement(position, assumptions);
  const equityReleaseMortgagePayment =
    assumptions.kind === "equity-release" ? assumptions.annualBorrowingCost : 0;
  const annualExpenditure =
    position.annualNonHousingExpenditure +
    assumptions.annualRent +
    assumptions.annualOwnershipCost +
    (assumptions.kind === "equity-release"
      ? 0
      : assumptions.annualBorrowingCost);
  const annualSavings = position.annualInvestableIncome - annualExpenditure;
  const annualSavingsBeforeMove =
    position.annualInvestableIncome -
    position.annualNonHousingExpenditure -
    position.annualMortgageExpenditureRemoved;
  const moveMonthCount = monthsBetween(position.asOfDate, assumptions.moveDate);
  const capitalAtMove = projectCapital(
    position.withdrawalCapital,
    annualSavingsBeforeMove,
    position.expectedRealReturn,
    moveMonthCount,
  );
  // The comparison only knows current liquidity. The monthly plan checks
  // account access and tax at completion, including any future contributions.
  const withdrawalCapital = capitalAtMove + releasedCapital - cashRequired;
  const fundingShortfall =
    invalidAdvance ||
    (cashRequired > 0 &&
      (cashRequired > (position.liquidCapital ?? 0) || withdrawalCapital < 0));
  const fiTarget = annualExpenditure / position.withdrawalRate;
  const temporaryMortgage =
    assumptions.kind === "equity-release"
      ? {
          openingBalance:
            mortgageBalanceAt(position, assumptions.moveDate) +
            assumptions.equityReleaseAdvance,
          annualRate: assumptions.equityReleaseAnnualRate ?? 0,
          annualPayment: equityReleaseMortgagePayment,
        }
      : undefined;
  const projection = projectedFiDate({
    startDate: assumptions.moveDate,
    openingCapital: withdrawalCapital,
    target: fiTarget,
    annualSavings,
    annualReturn: position.expectedRealReturn,
    withdrawalRate: position.withdrawalRate,
    temporaryMortgage,
  });
  const totalNetWorthAt = (homeValue: number) =>
    position.totalNetWorth +
    netWorthAdjustment +
    (selling ? 0 : homeValue - position.homeValue);
  const retainedEquityAt = (homeValue: number) => {
    if (assumptions.kind === "stay") {
      return homeValue - position.mortgageBalance;
    }
    if (assumptions.kind === "equity-release") {
      return Math.max(
        homeValue - position.mortgageBalance - assumptions.equityReleaseAdvance,
        0,
      );
    }
    return retainedEquity;
  };
  let annualSpendingAtStart: number | null =
    annualExpenditure + equityReleaseMortgagePayment;
  if (
    assumptions.kind === "stay" &&
    mortgageBalanceAt(position, position.asOfDate) > 0
  ) {
    annualSpendingAtStart =
      position.annualMortgageCashRequired == null
        ? null
        : annualExpenditure + position.annualMortgageCashRequired;
  }

  return {
    ...assumptions,
    label: LABELS[assumptions.kind],
    releasedCapital,
    negativeEquity,
    cashRequired,
    retainedEquity,
    fundingShortfall,
    totalNetWorth: position.totalNetWorth + netWorthAdjustment,
    withdrawalCapital,
    annualExpenditure,
    annualSpendingAtStart,
    annualSavings,
    fiTarget,
    projectedFiDate: fundingShortfall ? null : projection.date,
    yearsToFi: fundingShortfall ? null : projection.years,
    timeline: timelineFor(position, assumptions),
    valuationSensitivity: {
      homeEquity: {
        lower: retainedEquityAt(homeValueRange.lower),
        upper: retainedEquityAt(homeValueRange.upper),
      },
      totalNetWorth: {
        lower: totalNetWorthAt(homeValueRange.lower),
        upper: totalNetWorthAt(homeValueRange.upper),
      },
    },
  };
}

function addAccountToHousingPosition(
  totals: Pick<
    HousingPlanningPosition,
    "homeValue" | "mortgageBalance" | "withdrawalCapital"
  >,
  assetType: Parameters<typeof isLiability>[0],
  balance: number,
): void {
  if (assetType === "property") {
    totals.homeValue += Math.max(balance, 0);
    return;
  }
  if (assetType === "mortgage") {
    totals.mortgageBalance += Math.max(-balance, 0);
    return;
  }
  totals.withdrawalCapital += isLiability(assetType)
    ? balance
    : Math.max(balance, 0);
}

function selectedPropertyRange(
  repository: AssetTrackerRepository,
  accountId: string,
  balance: number,
): HousingValueRange {
  const selected = repository.selectedPropertyValues.get(accountId);
  if (selected?.uncertainty.kind !== "indicative-range") {
    return { lower: balance, upper: balance };
  }
  const scale = balance / selected.amount;
  return {
    lower: selected.uncertainty.lower * scale,
    upper: selected.uncertainty.upper * scale,
  };
}

function housingPositionTotals(
  repository: AssetTrackerRepository,
  balances: ReadonlyMap<string, number>,
) {
  const totals = {
    homeValue: 0,
    homeValueLower: 0,
    homeValueUpper: 0,
    propertyValueRanges: {} as Record<string, HousingValueRange>,
    mortgageBalance: 0,
    withdrawalCapital: 0,
  };
  for (const account of repository.accounts.values()) {
    if (account.closedAt != null) continue;
    const balance = balances.get(account.id) ?? 0;
    addAccountToHousingPosition(totals, account.assetType, balance);
    if (account.assetType !== "property") continue;
    const range = selectedPropertyRange(repository, account.id, balance);
    totals.propertyValueRanges[account.id] = range;
    totals.homeValueLower += range.lower;
    totals.homeValueUpper += range.upper;
  }
  return totals;
}

function housingMortgagePayments(
  repository: AssetTrackerRepository,
  financialIndependence: PortfolioFinancialIndependence,
  balances: ReadonlyMap<string, number>,
): readonly HousingMortgagePayment[] | undefined {
  const mortgageIds = [...repository.accounts.values()]
    .filter(
      (account) =>
        account.assetType === "mortgage" &&
        account.closedAt == null &&
        (balances.get(account.id) ?? 0) < 0,
    )
    .map(({ id }) => id);
  const fallbackSchedules: ConvertedMortgageSchedule[] =
    financialIndependence.mortgages.map(({ accountId, payments }) => ({
      accountId,
      payments: payments.map((payment) => ({ accountId, ...payment })),
    }));
  const schedules = new Map(
    (financialIndependence.mortgageSchedules ?? fallbackSchedules).map(
      (mortgage) => [mortgage.accountId, mortgage],
    ),
  );
  if (mortgageIds.some((id) => !schedules.has(id))) return undefined;
  return mortgageIds.flatMap((id) => schedules.get(id)?.payments ?? []);
}

function mortgageExpenditureRemoved(
  financialIndependence: PortfolioFinancialIndependence,
): number {
  if (
    financialIndependence.annualExpenditureAfterMortgage == null ||
    financialIndependence.representativeAnnualExpenditure == null
  ) {
    return 0;
  }
  return Math.max(
    financialIndependence.representativeAnnualExpenditure -
      financialIndependence.annualExpenditureAfterMortgage,
    0,
  );
}

export function getHousingPlanningPosition(
  repository: AssetTrackerRepository,
  financialIndependence: PortfolioFinancialIndependence,
  asOfDate: string,
): HousingPlanningPosition | null {
  const balances = latestValuedBalances(repository);
  if (balances == null) return null;

  const totals = housingPositionTotals(repository, balances);
  if (totals.homeValue <= 0) return null;

  const annualNonHousingExpenditure =
    financialIndependence.annualExpenditureAfterMortgage ??
    financialIndependence.representativeAnnualExpenditure ??
    0;
  const annualSavings = financialIndependence.representativeAnnualSavings ?? 0;
  const annualMortgageExpenditureRemoved = mortgageExpenditureRemoved(
    financialIndependence,
  );
  const totalNetWorth = financialIndependence.runway.total.balance;
  const mortgagePayments = housingMortgagePayments(
    repository,
    financialIndependence,
    balances,
  );
  const hasCompleteMortgageSchedule =
    totals.mortgageBalance <= 0 || mortgagePayments != null;

  return {
    asOfDate,
    totalNetWorth,
    withdrawalCapital: totals.withdrawalCapital,
    liquidCapital: financialIndependence.runway.liquid.balance,
    homeValue: totals.homeValue,
    homeValueRange: {
      lower: totals.homeValueLower,
      upper: totals.homeValueUpper,
    },
    propertyValueRanges: totals.propertyValueRanges,
    mortgageBalance: totals.mortgageBalance,
    homeEquity: totals.homeValue - totals.mortgageBalance,
    homeEquityRange: {
      lower: totals.homeValueLower - totals.mortgageBalance,
      upper: totals.homeValueUpper - totals.mortgageBalance,
    },
    valuationBasis: [...repository.selectedPropertyValues.values()],
    annualNonHousingExpenditure,
    annualInvestableIncome:
      annualNonHousingExpenditure +
      annualSavings +
      annualMortgageExpenditureRemoved,
    annualMortgageExpenditureRemoved,
    annualMortgageCashRequired: hasCompleteMortgageSchedule
      ? financialIndependence.mortgageCashFlow?.annualRequiredCashFlow
      : undefined,
    mortgagePayments,
    expectedRealReturn: financialIndependence.expectedRealReturn ?? 0,
    withdrawalRate: repository.settings.withdrawalRate,
    mortgagePayoffDate: hasCompleteMortgageSchedule
      ? (financialIndependence.mortgageCashFlow?.payoffDate ?? null)
      : null,
  };
}
