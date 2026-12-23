import {
  ruleDataset,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { Output } from "../domain/comparisonTasks";
import {
  remainingIsaRoom,
  type SavingChoice,
} from "../domain/savingAllocation";
import { sacrificeQuote } from "../domain/savingTradeoffs";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import type { SavingProps } from "./saving-panel";
import {
  Amount,
  compact,
  fieldGrid,
  gbp,
  monthLabel,
  selection,
} from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

const destinations = {
  isa: "ISA",
  taxable: "Taxable",
  pension: "Pension",
  debt: "Mortgage",
} as const;

type SavingRow = Output<"saving">[number];
function useSavingTrial({ plan, pay }: SavingProps) {
  const details = useAssetTracker((t) => t.accountDetails);
  const accounts = useAssetTracker((t) => t.householdAccounts);
  const scope = useAssetTracker((t) => t.household.activeScope.kind);
  const owned = (id: string, allowShared: boolean) => {
    const owner = accounts.find((a) => a.id === id)?.ownership;
    if (!owner) return false;
    return owner.kind === "personal"
      ? owner.memberId === pay?.id
      : allowShared &&
          owner.shares.some((s) => s.memberId === pay.id && s.share > 0);
  };
  const tax = useAssetTracker((t) => t.taxEstimate);
  const profile = useAssetTracker((t) =>
    t.taxPosition?.profiles.find((p) => p.memberId === pay?.id),
  );
  const date = todayIsoDate();
  const allowances =
    tax?.taxYear === ukTaxYearForDate(date)
      ? tax.people.find((p) => p.memberId === pay?.id)?.allowances
      : undefined;
  const [gross, setGross] = useState(
    pay?.annualGrossSalary ?? pay?.annualRecordedGrossPay ?? 0,
  );
  const [employee, setEmployee] = useState(pay?.annualEmployeePension ?? 0);
  const [employer, setEmployer] = useState(pay.annualEmployerPension ?? 0);
  const [match, setMatch] = useState<number>();
  const [isaUsed, setIsaUsed] = useState(
    (allowances?.isaContributionsPence ?? 0) / 100,
  );
  const [extra, setExtra] = useState(1000);
  const cash = plan.accounts.filter(
    (a) => a.kind === "cash" && owned(a.id, true),
  );
  const [selected, setSelected] = useState("");
  const source = cash.find((a) => a.id === selected)?.id ?? cash[0]?.id ?? "";
  const comparison = useComparison(plan, "saving");
  if (!pay.jurisdiction)
    return { error: "Set the member’s UK tax region first." } as const;
  if (profile?.flexiblyAccessedPension)
    return {
      error: "Flexible pension access needs a separate allowance check.",
    } as const;
  const offer = {
    date,
    gross,
    jurisdiction: pay.jurisdiction,
    employee,
    employer,
    annualPensionablePayPence: pay.annualPensionablePayPence,
    employeeBasis: pay.employeeBasis,
    pensionPayPeriod: pay.pensionPayPeriod,
    employerMatch: (match ?? 0) / 100,
    policy:
      match == null && pay.employerPolicy?.kind !== "unknown"
        ? pay.employerPolicy
        : undefined,
    isaUsed,
  };
  const inRange = [gross, employee, employer, extra, isaUsed].every(
    (v) => v >= 0 && v <= 10_000_000,
  );
  const quote =
    inRange && extra > 0 && employee + extra < gross && (match ?? 0) <= 100
      ? sacrificeQuote(offer, extra)
      : null;
  const series = !quote
    ? []
    : Array.from({ length: 9 }, (_, i) => {
        const time = Math.round((extra * i) / 4);
        const point = sacrificeQuote(offer, time);
        return { time, cost: point?.cost, pension: point?.pension };
      });
  const compare = () => {
    if (!quote || !source || quote.cost <= 0 || comparison.pending) return;
    void comparison.run({
      plan,
      cashId: source,
      quote,
      choices: Object.entries(destinations).flatMap<SavingChoice>(
        ([kind, label]) => {
          const options = plan.accounts.filter(
            (a) =>
              a.kind === kind &&
              !a.excludeFromSurplus &&
              (kind !== "pension" || plan.pensionIds.includes(a.id)) &&
              (kind !== "debt" ||
                details.some(
                  (d) => d.id === a.id && d.assetType === "mortgage",
                )) &&
              owned(a.id, kind === "debt" && scope === "household"),
          );
          if (!options.length) return [{ label }];
          return options.map((account): SavingChoice => {
            const loan = details.find((d) => d.id === account.id);
            return {
              label: `${label} · ${account.name}`,
              accountId: account.id,
              loan: loan?.mortgageTerms
                ? {
                    mortgageTerms: loan.mortgageTerms,
                    expectedAnnualReturn: loan.expectedAnnualReturn,
                    expectedReturnChanges: loan.expectedReturnChanges,
                  }
                : undefined,
            };
          });
        },
      ),
    });
  };
  return {
    pay,
    quote,
    plan,
    series,
    compare,
    extra,
    setExtra,
    policy: offer.policy,
    match,
    setMatch,
    isaUsed,
    setIsaUsed,
    source,
    setSelected,
    cash,
    gross,
    setGross,
    employee,
    setEmployee,
    employer,
    setEmployer,
    comparison,
    date,
  };
}
type SavingModel = Exclude<
  ReturnType<typeof useSavingTrial>,
  { error: string }
>;
function SavingInputs({ model }: Readonly<{ model: SavingModel }>) {
  const {
    extra,
    setExtra,
    match,
    setMatch,
    isaUsed,
    setIsaUsed,
    source,
    setSelected,
    cash,
  } = model;
  return (
    <div className={fieldGrid}>
      <Amount
        label="Extra gross sacrifice (£)"
        value={extra}
        onChange={setExtra}
      />
      {model.policy ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            model.comparison.reset();
            setMatch(0);
          }}
        >
          Override salary match policy
        </Button>
      ) : (
        <Amount
          label="Employer match on extra (%)"
          max={100}
          value={match ?? 0}
          onChange={setMatch}
        />
      )}
      <Amount
        label="Other ISA subscriptions to date (£)"
        value={isaUsed}
        onChange={setIsaUsed}
      />
      <select
        aria-label="Cash used for comparison"
        className={selection}
        value={source}
        onChange={(e) => setSelected(e.target.value)}
      >
        {cash.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} · {gbp(a.balance)}
          </option>
        ))}
      </select>
    </div>
  );
}
function SavingPayroll({ model }: Readonly<{ model: SavingModel }>) {
  const { pay, gross, setGross, employee, setEmployee, employer, setEmployer } =
    model;
  return (
    <details open={!pay.annualGrossSalary}>
      <summary className="cursor-pointer">
        Annual pay and pension before extra sacrifice
      </summary>
      <div className={fieldGrid}>
        <Amount label="Gross salary (£)" value={gross} onChange={setGross} />
        <Amount
          label="Current salary sacrifice (£)"
          value={employee}
          onChange={setEmployee}
        />
        <Amount
          label="Employer pension (£)"
          value={employer}
          onChange={setEmployer}
        />
      </div>
    </details>
  );
}
function SavingChart({ model }: Readonly<{ model: SavingModel }>) {
  const { series, extra, quote } = model;
  if (!quote || extra <= 0) return null;
  return (
    <>
      <h4>Extra gross sacrifice vs take-home cost and pension increase</h4>
      <PlanningSeriesChart
        data={series}
        label="Take-home cost and pension uplift at each extra salary sacrifice"
        series={[
          {
            id: "cost",
            label: "Take-home cost",
            color: planningSeriesColor(0),
          },
          {
            id: "pension",
            label: "Pension increase",
            color: planningSeriesColor(1),
          },
        ]}
        timeLabel={compact}
        formatValue={compact}
        formatTooltipValue={gbp}
        selected={extra}
      />
      <p className="text-xs text-muted-foreground">
        Payroll and allowance rules {ruleDataset.datasetVersion} ·{" "}
        {quote.isaRule} · {quote.pensionRule}. Assumes salary sacrifice, one
        salary, no other pension inputs or carry forward. Check the ISA total
        and employer terms.
      </p>
    </>
  );
}
function SavingQuote({ model }: Readonly<{ model: SavingModel }>) {
  const { quote, date } = model;
  if (!quote)
    return (
      <output className="block">
        Check gross pay, total sacrifice and the availability of reviewed rules
        for {ukTaxYearForDate(date)}.
      </output>
    );
  return (
    <>
      <p aria-live="polite">
        <strong>
          {gbp(quote.cost)} less take-home · {gbp(quote.pension)} more pension
        </strong>{" "}
        including employer match
      </p>
      <p>
        {quote.taxYear} · ISA headroom{" "}
        {gbp(remainingIsaRoom(model.plan, quote))} after planned deposits ·{" "}
        {quote.taper ? "Tapered pension" : "Pension"} headroom{" "}
        {gbp(quote.pensionRoom)} after sacrifice
      </p>
      <SavingChart model={model} />
    </>
  );
}
export function SavingOptions({ plan, pay }: SavingProps) {
  const model = useSavingTrial({ plan, pay });
  if ("error" in model) return <p>{model.error}</p>;
  const { comparison, compare, quote, extra, gross, cash } = model;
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
        <SavingInputs model={model} />
        <SavingPayroll model={model} />
        <SavingQuote model={model} />
        <p className="text-xs text-muted-foreground">
          A one-off deposit at the opening valuation ({plan.startDate}), using
          current payroll rules. Each option uses the same cash as the drop in
          annual take-home. Future pay stays unchanged. Mortgages recalculate
          payments over the remaining term, allowing for scheduled overpayments.
          After-tax wealth applies the plan’s flat rates and fees even to
          restricted assets.
        </p>
        {cash.length === 0 ? (
          <p>Add a cash account to compare where to save.</p>
        ) : (
          <Button
            size="sm"
            type="submit"
            disabled={
              comparison.pending ||
              !quote ||
              !extra ||
              !gross ||
              !model.source ||
              quote.cost <= 0
            }
          >
            Compare at {monthLabel(plan.retirementDate)}
          </Button>
        )}
      </form>
      {comparison.pending && (
        <Button type="button" variant="outline" onClick={comparison.reset}>
          Cancel
        </Button>
      )}
      {comparison.status && (
        <output className="block">{comparison.status}</output>
      )}
      <SavingResults rows={comparison.result} />
    </div>
  );
}

function SavingResults({ rows }: Readonly<{ rows?: SavingRow[] }>) {
  if (!rows) return null;
  return (
    <div className="grid gap-2 sm:grid-cols-2" aria-live="polite">
      {rows.map(({ label, value }, i) => (
        <div key={`${label}-${i}`} className="rounded-md bg-muted/50 p-3">
          <p className="font-medium">{label}</p>
          {typeof value === "string" ? (
            <p>{value}</p>
          ) : (
            <>
              <p>
                {gbp(value.amount)} added · Earliest retirement{" "}
                {monthLabel(value.earliest)}
              </p>
              <p>
                {gbp(value.accessible)} accessible · {gbp(value.pension)} locked
                pension
              </p>
              <p>
                {gbp(value.debt)} debt · {gbp(value.afterTax)} after-tax wealth
              </p>
              <p>
                {value.shortfall
                  ? `First gap ${monthLabel(value.shortfall.date)} · ${gbp(value.shortfall.shortfall)}`
                  : "No shortfall"}
              </p>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
