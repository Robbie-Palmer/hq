"use client";

import { differenceInCalendarMonths, format, parseISO } from "date-fns";
import { useId } from "react";
import type { Currency } from "@/app/_projects/personal-finance-app/domain/currency";
import type { JobMoveScenarioComparison } from "@/app/_projects/personal-finance-app/domain/jobMoveScenario";
import { formatCurrency } from "@/app/_projects/personal-finance-app/lib";
import { Input } from "@/components/ui/input";

function month(date: string | null): string {
  return date == null
    ? "No date in forecast"
    : format(parseISO(date), "MMM yyyy");
}

type JobMoveFiViewProps = Readonly<{
  comparison: JobMoveScenarioComparison;
  currency: Currency;
  retirementDate: string;
  comparisonStartDate: string;
  onRetirementDateChange: (date: string) => void;
}>;

type FiComparison = NonNullable<JobMoveScenarioComparison["fiComparison"]>;

function milestoneChange(from: string | null, to: string | null) {
  if (!from || !to) return null;
  const diff = differenceInCalendarMonths(parseISO(to), parseISO(from));
  if (!diff) return "Unchanged";
  return `${Math.abs(diff)} mo ${diff < 0 ? "earlier" : "later"}`;
}

function milestoneRows(fiComparison: FiComparison) {
  const { currentPath, jobScenario } = fiComparison;
  const showCoast = fiComparison.retirementDate != null;
  const rows: Array<[string, string, string, (string | null)?]> = [
    [
      "Full FI",
      month(currentPath.fullFiDate),
      month(jobScenario.fullFiDate),
      milestoneChange(currentPath.fullFiDate, jobScenario.fullFiDate),
    ],
  ];
  if (showCoast) {
    rows.push([
      "Coast FI",
      month(currentPath.coastFiDate),
      month(jobScenario.coastFiDate),
      milestoneChange(currentPath.coastFiDate, jobScenario.coastFiDate),
    ]);
  }
  if (currentPath.fundingGapDate || jobScenario.fundingGapDate) {
    rows.push([
      "First borrowing needed",
      currentPath.fundingGapDate
        ? month(currentPath.fundingGapDate)
        : "None in forecast",
      jobScenario.fundingGapDate
        ? month(jobScenario.fundingGapDate)
        : "None in forecast",
    ]);
  }

  return rows;
}

function MilestoneTable({
  fiComparison,
}: Readonly<{ fiComparison: FiComparison }>) {
  const rows = milestoneRows(fiComparison);
  return (
    <table className="w-full table-fixed text-left text-sm">
      <thead className="border-b text-xs text-muted-foreground">
        <tr>
          <th scope="col" className="py-1.5 font-normal">
            Milestone
          </th>
          <th scope="col" className="py-1.5 font-normal">
            Current path
          </th>
          <th scope="col" className="py-1.5 font-normal">
            Job scenario
          </th>
        </tr>
      </thead>
      <tbody className="divide-y">
        {rows.map(([label, baseline, scenario, delta]) => (
          <tr key={label}>
            <th scope="row" className="py-1.5 pr-2 font-medium">
              {label}
            </th>
            <td className="py-1.5 pr-2 tabular-nums">{baseline}</td>
            <td className="py-1.5 tabular-nums">
              {scenario}{" "}
              {delta && (
                <span className="block text-xs text-muted-foreground">
                  {delta}
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MissingJobInputs() {
  return (
    <section
      className="space-y-1 rounded-md border p-3"
      aria-label="Financial independence comparison"
    >
      <h4 className="text-sm font-medium">Financial independence</h4>
      <p className="text-xs text-muted-foreground">
        Add spending and account balances to compare FI dates.
      </p>
    </section>
  );
}

export function JobMoveFiView({
  comparison,
  currency,
  retirementDate,
  comparisonStartDate,
  onRetirementDateChange,
}: JobMoveFiViewProps) {
  const id = useId();
  const { fiComparison, financialIndependenceTarget } = comparison;
  if (fiComparison == null || financialIndependenceTarget == null) {
    return <MissingJobInputs />;
  }

  const { throughDate } = fiComparison;
  const showCoast = fiComparison.retirementDate != null;
  return (
    <section
      className="space-y-3 rounded-md border p-3"
      aria-label="Financial independence comparison"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-medium">Financial independence</h4>
          <p className="text-xs text-muted-foreground">
            {formatCurrency(financialIndependenceTarget, currency)} household FI
            target at latest balances. Forecast through {month(throughDate)}.
          </p>
        </div>
        <label htmlFor={id} className="space-y-1 text-xs">
          <span className="block">Retirement date for Coast FI</span>
          <Input
            id={id}
            type="date"
            min={comparisonStartDate}
            value={retirementDate}
            onChange={(event) => onRetirementDateChange(event.target.value)}
          />
        </label>
      </div>
      <MilestoneTable fiComparison={fiComparison} />
      <p className="text-xs text-muted-foreground">
        Full FI is the first month the portfolio reaches its target and stays
        above it through the forecast.{" "}
        {showCoast
          ? "Coast FI assumes earnings cover regular spending until retirement. The portfolio covers scheduled one-off payments."
          : "Choose a retirement date to compare when you could stop saving and cover spending from earnings."}
      </p>
    </section>
  );
}
