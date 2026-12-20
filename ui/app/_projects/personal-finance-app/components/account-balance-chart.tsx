"use client";

import type { SyntheticEvent } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import type { AccountDetailView } from "@/app/_projects/personal-finance-app/domain";
import {
  ACCOUNT_COLORS,
  formatAccountCurrency,
  formatAxisTick,
} from "@/app/_projects/personal-finance-app/lib";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";

interface AccountBalanceChartProps {
  accounts: AccountDetailView[];
}

function balanceSeries(accounts: AccountDetailView[]) {
  const counts = new Map<string, number>();
  for (const { name } of accounts)
    counts.set(name, (counts.get(name) ?? 0) + 1);
  return accounts.map((account, i) => ({
    // Imported names and IDs may coincide with each other or Recharts property paths.
    key: `balance${i}`,
    account,
    color: ACCOUNT_COLORS[i % ACCOUNT_COLORS.length],
    label:
      counts.get(account.name) === 1
        ? account.name
        : `${account.name} · ${account.provider} (#${i + 1})`,
  }));
}
type Series = ReturnType<typeof balanceSeries>;
type Point = { date: string } & Record<string, string | number>;

function balanceRows(series: Series) {
  const rows = new Map<string, Point>();
  for (const { account, key } of series) {
    for (const { date, balance } of account.snapshots) {
      const row: Point = rows.get(date) ?? { date };
      row[key] = balance;
      rows.set(date, row);
    }
  }
  return Array.from(rows.values()).sort((a, b) => a.date.localeCompare(b.date));
}

function keepDateWhileScrolling(event: SyntheticEvent<HTMLElement>) {
  // Recharts uses movement over the plot to select a date. Only intercept it
  // when the pointer is over a list that actually needs scrolling.
  const panel = event.currentTarget;
  if (panel.scrollHeight > panel.clientHeight) event.stopPropagation();
}

function BalanceTooltip({
  series,
  active,
  payload,
}: Readonly<{
  series: Series;
  active?: boolean;
  payload?: readonly { payload?: Point }[];
}>) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  return (
    <div
      role="tooltip"
      aria-label={`Account balances on ${point.date}`}
      className="pointer-events-auto mx-auto max-h-80 max-w-sm overflow-y-auto overscroll-contain rounded-md border bg-background/95 px-2 pb-2 text-xs shadow-md"
      onMouseMoveCapture={keepDateWhileScrolling}
      onTouchMoveCapture={keepDateWhileScrolling}
      onFocusCapture={keepDateWhileScrolling}
    >
      <p className="sticky top-0 bg-background pb-1 pt-2 font-medium">
        {point.date}
      </p>
      {series.map(({ account, key, color, label }) => {
        const amount = point[key];
        if (typeof amount !== "number") return null;
        return (
          <div key={key} className="flex min-w-0 items-start gap-2 py-0.5">
            <span
              className="mt-1 size-2 shrink-0 rounded-full"
              style={{ backgroundColor: color }}
            />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {label}
            </span>
            <span className="shrink-0 tabular-nums">
              {formatAccountCurrency(amount, account.currency)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function AccountBalanceChart({
  accounts,
}: Readonly<AccountBalanceChartProps>) {
  const series = balanceSeries(accounts);
  const chartData = balanceRows(series);
  const chartConfig = Object.fromEntries(
    series.map(({ key, label, color }) => [key, { label, color }]),
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>Account Balances</CardTitle>
        <CardDescription>
          Individual account balances in each account&apos;s native currency
        </CardDescription>
      </CardHeader>
      <CardContent className="px-2 sm:px-6">
        {chartData.length === 0 ? (
          <p className="mx-2 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            Record an account balance to start its history.
          </p>
        ) : (
          <>
            <ChartContainer
              config={chartConfig}
              className="aspect-auto w-full"
              role="img"
              aria-label="Account balances over time"
            >
              <ResponsiveContainer width="100%" height={400}>
                <LineChart
                  accessibilityLayer
                  data={chartData}
                  margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    className="stroke-muted"
                  />
                  <XAxis dataKey="date" className="text-xs" />
                  <YAxis className="text-xs" tickFormatter={formatAxisTick} />
                  <ChartTooltip
                    position={{ x: 0, y: 0 }}
                    wrapperStyle={{
                      width: "100%",
                      maxWidth: "100%",
                      pointerEvents: "none",
                    }}
                    content={<BalanceTooltip series={series} />}
                  />
                  {series.map(({ account, key, color, label }) => (
                    <Line
                      key={account.id}
                      type="linear"
                      dataKey={key}
                      name={label}
                      stroke={color}
                      strokeWidth={2}
                      // A line needs two points; show a dot so a freshly created
                      // account's single balance is still visible
                      dot={account.snapshots.length < 2}
                      connectNulls
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </ChartContainer>
            <details className="group text-xs text-muted-foreground">
              <summary className="cursor-pointer">View balance data</summary>
              <div className="mt-2 max-h-80 overflow-auto rounded-md border">
                <table className="w-full text-left tabular-nums">
                  <caption>Account balances over time</caption>
                  <thead>
                    <tr>
                      <th>Date</th>
                      {series.map(({ key, label }) => (
                        <th key={key}>{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {chartData.map((point) => (
                      <tr key={String(point.date)}>
                        <td>{point.date}</td>
                        {series.map(({ key, account }) => (
                          <td key={key}>
                            {point[key] == null
                              ? "No balance recorded"
                              : formatAccountCurrency(
                                  Number(point[key]),
                                  account.currency,
                                )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}
