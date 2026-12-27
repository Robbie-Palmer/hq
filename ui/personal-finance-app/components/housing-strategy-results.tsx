import type { ReactNode } from "react";
import type {
  HousingPlanningPosition,
  HousingStrategyKind,
  HousingStrategyOutcome,
} from "@/personal-finance-app/domain";
import { HOUSING_STRATEGY_LABELS } from "./housing-strategy-assumptions";
import { HousingValueDisclosure } from "./housing-value-disclosure";
import { PlanningComparisonBars } from "./planning-comparison-bars";

type Formatters = {
  money: (value: number) => string;
  fiDate: (value: string | null) => string;
};

function ExpandableTable({
  children,
  label,
}: Readonly<{ children: ReactNode; label: string }>) {
  return (
    <details className="rounded-md border p-4">
      <summary className="cursor-pointer text-sm font-medium">{label}</summary>
      <div className="mt-4 overflow-x-auto rounded-md border">{children}</div>
    </details>
  );
}

function HousingTableHeader({
  columns,
}: Readonly<{
  columns: readonly { label: string; align?: "right" }[];
}>) {
  return (
    <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
      <tr>
        {columns.map(({ align, label }) => (
          <th
            className={`px-3 py-2 font-medium${align === "right" ? " text-right" : ""}`}
            key={label}
          >
            {label}
          </th>
        ))}
      </tr>
    </thead>
  );
}

export function HousingPositionSummary({
  position,
  money,
}: Readonly<{
  position: HousingPlanningPosition;
  money: Formatters["money"];
}>) {
  const values = [
    ["Selected home value", position.homeValue],
    ["Mortgage balance", position.mortgageBalance],
    ["Total home equity", position.homeEquity],
    ["Non-housing portfolio", position.withdrawalCapital],
  ] as const;
  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {values.map(([label, value]) => (
          <div className="rounded-md border p-3" key={label}>
            <p className="text-xs text-muted-foreground">{label}</p>
            <p className="mt-1 font-semibold">{money(value)}</p>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        The non-housing portfolio is cash and investments, less non-mortgage
        debts. It excludes the house and mortgage shown separately.
      </p>
      {position.homeValueRange != null &&
        position.homeValueRange.lower !== position.homeValueRange.upper && (
          <p className="text-xs text-muted-foreground">
            Current value range {money(position.homeValueRange.lower)} to{" "}
            {money(position.homeValueRange.upper)}. Current equity ranges from{" "}
            {money(position.homeEquityRange?.lower ?? position.homeEquity)} to{" "}
            {money(position.homeEquityRange?.upper ?? position.homeEquity)}.
          </p>
        )}
      {(position.valuationBasis?.length ?? 0) > 0 && (
        <details className="rounded-md border p-3">
          <summary className="cursor-pointer text-sm font-medium">
            Property value used by these decisions
          </summary>
          <div className="mt-3 grid gap-2">
            {position.valuationBasis?.map((value) => (
              <HousingValueDisclosure key={value.id} value={value} compact />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

type HousingStrategyRow = {
  kind: HousingStrategyKind;
  outcome: HousingStrategyOutcome;
  missingInput: string | null;
};

function HousingComparisonRow({
  row,
  money,
  fiDate,
}: Readonly<{ row: HousingStrategyRow }> & Formatters) {
  const { missingInput, outcome } = row;
  const totalRange = outcome.valuationSensitivity.totalNetWorth;
  return (
    <tr className="border-t">
      <th
        scope="row"
        className="whitespace-nowrap px-3 py-3 text-left font-medium"
      >
        {outcome.label}
      </th>
      <td className="px-3 py-3 text-right">
        <span>{money(outcome.totalNetWorth)}</span>
        {totalRange.lower !== totalRange.upper && (
          <span className="block text-xs text-muted-foreground">
            {money(totalRange.lower)} to {money(totalRange.upper)}
          </span>
        )}
      </td>
      <td className="px-3 py-3 text-right">
        {money(outcome.withdrawalCapital)}
      </td>
      <td className="px-3 py-3 text-right">
        {missingInput ??
          (outcome.annualSpendingAtStart == null
            ? "Add current mortgage terms"
            : money(outcome.annualSpendingAtStart))}
      </td>
      <td className="px-3 py-3 text-right">
        {missingInput ?? money(outcome.annualExpenditure)}
      </td>
      <td className="whitespace-nowrap px-3 py-3">
        {missingInput ??
          (outcome.fundingShortfall
            ? "Check funding"
            : fiDate(outcome.projectedFiDate))}
      </td>
    </tr>
  );
}

function HousingComparisonTable({
  rows,
  money,
  fiDate,
}: Readonly<{ rows: HousingStrategyRow[] }> & Formatters) {
  return (
    <ExpandableTable label="Housing comparison figures">
      <table
        className="w-full min-w-[680px] text-sm"
        aria-label="Housing strategy comparison"
      >
        <HousingTableHeader
          columns={[
            { label: "Strategy" },
            { label: "Net worth after transaction", align: "right" },
            { label: "Available capital", align: "right" },
            { label: "Annual spending", align: "right" },
            { label: "FI spending / yr", align: "right" },
            { label: "Projected FI" },
          ]}
        />
        <tbody>
          {rows.map((row) => (
            <HousingComparisonRow
              key={row.kind}
              row={row}
              money={money}
              fiDate={fiDate}
            />
          ))}
        </tbody>
      </table>
    </ExpandableTable>
  );
}

export function HousingStrategySummary({
  rows,
  money,
  fiDate,
}: Readonly<
  {
    rows: HousingStrategyRow[];
  } & Formatters
>) {
  return (
    <div className="space-y-3">
      <PlanningComparisonBars
        label="Housing options"
        items={rows}
        description="Annual spending uses costs at the start of each option. Net worth uses today's values and includes sale price differences and one-off costs."
        identify={(row) => row.kind}
        describe={(row) => HOUSING_STRATEGY_LABELS[row.kind]}
        missingValue={(row, metricLabel) => {
          if (
            metricLabel === "Available capital" &&
            row.outcome.fundingShortfall
          )
            return "Check funding";
          if (row.missingInput != null) return row.missingInput;
          if (row.outcome.annualSpendingAtStart == null)
            return "Add current mortgage terms";
          return "Unavailable";
        }}
        metrics={[
          {
            label: "Annual spending",
            value: (row: HousingStrategyRow) =>
              row.missingInput == null
                ? row.outcome.annualSpendingAtStart
                : null,
            format: money,
          },
          {
            label: "Available capital",
            value: (row: HousingStrategyRow) =>
              row.outcome.fundingShortfall
                ? null
                : row.outcome.withdrawalCapital,
            format: money,
          },
          {
            label: "Net worth after transaction",
            value: (row: HousingStrategyRow) => row.outcome.totalNetWorth,
            format: money,
          },
        ]}
      />
      <HousingComparisonTable rows={rows} money={money} fiDate={fiDate} />
    </div>
  );
}

export function HousingWarnings({
  warnings,
}: Readonly<{ warnings: string[] }>) {
  if (warnings.length === 0) return null;
  return (
    <div
      role="alert"
      className="rounded-md border border-destructive/50 p-3 text-sm"
    >
      {warnings.map((warning) => (
        <p key={warning}>{warning}</p>
      ))}
    </div>
  );
}

export function HousingCalculatedMeasures({
  outcomes,
  money,
  fiDate,
}: Readonly<
  {
    outcomes: HousingStrategyOutcome[];
  } & Formatters
>) {
  const moneyColumns = [
    ["Sale", "salePrice"],
    ["Mortgage settlement", "mortgageSettlement"],
    ["Transaction costs", "transactionCosts"],
    ["Taxes / fees", "taxesAndFees"],
    ["Replacement home", "replacementHousingCost"],
    ["Rent / yr", "annualRent"],
    ["Ownership / yr", "annualOwnershipCost"],
    ["Borrowing / yr", "annualBorrowingCost"],
    ["Negative equity on sale", "negativeEquity"],
    ["Cash needed", "cashRequired"],
    ["Released", "releasedCapital"],
    ["Retained", "retainedEquity"],
    ["Net worth", "totalNetWorth"],
    ["Withdrawal capital", "withdrawalCapital"],
    ["FI spending / yr", "annualExpenditure"],
    ["FI target", "fiTarget"],
  ] as const;
  return (
    <ExpandableTable label="All calculated measures">
      <table
        className="w-full min-w-[1500px] text-sm"
        aria-label="Housing strategy calculated measures"
      >
        <HousingTableHeader
          columns={[
            { label: "Strategy" },
            ...moneyColumns.map(([label]) => ({
              label,
              align: "right" as const,
            })),
            { label: "Projected FI" },
          ]}
        />
        <tbody>
          {outcomes.map((outcome) => (
            <tr className="border-t" key={outcome.kind}>
              <th
                scope="row"
                className="whitespace-nowrap px-3 py-2 text-left font-medium"
              >
                {outcome.label}
              </th>
              {moneyColumns.map(([, field]) => (
                <td className="px-3 py-2 text-right" key={field}>
                  {money(outcome[field])}
                </td>
              ))}
              <td className="whitespace-nowrap px-3 py-2">
                {outcome.fundingShortfall
                  ? "Check funding"
                  : fiDate(outcome.projectedFiDate)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ExpandableTable>
  );
}

export function HousingTimelines({
  outcomes,
}: Readonly<{ outcomes: HousingStrategyOutcome[] }>) {
  return (
    <ExpandableTable label="Housing timelines">
      <table className="w-full min-w-[680px] text-sm">
        <HousingTableHeader
          columns={[
            { label: "Strategy" },
            { label: "From" },
            { label: "Until" },
            { label: "Housing" },
          ]}
        />
        <tbody>
          {outcomes.flatMap((outcome) =>
            outcome.timeline.map((phase, index) => (
              <tr
                className="border-t"
                key={`${outcome.kind}:${phase.startDate}:${phase.housingState}`}
              >
                <th
                  scope="row"
                  className="whitespace-nowrap px-3 py-3 text-left font-medium"
                >
                  {index === 0 ? outcome.label : ""}
                </th>
                <td className="whitespace-nowrap px-3 py-3">
                  {phase.startDate}
                </td>
                <td className="whitespace-nowrap px-3 py-3">
                  {phase.endDate ?? "Ongoing"}
                </td>
                <td className="px-3 py-3">{phase.housingState}</td>
              </tr>
            )),
          )}
        </tbody>
      </table>
    </ExpandableTable>
  );
}
