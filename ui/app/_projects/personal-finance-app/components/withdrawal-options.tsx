"use client";

import { canDraw, type HouseholdPlan } from "finance-portfolio";
import {
  ruleDataset,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { retirementStatementPlan } from "../domain/retirementCapital";
import type { RetirementProjectionRangeComparison } from "../domain/retirementProjectionRange";
import type { compareWithdrawals } from "../domain/withdrawalComparison";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import {
  Amount,
  compact,
  fieldGrid,
  gbp,
  monthLabel,
  selection,
} from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Run = ReturnType<typeof compareWithdrawals>[number];

const labels = ["Current order", "Trial order"];
type WithdrawalView = Readonly<{ plan: HouseholdPlan; results: Run[] }>;
function DrawTotals({ plan, results }: WithdrawalView) {
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2" aria-live="polite">
        {results.map((result, i) => (
          <div key={labels[i]} className="rounded-md bg-muted/50 p-3">
            <p className="font-medium">
              {labels[i]} · {gbp(result.tax)} withdrawal tax
            </p>
            <p>
              {gbp(result.fees)} withdrawal fees · {gbp(result.remaining)} net
              worth in {monthLabel(plan.endDate)}
            </p>
            <p>
              {result.shortfall
                ? `First gap ${gbp(result.shortfall.shortfall)} in ${monthLabel(result.shortfall.date)}`
                : "No shortfall"}
            </p>
          </div>
        ))}
      </div>
      {results.some((r) => r.usedFallback) && (
        <p>
          Missing owner, tax region or rules. Affected pensions use their flat
          rates.
        </p>
      )}
    </>
  );
}
function CumulativeTax({ results }: Readonly<{ results: Run[] }>) {
  const data = Array.from(
    new Set(results.flatMap((r) => r.rows.map((row) => row.year))),
  )
    .sort((a, b) => a.localeCompare(b))
    .map((y, i) => ({
      time: i,
      year: y,
      ...Object.fromEntries(
        results.map((result, j) => [
          `tax${j}`,
          result.rows.reduce(
            (total, row) => total + (row.year <= y ? row.tax : 0),
            0,
          ),
        ]),
      ),
    }));
  if (data.length < 2) return null;
  return (
    <>
      <h4>Cumulative withdrawal tax</h4>
      <PlanningSeriesChart
        data={data.map(({ year: _, ...d }) => d)}
        series={labels.map((label, i) => ({
          id: `tax${i}`,
          label,
          color: planningSeriesColor(i),
        }))}
        label="Total tax on withdrawals by UK tax year"
        timeLabel={(i) => data[i]?.year ?? ""}
        formatValue={compact}
        formatTooltipValue={gbp}
      />
    </>
  );
}
function AccountDraws({
  plan,
  rows,
}: Readonly<{
  plan: HouseholdPlan;
  rows: Run["rows"];
}>) {
  const {
    household: { members },
  } = useAssetTracker(selectOwnerInfo);
  if (!rows.length) return <p>No withdrawals during this plan.</p>;
  return (
    <div className="divide-y">
      {rows.map((row) => (
        <div
          className="grid gap-1 py-2 sm:grid-cols-[1fr_2fr]"
          key={JSON.stringify([row.memberId, row.accountId])}
        >
          <p>
            {plan.accounts.find((a) => a.id === row.accountId)?.name} ·{" "}
            {members.find((m) => m.id === row.memberId)?.displayName ??
              "Unknown owner"}
          </p>
          <dl className="grid grid-cols-2 gap-1 text-xs tabular-nums sm:grid-cols-4">
            {Object.entries({
              Gross: row.gross,
              Tax: row.tax,
              Fees: row.fee,
              Net: row.net,
            }).map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd>
                  {value.toLocaleString("en-GB", {
                    style: "currency",
                    currency: "GBP",
                  })}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}
function WithdrawalLedger({ plan, results }: WithdrawalView) {
  const [selected, setSelected] = useState(1);
  const [year, setYear] = useState("");
  const run = results[selected];
  const years = [...new Set(run?.rows.map((r) => r.year))].sort((a, b) =>
    a.localeCompare(b),
  );
  const current = years.includes(year)
    ? year
    : (years.find((y) => y >= ukTaxYearForDate(plan.retirementDate)) ??
      years[0]);
  const rows = run?.rows.filter((row) => row.year === current) ?? [];
  return (
    <div className="space-y-3">
      <DrawTotals plan={plan} results={results} />
      <CumulativeTax results={results} />
      <div className="flex flex-wrap gap-2">
        <select
          className={selection}
          aria-label="Show withdrawal ledger for"
          value={selected}
          onChange={(e) => setSelected(Number(e.target.value))}
        >
          {labels.map((name, i) => (
            <option key={name} value={i}>
              {name}
            </option>
          ))}
        </select>
        {years.length > 0 && (
          <select
            className={selection}
            aria-label="Withdrawal tax year"
            value={current}
            onChange={(e) => setYear(e.target.value)}
          >
            {years.map((y) => (
              <option key={y}>{y}</option>
            ))}
          </select>
        )}
      </div>
      <AccountDraws plan={plan} rows={rows} />
    </div>
  );
}

const selectOwnerInfo = selectAssetTrackerFields(
  "householdAccounts",
  "household",
  "employmentPayReferences",
);

function useDrawComparison(plan: HouseholdPlan) {
  const {
    householdAccounts: accounts,
    employmentPayReferences: people,
    household,
  } = useAssetTracker(selectOwnerInfo);
  const scope = household.activeScope;
  const source = useMemo(
    () => ({ plan, accounts, people, scope }),
    [plan, accounts, people, scope],
  );
  const [first, setFirst] = useState("");
  const [bands, setBands] = useState(false);
  const [income, setIncome] = useState<Record<string, Record<string, number>>>(
    {},
  );
  const comparison = useComparison(source, "withdrawals");
  const [selectedYear, setSelectedYear] = useState("");
  const [rates, setRates] = useState<Record<string, number>>({});
  const from = Number(ukTaxYearForDate(plan.startDate).slice(0, 4));
  const years = Array.from(
    { length: Number(ukTaxYearForDate(plan.endDate).slice(0, 4)) - from + 1 },
    (_, i) => ukTaxYearForDate(`${from + i}-07-01`),
  );
  const retirementYear = ukTaxYearForDate(plan.retirementDate);
  const year = years.includes(selectedYear)
    ? selectedYear
    : (years.find((y) => y >= retirementYear) ??
      years.at(-1) ??
      retirementYear);
  const available = plan.accounts.filter((a) => canDraw(a, plan.endDate));
  const original = Array.from(
    new Set([...plan.withdrawalOrder, ...available.map((a) => a.id)]),
  );
  const choice = available.some((a) => a.id === first) ? first : "";
  const date = todayIsoDate();
  const compare = () => {
    const ownership = Object.fromEntries(
      accounts.map((a) => [
        a.id,
        scope.kind === "member"
          ? { kind: "personal" as const, memberId: scope.memberId }
          : a.ownership,
      ]),
    );
    const options = {
      ownership,
      people: people.map((p) => ({
        memberId: p.id,
        jurisdiction: p.jurisdiction ?? undefined,
        income: income[p.id],
      })),
      freezeBandsAt: bands ? date : undefined,
    };
    const base = {
      ...plan,
      accounts: plan.accounts.map((a) => ({
        ...a,
        taxRate: a.fundTax ? 0 : (rates[a.id] ?? a.taxRate),
      })),
      preRetirementOrder: plan.preRetirementOrder ?? original,
    };
    const alt = choice
      ? [choice, ...original.filter((id) => id !== choice)]
      : [...original].reverse();
    void comparison.run({ base, alt, options });
  };
  return {
    original,
    first: choice,
    setFirst,
    bands,
    setBands,
    income,
    setIncome,
    year,
    setYear: setSelectedYear,
    years,
    rates,
    setRates,
    available,
    people,
    date,
    comparison,
    compare,
  };
}
type DrawModel = ReturnType<typeof useDrawComparison>;
function DrawOrder({ model }: Readonly<{ model: DrawModel }>) {
  const { original, first, setFirst, bands, setBands, date, available } = model;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Trial withdrawal order from retirement"
          className={selection}
          value={first}
          onChange={(e) => setFirst(e.target.value)}
        >
          <option value="">Reverse order at retirement</option>
          {available.map((a) => (
            <option key={a.id} value={a.id}>
              First · {a.name}
            </option>
          ))}
        </select>
        <select
          className={selection}
          aria-label="Pension withdrawal tax"
          value={bands ? "bands" : "flat"}
          onChange={(e) => setBands(e.target.value === "bands")}
        >
          <option value="flat">Flat pension rates</option>
          <option value="bands">
            Freeze {ukTaxYearForDate(date)} income tax bands
          </option>
        </select>
      </div>
      <p>
        Current order ·{" "}
        {original
          .map((id) => available.find((a) => a.id === id)?.name)
          .filter(Boolean)
          .join(" → ") || "No accessible accounts"}
      </p>
    </>
  );
}
function YearlyIncome({ model }: Readonly<{ model: DrawModel }>) {
  const { year, setYear, years, people, income, setIncome } = model;
  return (
    <>
      <p className="my-2 text-xs">
        Other taxable income already in the plan, including pay before retiring.
        Sets the bands used each year. Blank years assume zero. This does not
        add cash.
      </p>
      <div className={fieldGrid}>
        <select
          className={selection}
          value={year}
          onChange={(e) => setYear(e.target.value)}
          aria-label="Other taxable income year"
        >
          {years.map((y) => (
            <option key={y}>{y}</option>
          ))}
        </select>
        {people.map((p) => (
          <Amount
            key={p.id}
            label={`${p.displayName} (£/yr)`}
            value={income[p.id]?.[year] ?? 0}
            onChange={(value) =>
              setIncome({
                ...income,
                [p.id]: { ...income[p.id], [year]: value },
              })
            }
          />
        ))}
      </div>
    </>
  );
}
function DrawRates({ model }: Readonly<{ model: DrawModel }>) {
  const { available, rates, setRates, bands } = model;
  return (
    <details>
      <summary className="cursor-pointer">
        Flat tax rates and other taxable income
      </summary>
      <div className={fieldGrid}>
        {available
          .filter(
            (a) => !a.fundTax && (a.kind === "taxable" || a.kind === "pension"),
          )
          .map((a) => (
            <Amount
              key={a.id}
              label={`${a.name} · tax %`}
              value={Number(((rates[a.id] ?? a.taxRate) * 100).toFixed(2))}
              max={Math.max(0, 99 - a.feeRate * 100)}
              onChange={(value) => setRates({ ...rates, [a.id]: value / 100 })}
            />
          ))}
      </div>
      {bands && <YearlyIncome model={model} />}
    </details>
  );
}

function WithdrawalOptions({ plan }: Readonly<{ plan: HouseholdPlan }>) {
  const model = useDrawComparison(plan);
  const { comparison, compare, bands, date } = model;
  return (
    <div className="space-y-3">
      <form
        className="space-y-3"
        onChange={comparison.reset}
        onSubmit={(e) => {
          e.preventDefault();
          compare();
        }}
      >
        <DrawOrder model={model} />
        <DrawRates model={model} />
        <p className="text-xs text-muted-foreground">
          The trial changes the order from retirement. Access dates and named
          payment accounts still apply. Both totals include earlier withdrawals.
          Taxable accounts use flat rates on gross withdrawals.{" "}
          {bands
            ? `Pension draws are fully taxable, using ${ukTaxYearForDate(date)} bands fixed in pounds across all years. No tax-free lump sum. Rules ${ruleDataset.datasetVersion}.`
            : "Pension accounts use flat withdrawal rates."}{" "}
          Future rules can change.
        </p>
        {comparison.pending && typeof Worker !== "undefined" ? (
          <Button
            key="cancel"
            type="button"
            size="sm"
            variant="outline"
            onClick={comparison.reset}
          >
            Cancel
          </Button>
        ) : (
          <Button
            key="compare"
            type="submit"
            size="sm"
            disabled={comparison.pending}
          >
            Compare withdrawals
          </Button>
        )}
      </form>
      <output aria-label="Withdrawal comparison">{comparison.status}</output>
      {comparison.result && (
        <WithdrawalLedger plan={plan} results={comparison.result} />
      )}
    </div>
  );
}

type Panel = Readonly<
  | { trial: HouseholdPlan }
  | {
      comparison: Pick<
        RetirementProjectionRangeComparison,
        "centralForecast" | "workChangeDate"
      >;
    }
>;

export function WithdrawalPanel(props: Panel) {
  const [open, setOpen] = useState(false);
  const trial = "trial" in props ? props.trial : undefined;
  const comparison = "comparison" in props ? props.comparison : undefined;
  const plan = useMemo(() => {
    if (!open || !comparison) return trial;
    return {
      ...retirementStatementPlan(comparison.centralForecast.scenario),
      retirementDate: comparison.workChangeDate,
    };
  }, [open, trial, comparison]);
  return (
    <details
      className="min-w-0 space-y-3 text-sm"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {trial
          ? "Compare withdrawal orders for this trial"
          : "Compare withdrawal orders and tax"}
      </summary>
      {open && plan && <WithdrawalOptions plan={plan} />}
    </details>
  );
}
