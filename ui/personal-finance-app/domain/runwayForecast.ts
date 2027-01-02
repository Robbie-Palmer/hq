import { addMonths, format, parseISO } from "date-fns";
import {
  canDraw,
  type HouseholdMonth,
  type PlanAccount,
  type PlanFlow,
  projectHousehold,
} from "finance-portfolio";
import { type Account, accountLiquidity, isLiability } from "./account";
import { realRate } from "./assetTrackerAnalytics";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import { defaultWithdrawalOrder, plannerAccessPolicy } from "./forecastAccess";
import type {
  ForecastAmountRange,
  ForecastAssumption,
} from "./forecastAssumption";
import {
  baselineCashFlows,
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
import { ukPensionAccess } from "./profileAge";
import { portfolioMortgagePlan } from "./projectionMortgage";
import {
  monthlyAmount,
  pensionContributionAccounts,
  type RecurringFlow,
  recurringPlanFlow,
} from "./recurringFlow";
import { retirementPlanAccount } from "./retirementCapital";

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
  shortfallDebt?: number;
  monthlyBreakdown: MonthlyForecastBreakdown;
};

export type RunwayScenarioPoint = RunwayForecastPoint & {
  accountBalances: Record<string, number>;
};

export type CashForecastMovement = {
  investmentReturn: number;
  recurringIncome: number;
  otherRecurringFlows: number;
  incomeAssumptions: number;
  spending: number;
  plannedCashFlows: number;
};

export type MonthlyForecastBreakdown = {
  cashMovement?: CashForecastMovement;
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
  plan: PlanAccount;
  account: Account;
  balance: number;
};

type ForecastBalances = {
  shortfallDebt?: number;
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

function balancesByAccess(
  accounts: ProjectedAccount[],
  date: string,
): ForecastBalances {
  let cashBalance = 0;
  let liquidBalance = 0;
  let totalBalance = 0;
  for (const projected of accounts) {
    const { account, balance } = projected;
    totalBalance += balance;
    if (!canDraw(projected.plan, date)) continue;
    if (
      accountLiquidity(account) === "cash" &&
      projected.plan.kind !== "pension"
    )
      cashBalance += balance;
    liquidBalance += balance;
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

function runwayAccounts(
  repository: AssetTrackerRepository,
  latest: ReadonlyMap<string, number>,
  startDate: string,
) {
  const pensions = pensionContributionAccounts(
    repository.recurringFlows,
    startDate,
  );
  const { expectedAnnualInflation: inflation } = repository.settings;
  const draft = repository.retirementDraft;
  const assumptions = {
    pensionAccessOverride: draft?.pensionAccessOverride ?? "",
    taxableWithdrawalTaxRate: draft?.taxableWithdrawalTaxRate ?? 0.1,
    pensionWithdrawalTaxRate: draft?.pensionWithdrawalTaxRate ?? 0.2,
  };
  return [...repository.accounts.values()]
    .filter((a) => !a.closedAt)
    .map((a) => {
      const account =
        pensions.has(a.id) &&
        !a.taxWrapper &&
        !isLiability(a.assetType) &&
        a.assetType !== "property"
          ? { ...a, taxWrapper: "pension" as const }
          : a;
      const estimatedAccess =
        account.taxWrapper === "pension" && account.currency === "GBP"
          ? ukPensionAccess(
              repository.household,
              repository.incomeContext?.ownership[a.id],
            )
          : undefined;
      const balance = latest.get(a.id) ?? 0;
      const capital = {
        ...account,
        balance,
        accessPolicy: plannerAccessPolicy(
          { ...account, estimatedAccess },
          assumptions,
        ),
      };
      const plan = retirementPlanAccount(
        capital,
        startDate,
        new Set([a.id]),
        undefined,
      );
      plan.annualRealReturn = realRate(plan.annualRealReturn, inflation);
      plan.returnChanges = plan.returnChanges?.map((c) => ({
        ...c,
        annualRealReturn: realRate(c.annualRealReturn, inflation),
      }));
      return { account: capital, balance, plan };
    });
}

// Use the same dated access decision as the household ledger, including
// for daily calendar entries beyond the last monthly checkpoint.
export function calendarPaymentAccess(
  repository: AssetTrackerRepository,
  start: string,
) {
  const plans = new Map(
    runwayAccounts(repository, new Map(), start).map(({ plan }) => [
      plan.id,
      plan,
    ]),
  );
  return (id: string, date: string) => {
    const plan = plans.get(id);
    return plan != null && canDraw(plan, date);
  };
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

export function openingRunwayBalances(
  repository: AssetTrackerRepository,
  latest: ReadonlyMap<string, number>,
  date: string,
) {
  return balancesByAccess(runwayAccounts(repository, latest, date), date);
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
    decisionSelection
      ? repository.futureCashFlows
      : baselineCashFlows(
          repository.futureCashFlows,
          repository.jobMoveScenarios,
        ),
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

export function convertedCommitments(
  repository: AssetTrackerRepository,
  valuationDate: string,
  selection?: DecisionForecastSelection,
) {
  return convertProjectionCashFlows(repository, valuationDate, selection)?.map(
    (f) => ({
      date: f.date,
      amount: f.direction === "payment" ? -f.amount : f.amount,
    }),
  );
}

function monthMovements(
  accounts: ProjectedAccount[],
  period: { recurring: PlanFlow[]; income: PlanFlow[] },
  row: HouseholdMonth,
) {
  const { recurring, income } = period;
  const spendingDrawdown = {
    ...ZERO_SPENDING_DRAWDOWN,
    unfunded: row.shortfall,
  };
  const cashMovement = {
    investmentReturn: 0,
    recurringIncome: 0,
    otherRecurringFlows: 0,
    incomeAssumptions: 0,
    spending: 0,
    plannedCashFlows: 0,
  };
  for (const projected of accounts) {
    const { account } = projected;
    const id = account.id;
    const tier = accountLiquidity(account);
    projected.balance = row.balances[id] ?? 0;
    if (isLiability(account.assetType)) continue;
    const draw = row.withdrawals[id] ?? 0;
    const paid = row.ledger.movements
      .filter((f) => f.kind === "booking" && f.accountId === id && f.amount < 0)
      .reduce((n, f) => n - f.amount, 0);
    const deposits = recurring
      .filter((f) => !f.fromAccountId && f.accountId === id)
      .reduce((n, f) => n + (f.received ?? f.amount), 0);
    const assumed = income
      .filter((f) => f.accountId === id)
      .reduce((n, f) => n + f.amount, 0);
    spendingDrawdown[tier] += draw - paid - deposits - Math.max(assumed, 0);
    if (tier !== "cash") continue;
    cashMovement.investmentReturn += row.returns[id] ?? 0;
    cashMovement.recurringIncome += deposits;
    cashMovement.otherRecurringFlows += row.transfers[id] ?? 0;
    cashMovement.incomeAssumptions += assumed;
    cashMovement.spending -= draw - paid + Math.min(assumed, 0);
    cashMovement.plannedCashFlows +=
      (row.deposits[id] ?? 0) - deposits - Math.max(0, assumed) - paid;
  }
  for (const tier of ["cash", "liquid", "illiquid"] as const)
    spendingDrawdown[tier] = Math.max(0, spendingDrawdown[tier]);
  return { cashMovement, spendingDrawdown };
}
type BalanceProjection = {
  openingBalances?: ReadonlyMap<string, number>;
  calendarMovements?: readonly AccountMovement[];
  shortfallBorrowingRate?: number;
  repository: AssetTrackerRepository;
  annualExpenditure: number | null;
  expenditureChange?: {
    startDate: string;
    annualExpenditure: number;
  };
  months: number;
  includePlannedExpenditures: boolean;
  startDate: string;
  decisionSelection?: DecisionForecastSelection;
};
function openingAccounts(
  input: BalanceProjection,
  latest: ReadonlyMap<string, number>,
  mortgage: ReturnType<typeof portfolioMortgagePlan>,
) {
  const opening = new Map([...latest, ...mortgage.openingBalances]);
  for (const [id, amount] of accountMovementsBetween(
    input.calendarMovements ?? [],
    "",
    input.startDate,
  )) {
    opening.set(id, (opening.get(id) ?? 0) + amount);
  }
  return runwayAccounts(input.repository, opening, input.startDate);
}

type BalancePoint = {
  date: string;
  balances: ForecastBalances;
  accountBalances: Record<string, number>;
  monthlyBreakdown: MonthlyForecastBreakdown;
};

function openingPoint(
  accounts: ProjectedAccount[],
  date: string,
): BalancePoint {
  return {
    date,
    balances: balancesByAccess(accounts, date),
    accountBalances: Object.fromEntries(
      accounts.map(({ account, balance }) => [account.id, balance]),
    ),
    monthlyBreakdown: {
      cashMovement: undefined,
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
  };
}

// Payments arrive in date order. Include start-day payments in the first period only.
function mortgagePeriods(
  mortgage: ReturnType<typeof portfolioMortgagePlan>,
  inflation: number,
) {
  let next = 0;
  return (date: string, i: number) => {
    const flows: PlanFlow[] = [];
    const factor = (1 + inflation) ** (-(i + 1) / 12);
    while (next < mortgage.mortgagePayments.length) {
      const p = mortgage.mortgagePayments[next];
      if (!p || p.date > date) break;
      next++;
      flows.push({
        date: p.date,
        label: "Mortgage",
        amount: -(p.principal + p.interest + p.fees) * factor,
        principal: p.principal * factor,
        mortgageInterest: p.interest * factor,
        fees: p.fees * factor,
        debtId: p.accountId,
      });
    }
    return flows;
  };
}

function forecastPeriods(
  input: BalanceProjection,
  byId: ReadonlyMap<string, Account>,
  mortgage: ReturnType<typeof portfolioMortgagePlan>,
  available: RecurringFlow[],
  planned: ForecastCashFlow[],
  assumptions: ForecastAssumption[],
) {
  const { repository, startDate } = input;
  const start = parseISO(startDate);
  const loans = mortgage.openingBalances;
  const mortgageFlows = mortgagePeriods(
    mortgage,
    repository.settings.expectedAnnualInflation,
  );
  const enabled = new Set(
    repository.forecastAssumptionSets
      .filter((s) => s.status === "active")
      .flatMap((s) => s.assumptions.map((a) => a.id)),
  );
  const dates = Array.from({ length: input.months }, (_, i) =>
    format(addMonths(start, i + 1), "yyyy-MM-dd"),
  );
  return dates.map((date, i) => {
    const previous = dates[i - 1] ?? startDate;
    const current = activeFlows(available, date);
    const recurring = current.flatMap((f) => {
      const dest = f.toAccountId && byId.get(f.toAccountId);
      if (
        !dest ||
        loans.has(dest.id) ||
        (f.fromAccountId && !byId.has(f.fromAccountId))
      )
        return [];
      return [recurringPlanFlow(f, date, isLiability(dest.assetType))];
    });
    const active = assumptions.filter(
      (a) =>
        enabled.has(a.id) &&
        a.startDate <= date &&
        (!a.endDate || a.endDate > previous),
    );
    const income = active.flatMap((a) =>
      a.kind === "income" && a.accountId && byId.has(a.accountId)
        ? [
            {
              date,
              label: a.name,
              accountId: a.accountId,
              amount: a.monthlyChange.expected,
            },
          ]
        : [],
    );
    const changes = assumptionBreakdown(active);
    const baselineExpenditure =
      (input.expenditureChange && date >= input.expenditureChange.startDate
        ? input.expenditureChange.annualExpenditure
        : (input.annualExpenditure ?? 0)) / 12;
    const instalments = mortgageFlows(date, i);
    // Without a spending baseline, honour explicit outgoings at their source.
    const outgoings =
      input.annualExpenditure == null
        ? current.flatMap((f) =>
            f.fromAccountId && !f.toAccountId
              ? [
                  {
                    date,
                    label: f.name,
                    accountId: f.fromAccountId,
                    amount: -monthlyAmount(f),
                  },
                ]
              : [],
          )
        : [];
    const calendar = (input.calendarMovements ?? [])
      .filter((f) => dateIsInForecastWindow(f.date, previous, date))
      .map((f) => ({ ...f, label: "Cash calendar" }));
    const bookings = planned
      .filter((f) => dateIsInForecastWindow(f.date, previous, date))
      .map((f) => ({
        date: f.date,
        label: f.name,
        accountId: forecastCashFlowAccountId(f),
        amount: f.direction === "payment" ? -f.amount : f.amount,
      }));
    return {
      date,
      previous,
      recurring,
      income,
      changes,
      baselineExpenditure,
      spending: Math.max(
        0,
        baselineExpenditure -
          (mortgage.mortgageCashFlow?.annualEconomicCost ?? 0) / 12 +
          changes.explicitExpenditureChange.expected,
      ),
      // Transfers can use this period's income, regardless of storage order.
      flows: [
        ...recurring.filter((f) => !f.fromAccountId),
        ...income,
        ...recurring.filter((f) => f.fromAccountId),
        ...instalments,
      ],
      bookings: [...calendar, ...outgoings, ...bookings].sort((a, b) =>
        a.date.localeCompare(b.date),
      ),
      bookingsBeforeSpending: calendar.length > 0,
    };
  });
}

export function projectBalances(input: BalanceProjection): BalancePoint[] {
  const latest =
    input.openingBalances ?? latestValuedBalances(input.repository);
  if (latest == null) return [];
  const valuationDate = valuationDates(input.repository).at(-1);
  if (valuationDate == null) return [];
  const flows = input.repository.recurringFlows.map((flow) =>
    convertProjectionFlow(input.repository, flow, valuationDate),
  );
  if (flows.some((flow) => flow == null)) return [];
  const cashFlows = input.calendarMovements
    ? []
    : convertProjectionCashFlows(
        input.repository,
        valuationDate,
        input.decisionSelection,
      );
  if (cashFlows == null) return [];
  const assumptions = convertForecastAssumptions(
    input.repository,
    valuationDate,
  );
  if (assumptions == null) return [];
  const mortgage = portfolioMortgagePlan(input.repository, input.startDate);
  const accounts = openingAccounts(input, latest, mortgage);
  const points = [openingPoint(accounts, input.startDate)];
  const { repository, startDate } = input;
  const byId = new Map(accounts.map(({ account }) => [account.id, account]));
  const plans = accounts.map(({ plan }) => plan);

  const loans = mortgage.openingBalances;
  for (const a of plans) a.accrueInterest = !loans.has(a.id);
  const available = flows.filter((f) => f != null);
  const planned = input.includePlannedExpenditures ? cashFlows : [];
  const periods = forecastPeriods(
    input,
    byId,
    mortgage,
    available,
    planned,
    assumptions,
  );
  const rows = projectHousehold({
    shortfallBorrowingRate: input.shortfallBorrowingRate,
    accounts: plans,
    startDate,
    endDate: periods.at(-1)?.date ?? startDate,
    retirementDate: startDate,
    work: [],
    flows: [],
    periods,
    annualInflation: repository.settings.expectedAnnualInflation,
    annualSpending: 0,
    withdrawalRate: 0,
    withdrawalOrder: defaultWithdrawalOrder(
      accounts.map(({ account }) => account),
    ),
  });
  for (const [i, period] of periods.entries()) {
    const row = rows[i + 1];
    if (!row) break;
    const { date, previous, changes, baselineExpenditure } = period;
    const { spendingDrawdown, cashMovement } = monthMovements(
      accounts,
      period,
      row,
    );
    const balances = balancesByAccess(accounts, date);
    balances.totalBalance = row.netWorth;
    if (row.shortfallDebt != null) balances.shortfallDebt = row.shortfallDebt;
    points.push({
      date,
      balances,
      accountBalances: row.balances,
      monthlyBreakdown: {
        baselineExpenditure,
        ...changes,
        ...recurringFlowBreakdown(repository, available, date),
        ...futureCashFlowBreakdown(
          repository,
          planned,
          previous,
          date,
          valuationDate,
        ),
        spendingDrawdown,
        cashMovement,
      },
    });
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
    // Carry uncovered costs at their value in today's money on both paths.
    shortfallBorrowingRate: input.repository.settings.expectedAnnualInflation,
    startDate: input.startDate,
  };
  const planned = projectBalances({
    ...shared,
    includePlannedExpenditures: true,
  });
  const baseline =
    input.repository.futureCashFlows.length === 0
      ? planned
      : projectBalances({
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
  shortfallBorrowingRate?: number;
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
    shortfallBorrowingRate: input.shortfallBorrowingRate,
    calendarMovements: input.calendarMovements,
    repository: input.repository,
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
