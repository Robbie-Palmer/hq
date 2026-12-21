"use client";

import { format, parseISO } from "date-fns";
import { settle, sumAmounts } from "finance-money";
import { useState } from "react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  type Currency,
  DEFAULT_BASE_CURRENCY,
  type IncomeRecord,
  type PortfolioReconciliationPeriod,
} from "@/app/_projects/personal-finance-app/domain";
import {
  formatAccountCurrency,
  formatCurrencyAxisTick,
} from "@/app/_projects/personal-finance-app/lib";
import { Button } from "@/components/ui/button";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";

const CHART_CONFIG = {
  income: { label: "Income", color: "hsl(220, 70%, 50%)" },
  expenditure: {
    label: "Long-term FI spending",
    color: "hsl(30, 80%, 55%)",
  },
  currentExpenditure: {
    label: "Current spending",
    color: "hsl(0, 65%, 55%)",
  },
  difference: { label: "Income retained", color: "hsl(160, 60%, 40%)" },
} satisfies ChartConfig;

type IncomeExpenditurePoint = {
  date: string;
  income: number;
  expenditure?: number;
  currentExpenditure?: number;
  difference?: number;
};

export function buildIncomeExpenditureSeries(
  incomeHistory: readonly IncomeRecord[],
  periods: readonly PortfolioReconciliationPeriod[],
  currency: Currency = DEFAULT_BASE_CURRENCY,
): IncomeExpenditurePoint[] {
  const reconciled = periods.map((period) => ({
    date: period.endDate,
    income: period.income,
    expenditure: period.expenditure,
    currentExpenditure: period.currentExpenditure,
    difference: period.income - period.expenditure,
  }));
  // History combines receipts by date. Two earners paid on the same day
  // can land in different periods, so keep any unreconciled portion.
  const included = new Map<string, number>();
  for (const period of periods) {
    const payments = period.payments ?? [
      { date: period.endDate, amount: period.income },
    ];
    for (const payment of payments) {
      included.set(
        payment.date,
        sumAmounts(included.get(payment.date) ?? 0, payment.amount),
      );
    }
  }
  const unmatched = incomeHistory.flatMap(
    ({ date, currency: unit, amount }) => {
      if (unit !== currency) return [];
      const used = included.get(date);
      const income =
        used == null
          ? amount
          : settle(sumAmounts(settle(amount), -settle(used)));
      return used != null && income <= 0 ? [] : [{ date, income }];
    },
  );
  return [...reconciled, ...unmatched].toSorted((a, b) =>
    a.date.localeCompare(b.date),
  );
}

function retainedDomain([minimum, maximum]: readonly [number, number]): [
  number,
  number,
] {
  return [Math.min(0, minimum), Math.max(0, maximum)];
}

export function IncomeExpenditureChart({
  incomeHistory,
  periods,
  currency = DEFAULT_BASE_CURRENCY,
}: Readonly<{
  incomeHistory: readonly IncomeRecord[];
  periods: readonly PortfolioReconciliationPeriod[];
  currency?: Currency;
}>) {
  const [preferredView, setPreferredView] = useState<
    "comparison" | "difference"
  >("comparison");
  const data = buildIncomeExpenditureSeries(incomeHistory, periods, currency);
  if (data.length === 0) return null;

  const hasExpenditure = data.some((point) => point.expenditure != null);
  const view = hasExpenditure ? preferredView : "comparison";
  const hasDebtPrincipal = data.some(
    (point) =>
      point.currentExpenditure != null &&
      point.currentExpenditure !== point.expenditure,
  );
  const visibleSeries: (keyof typeof CHART_CONFIG)[] =
    view === "difference"
      ? ["difference"]
      : [
          "income",
          ...(hasExpenditure ? ["expenditure" as const] : []),
          ...(hasDebtPrincipal ? ["currentExpenditure" as const] : []),
        ];

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium">Income and spending</h3>
          <p className="text-xs text-muted-foreground">
            {view === "comparison"
              ? "Long-term FI spending excludes debt principal. Current spending includes it."
              : "Income retained as personal saving or debt principal. External capital is excluded."}
            {periods.some((period) => period.cumulativePrincipal) &&
              " Mortgage reductions covering several months appear separately in period reconciliation."}
            {periods.some((period) => period.payments) &&
              " Monthly estimates use each earner’s balance dates. Income awaiting reconciliation appears without a spending estimate."}
            {!hasExpenditure &&
              " Expenditure will appear when matching balance-sheet periods are available."}
          </p>
        </div>
        <fieldset className="flex gap-1">
          <legend className="sr-only">Income and spending chart view</legend>
          <Button
            type="button"
            size="sm"
            aria-pressed={view === "comparison"}
            variant={view === "comparison" ? "secondary" : "ghost"}
            onClick={() => setPreferredView("comparison")}
          >
            Compare
          </Button>
          <Button
            type="button"
            size="sm"
            aria-pressed={view === "difference"}
            variant={view === "difference" ? "secondary" : "ghost"}
            disabled={!hasExpenditure}
            onClick={() => setPreferredView("difference")}
          >
            Retained
          </Button>
        </fieldset>
      </div>
      <ChartContainer
        config={CHART_CONFIG}
        className="aspect-auto w-full"
        role="img"
        aria-label={
          view === "comparison"
            ? "Income and spending by period"
            : "Income retained by period"
        }
      >
        <ResponsiveContainer width="100%" height={280}>
          <ComposedChart
            data={data}
            margin={{ top: 10, right: 18, left: 0, bottom: 5 }}
          >
            <CartesianGrid strokeDasharray="3 3" className="stroke-muted" />
            <XAxis
              dataKey="date"
              className="text-xs"
              minTickGap={24}
              tickFormatter={(date: string) => format(parseISO(date), "MMM yy")}
            />
            <YAxis
              className="text-xs"
              width={48}
              domain={view === "difference" ? retainedDomain : undefined}
              tickFormatter={(value: number) =>
                formatCurrencyAxisTick(value, currency)
              }
            />
            <ReferenceLine y={0} className="stroke-muted-foreground" />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  formatHeading={(date) =>
                    format(parseISO(String(date)), "d MMM yyyy")
                  }
                  formatValue={(value) =>
                    formatAccountCurrency(Number(value), currency)
                  }
                />
              }
            />
            {visibleSeries.map((key) => {
              const { label, color } = CHART_CONFIG[key];
              return key === "difference" ? (
                <Bar
                  key={key}
                  dataKey={key}
                  name={label}
                  fill={color}
                  maxBarSize={28}
                  isAnimationActive={false}
                />
              ) : (
                <Line
                  key={key}
                  dataKey={key}
                  name={label}
                  stroke={color}
                  strokeWidth={2.5}
                  dot={key !== "income" || data.length === 1}
                  connectNulls={key === "income"}
                />
              );
            })}
          </ComposedChart>
        </ResponsiveContainer>
      </ChartContainer>
      <div className="flex flex-wrap items-center justify-center gap-4 text-xs text-muted-foreground">
        {visibleSeries.map((key) => (
          <span key={key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2 rounded-full"
              style={{ backgroundColor: CHART_CONFIG[key].color }}
            />
            <span>{CHART_CONFIG[key].label}</span>
          </span>
        ))}
      </div>
      <IncomeExpenditureTable data={data} currency={currency} />
    </div>
  );
}

function IncomeExpenditureTable({
  data,
  currency,
}: Readonly<{
  data: IncomeExpenditurePoint[];
  currency: Currency;
}>) {
  return (
    <div className="sr-only">
      <table>
        <caption>Income and spending by period</caption>
        <thead>
          <tr>
            <th>Date</th>
            <th>Income</th>
            <th>Long-term FI spending</th>
            <th>Current spending</th>
            <th>Income retained</th>
          </tr>
        </thead>
        <tbody>
          {data.map((point) => (
            <tr
              key={`${point.date}-${point.expenditure == null ? "pending" : "reconciled"}`}
            >
              <td>{point.date}</td>
              <td>{formatAccountCurrency(point.income, currency)}</td>
              <td>
                {point.expenditure == null
                  ? "Awaiting reconciliation"
                  : formatAccountCurrency(point.expenditure, currency)}
              </td>
              <td>
                {point.currentExpenditure == null
                  ? "Awaiting reconciliation"
                  : formatAccountCurrency(point.currentExpenditure, currency)}
              </td>
              <td>
                {point.difference == null
                  ? "Awaiting reconciliation"
                  : formatAccountCurrency(point.difference, currency)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
