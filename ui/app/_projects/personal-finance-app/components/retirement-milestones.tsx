import { format, parseISO } from "date-fns";
import { Decimal, settle } from "finance-money";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Currency } from "../domain/currency";
import type { MilestoneDates } from "../domain/retirementMilestones";
import type { RetirementStopSearchInput } from "../domain/retirementProjectionRange";
import { activeSpendingBaseline } from "../domain/spendingBaseline";
import { formatAccountCurrency } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { useComparison } from "./use-comparison";

const selectBudgets = selectAssetTrackerFields("spendingBaselines");

function MilestoneResults({ dates }: Readonly<{ dates: MilestoneDates }>) {
  const rows = [
    ["Lean FI", dates.lean],
    ["Full FI", dates.full],
    ["Fat FI", dates.fat],
    [
      "Mortgage-free FI",
      dates.mortgageFree,
      dates.hasMortgage ? "No funded date" : "No mortgage in plan",
    ],
  ] as const;
  return (
    <dl className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
      {rows.map(([name, date, unavailable = "No funded date"]) => (
        <div key={name} className="rounded-md bg-muted/50 p-3">
          <dt>{name}</dt>
          <dd className="font-semibold">
            {date ? format(parseISO(date), "d MMM yyyy") : unavailable}
          </dd>
        </div>
      ))}
    </dl>
  );
}

type Props = Readonly<{ input: RetirementStopSearchInput; currency: Currency }>;

function MilestoneFields({
  currency,
  lean,
  budget,
  pending,
}: Readonly<{
  currency: Currency;
  lean: number;
  budget: number;
  pending: boolean;
}>) {
  const id = useId();
  // A numeric input counts steps from its minimum. Keep it on a penny
  // boundary even if the imported plan has more than two decimal places.
  const minimum = new Decimal(budget)
    .toDecimalPlaces(2, Decimal.ROUND_CEIL)
    .toNumber();
  return (
    <fieldset className="grid gap-3 sm:grid-cols-2" disabled={pending}>
      <label className="grid gap-1" htmlFor={`${id}-lean`}>
        Lean FI · lower budget ({currency}/yr)
        <Input
          id={`${id}-lean`}
          type="number"
          name="lean"
          min={0}
          max={budget}
          step="0.01"
          required
          defaultValue={lean}
        />
      </label>
      <label className="grid gap-1" htmlFor={`${id}-fat`}>
        Fat FI · higher budget ({currency}/yr)
        <Input
          id={`${id}-fat`}
          type="number"
          name="fat"
          min={minimum}
          step="0.01"
          required
          defaultValue={Math.max(minimum, settle(budget * 1.2))}
        />
      </label>
    </fieldset>
  );
}

function MilestoneForm({ input, currency, lean }: Props & { lean: number }) {
  const { result, status, pending, run, reset } = useComparison(input, "stop");
  return (
    <form
      className="space-y-3"
      onChange={reset}
      onSubmit={(event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        void run({
          ...input,
          budgets: {
            lean: Number(values.get("lean")),
            fat: Number(values.get("fat")),
          },
        });
      }}
    >
      <MilestoneFields
        currency={currency}
        lean={lean}
        budget={input.facts.annualSpending}
        pending={pending}
      />
      {pending ? (
        <Button
          key="cancel"
          type="button"
          variant="outline"
          size="sm"
          onClick={reset}
        >
          Cancel
        </Button>
      ) : (
        <Button key="submit" type="submit" variant="outline" size="sm">
          Find milestone dates
        </Button>
      )}
      <output className="block" aria-label="Milestone search">
        {status}
      </output>
      <div aria-live="polite">
        {result?.milestones && <MilestoneResults dates={result.milestones} />}
      </div>
    </form>
  );
}

export function RetirementMilestones({ input, currency }: Props) {
  const { spendingBaselines } = useAssetTracker(selectBudgets);
  const { annualSpending, startDate } = input.facts;
  const baseline = activeSpendingBaseline(spendingBaselines ?? [], startDate);
  const example =
    baseline?.currency === currency && baseline.annualEssentialSpending > 0
      ? baseline.annualEssentialSpending
      : annualSpending * 0.8;
  const maximum = new Decimal(annualSpending)
    .toDecimalPlaces(2, Decimal.ROUND_FLOOR)
    .toNumber();
  const lean = Math.min(maximum, settle(example));
  return (
    <details className="space-y-3 rounded-lg border p-4 text-sm">
      <summary className="cursor-pointer font-medium">
        Compare FIRE milestones
      </summary>
      <p>
        {input.assumption.name} · Compare the earliest dates you can stop work
        and cover every payment through{" "}
        {format(parseISO(input.endDate), "d MMM yyyy")}. Full FI uses your
        planned living costs of{" "}
        {formatAccountCurrency(annualSpending, currency)} a year. Mortgage-free
        FI also requires all mortgages to be repaid before you stop.
      </p>
      <p className="text-muted-foreground">
        Enter annual living costs at the start of the forecast. Lean and Fat
        change spending only after you stop. Spending growth, scheduled mortgage
        payments and one-off costs stay in the forecast.
      </p>
      <MilestoneForm
        key={JSON.stringify([currency, annualSpending, lean])}
        input={input}
        currency={currency}
        lean={lean}
      />
    </details>
  );
}
