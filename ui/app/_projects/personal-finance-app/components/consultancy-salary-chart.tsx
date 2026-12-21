"use client";

import {
  type ConsultancySalaryPayroll,
  type ConsultancyWorkPattern,
  estimateConsultancySalaryCurve,
} from "personal-finance-contracts/consultancy-comparison";
import { MAX_CONSULTANCY_DAY_RATE } from "personal-finance-contracts/job-move-scenarios";
import { useMemo } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { formatCurrency } from "../lib";

const config = {
  grossSalary: { label: "Equivalent gross salary", color: "var(--primary)" },
} satisfies ChartConfig;
const gbp = (amount: number) => formatCurrency(amount, "GBP");
const compactGbp = new Intl.NumberFormat("en-GB", {
  currency: "GBP",
  style: "currency",
  notation: "compact",
  maximumFractionDigits: 1,
});

function sampleRates(centre: number) {
  const step = Math.max(5, Math.round(centre / 50) * 5);
  const middle = Math.round(centre / step) * step;
  const rates = Array.from(
    { length: 13 },
    (_, index) => middle + (index - 6) * step,
  ).filter((rate) => rate > 0 && rate <= MAX_CONSULTANCY_DAY_RATE);
  return [...new Set([...rates, centre])].sort((a, b) => a - b);
}

type CurvePoint = ReturnType<typeof estimateConsultancySalaryCurve>[number];

function SalaryCurveTable({ data }: Readonly<{ data: CurvePoint[] }>) {
  return (
    <details className="rounded-md border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">
        Compare rates in a table
      </summary>
      <table className="mt-2 w-full text-left tabular-nums">
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="py-2 pr-2 font-medium">
              Day rate
            </th>
            <th scope="col" className="p-2 text-right font-medium">
              Annual take-home
            </th>
            <th scope="col" className="py-2 pl-2 text-right font-medium">
              Equivalent gross salary
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {data.map(({ dayRate, annualTakeHome, grossSalary }) => (
            <tr key={dayRate}>
              <th scope="row" className="py-2 pr-2 font-medium">
                {gbp(dayRate)}
              </th>
              <td className="p-2 text-right">
                {annualTakeHome == null ? "Unavailable" : gbp(annualTakeHome)}
              </td>
              <td className="py-2 pl-2 text-right">
                {grossSalary == null ? "Unavailable" : gbp(grossSalary)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

const salaryAxes = (
  <>
    <XAxis
      dataKey="dayRate"
      type="number"
      domain={["dataMin", "dataMax"]}
      tickCount={5}
      tickFormatter={gbp}
      tick={{ fill: "var(--muted-foreground)" }}
      tickLine={false}
    />
    <YAxis
      width={56}
      tickFormatter={(value: number) => compactGbp.format(value)}
      tick={{ fill: "var(--muted-foreground)" }}
      tickLine={false}
      axisLine={false}
    />
  </>
);

type CurveProps = Readonly<{
  data: CurvePoint[];
  currentGrossSalary: number | null;
  match: CurvePoint | undefined;
}>;

function SalaryCurve({ data, currentGrossSalary, match }: CurveProps) {
  return (
    <ChartContainer config={config} className="aspect-auto h-64 w-full sm:h-72">
      <ResponsiveContainer width="100%" height="100%">
        <LineChart
          data={data}
          margin={{ left: 0, right: 16, top: 8 }}
          accessibilityLayer
        >
          <CartesianGrid vertical={false} stroke="var(--border)" />
          {salaryAxes}
          <ChartTooltip
            content={
              <ChartTooltipContent
                formatHeading={(value) => `${gbp(Number(value))}/day`}
                formatValue={(value) => gbp(Number(value))}
              />
            }
          />
          <Line
            dataKey="grossSalary"
            stroke="var(--color-grossSalary)"
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
          {currentGrossSalary != null && (
            <ReferenceLine
              y={currentGrossSalary}
              stroke="var(--muted-foreground)"
              strokeDasharray="5 4"
              ifOverflow="extendDomain"
            />
          )}
          {match?.grossSalary != null && (
            <ReferenceDot
              x={match.dayRate}
              y={match.grossSalary}
              r={5}
              stroke="var(--background)"
              fill="var(--color-grossSalary)"
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}

function LabelledCurve({ data, currentGrossSalary, match }: CurveProps) {
  return (
    <>
      <p className="text-xs text-muted-foreground">Gross salary per year</p>
      <SalaryCurve
        data={data}
        currentGrossSalary={currentGrossSalary}
        match={match}
      />
      <p className="text-center text-xs text-muted-foreground">
        Contract day rate before VAT
      </p>
      <div className="space-y-1 text-sm text-muted-foreground">
        {match?.grossSalary != null && (
          <p>The dot marks the rate that matches the selected take-home pay.</p>
        )}
        {currentGrossSalary != null && (
          <p>
            The dashed line marks your recorded gross salary of{" "}
            {gbp(currentGrossSalary)}.
          </p>
        )}
      </div>
    </>
  );
}

export function ConsultancySalaryChart({
  pattern,
  payroll,
  currentGrossSalary,
  breakEvenRate,
}: Readonly<{
  pattern: ConsultancyWorkPattern | null;
  payroll: ConsultancySalaryPayroll;
  currentGrossSalary: number | null;
  breakEvenRate?: number;
}>) {
  const data = useMemo(
    () =>
      pattern == null
        ? []
        : estimateConsultancySalaryCurve(
            pattern,
            sampleRates(breakEvenRate ?? 500),
            payroll,
          ),
    [pattern, breakEvenRate, payroll],
  );
  const hasCurve =
    data.filter(({ grossSalary }) => grossSalary != null).length > 1;
  const match = data.find(({ dayRate }) => dayRate === breakEvenRate);
  return (
    <figure className="min-w-0 space-y-3 border-t pt-4">
      <figcaption>
        <h3 className="text-base font-semibold">
          Day rate to equivalent salary
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          Gross PAYE salary for the same take-home, using the selected employee
          and employer pension contributions.
        </p>
      </figcaption>
      {hasCurve ? (
        <LabelledCurve
          data={data}
          currentGrossSalary={currentGrossSalary}
          match={match}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {pattern == null
            ? "Complete your work pattern, costs, pension and UK tax jurisdiction to see the chart."
            : "The current assumptions leave too few supported rates to draw the chart."}
        </p>
      )}
      {data.some(({ grossSalary }) => grossSalary != null) && (
        <SalaryCurveTable data={data} />
      )}
    </figure>
  );
}
