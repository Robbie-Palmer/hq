import { format, parseISO } from "date-fns";
import type {
  AccountDetailView,
  Currency,
  ExpectedReturnChange,
  MortgageScheduleRow,
  RecurringFlow,
} from "@/personal-finance-app/domain";
import {
  estimateMortgagePaymentHistory,
  type HistoricalMortgagePayment,
} from "@/personal-finance-app/domain/mortgagePaymentHistory";
import { recurringFlowReceivedMoney } from "@/personal-finance-app/domain/recurringFlow";
import {
  formatAccountCurrency,
  formatCurrency,
} from "@/personal-finance-app/lib";

export type TimelineView = {
  label: string;
  series: readonly {
    id: string;
    label: string;
    dot?: boolean;
    step?: boolean;
    colorIndex?: number;
    opacity?: number;
  }[];
  data: {
    date: string;
    amounts: Record<string, number | undefined>;
    detail?: string;
  }[];
  stacked?: boolean;
  defaultPoints?: number;
  defaultStart?: number;
  rate?: boolean;
  markerDate?: string;
  description?: string;
};

function recordedRateHistory(
  history: AccountDetailView | undefined,
  firstPayment?: MortgageScheduleRow,
) {
  const openingObservation = history?.snapshots[0];
  const latestActualDate = history?.mortgageTerms?.recordedPayments
    ?.map(({ date }) => date)
    .sort((a, b) => a.localeCompare(b))
    .at(-1);
  const historyThrough =
    latestActualDate && latestActualDate > (firstPayment?.date ?? "")
      ? latestActualDate
      : firstPayment?.date;
  const recordedRates = (history?.expectedReturnChanges ?? [])
    .filter(({ date }) => historyThrough == null || date <= historyThrough)
    .toSorted((a, b) => a.date.localeCompare(b.date));
  const firstRecordedRate = recordedRates[0];
  const hasOpeningRate =
    (history?.expectedAnnualReturn ?? 0) > 0 ||
    (openingObservation != null &&
      firstRecordedRate != null &&
      firstRecordedRate.date <= openingObservation.date);
  const knownRates = [
    ...(openingObservation != null &&
    history != null &&
    history.expectedAnnualReturn > 0 &&
    (firstRecordedRate == null ||
      firstRecordedRate.date > openingObservation.date)
      ? [{ date: openingObservation.date, rate: history.expectedAnnualReturn }]
      : []),
    ...recordedRates,
  ];
  return { historyThrough, knownRates, hasOpeningRate, openingObservation };
}

export function mortgageRateHistory(
  history: AccountDetailView | undefined,
  schedule: MortgageScheduleRow[],
  modelRateChanges: readonly ExpectedReturnChange[],
) {
  const firstPayment = schedule.find((row) => !row.interimFor) ?? schedule[0];
  const { historyThrough, knownRates, hasOpeningRate, openingObservation } =
    recordedRateHistory(history, firstPayment);
  const transitions = knownRates.slice(1).flatMap((current, index) => {
    const previous = knownRates[index];
    return previous && previous.rate !== current.rate
      ? [{ current, previous }]
      : [];
  });
  const end = schedule.at(-1)?.date ?? history?.snapshots.at(-1)?.date;
  const rateDates = [
    ...new Set([
      ...(openingObservation ? [openingObservation.date] : []),
      ...knownRates.map(({ date }) => date),
      ...modelRateChanges
        .filter(({ date }) => end != null && date <= end)
        .map(({ date }) => date),
      ...(firstPayment ? [firstPayment.date] : []),
      ...(end ? [end] : []),
    ]),
  ].sort((a, b) => a.localeCompare(b));
  const view: TimelineView = {
    label: "Mortgage rate",
    rate: true,
    series: [
      ...(knownRates.length
        ? [
            {
              id: "recordedRate",
              label: "Recorded rate",
              dot: true,
              step: true,
            },
          ]
        : []),
      { id: "modelRate", label: "Modelled rate", step: true },
    ],
    data: rateDates.map((date) => ({
      date,
      amounts: {
        recordedRate:
          historyThrough == null || date <= historyThrough
            ? knownRates.findLast((rate) => rate.date <= date)?.rate
            : undefined,
        modelRate:
          firstPayment != null && date >= firstPayment.date
            ? (modelRateChanges.findLast((rate) => rate.date <= date)?.rate ??
              firstPayment.annualRate)
            : undefined,
      },
    })),
  };
  return {
    transitions,
    hasOpeningRate,
    knownRates,
    view,
  };
}

export function rateLabel(rate: number) {
  return `${(rate * 100).toFixed(2)}%`;
}

export function historicalMortgagePayments(
  flows: readonly RecurringFlow[],
  account: AccountDetailView,
): HistoricalMortgagePayment[] {
  return flows.flatMap((flow) => {
    if (
      flow.toAccountId !== account.id ||
      flow.frequency !== "monthly" ||
      !flow.endDate
    )
      return [];
    const received = recurringFlowReceivedMoney(flow);
    if (received?.currency !== account.currency) return [];
    return [
      {
        startDate: flow.startDate,
        endDate: flow.endDate,
        amount: received.amount,
      },
    ];
  });
}

function paymentDescription(
  recordedMonths: number,
  hasRegularPayments: boolean,
  periods: number,
) {
  if (recordedMonths)
    return "Recorded payments use the amount and date paid. The split estimates interest accrued before each payment using the saved balances and rates.";
  if (hasRegularPayments)
    return "Regular historical payments use the recorded monthly amount. The principal and interest split is estimated from balances and rates, using the last recorded balance where needed. Partial periods use estimates.";
  if (periods)
    return "Earlier bars estimate interest from the recorded rates and spread balance reductions between snapshots. After the last snapshot, only interest is estimated using that balance.";
  return "Each bar shows a projected payment.";
}

function mortgagePaymentView(
  schedule: MortgageScheduleRow[],
  history: AccountDetailView | undefined,
  rates: readonly ExpectedReturnChange[],
  changeDate: string | undefined,
  recurringFlows: readonly RecurringFlow[],
  currency: Currency,
): TimelineView {
  const first = schedule.find((row) => !row.interimFor);
  const past = history
    ? estimateMortgagePaymentHistory(
        history.snapshots,
        rates,
        first?.date,
        historicalMortgagePayments(recurringFlows, history),
        history.mortgageTerms?.recordedPayments,
      )
    : [];
  const hasRecordedPayments = past.some(({ payment }) => payment != null);
  const recordedMonths = new Set(
    past.filter(({ recorded }) => recorded).map(({ date }) => date.slice(0, 7)),
  );
  const historicalData = past.map(
    ({
      date,
      reduction,
      interest,
      openingRate,
      closingRate,
      carriesBalance,
      payment,
      recorded,
    }) => {
      let description = carriesBalance
        ? "interest at last recorded balance"
        : "estimated payment";
      if (payment != null) {
        description = recorded
          ? `${formatAccountCurrency(payment, currency)} paid on ${format(parseISO(date), "d MMM yyyy")}`
          : `${formatCurrency(payment, currency)} regular payment`;
      }
      const labels = [description];
      if (interest != null && openingRate != null && closingRate != null) {
        labels.push(
          openingRate === closingRate
            ? `interest accrued at ${rateLabel(openingRate)}`
            : `interest accrued at ${rateLabel(openingRate)} to ${rateLabel(closingRate)}`,
        );
      }
      return {
        date,
        detail: labels.join(", "),
        amounts: {
          historicalReduction: reduction,
          historicalInterest: interest,
          historicalUnsplit: interest == null ? payment : undefined,
        },
      };
    },
  );
  const data = [
    ...historicalData,
    ...schedule
      .filter(
        ({ date, interimFor }) =>
          interimFor || !recordedMonths.has(date.slice(0, 7)),
      )
      .map(
        ({
          date,
          principal,
          interest,
          overpayment,
          fees,
          overpaymentCharge,
          annualRate,
        }) => ({
          date,
          detail: `projected payment, ${rateLabel(annualRate)}`,
          amounts: {
            principal: principal - overpayment,
            interest,
            overpayment,
            charges: fees + overpaymentCharge,
          },
        }),
      ),
  ].sort((a, b) => a.date.localeCompare(b.date));
  return {
    label: "Payment breakdown",
    defaultPoints: 24,
    defaultStart: Math.max(0, past.length - 12),
    stacked: true,
    markerDate:
      changeDate == null
        ? undefined
        : data.find(({ date }) => date >= changeDate)?.date,
    description: paymentDescription(
      recordedMonths.size,
      hasRecordedPayments,
      past.length,
    ),
    series: [
      ...(past.length > 0
        ? [
            {
              id: "historicalReduction",
              label: hasRecordedPayments
                ? "Estimated historical principal"
                : "Estimated balance reduction",
              colorIndex: 0,
              opacity: 0.55,
            },
            {
              id: "historicalInterest",
              label: "Estimated historical interest",
              colorIndex: 1,
              opacity: 0.55,
            },
          ]
        : []),
      ...(past.some(
        ({ payment, interest }) => payment != null && interest == null,
      )
        ? [
            {
              id: "historicalUnsplit",
              label: "Payment with unknown split",
              colorIndex: 4,
              opacity: 0.55,
            },
          ]
        : []),
      { id: "principal", label: "Scheduled principal", colorIndex: 0 },
      { id: "interest", label: "Projected interest", colorIndex: 1 },
      { id: "overpayment", label: "Overpayments", colorIndex: 2 },
      { id: "charges", label: "Fees and charges", colorIndex: 3 },
    ],
    data,
  };
}

export type Rates = ReturnType<typeof mortgageRateHistory>;

function balanceView(
  history: AccountDetailView | undefined,
  schedule: MortgageScheduleRow[],
  anchor?: ExpectedReturnChange,
): TimelineView {
  const openingObservation = history?.snapshots[0];

  const balanceForecast = schedule.map(({ date, closingBalance }) => ({
    date,
    amounts: { balance: closingBalance },
  }));

  return {
    label: "Remaining mortgage",
    markerDate: anchor?.date,
    series: [
      ...(openingObservation
        ? [{ id: "recorded", label: "Recorded balance", dot: true }]
        : []),
      { id: "balance", label: "Projected balance" },
    ],
    data: [
      ...(history?.snapshots ?? []).map(({ date, balance }) => ({
        date,
        amounts: { recorded: Math.abs(balance) },
      })),
      ...balanceForecast,
    ].toSorted((a, b) => a.date.localeCompare(b.date)),
  };
}

export type PaymentProps = Readonly<{
  schedule: MortgageScheduleRow[];
  currency: Currency;
  account?: AccountDetailView;
  modelRateChanges: readonly ExpectedReturnChange[];
  recurringFlows: readonly RecurringFlow[];
}>;

export function paymentViews(
  { schedule, recurringFlows, currency }: PaymentProps,
  history: AccountDetailView | undefined,
  rates: Rates,
  anchor?: ExpectedReturnChange,
) {
  return [
    mortgagePaymentView(
      schedule,
      history,
      rates.knownRates,
      anchor?.date,
      recurringFlows,
      currency,
    ),
    balanceView(history, schedule, anchor),
    { ...rates.view, markerDate: anchor?.date },
  ];
}
