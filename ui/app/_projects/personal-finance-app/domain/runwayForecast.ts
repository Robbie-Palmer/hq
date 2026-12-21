import { addMonths, format, parseISO } from "date-fns";
import {
  type Account,
  accountLiquidity,
  effectiveExpectedReturn,
  isLiability,
} from "./account";
import { realRate } from "./assetTrackerAnalytics";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import type {
  ForecastAmountRange,
  ForecastAssumption,
} from "./forecastAssumption";
import {
  type DecisionForecastSelection,
  type DecisionStage,
  type ForecastCashFlow,
  forecastCashFlowAccountId,
  futureCashFlowForecastItems,
  futureCashFlowStageAccountId,
} from "./futureCashFlow";
import {
  convertAccountAmountAtDate,
  convertMoneyAtDate,
  latestValuedBalances,
  valuationDates,
} from "./portfolioValuation";
import {
  monthlyAmount,
  monthlyFeeAmount,
  monthlyReceivedAmount,
  type RecurringFlow,
} from "./recurringFlow";

export const RUNWAY_FORECAST_MAX_YEARS = 30;

export type RunwayForecastPoint = {
  date: string;
  cashBalance: number;
  liquidBalance: number;
  totalBalance: number;
  cashMonths: number;
  liquidMonths: number;
  totalMonths: number;
  baselineCashMonths: number;
  baselineLiquidMonths: number;
  baselineTotalMonths: number;
  monthlyBreakdown: MonthlyForecastBreakdown;
};

export type RunwayScenarioPoint = RunwayForecastPoint & {
  accountBalances: Record<string, number>;
};

export type MonthlyForecastBreakdown = {
  baselineExpenditure: number;
  explicitIncomeChange: ForecastAmountRange;
  explicitExpenditureChange: ForecastAmountRange;
  externalIncome: number;
  accountTransfers: number;
  debtPayments: number;
  ordinaryRecurringOutflowsCoveredByBaseline: number;
  committedCashFlows: number;
  committedReceipts: number;
  selectedDecisionCashFlows: number;
  selectedDecisionReceipts: number;
  possibleDecisions: ForecastAmountRange;
  possibleDecisionReceipts: ForecastAmountRange;
  spendingDrawdown: SpendingDrawdown;
};

export type SpendingDrawdown = {
  cash: number;
  liquid: number;
  illiquid: number;
  unfunded: number;
};

type ProjectedAccount = {
  account: Account;
  balance: number;
};

type ForecastBalances = {
  cashBalance: number;
  liquidBalance: number;
  totalBalance: number;
};

const ZERO_RANGE: ForecastAmountRange = {
  minimum: 0,
  expected: 0,
  maximum: 0,
};

const ZERO_SPENDING_DRAWDOWN: SpendingDrawdown = {
  cash: 0,
  liquid: 0,
  illiquid: 0,
  unfunded: 0,
};

function addRange(
  total: ForecastAmountRange,
  value: ForecastAmountRange,
): ForecastAmountRange {
  return {
    minimum: total.minimum + value.minimum,
    expected: total.expected + value.expected,
    maximum: total.maximum + value.maximum,
  };
}

function balancesByAccess(accounts: ProjectedAccount[]): ForecastBalances {
  let cashBalance = 0;
  let liquidBalance = 0;
  let totalBalance = 0;
  for (const projected of accounts) {
    const { account, balance } = projected;
    totalBalance += balance;
    if (isLiability(account.assetType)) continue;
    const liquidity = accountLiquidity(account);
    if (liquidity === "cash") cashBalance += balance;
    if (liquidity !== "illiquid") liquidBalance += balance;
  }
  return {
    cashBalance: Math.max(cashBalance, 0),
    liquidBalance: Math.max(liquidBalance, 0),
    totalBalance,
  };
}

function flowIsActive(flow: RecurringFlow, date: string): boolean {
  return (
    flow.startDate <= date && (flow.endDate == null || date <= flow.endDate)
  );
}

function capLiabilityPayment(
  destination: ProjectedAccount | null,
  receivedAmount: number,
): number {
  if (destination == null || !isLiability(destination.account.assetType)) {
    return receivedAmount;
  }
  return Math.min(receivedAmount, Math.max(-destination.balance, 0));
}

function externalIncomeByLiquidity(
  source: ProjectedAccount | null | undefined,
  destination: ProjectedAccount | null,
  amount: number,
): SpendingDrawdown {
  const income = { ...ZERO_SPENDING_DRAWDOWN };
  if (
    source == null &&
    destination != null &&
    !isLiability(destination.account.assetType)
  ) {
    income[accountLiquidity(destination.account)] = amount;
  }
  return income;
}

function applyExpectedFlow(
  byId: Map<string, ProjectedAccount>,
  flow: RecurringFlow,
  date: string,
): SpendingDrawdown {
  const income = { ...ZERO_SPENDING_DRAWDOWN };
  if (!flowIsActive(flow, date)) return income;
  const source =
    flow.fromAccountId == null ? null : byId.get(flow.fromAccountId);
  const destination =
    flow.toAccountId == null ? null : (byId.get(flow.toAccountId) ?? null);

  if (flow.fromAccountId != null && source == null) return income;
  if (flow.toAccountId != null && destination == null) return income;

  // Historical spending already covers regular money leaving the portfolio.
  // External income still enters here, and owned-account transfers move the
  // appropriate liquidity pool without changing total net worth.
  if (source != null && destination == null) return income;
  const amount = monthlyAmount(flow, destination?.balance);
  const uncappedReceivedAmount =
    flow.conversion == null ? amount : monthlyReceivedAmount(flow);
  const receivedAmount = capLiabilityPayment(
    destination,
    uncappedReceivedAmount,
  );
  if (amount <= 0 || uncappedReceivedAmount <= 0) return income;
  const receivedRatio = receivedAmount / uncappedReceivedAmount;
  if (source) {
    source.balance -= (amount + monthlyFeeAmount(flow)) * receivedRatio;
  }
  if (destination) destination.balance += receivedAmount;
  return externalIncomeByLiquidity(source, destination, receivedAmount);
}

function applyExpectedFlows(
  accounts: ProjectedAccount[],
  flows: RecurringFlow[],
  date: string,
): SpendingDrawdown {
  const byId = new Map(
    accounts.map((projected) => [projected.account.id, projected]),
  );
  const income = { ...ZERO_SPENDING_DRAWDOWN };
  for (const flow of flows) {
    const applied = applyExpectedFlow(byId, flow, date);
    income.cash += applied.cash;
    income.liquid += applied.liquid;
    income.illiquid += applied.illiquid;
  }
  return income;
}

function applySpending(
  accounts: ProjectedAccount[],
  amount: number,
  income: SpendingDrawdown,
): SpendingDrawdown {
  const assets = accounts.filter(
    ({ account }) => !isLiability(account.assetType),
  );
  const ranked = assets.toSorted((a, b) => {
    const liquidityRank = (projected: ProjectedAccount) => {
      const liquidity = accountLiquidity(projected.account);
      if (liquidity === "cash") return 0;
      if (liquidity === "liquid") return 1;
      return 2;
    };
    return liquidityRank(a) - liquidityRank(b) || b.balance - a.balance;
  });
  const drawdown = { ...ZERO_SPENDING_DRAWDOWN };
  const incomeRemaining = { ...income };
  let remaining = amount;
  for (const projected of ranked) {
    if (remaining <= 0) return drawdown;
    const available = Math.max(projected.balance, 0);
    const withdrawn = Math.min(available, remaining);
    projected.balance -= withdrawn;
    remaining -= withdrawn;
    const liquidity = accountLiquidity(projected.account);
    const fundedByIncome = Math.min(incomeRemaining[liquidity], withdrawn);
    incomeRemaining[liquidity] -= fundedByIncome;
    drawdown[liquidity] += withdrawn - fundedByIncome;
  }
  if (remaining > 0 && ranked[0]) {
    ranked[0].balance -= remaining;
    drawdown.unfunded = remaining;
  }
  return drawdown;
}

function compoundAccounts(
  accounts: ProjectedAccount[],
  inflation: number,
  date: string,
): void {
  for (const projected of accounts) {
    if (projected.balance < 0 && !isLiability(projected.account.assetType)) {
      continue;
    }
    const nominal = effectiveExpectedReturn(projected.account, date);
    const annualRealReturn = realRate(nominal, inflation);
    projected.balance *= (1 + annualRealReturn) ** (1 / 12);
  }
}

type AccountMovement = { accountId: string; date: string; amount: number };

export function accountMovementsBetween(
  movements: readonly AccountMovement[],
  afterDate: string,
  throughDate: string,
) {
  const totals = new Map<string, number>();
  for (const { accountId, date, amount } of movements) {
    if (dateIsInForecastWindow(date, afterDate, throughDate)) {
      totals.set(accountId, (totals.get(accountId) ?? 0) + amount);
    }
  }
  return totals;
}

function applyMovements(
  accounts: ProjectedAccount[],
  movements: readonly AccountMovement[],
  afterDate: string,
  throughDate: string,
): void {
  if (!movements.length) return;
  const totals = accountMovementsBetween(movements, afterDate, throughDate);
  for (const projected of accounts) {
    projected.balance += totals.get(projected.account.id) ?? 0;
  }
}

function applyIncomeAssumptions(
  accounts: ProjectedAccount[],
  assumptions: readonly ForecastAssumption[],
): SpendingDrawdown {
  const byId = new Map(
    accounts.map((projected) => [projected.account.id, projected]),
  );
  const income = { ...ZERO_SPENDING_DRAWDOWN };
  for (const assumption of assumptions) {
    if (assumption.kind !== "income" || assumption.accountId == null) continue;
    const destination = byId.get(assumption.accountId);
    if (destination != null) {
      destination.balance += assumption.monthlyChange.expected;
      if (!isLiability(destination.account.assetType)) {
        income[accountLiquidity(destination.account)] += Math.max(
          assumption.monthlyChange.expected,
          0,
        );
      }
    }
  }
  return income;
}

function convertProjectionFlow(
  repository: AssetTrackerRepository,
  flow: RecurringFlow,
  valuationDate: string,
): RecurringFlow | null {
  const amount =
    flow.amount == null
      ? undefined
      : convertMoneyAtDate(
          repository,
          { amount: flow.amount, currency: flow.currency },
          valuationDate,
        );
  const grossAmount =
    flow.grossAmount == null
      ? undefined
      : convertMoneyAtDate(
          repository,
          { amount: flow.grossAmount, currency: flow.currency },
          valuationDate,
        );
  const floor =
    flow.formula == null
      ? undefined
      : convertMoneyAtDate(
          repository,
          { amount: flow.formula.floor, currency: flow.currency },
          valuationDate,
        );
  const received =
    flow.conversion == null
      ? undefined
      : convertMoneyAtDate(repository, flow.conversion.received, valuationDate);
  const fee =
    flow.conversion?.fee == null
      ? undefined
      : convertMoneyAtDate(repository, flow.conversion.fee, valuationDate);
  if (
    amount === null ||
    grossAmount === null ||
    floor === null ||
    received === null ||
    fee === null
  ) {
    return null;
  }
  return {
    ...flow,
    currency: repository.settings.baseCurrency,
    ...(amount == null ? {} : { amount }),
    ...(grossAmount == null ? {} : { grossAmount }),
    ...(flow.formula == null
      ? {}
      : { formula: { ...flow.formula, floor: floor ?? 0 } }),
    ...(flow.conversion == null
      ? {}
      : {
          conversion: {
            ...flow.conversion,
            received: {
              amount: received ?? 0,
              currency: repository.settings.baseCurrency,
            },
            fee:
              fee == null
                ? undefined
                : {
                    amount: fee,
                    currency: repository.settings.baseCurrency,
                  },
          },
        }),
  };
}

function convertProjectionCashFlows(
  repository: AssetTrackerRepository,
  valuationDate: string,
  decisionSelection?: DecisionForecastSelection,
): ForecastCashFlow[] | null {
  const converted: ForecastCashFlow[] = [];
  for (const cashFlow of futureCashFlowForecastItems(
    repository.futureCashFlows,
    decisionSelection,
  )) {
    const amount = convertAccountAmountAtDate(
      repository,
      forecastCashFlowAccountId(cashFlow),
      cashFlow.amount,
      valuationDate,
    );
    if (amount == null) return null;
    converted.push({
      ...cashFlow,
      amount,
      currency: repository.settings.baseCurrency,
    });
  }
  return converted;
}

function convertForecastAssumptions(
  repository: AssetTrackerRepository,
  valuationDate: string,
): ForecastAssumption[] | null {
  const converted: ForecastAssumption[] = [];
  for (const assumption of repository.forecastAssumptionSets.flatMap(
    ({ assumptions }) => assumptions,
  )) {
    const values = [
      assumption.monthlyChange.minimum,
      assumption.monthlyChange.expected,
      assumption.monthlyChange.maximum,
    ].map((amount) =>
      convertMoneyAtDate(
        repository,
        { amount, currency: assumption.currency },
        valuationDate,
      ),
    );
    if (values.some((value) => value == null)) return null;
    const [minimum, expected, maximum] = values;
    if (minimum == null || expected == null || maximum == null) return null;
    converted.push({
      ...assumption,
      currency: repository.settings.baseCurrency,
      monthlyChange: { minimum, expected, maximum },
    });
  }
  return converted;
}

function activeFlows(flows: readonly RecurringFlow[], date: string) {
  return flows.filter((flow) => flowIsActive(flow, date));
}

function recurringFlowBreakdown(
  repository: AssetTrackerRepository,
  flows: readonly RecurringFlow[],
  date: string,
) {
  let externalIncome = 0;
  let accountTransfers = 0;
  let debtPayments = 0;
  let ordinaryRecurringOutflowsCoveredByBaseline = 0;
  for (const flow of activeFlows(flows, date)) {
    const amount = monthlyAmount(flow);
    if (flow.fromAccountId == null) externalIncome += amount;
    if (flow.fromAccountId != null && flow.toAccountId == null) {
      ordinaryRecurringOutflowsCoveredByBaseline += amount;
    }
    if (flow.fromAccountId != null && flow.toAccountId != null) {
      const destination = repository.accounts.get(flow.toAccountId);
      if (destination != null && isLiability(destination.assetType)) {
        debtPayments += amount;
      } else {
        accountTransfers += amount;
      }
    }
  }
  return {
    externalIncome,
    accountTransfers,
    debtPayments,
    ordinaryRecurringOutflowsCoveredByBaseline,
  };
}

function selectedCashFlowBreakdown(
  cashFlows: readonly ForecastCashFlow[],
  afterDate: string,
  throughDate: string,
) {
  let committedCashFlows = 0;
  let committedReceipts = 0;
  let selectedDecisionCashFlows = 0;
  let selectedDecisionReceipts = 0;
  for (const cashFlow of cashFlows) {
    if (cashFlow.date <= afterDate || cashFlow.date > throughDate) continue;
    if (cashFlow.kind === "commitment") {
      if (cashFlow.direction === "payment") {
        committedCashFlows += cashFlow.amount;
      } else committedReceipts += cashFlow.amount;
    } else if (cashFlow.direction === "payment") {
      selectedDecisionCashFlows += cashFlow.amount;
    } else selectedDecisionReceipts += cashFlow.amount;
  }
  return {
    committedCashFlows,
    committedReceipts,
    selectedDecisionCashFlows,
    selectedDecisionReceipts,
  };
}

function convertDecisionStageRange(
  repository: AssetTrackerRepository,
  stage: DecisionStage,
  valuationDate: string,
): ForecastAmountRange | null {
  const minimum = convertAccountAmountAtDate(
    repository,
    futureCashFlowStageAccountId(stage),
    stage.minimumAmount,
    valuationDate,
  );
  const expected = convertAccountAmountAtDate(
    repository,
    futureCashFlowStageAccountId(stage),
    stage.expectedAmount,
    valuationDate,
  );
  const maximum = convertAccountAmountAtDate(
    repository,
    futureCashFlowStageAccountId(stage),
    stage.maximumAmount,
    valuationDate,
  );
  return minimum == null || expected == null || maximum == null
    ? null
    : { minimum, expected, maximum };
}

function dateIsInForecastWindow(
  date: string,
  afterDate: string,
  throughDate: string,
): boolean {
  return date > afterDate && date <= throughDate;
}

type PossibleDecisionBreakdown = {
  possibleDecisions: ForecastAmountRange;
  possibleDecisionReceipts: ForecastAmountRange;
};

function addPossibleDecisionRange(
  breakdown: PossibleDecisionBreakdown,
  stage: DecisionStage,
  range: ForecastAmountRange | null,
): PossibleDecisionBreakdown {
  if (range == null) return breakdown;
  return stage.direction === "payment"
    ? {
        ...breakdown,
        possibleDecisions: addRange(breakdown.possibleDecisions, range),
      }
    : {
        ...breakdown,
        possibleDecisionReceipts: addRange(
          breakdown.possibleDecisionReceipts,
          range,
        ),
      };
}

function possibleDecisionBreakdown(
  repository: AssetTrackerRepository,
  afterDate: string,
  throughDate: string,
  valuationDate: string,
): PossibleDecisionBreakdown {
  let breakdown = {
    possibleDecisions: ZERO_RANGE,
    possibleDecisionReceipts: ZERO_RANGE,
  };
  for (const record of repository.futureCashFlows) {
    if (record.kind !== "decision" || record.status !== "considering") continue;
    for (const stage of record.stages) {
      if (!dateIsInForecastWindow(stage.expectedDate, afterDate, throughDate)) {
        continue;
      }
      const range = convertDecisionStageRange(repository, stage, valuationDate);
      breakdown = addPossibleDecisionRange(breakdown, stage, range);
    }
  }
  return breakdown;
}

function futureCashFlowBreakdown(
  repository: AssetTrackerRepository,
  cashFlows: readonly ForecastCashFlow[],
  afterDate: string,
  throughDate: string,
  valuationDate: string,
) {
  return {
    ...selectedCashFlowBreakdown(cashFlows, afterDate, throughDate),
    ...possibleDecisionBreakdown(
      repository,
      afterDate,
      throughDate,
      valuationDate,
    ),
  };
}

function assumptionBreakdown(
  assumptions: readonly ForecastAssumption[],
): Pick<
  MonthlyForecastBreakdown,
  "explicitIncomeChange" | "explicitExpenditureChange"
> {
  let explicitIncomeChange = ZERO_RANGE;
  let explicitExpenditureChange = ZERO_RANGE;
  for (const assumption of assumptions) {
    if (assumption.kind === "income") {
      explicitIncomeChange = addRange(
        explicitIncomeChange,
        assumption.monthlyChange,
      );
    } else {
      explicitExpenditureChange = addRange(
        explicitExpenditureChange,
        assumption.monthlyChange,
      );
    }
  }
  return { explicitIncomeChange, explicitExpenditureChange };
}

function projectBalances(input: {
  calendarMovements?: readonly AccountMovement[];
  repository: AssetTrackerRepository;
  annualExpenditure: number;
  expenditureChange?: {
    startDate: string;
    annualExpenditure: number;
  };
  months: number;
  includePlannedExpenditures: boolean;
  startDate: string;
  decisionSelection?: DecisionForecastSelection;
}): Array<{
  date: string;
  balances: ForecastBalances;
  accountBalances: Record<string, number>;
  monthlyBreakdown: MonthlyForecastBreakdown;
}> {
  const latest = latestValuedBalances(input.repository);
  if (latest == null) return [];
  const valuationDate = valuationDates(input.repository).at(-1);
  if (valuationDate == null) return [];
  const flows = input.repository.recurringFlows.map((flow) =>
    convertProjectionFlow(input.repository, flow, valuationDate),
  );
  if (flows.some((flow) => flow == null)) return [];
  // The calendar has already reconciled recorded amounts and isolated
  // commitments it cannot value. The standard runway still requires every rate.
  const cashFlows = input.calendarMovements
    ? []
    : convertProjectionCashFlows(
        input.repository,
        valuationDate,
        input.decisionSelection,
      );
  if (cashFlows == null) return [];
  const planned = cashFlows.map((flow) => ({
    accountId: forecastCashFlowAccountId(flow),
    date: flow.date,
    amount: flow.direction === "receipt" ? flow.amount : -flow.amount,
  }));
  const calendar = input.calendarMovements ?? [];
  const assumptions = convertForecastAssumptions(
    input.repository,
    valuationDate,
  );
  if (assumptions == null) return [];
  const accounts = Array.from(input.repository.accounts.values())
    .filter((account) => account.closedAt == null)
    .map((account) => ({
      account,
      balance: latest.get(account.id) ?? 0,
    }));
  applyMovements(accounts, calendar, "", input.startDate);
  const points = [
    {
      date: input.startDate,
      balances: balancesByAccess(accounts),
      accountBalances: Object.fromEntries(
        accounts.map(({ account, balance }) => [account.id, balance]),
      ),
      monthlyBreakdown: {
        baselineExpenditure: 0,
        explicitIncomeChange: ZERO_RANGE,
        explicitExpenditureChange: ZERO_RANGE,
        externalIncome: 0,
        accountTransfers: 0,
        debtPayments: 0,
        ordinaryRecurringOutflowsCoveredByBaseline: 0,
        committedCashFlows: 0,
        committedReceipts: 0,
        selectedDecisionCashFlows: 0,
        selectedDecisionReceipts: 0,
        possibleDecisions: ZERO_RANGE,
        possibleDecisionReceipts: ZERO_RANGE,
        spendingDrawdown: ZERO_SPENDING_DRAWDOWN,
      },
    },
  ];
  const start = parseISO(input.startDate);
  let previousDate = input.startDate;
  for (let month = 1; month <= input.months; month++) {
    const date = format(addMonths(start, month), "yyyy-MM-dd");
    compoundAccounts(
      accounts,
      input.repository.settings.expectedAnnualInflation,
      date,
    );
    const recurringIncome = applyExpectedFlows(
      accounts,
      flows.filter((flow) => flow != null),
      date,
    );
    const activeSetAssumptionIds = new Set(
      input.repository.forecastAssumptionSets
        .filter(({ status }) => status === "active")
        .flatMap(({ assumptions: setAssumptions }) =>
          setAssumptions.map(({ id }) => id),
        ),
    );
    const activeAssumptions = assumptions.filter(
      (assumption) =>
        activeSetAssumptionIds.has(assumption.id) &&
        assumption.startDate <= date &&
        (assumption.endDate == null || assumption.endDate > previousDate),
    );
    const assumedIncome = applyIncomeAssumptions(accounts, activeAssumptions);
    const changes = assumptionBreakdown(activeAssumptions);
    const baselineExpenditure =
      (input.expenditureChange != null &&
      date >= input.expenditureChange.startDate
        ? input.expenditureChange.annualExpenditure
        : input.annualExpenditure) / 12;
    // Dated payments have already used their funding accounts by the
    // time the calendar allocates ordinary spending at this checkpoint.
    applyMovements(accounts, calendar, previousDate, date);
    const spendingDrawdown = applySpending(
      accounts,
      Math.max(
        baselineExpenditure + changes.explicitExpenditureChange.expected,
        0,
      ),
      {
        cash: recurringIncome.cash + assumedIncome.cash,
        liquid: recurringIncome.liquid + assumedIncome.liquid,
        illiquid: recurringIncome.illiquid + assumedIncome.illiquid,
        unfunded: 0,
      },
    );
    if (input.includePlannedExpenditures) {
      applyMovements(accounts, planned, previousDate, date);
    }
    points.push({
      date,
      balances: balancesByAccess(accounts),
      accountBalances: Object.fromEntries(
        accounts.map(({ account, balance }) => [account.id, balance]),
      ),
      monthlyBreakdown: {
        baselineExpenditure,
        ...changes,
        ...recurringFlowBreakdown(
          input.repository,
          flows.filter((flow) => flow != null),
          date,
        ),
        ...futureCashFlowBreakdown(
          input.repository,
          input.includePlannedExpenditures ? cashFlows : [],
          previousDate,
          date,
          valuationDate,
        ),
        spendingDrawdown,
      },
    });
    previousDate = date;
  }
  return points;
}

function monthsOfSpending(balance: number, annualCurrentExpenditure: number) {
  return Math.max((balance * 12) / annualCurrentExpenditure, 0);
}

export function buildRunwayForecast(input: {
  repository: AssetTrackerRepository;
  annualExpenditure: number | null;
  annualCurrentExpenditure: number | null;
  startDate: string;
  months?: number;
}): RunwayForecastPoint[] {
  if (
    input.annualExpenditure == null ||
    input.annualCurrentExpenditure == null ||
    input.annualCurrentExpenditure <= 0
  ) {
    return [];
  }
  const months = input.months ?? RUNWAY_FORECAST_MAX_YEARS * 12;
  const shared = {
    repository: input.repository,
    annualExpenditure: input.annualExpenditure,
    months,
    startDate: input.startDate,
  };
  const planned = projectBalances({
    ...shared,
    includePlannedExpenditures: true,
  });
  const baseline = projectBalances({
    ...shared,
    includePlannedExpenditures: false,
  });
  return planned.map((point, index) => {
    const withoutPlanned = baseline[index]?.balances ?? point.balances;
    return {
      date: point.date,
      ...point.balances,
      cashMonths: monthsOfSpending(
        point.balances.cashBalance,
        input.annualCurrentExpenditure as number,
      ),
      liquidMonths: monthsOfSpending(
        point.balances.liquidBalance,
        input.annualCurrentExpenditure as number,
      ),
      totalMonths: monthsOfSpending(
        point.balances.totalBalance,
        input.annualCurrentExpenditure as number,
      ),
      baselineCashMonths: monthsOfSpending(
        withoutPlanned.cashBalance,
        input.annualCurrentExpenditure as number,
      ),
      baselineLiquidMonths: monthsOfSpending(
        withoutPlanned.liquidBalance,
        input.annualCurrentExpenditure as number,
      ),
      baselineTotalMonths: monthsOfSpending(
        withoutPlanned.totalBalance,
        input.annualCurrentExpenditure as number,
      ),
      monthlyBreakdown: point.monthlyBreakdown,
    };
  });
}

export function buildRunwayScenarioProjection(input: {
  calendarMovements?: readonly AccountMovement[];
  repository: AssetTrackerRepository;
  annualExpenditure: number | null;
  annualCurrentExpenditure: number | null;
  expenditureChange?: {
    startDate: string;
    annualExpenditure: number;
    annualCurrentExpenditure: number;
  };
  startDate: string;
  months: number;
  decisionSelection: DecisionForecastSelection;
}): RunwayScenarioPoint[] {
  if (
    input.annualExpenditure == null ||
    input.annualCurrentExpenditure == null ||
    input.annualCurrentExpenditure <= 0
  ) {
    return [];
  }
  return projectBalances({
    repository: input.repository,
    calendarMovements: input.calendarMovements,
    annualExpenditure: input.annualExpenditure,
    expenditureChange: input.expenditureChange,
    months: input.months,
    startDate: input.startDate,
    includePlannedExpenditures: true,
    decisionSelection: input.decisionSelection,
  }).map((point) => {
    const annualCurrentExpenditure =
      input.expenditureChange != null &&
      point.date >= input.expenditureChange.startDate
        ? input.expenditureChange.annualCurrentExpenditure
        : (input.annualCurrentExpenditure as number);
    return {
      date: point.date,
      ...point.balances,
      accountBalances: point.accountBalances,
      cashMonths: monthsOfSpending(
        point.balances.cashBalance,
        annualCurrentExpenditure,
      ),
      liquidMonths: monthsOfSpending(
        point.balances.liquidBalance,
        annualCurrentExpenditure,
      ),
      totalMonths: monthsOfSpending(
        point.balances.totalBalance,
        annualCurrentExpenditure,
      ),
      baselineCashMonths: 0,
      baselineLiquidMonths: 0,
      baselineTotalMonths: 0,
      monthlyBreakdown: point.monthlyBreakdown,
    };
  });
}
