"use client";

import { Button } from "@hq/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@hq/ui/select";
import { format, parseISO } from "date-fns";
import Link from "next/link";
import { useState } from "react";
import type {
  AccountDetailView,
  Currency,
  ExpectedReturnChange,
  MortgageInvestmentComparison,
  MortgageScheduleRow,
  RecurringFlow,
} from "@/personal-finance-app/domain";
import {
  estimateMortgageRateChangeImpact,
  recordedMortgagePaymentsByDate,
} from "@/personal-finance-app/domain/mortgagePaymentHistory";
import {
  formatAccountCurrency,
  formatCurrency,
  formatCurrencyAxisTick,
} from "@/personal-finance-app/lib";
import {
  historicalMortgagePayments,
  mortgageRateHistory,
  type PaymentProps,
  paymentViews,
  type Rates,
  rateLabel,
  type TimelineView,
} from "./mortgage-timeline-model";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";

type ChartProps = Readonly<{
  view: TimelineView;
  currency: Currency;
  start: number;
  end: number;
}>;

function chartSeries(view: TimelineView) {
  return view.series.map((item, index) => ({
    ...item,
    color: planningSeriesColor(item.colorIndex ?? index),
  }));
}

function TimelineLegend({ view }: Readonly<{ view: TimelineView }>) {
  const series = chartSeries(view);
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {series.map(({ id, label: name, color, opacity }) => (
        <li key={id} className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="size-2 rounded-full"
            style={{ backgroundColor: color, opacity }}
          />
          {name}
        </li>
      ))}
    </ul>
  );
}

function TimelineChart({ view, currency, start, end }: ChartProps) {
  const visible = view.data
    .slice(start, end + 1)
    .map(({ date, amounts, detail }) => ({
      amounts,
      detail,
      time: parseISO(date).getTime(),
    }));
  const details = new Map(visible.map(({ time, detail }) => [time, detail]));

  const series = chartSeries(view);
  return (
    <PlanningSeriesChart
      label={view.label}
      data={visible.map(({ time, amounts }) => ({
        ...amounts,
        time,
      }))}
      series={series}
      timeLabel={(value) => format(new Date(value), "MMM yyyy")}
      tooltipHeading={(time) => {
        const month = format(new Date(time), "MMM yyyy");
        const detail = details.get(time);
        return detail ? `${month}, ${detail}` : month;
      }}
      formatValue={(value) =>
        view.rate
          ? `${(value * 100).toFixed(1)}%`
          : formatCurrencyAxisTick(value, currency)
      }
      formatTooltipValue={(value) =>
        view.rate
          ? `${(value * 100).toFixed(2)}%`
          : formatCurrency(value, currency)
      }
      selected={
        view.markerDate == null
          ? undefined
          : parseISO(view.markerDate).getTime()
      }
      stacked={view.stacked}
    />
  );
}

function TimelineWindow({
  view,
  currency,
  label,
  range,
  onChange,
}: Readonly<{
  view: TimelineView;
  currency: Currency;
  label: string;
  range?: [number, number] | null;
  onChange(range: [number, number] | null): void;
}>) {
  const dates = view.data.map(({ date }) => date);
  const defaultRange: [number, number] | null =
    view.defaultPoints == null
      ? null
      : [
          view.defaultStart ?? 0,
          (view.defaultStart ?? 0) + view.defaultPoints - 1,
        ];
  const [start, end] = planningDateWindow(
    dates.length,
    range === undefined ? defaultRange : range,
  );
  return (
    <>
      {view.description && (
        <p className="text-sm text-muted-foreground">{view.description}</p>
      )}

      <TimelineChart {...{ view, currency, start, end }} />
      <TimelineLegend view={view} />
      <PlanningDateRange
        dates={dates}
        range={[start, end]}
        onChange={onChange}
        name={label}
      />
    </>
  );
}

export function MortgageTimeline({
  label,
  views,
  currency,
  description,
}: Readonly<{
  label: string;
  views: readonly TimelineView[];
  currency: Currency;
  description?: string;
}>) {
  const [measure, setMeasure] = useState<string | null>(null);
  const [ranges, setRanges] = useState<Record<string, [number, number] | null>>(
    {},
  );
  const available = views.filter((option) =>
    option.data.some(({ amounts }) =>
      Object.values(amounts).some((value) => value != null),
    ),
  );
  const view =
    available.find((option) => option.label === measure) ?? available[0];
  if (!view) return null;

  return (
    <section aria-label={label} className="min-w-0 space-y-3">
      <h3 className="font-medium">{label}</h3>
      {description && (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
      <fieldset
        className="flex min-w-0 flex-wrap gap-1"
        aria-label={`${label} measure`}
      >
        {available.map(({ label: option }) => (
          <Button
            key={option}
            type="button"
            size="sm"
            variant={view.label === option ? "secondary" : "ghost"}
            aria-pressed={view.label === option}
            onClick={() => setMeasure(option)}
          >
            {option}
          </Button>
        ))}
      </fieldset>

      <TimelineWindow
        {...{ view, currency, label }}
        range={ranges[view.label]}
        onChange={(range) =>
          setRanges((previous) => ({ ...previous, [view.label]: range }))
        }
      />
    </section>
  );
}

function MortgageProjectionHandoff({
  schedule,
  account,
  currency,
}: Readonly<{
  schedule: MortgageScheduleRow[];
  account?: AccountDetailView;
  currency: Currency;
}>) {
  const actual = recordedMortgagePaymentsByDate(
    account?.mortgageTerms?.recordedPayments ?? [],
  ).at(-1);
  if (!actual) return null;
  const forecast = schedule.find(
    ({ date, interimFor }) => !interimFor && date > actual.date,
  );
  if (!forecast || Math.abs(forecast.totalDue - actual.amount) < 0.01)
    return null;
  return (
    <p className="rounded-md border-l-2 border-l-blue-500 bg-blue-500/8 px-3 py-2 text-sm text-muted-foreground">
      <strong className="text-foreground">
        Forecast from {format(parseISO(forecast.date), "MMM yyyy")}.
      </strong>{" "}
      The last recorded payment was{" "}
      {formatAccountCurrency(actual.amount, currency)}. The first forecast
      payment is {formatAccountCurrency(forecast.totalDue, currency)} at{" "}
      {rateLabel(forecast.annualRate)}, based on the modelled balance and term.
    </p>
  );
}

type Impact = NonNullable<ReturnType<typeof estimateMortgageRateChangeImpact>>;

function RateSplit({
  row,
  maxPayment,
  currency,
}: Readonly<{
  row: Impact["before"] & { label: string };
  maxPayment: number;
  currency: Currency;
}>) {
  const { label, rate, payment, paymentDate, interest } = row;
  const money = (value: number) => formatCurrency(value, currency);
  const principal =
    payment != null && payment >= interest ? payment - interest : null;
  const paymentSource =
    paymentDate == null
      ? "regular payment"
      : `paid ${format(parseISO(paymentDate), "d MMM yyyy")}`;
  return (
    <div className="space-y-1">
      <dt className="font-medium">
        {label} · {rateLabel(rate)}
        {payment != null &&
          ` · ${formatAccountCurrency(payment, currency)} ${paymentSource}`}
      </dt>
      <dd className="text-xs tabular-nums">
        {principal != null && `${money(principal)} principal · `}
        {money(interest)} interest
      </dd>
      {payment != null && payment > 0 && principal != null && (
        <dd
          aria-hidden="true"
          className="flex h-2 overflow-hidden rounded-full"
          style={{
            width: `${(payment / maxPayment) * 100}%`,
            backgroundColor: planningSeriesColor(1),
          }}
        >
          <div
            style={{
              width: `${(principal / payment) * 100}%`,
              backgroundColor: planningSeriesColor(0),
            }}
          />
        </dd>
      )}
    </div>
  );
}

function MortgageRateChangeImpact({
  account,
  current,
  previous,
  flows,
}: Readonly<{
  account: AccountDetailView;
  current: ExpectedReturnChange;
  previous: ExpectedReturnChange;
  flows: readonly RecurringFlow[];
}>) {
  const impact = estimateMortgageRateChangeImpact({
    balanceHistory: account.snapshots,
    previousRate: previous.rate,
    change: current,
    recordedPayments: account.mortgageTerms?.recordedPayments ?? [],
    regularPayments: historicalMortgagePayments(flows, account),
  });
  if (!impact) return null;
  const money = (value: number) => formatCurrency(value, account.currency);
  const rows = [
    { label: "Before", ...impact.before },
    { label: "After", ...impact.after },
  ];
  const maxPayment = Math.max(
    impact.before.payment ?? 0,
    impact.after.payment ?? 0,
  );
  return (
    <div className="grid gap-4 rounded-lg border bg-muted/25 p-4 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)] md:items-center">
      <div className="space-y-1">
        <p className="text-sm font-semibold">Rate change at the same balance</p>
        <p className="text-sm text-muted-foreground">
          Estimated monthly split using the {money(impact.balance)} balance from{" "}
          {format(parseISO(impact.balanceDate), "d MMM yyyy")}.
        </p>
      </div>
      <dl className="space-y-2 text-sm">
        {rows.map((row) => (
          <RateSplit
            key={row.label}
            row={row}
            maxPayment={maxPayment}
            currency={account.currency}
          />
        ))}
      </dl>
    </div>
  );
}

function RateSelector({
  transitions,
  anchor,
  setSelectedChangeDate,
}: Readonly<{
  transitions: Rates["transitions"];
  anchor?: ExpectedReturnChange;
  setSelectedChangeDate(date: string): void;
}>) {
  return (
    <>
      {transitions.length > 1 && anchor && (
        <Select value={anchor.date} onValueChange={setSelectedChangeDate}>
          <SelectTrigger
            aria-label="Recorded mortgage rate change"
            className="w-full sm:w-auto"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {transitions.map(({ current }) => (
              <SelectItem key={current.date} value={current.date}>
                {format(parseISO(current.date), "d MMM yyyy")} ·{" "}
                {rateLabel(current.rate)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {anchor && (
        <p className="text-sm">
          Recorded rate change on {format(parseISO(anchor.date), "d MMM yyyy")}{" "}
          to <strong>{rateLabel(anchor.rate)}</strong>
        </p>
      )}
    </>
  );
}

export function MortgagePaymentTimeline(props: PaymentProps) {
  const { schedule, currency, account, modelRateChanges, recurringFlows } =
    props;
  const history = account?.currency === currency ? account : undefined;

  const [selectedChangeDate, setSelectedChangeDate] = useState<string>();

  const rates = mortgageRateHistory(history, schedule, modelRateChanges);
  const { transitions, hasOpeningRate } = rates;
  const selectedTransition =
    transitions.find(({ current }) => current.date === selectedChangeDate) ??
    transitions.at(-1);
  const anchor = selectedTransition?.current;

  return (
    <div className="space-y-3">
      <RateSelector {...{ transitions, anchor, setSelectedChangeDate }} />
      {history && selectedTransition && (
        <MortgageRateChangeImpact
          account={history}
          current={selectedTransition.current}
          previous={selectedTransition.previous}
          flows={recurringFlows}
        />
      )}
      <MortgageProjectionHandoff
        account={history}
        currency={currency}
        schedule={schedule}
      />
      <MortgageTimeline
        label="Repayment timeline"
        currency={currency}
        views={paymentViews(props, history, rates, anchor)}
      />
      {history && !hasOpeningRate && (
        <p className="text-sm text-muted-foreground">
          Add the opening rate to estimate payments from the start of the
          mortgage.{" "}
          <Link
            className="underline underline-offset-2"
            href={`/assettracker/accounts?account=${encodeURIComponent(history.id)}`}
          >
            Edit mortgage rates
          </Link>
        </p>
      )}
    </div>
  );
}

const STRATEGY_MEASURES = [
  ["Net worth", "netWorth"],
  ["Liquid assets", "liquidAssets"],
  ["Remaining mortgage", "mortgageBalance"],
  ["Net worth under stress", "stressedNetWorth"],
] as const;

export function MortgageStrategyTimeline({
  comparison,
  currency,
}: Readonly<{ comparison: MortgageInvestmentComparison; currency: Currency }>) {
  const { overpay, invest } = comparison;
  const investedByDate = new Map(
    invest.timeline.map((point) => [point.date, point]),
  );
  const series = [
    { id: "overpay", label: overpay.label },
    { id: "invest", label: invest.label },
  ];
  return (
    <MortgageTimeline
      label="Strategy over time"
      currency={currency}
      views={STRATEGY_MEASURES.map(([label, measure]) => ({
        label,
        series,
        data: overpay.timeline.map((point) => ({
          date: point.date,
          amounts: {
            overpay: point[measure],
            invest: investedByDate.get(point.date)?.[measure],
          },
        })),
      }))}
    />
  );
}
