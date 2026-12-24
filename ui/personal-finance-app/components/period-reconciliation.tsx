"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { Currency, PortfolioReconciliationPeriod } from "../domain";
import { formatAccountCurrency, formatCurrencyAxisTick } from "../lib";
import { PlanningSeriesChart } from "./planning-series-chart";
import { PlanningTimeSlider } from "./planning-time-slider";

const periodDateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

type PeriodProps = Readonly<{
  periods: readonly PortfolioReconciliationPeriod[];
  currency: Currency;
}>;

function usePeriodSelection(periods: PeriodProps["periods"]) {
  const requested = useSearchParams().get("period");
  const details = useRef<HTMLDetailsElement>(null);
  const [selected, setSelected] = useState<string>();
  const linked = periods.some((p) => p.endDate === requested)
    ? requested
    : null;
  useEffect(() => {
    if (linked && details.current) {
      setSelected(linked);
      details.current.open = true;
      details.current.scrollIntoView?.({ block: "start" });
    }
  }, [linked]);
  const index = periods.findIndex((p) => p.endDate === selected);
  const cursor = index < 0 ? periods.length - 1 : index;
  return {
    details,
    cursor,
    selectPeriod: (next: number) => setSelected(periods[next]?.endDate),
  };
}

export function PeriodReconciliation({ periods, currency }: PeriodProps) {
  const { details, cursor, selectPeriod } = usePeriodSelection(periods);
  const period = periods[cursor];
  if (!period) return null;
  return (
    <details
      ref={details}
      id="period-review"
      className="scroll-mt-20 rounded-md border p-4"
    >
      <summary className="cursor-pointer font-medium">
        Income and spending reconciliation
      </summary>
      <div className="mt-4 min-w-0 space-y-4">
        <PlanningSeriesChart
          data={periods.map((item) => ({
            time: Date.parse(item.endDate),
            income: item.income,
            spending: item.currentExpenditure,
          }))}
          series={[
            { id: "income", label: "Income", color: "var(--chart-1)" },
            {
              id: "spending",
              label: "Current spending",
              color: "var(--chart-3)",
            },
          ]}
          label="Recorded income and reconciled spending by period"
          timeLabel={periodDateFormat.format}
          formatValue={(value) => formatCurrencyAxisTick(value, currency)}
          formatTooltipValue={(value) => formatAccountCurrency(value, currency)}
          selected={Date.parse(period.endDate)}
        />
        <PlanningTimeSlider
          label="Reconciliation period"
          display={periodDateFormat.format(Date.parse(period.endDate))}
          value={cursor}
          maximum={periods.length - 1}
          onChange={selectPeriod}
        />
        <PeriodAmounts period={period} currency={currency} />
      </div>
    </details>
  );
}

function PeriodAmounts({
  period,
  currency,
}: Readonly<{ period: PortfolioReconciliationPeriod; currency: Currency }>) {
  const rows = [
    ["Opening net worth", period.openingNetWorth],
    ["Closing net worth", period.closingNetWorth],
    ["Income", period.income],
    ["Current spending", period.currentExpenditure],
    ["Retained income", period.personalCapitalFlow],
    ["Debt principal within current spending", period.debtPrincipalFlow],
    ...(period.cumulativePrincipal
      ? [
          [
            "Principal across multiple months",
            period.cumulativePrincipal,
          ] as const,
        ]
      : []),
    ["External capital", period.externalCapitalFlow],
    ["Valuation gain", period.valuationGain],
    ["Spending excluding debt principal", period.expenditure],
  ] as const;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {period.startDate} to {period.endDate}
        {period.retainedIncomeSource === "balance-change" &&
          ". Savings estimated from the change in balances."}
        {period.retainedIncomeSource === "mixed" &&
          ". Savings include recorded flows and changes in cash or credit balances for accounts without flows."}
      </p>
      {period.payments && (
        <PeriodPayments payments={period.payments} currency={currency} />
      )}
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {rows.map(([label, value]) => (
          <div
            key={label}
            className="flex flex-wrap justify-between gap-x-3 border-b py-1"
          >
            <dt>{label}</dt>
            <dd className="tabular-nums">
              {formatAccountCurrency(value, currency)}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function PeriodPayments({
  payments,
  currency,
}: Readonly<{
  payments: NonNullable<PortfolioReconciliationPeriod["payments"]>;
  currency: Currency;
}>) {
  return (
    <section
      aria-label="Pay used for this estimate"
      className="space-y-1 rounded-md border p-3 text-sm"
    >
      <h4 className="font-medium">Pay used for this estimate</h4>
      {payments.map((payment) => (
        <div
          key={`${payment.memberId}:${payment.date}`}
          className="flex flex-wrap justify-between gap-2 tabular-nums"
        >
          <span>
            {payment.person} · {payment.date}
            <span className="block text-xs text-muted-foreground">
              Balances from {payment.from} to {payment.through}
            </span>
          </span>
          <span>{formatAccountCurrency(payment.amount, currency)}</span>
        </div>
      ))}
    </section>
  );
}
