import { type HouseholdPlan, projectHousehold } from "finance-portfolio";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  monthAt,
  monthDistance,
  type TrialRole,
  type workSpendingAnalysis,
  workTrial,
} from "../domain/workSpending";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import {
  compact,
  gbp,
  monthLabel,
  type TradeoffProps,
} from "./tradeoff-fields";
import { WithdrawalPanel } from "./withdrawal-options";

type Props = Pick<TradeoffProps, "plan">;
type Analysis = NonNullable<Awaited<ReturnType<typeof workSpendingAnalysis>>>;
type Budget = { label: string; amount: number };

type ResultProps = Props &
  Readonly<{
    role: TrialRole;
    analysis: Analysis;
    budgets: Budget[];
    open: (trial: HouseholdPlan) => void;
  }>;
function dateChange(change: number) {
  if (!change) return "· unchanged";
  return `· ${Math.abs(change)} months ${change < 0 ? "earlier" : "later"}`;
}
function salaryLabel(
  plan: TradeoffProps["plan"],
  { firstPay, salary }: Analysis,
) {
  if (
    plan.facts.plannedRetirementDate <= firstPay ||
    plan.facts.plannedRetirementDate > plan.endDate
  )
    return "Choose a target after the first return payday and within the plan to estimate salary.";
  return salary
    ? `${gbp(salary.gross)} gross for ${gbp(salary.required)} required annual take-home`
    : "No salary found within £10m annual take-home";
}

function WorkSummary({ plan, analysis }: ResultProps) {
  const { baseline, selected, shortfall, net } = analysis;
  const change =
    baseline && selected ? monthDistance(baseline, selected) : null;
  return (
    <div aria-live="polite" className="rounded-lg bg-muted/50 p-3">
      <p className="font-medium">
        Earliest retirement · {monthLabel(selected)}{" "}
        {change != null && dateChange(change)}
      </p>
      <p>
        Current plan {monthLabel(baseline)} · Trial take-home {gbp(net)}/yr
      </p>
      <p>
        For {monthLabel(plan.facts.plannedRetirementDate)} ·{" "}
        {salaryLabel(plan, analysis)}
      </p>
      <p>
        {shortfall
          ? `First gap at this target · ${gbp(shortfall.shortfall)} in ${monthLabel(shortfall.date)}`
          : `Spending covered through ${monthLabel(plan.endDate)} at this target.`}
      </p>
    </div>
  );
}

function SpendingLimits({
  spending,
  month,
}: Readonly<{
  spending: Analysis["spending"];
  month: (offset: number) => string;
}>) {
  return (
    <ul className="text-xs">
      {spending.map(({ time, amount }) => (
        <li key={time}>
          {month(time)} ·{" "}
          {amount == null
            ? "No supported budget found within £10m"
            : gbp(amount)}
        </li>
      ))}
      {!spending.length && (
        <li>No comparison date after the break falls within the plan.</li>
      )}
    </ul>
  );
}

function WorkCharts({ plan, role, analysis }: ResultProps) {
  const { grid, spending } = analysis;
  const month = (offset: number) =>
    monthLabel(monthAt(plan.facts.startDate, Math.round(offset)));
  return (
    <div className="grid min-w-0 gap-3 xl:grid-cols-2">
      <div className="min-w-0">
        <h4>Earliest retirement by gross salary</h4>
        <PlanningSeriesChart
          data={grid.map((row) => ({
            time: row.gross,
            months: row.dates[1]
              ? monthDistance(plan.facts.startDate, row.dates[1])
              : undefined,
          }))}
          series={[
            {
              id: "months",
              label: "Earliest retirement",
              color: planningSeriesColor(0),
            },
          ]}
          label="Retirement date by annual gross pay, at current spending"
          timeLabel={compact}
          formatValue={month}
          formatTooltipValue={month}
          selected={role.gross}
        />
      </div>
      <div className="min-w-0">
        <h4>Annual spending supported by retirement date</h4>
        {spending.length > 1 && (
          <PlanningSeriesChart
            data={spending}
            series={[
              {
                id: "amount",
                label: "Spending per year",
                color: planningSeriesColor(1),
              },
            ]}
            label="Maximum annual spending from now through the plan end for each retirement date"
            timeLabel={month}
            formatValue={compact}
            formatTooltipValue={gbp}
          />
        )}
        <SpendingLimits spending={spending} month={month} />
      </div>
    </div>
  );
}

function CareerBreakChart({ analysis, role, plan, open }: ResultProps) {
  const baseline = analysis.breaks[0]?.date;
  if (!baseline) {
    return <p>No funded retirement after the switch, even without a break.</p>;
  }
  const selected = analysis.breaks.find((b) => b.time === role.breakMonths);
  return (
    <section className="space-y-2">
      <h4 className="font-medium">
        How much would a career break delay retirement?
      </h4>
      <p>
        Without a break · {monthLabel(baseline)}. With {role.breakMonths} months
        off · <strong>{monthLabel(selected?.date ?? null)}</strong>
        {selected?.delay != null && ` (Δ ${selected.delay} months)`}.
      </p>
      <PlanningSeriesChart
        data={analysis.breaks.map(({ time, delay }) => ({ time, delay }))}
        series={[
          {
            id: "delay",
            label: "Retirement delay",
            color: planningSeriesColor(2),
          },
        ]}
        formatTooltipValue={(value) => `${value} months`}
        label="Retirement delay in months by unpaid months off"
        timeLabel={(value) => `${value} off`}
        formatValue={(value) => `${value} mo`}
      />
      <p className="text-xs text-muted-foreground">
        Each break starts{" "}
        {monthLabel(
          monthAt(
            plan.facts.startDate,
            role.startAfter + Number(Boolean(plan.facts.openingSnapshot)),
          ),
        )}
        . The return salary stays fixed. Retirement can start when the break
        ends. Select a result to inspect withdrawals.
      </p>
      <BreakChoices analysis={analysis} plan={plan} role={role} open={open} />
    </section>
  );
}

function TrialRow({
  row,
  options,
}: Readonly<{
  row: Analysis["grid"][number];
  options: ResultProps;
}>) {
  const { plan, role, budgets, open } = options;
  return (
    <tr className="border-t">
      <th scope="row">{compact(row.gross)}</th>
      {budgets.map((budget, i) => {
        const date = row.dates[i];
        const net = row.net;
        return (
          <td key={budget.label}>
            {date && net != null ? (
              <Button
                size="sm"
                className="h-auto w-full whitespace-normal px-1 py-2 text-xs"
                variant={
                  row.gross === role.gross && i === 1 ? "secondary" : "ghost"
                }
                type="button"
                aria-label={`Try ${gbp(row.gross)} gross and ${gbp(budget.amount)} spending, retire ${monthLabel(date)}`}
                onClick={() =>
                  open(workTrial(plan, role, net, budget.amount, date))
                }
              >
                {monthLabel(date)}
              </Button>
            ) : (
              "—"
            )}
          </td>
        );
      })}
    </tr>
  );
}

function TrialWithdrawals({ trial }: Readonly<{ trial: HouseholdPlan }>) {
  const rows = useMemo(
    () => projectHousehold(trial).filter((row) => !row.openingSnapshot),
    [trial],
  );
  const [index, setIndex] = useState(0);
  const row = rows[Math.min(index, rows.length - 1)];
  if (!row) return null;
  return (
    <section
      className="space-y-2 rounded-md border p-3"
      aria-label="Trial withdrawals"
    >
      <h4>
        Retire {monthLabel(trial.retirementDate)} · {gbp(trial.annualSpending)}{" "}
        spending per year
      </h4>
      <label>
        Statement · {monthLabel(row.date)}
        <input
          type="range"
          className="w-full"
          min={0}
          max={rows.length - 1}
          value={index}
          onChange={(event) => setIndex(Number(event.target.value))}
        />
      </label>
      <p>
        Accessible balance {gbp(row.accessible)} · Spending {gbp(row.spending)}{" "}
        · Tax {gbp(row.tax)}
      </p>
      {trial.accounts.map((a) => (
        <p key={a.id}>
          {a.name} · {gbp(row.withdrawals[a.id] ?? 0)} withdrawn
        </p>
      ))}
    </section>
  );
}

export function WorkResults(results: Omit<ResultProps, "open">) {
  const [trial, setTrial] = useState<HouseholdPlan>();
  const props = { ...results, open: setTrial };
  const {
    analysis: { grid },
    budgets,
  } = props;
  return (
    <div className="space-y-3">
      <WorkSummary {...props} />
      <WorkCharts {...props} />
      <CareerBreakChart {...props} />
      <p className="text-xs text-muted-foreground">
        Select a date to inspect monthly withdrawals for that salary and budget.
        A dash means no funded retirement during this plan.
      </p>
      <table className="w-full table-fixed text-center text-xs tabular-nums">
        <thead>
          <tr>
            <th>Gross /yr</th>
            {budgets.map((b) => (
              <th key={b.label}>
                {b.label}
                <br />
                {compact(b.amount)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {grid.map((row) => (
            <TrialRow key={row.gross} row={row} options={props} />
          ))}
        </tbody>
      </table>
      {trial && (
        <>
          <TrialWithdrawals trial={trial} />
          <WithdrawalPanel trial={trial} />
        </>
      )}
    </div>
  );
}

function BreakChoices({
  analysis,
  plan,
  role,
  open,
}: Omit<ResultProps, "budgets">) {
  return (
    <div className="flex flex-wrap gap-2">
      {analysis.breaks.map(({ time, date }) => (
        <Button
          type="button"
          key={time}
          disabled={!date}
          size="sm"
          variant={time === role.breakMonths ? "secondary" : "outline"}
          onClick={() =>
            date &&
            open(
              workTrial(
                plan,
                { ...role, breakMonths: time },
                analysis.net,
                plan.facts.annualSpending,
                date,
              ),
            )
          }
        >
          {time} mo off · {monthLabel(date)}
        </Button>
      ))}
    </div>
  );
}
