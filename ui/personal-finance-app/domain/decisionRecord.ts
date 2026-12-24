import { sumAmounts } from "finance-money";
import {
  type AdoptDecisionForecastInput,
  AdoptDecisionForecastInputSchema,
  type AdoptedDecisionForecastRecord,
  type AdoptedForecastAction,
  type DecisionDivergenceSource,
  type DecisionForecastCheckpoint,
  type DecisionObservation,
  type TrackedFinancialDecisionRecord,
} from "personal-finance-contracts/decision-records";
import type { z } from "zod";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import type { CurrencySchema } from "./currency";
import type { DecisionScenarioComparison } from "./decisionScenario";
import { settledCashFlowAmount } from "./futureCashFlow";
import {
  convertAccountAmountAtDate,
  convertMoneyAtDate,
} from "./portfolioValuation";

export * from "personal-finance-contracts/decision-records";

export type DecisionReconciliation = {
  checkpoint: DecisionForecastCheckpoint;
  observation: DecisionObservation | null;
  variance: number | null;
  largestDivergenceSources: DecisionDivergenceSource[];
};

export function reconcileDecisionRecord(
  decision: TrackedFinancialDecisionRecord,
): DecisionReconciliation[] {
  const observations = new Map(
    decision.observations.map((observation) => [
      observation.checkpointId,
      observation,
    ]),
  );
  return decision.forecast.checkpoints.map((checkpoint) => {
    const observation = observations.get(checkpoint.id) ?? null;
    return {
      checkpoint,
      observation,
      variance:
        observation == null
          ? null
          : observation.actualAmount - checkpoint.expectedAmount,
      largestDivergenceSources:
        observation?.divergenceSources
          .toSorted(
            (left, right) =>
              Math.abs(right.impactAmount) - Math.abs(left.impactAmount),
          )
          .slice(0, 3) ?? [],
    };
  });
}

// Preserve every event checkpoint and add at most one existing projection
// per month for the next year. Never interpolate a balance between dates.
function monthlyReviews(
  timeline: DecisionScenarioComparison["timeline"],
  today?: string,
) {
  const extra = new Set<string>();
  if (!today) return extra;
  const room = Math.min(
    12,
    4000 - timeline.filter((t) => t.isMaterialDate).length,
  );
  const end = new Date(today);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + 13);
  const until = end.toISOString().slice(0, 10);
  const seen = new Set<string>();
  for (const point of timeline) {
    const month = point.date.slice(0, 7);
    if (extra.size >= room || point.date >= until) break;
    if (month <= today.slice(0, 7) || seen.has(month)) continue;
    seen.add(month);
    if (!point.isMaterialDate) extra.add(point.date);
  }
  return extra;
}

export function buildAdoptDecisionForecastInput(
  repository: AssetTrackerRepository,
  comparison: DecisionScenarioComparison,
  input: {
    title: string;
    reviewFrom?: string;
    calculationVersion: string;
    reserveMonths: number | null;
  },
): AdoptDecisionForecastInput {
  const selectedIds = new Set(comparison.includedDecisionIds);
  const selectedDecisions = repository.futureCashFlows.flatMap((record) =>
    record.kind === "decision" && selectedIds.has(record.id)
      ? [
          {
            id: record.id,
            name: record.name,
            ...(record.planningCaseId == null
              ? {}
              : { planningCaseId: record.planningCaseId }),
          },
        ]
      : [],
  );
  const undecidedDecisions = repository.futureCashFlows.flatMap((record) =>
    record.kind === "decision" &&
    record.status === "considering" &&
    !selectedIds.has(record.id)
      ? [
          {
            id: record.id,
            name: record.name,
            ...(record.planningCaseId == null
              ? {}
              : { planningCaseId: record.planningCaseId }),
          },
        ]
      : [],
  );
  const commitments = repository.futureCashFlows.flatMap((record) =>
    record.kind === "commitment" && record.status === "active"
      ? [{ id: record.id, name: record.name }]
      : [],
  );
  const planningCaseIds = new Set(
    repository.futureCashFlows.flatMap((record) => {
      const included =
        (record.kind === "commitment" && record.status === "active") ||
        selectedIds.has(record.id);
      return included && record.planningCaseId != null
        ? [record.planningCaseId]
        : [];
    }),
  );
  const planningCases = repository.planningCases.flatMap((planningCase) =>
    planningCaseIds.has(planningCase.id)
      ? [{ id: planningCase.id, name: planningCase.name }]
      : [],
  );
  const latestBalances = new Map<
    string,
    (typeof repository.snapshots)[number]
  >();
  for (const snapshot of repository.snapshots) {
    const latest = latestBalances.get(snapshot.accountId);
    if (latest == null || latest.date < snapshot.date) {
      latestBalances.set(snapshot.accountId, snapshot);
    }
  }
  const sourceBalances = Array.from(latestBalances.values()).flatMap(
    (snapshot) => {
      const account = repository.accounts.get(snapshot.accountId);
      return account == null
        ? []
        : [
            {
              accountId: account.id,
              accountName: account.name,
              date: snapshot.date,
              balance: snapshot.balance,
              currency: account.currency,
            },
          ];
    },
  );
  const assumptionSets = repository.forecastAssumptionSets
    .filter(({ status }) => status === "active")
    .map((set) => ({
      id: set.id,
      seriesId: set.seriesId,
      name: set.name,
      version: set.version,
      incomeAssumptionIds: set.assumptions
        .filter(({ kind }) => kind === "income")
        .map(({ id }) => id),
      expenditureAssumptionIds: set.assumptions
        .filter(({ kind }) => kind === "expenditure")
        .map(({ id }) => id),
    }));
  const activeReservePlan = repository.emergencyFundPlans.find(
    ({ status }) => status === "active",
  );
  const rates = Array.from(
    new Map(
      comparison.fundingMechanics.map((mechanic) => [
        `${mechanic.accountId}:${mechanic.annualReturn}`,
        {
          accountId: mechanic.accountId,
          accountName: mechanic.accountName,
          annualRate: mechanic.annualReturn,
          effectiveDate:
            comparison.actions.find(
              (action) => action.accountId === mechanic.accountId,
            )?.date ??
            comparison.timeline[0]?.date ??
            "1970-01-01",
        },
      ]),
    ).values(),
  );
  const actions = comparison.actions.map((action) => {
    const kind = action.kind === "asset-sale" ? "transfer" : action.kind;
    return {
      id: action.id,
      sourceDecisionId: action.sourceDecisionId,
      sourceStageId: action.sourceStageId,
      accountId: action.accountId,
      date: action.date,
      cadence: action.cadence,
      kind,
      name: action.name,
      accountName: action.accountName,
      amount: action.amount,
      currency: action.currency,
    };
  });
  const monthly = monthlyReviews(comparison.timeline, input.reviewFrom);
  const balanceCheckpoints = comparison.timeline
    .filter(({ date, isMaterialDate }) => isMaterialDate || monthly.has(date))
    .map((point) => ({
      date: point.date,
      accounts: point.accountEffects.map((account) => ({
        accountId: account.accountId,
        accountName: account.accountName,
        expectedBalance: account.expectedBalance,
        currency: repository.settings.baseCurrency,
      })),
    }));
  const through = comparison.timeline.at(-1)?.date;
  const target = comparison.fiTarget;
  return AdoptDecisionForecastInputSchema.parse({
    ...(through && target !== undefined
      ? {
          fiProjection: {
            through,
            target: target != null && target > 0 ? target : null,
            expectedDate: comparison.goalDates.expected,
          },
        }
      : {}),
    title: input.title,
    calculationVersion: input.calculationVersion,
    selectedDecisions,
    undecidedDecisions,
    planningCases,
    commitments,
    sourceBalances,
    assumptionSets,
    reservePreference: {
      ...(activeReservePlan == null
        ? {}
        : { emergencyFundPlanId: activeReservePlan.id }),
      coverageMonths: input.reserveMonths,
    },
    rates,
    actions,
    balanceCheckpoints,
  });
}

export type AdoptedActionReconciliation = {
  action: AdoptedForecastAction;
  actualAmount: number | null;
  actualDate: string | null;
  amountVariance: number | null;
  timingVarianceDays: number | null;
};

export type AdoptedBalanceReconciliation = {
  checkpointDate: string;
  accountId: string;
  accountName: string;
  currency: z.infer<typeof CurrencySchema>;
  expectedBalance: number;
  observedBalance: number | null;
  observedAt: string | null;
  variance: number | null;
  // Only available for same-currency cash after known movements reconcile.
  cashResidual?: number;
};

export type AdoptedForecastVarianceSource = {
  kind:
    | "changed-amount"
    | "changed-timing"
    | "household-cash-flow"
    | "market-or-currency"
    | "unexplained"
    | "revised-assumption";
  label: string;
  subject: string;
  amount: number | null;
  decisionId: string | null;
};

export type AdoptedForecastReconciliation = {
  actions: AdoptedActionReconciliation[];
  balances: AdoptedBalanceReconciliation[];
  varianceSources: AdoptedForecastVarianceSource[];
};

function calendarDayDifference(left: string, right: string): number {
  return Math.round(
    (Date.parse(`${left}T00:00:00Z`) - Date.parse(`${right}T00:00:00Z`)) /
      86_400_000,
  );
}

function actualsForAction(
  repository: AssetTrackerRepository,
  action: AdoptedForecastAction,
) {
  const record = repository.futureCashFlows.find(
    ({ id }) => id === action.sourceDecisionId,
  );
  const stage = record?.stages.find(({ id }) => id === action.sourceStageId);
  return stage?.actuals ?? [];
}

function firstBalanceOnOrAfter(
  repository: AssetTrackerRepository,
  accountId: string,
  date: string,
) {
  return repository.snapshots
    .filter(
      (snapshot) => snapshot.accountId === accountId && snapshot.date >= date,
    )
    .toSorted((left, right) => left.date.localeCompare(right.date))[0];
}

function reconcileAdoptedActions(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedActionReconciliation[] {
  return forecast.actions.map((action) => {
    if (action.kind === "saving") {
      return {
        action,
        actualAmount: null,
        actualDate: null,
        amountVariance: null,
        timingVarianceDays: null,
      };
    }
    const actuals = actualsForAction(repository, action);
    const actualAmount =
      actuals.length === 0 ? null : settledCashFlowAmount(actuals);
    const actualDate = actuals.at(-1)?.date ?? null;
    return {
      action,
      actualAmount,
      actualDate,
      amountVariance:
        actualAmount == null ? null : actualAmount - action.amount,
      timingVarianceDays:
        actualDate == null
          ? null
          : calendarDayDifference(actualDate, action.date),
    };
  });
}

function reconcileAdoptedBalances(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedBalanceReconciliation[] {
  return forecast.balanceCheckpoints
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .flatMap((checkpoint) =>
      checkpoint.accounts.map((account) => {
        const observation = firstBalanceOnOrAfter(
          repository,
          account.accountId,
          checkpoint.date,
        );
        const observedBalance =
          observation == null
            ? null
            : convertAccountAmountAtDate(
                repository,
                account.accountId,
                observation.balance,
                observation.date,
              );
        return {
          checkpointDate: checkpoint.date,
          accountId: account.accountId,
          accountName: account.accountName,
          currency: account.currency,
          expectedBalance: account.expectedBalance,
          observedBalance,
          observedAt: observation?.date ?? null,
          variance:
            observedBalance == null ||
            observation?.date !== checkpoint.date ||
            checkpoint.date <= forecast.adoptedAt.slice(0, 10)
              ? null
              : sumAmounts(observedBalance, -account.expectedBalance),
        };
      }),
    );
}

function actionVarianceSources(
  actions: readonly AdoptedActionReconciliation[],
  repository: AssetTrackerRepository,
): AdoptedForecastVarianceSource[] {
  return actions.flatMap((action) => {
    const sources: AdoptedForecastVarianceSource[] = [];
    if (
      action.amountVariance != null &&
      Math.abs(action.amountVariance) >= 0.01
    ) {
      sources.push({
        kind: "changed-amount",
        label: `${action.action.name} differed from the adopted amount`,
        subject: `${action.action.name} · ${action.actualDate ?? action.action.date}`,
        amount: convertMoneyAtDate(
          repository,
          {
            amount: action.amountVariance,
            currency: action.action.currency,
          },
          action.actualDate ?? action.action.date,
        ),
        decisionId: action.action.sourceDecisionId,
      });
    }
    if (action.timingVarianceDays != null && action.timingVarianceDays !== 0) {
      sources.push({
        kind: "changed-timing",
        label: `${action.action.name} occurred ${Math.abs(action.timingVarianceDays)} days ${action.timingVarianceDays > 0 ? "late" : "early"}`,
        subject: `${action.action.name} · ${action.actualDate ?? action.action.date}`,
        amount: null,
        decisionId: action.action.sourceDecisionId,
      });
    }
    return sources;
  });
}

function householdCashFlowSources(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedForecastVarianceSource[] {
  const sourceBalanceDates = new Map(
    forecast.sourceBalances.map((balance) => [balance.accountId, balance.date]),
  );
  const lastCheckpointDate = forecast.balanceCheckpoints.at(-1)?.date;
  return repository.capitalFlows.flatMap((flow) => {
    const sourceDate = sourceBalanceDates.get(flow.accountId);
    if (
      sourceDate == null ||
      flow.date <= sourceDate ||
      (lastCheckpointDate != null && flow.date > lastCheckpointDate)
    ) {
      return [];
    }
    const amount = convertAccountAmountAtDate(
      repository,
      flow.accountId,
      flow.amount,
      flow.date,
    );
    return [
      {
        kind: "household-cash-flow" as const,
        label: `Recorded household cash flow on ${repository.accounts.get(flow.accountId)?.name ?? flow.accountId}`,
        subject: `${repository.accounts.get(flow.accountId)?.name ?? flow.accountId} · ${flow.date}`,
        amount,
        decisionId: null,
      },
    ];
  });
}

function actionBalanceEffectThrough(
  action: AdoptedActionReconciliation,
  balance: AdoptedBalanceReconciliation,
  repository: AssetTrackerRepository,
): number | null {
  if (
    action.action.accountId !== balance.accountId ||
    action.action.kind === "saving"
  ) {
    return 0;
  }
  const direction = action.action.kind === "receipt" ? 1 : -1;
  const expected =
    action.action.date > balance.checkpointDate
      ? 0
      : convertMoneyAtDate(
          repository,
          {
            amount: action.action.amount,
            currency: action.action.currency,
          },
          action.action.date,
        );
  if (expected == null) return null;
  if (action.actualAmount == null || action.actualDate == null) {
    return action.action.date <= balance.checkpointDate ? null : 0;
  }
  const actual =
    balance.observedAt != null && action.actualDate <= balance.observedAt
      ? convertMoneyAtDate(
          repository,
          {
            amount: action.actualAmount,
            currency: action.action.currency,
          },
          action.actualDate,
        )
      : 0;
  return actual == null ? null : direction * (actual - expected);
}

function householdCashFlowEffectThrough(
  forecast: AdoptedDecisionForecastRecord,
  balance: AdoptedBalanceReconciliation,
  repository: AssetTrackerRepository,
): number | null {
  const sourceDate = forecast.sourceBalances.find(
    ({ accountId }) => accountId === balance.accountId,
  )?.date;
  if (sourceDate == null) return 0;
  let total = 0;
  for (const flow of repository.capitalFlows) {
    if (
      flow.accountId !== balance.accountId ||
      flow.date <= sourceDate ||
      flow.date > balance.checkpointDate
    ) {
      continue;
    }
    const amount = convertAccountAmountAtDate(
      repository,
      flow.accountId,
      flow.amount,
      flow.date,
    );
    if (amount == null) return null;
    total += amount;
  }
  return total;
}

function hasMarketOrCurrencyExposure(
  accountId: string,
  repository: AssetTrackerRepository,
): boolean {
  const account = repository.accounts.get(accountId);
  return (
    account != null &&
    (account.currency !== repository.settings.baseCurrency ||
      ["stocks", "bonds", "reits", "crypto", "property"].includes(
        account.assetType,
      ))
  );
}

// Saved checkpoints do not itemise planned transfers. Skip the affected
// interval instead of treating a recorded transfer as recurring cash drift.
function hasUnmatchedTransfer(
  repository: AssetTrackerRepository,
  balance: AdoptedBalanceReconciliation,
  since: string,
) {
  return repository.transfers.some(
    (transfer) =>
      transfer.date > since &&
      transfer.date <= balance.checkpointDate &&
      (transfer.fromAccountId === balance.accountId ||
        transfer.toAccountId === balance.accountId),
  );
}

function explainBalance(
  forecast: AdoptedDecisionForecastRecord,
  actions: readonly AdoptedActionReconciliation[],
  balance: AdoptedBalanceReconciliation,
  repository: AssetTrackerRepository,
  since: string,
): {
  balance: AdoptedBalanceReconciliation;
  sources: AdoptedForecastVarianceSource[];
} {
  if (balance.variance == null) return { balance, sources: [] };
  const actionEffects = actions
    .map((action) => actionBalanceEffectThrough(action, balance, repository))
    .filter((amount) => amount !== 0);
  const cashFlowEffect = householdCashFlowEffectThrough(
    forecast,
    balance,
    repository,
  );
  const reliable =
    balance.observedAt === balance.checkpointDate &&
    cashFlowEffect != null &&
    actionEffects.every((amount) => amount != null);
  const explained = reliable
    ? actionEffects.reduce((total, amount) => total + (amount ?? 0), 0) +
      (cashFlowEffect ?? 0)
    : 0;
  const residual = sumAmounts(balance.variance, -explained);
  const account = repository.accounts.get(balance.accountId);
  const reviewed =
    reliable &&
    account?.assetType === "cash" &&
    account.currency === balance.currency &&
    !hasUnmatchedTransfer(repository, balance, since)
      ? { ...balance, cashResidual: residual }
      : balance;
  if (Math.abs(residual) < 0.01) return { balance: reviewed, sources: [] };
  const marketOrCurrency =
    reliable && hasMarketOrCurrencyExposure(balance.accountId, repository);
  return {
    balance: reviewed,
    sources: [
      {
        kind: marketOrCurrency ? "market-or-currency" : "unexplained",
        label: marketOrCurrency
          ? `${balance.accountName} moved after known cash flows were removed`
          : `${balance.accountName} has a residual balance difference`,
        subject: `${balance.accountName} · ${balance.checkpointDate}`,
        amount: residual,
        decisionId: null,
      },
    ],
  };
}

function assumptionVarianceSources(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedForecastVarianceSource[] {
  const currentSets = new Map(
    repository.forecastAssumptionSets
      .filter(({ status }) => status === "active")
      .map((set) => [set.seriesId, set]),
  );
  return forecast.assumptionSets.flatMap((assumed) => {
    const current = currentSets.get(assumed.seriesId);
    if (current?.id === assumed.id) return [];
    return [
      {
        kind: "revised-assumption" as const,
        label:
          current == null
            ? `${assumed.name} is no longer active`
            : `${assumed.name} changed from version ${assumed.version} to ${current.version}`,
        subject: `${assumed.name} · v${assumed.version}`,
        amount: null,
        decisionId: null,
      },
    ];
  });
}

export function reconcileAdoptedDecisionForecast(
  forecast: AdoptedDecisionForecastRecord,
  repository: AssetTrackerRepository,
): AdoptedForecastReconciliation {
  const adoptedCurrency = forecast.balanceCheckpoints
    .flatMap(({ accounts }) => accounts)
    .at(0)?.currency;
  const reconciliationRepository =
    adoptedCurrency == null ||
    adoptedCurrency === repository.settings.baseCurrency
      ? repository
      : {
          ...repository,
          settings: {
            ...repository.settings,
            baseCurrency: adoptedCurrency,
          },
        };
  const actions = reconcileAdoptedActions(forecast, reconciliationRepository);
  const previousDates = new Map(
    forecast.sourceBalances.map((b) => [b.accountId, b.date]),
  );
  const review = reconcileAdoptedBalances(
    forecast,
    reconciliationRepository,
  ).map((balance) => {
    const since =
      previousDates.get(balance.accountId) ?? forecast.adoptedAt.slice(0, 10);
    previousDates.set(balance.accountId, balance.checkpointDate);
    return explainBalance(
      forecast,
      actions,
      balance,
      reconciliationRepository,
      since,
    );
  });
  const balances = review.map((r) => r.balance);
  const varianceSources = [
    ...actionVarianceSources(actions, reconciliationRepository),
    ...householdCashFlowSources(forecast, reconciliationRepository),
    ...review.flatMap((r) => r.sources),
    ...assumptionVarianceSources(forecast, reconciliationRepository),
  ];
  return { actions, balances, varianceSources };
}
