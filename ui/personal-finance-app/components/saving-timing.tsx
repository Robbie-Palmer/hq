"use client";

import { Button } from "@hq/ui/button";
import type { Input, Output } from "../domain/comparisonTasks";
import { difference, RetirementRanking } from "./retirement-ranking";
import { gbp, monthLabel } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Row = Output<"timing">["rows"][number];
type Props = {
  input: Input<"timing">;
  source: Output<"optimise">;
  name: (id: string) => string;
};

function change(amount: number) {
  if (!amount) return "unchanged";
  return `${gbp(Math.abs(amount))} ${amount < 0 ? "less" : "more"}`;
}
function Delay({ row, stop }: Readonly<{ row: Row; stop: string }>) {
  const { wait, now } = row;
  if (!wait) return null;
  if (!row.invested)
    return (
      <p>
        No extra contributions before {monthLabel(stop)} at planned returns.
      </p>
    );
  return (
    <p className="text-xs text-muted-foreground">
      Wait a year · {wait.date ? monthLabel(wait.date) : "No qualifying date"}
      {now && wait.date && ` (${difference(wait.date, now)})`}. If you still
      retire in {monthLabel(stop)}, net worth is {change(wait.wealth)} and
      accessible money is {change(wait.accessible)}.
    </p>
  );
}
export function TimingResults({
  result: r,
  input,
  name,
}: Omit<Props, "source"> & { result: Output<"timing"> }) {
  function label(row: Row) {
    if (row.kind === "cash") return "Keep in cash";
    if (row.kind === "split") return "Optimiser plan";
    return name(row.id ?? "");
  }
  const options = r.rows.map((row) => ({
    ...row,
    label: label(row),
    detail: <Delay row={row} stop={input.plan.retirementDate} />,
  }));
  return (
    <div className="space-y-3">
      <p>
        First retirement month meeting {input.settings.minimumSuccess}% on the
        same {r.trials} paths with the reserve in place at retirement. Search
        ends {monthLabel(r.through)}. This ranking is a first pass. See the
        check below to compare all options at one date.
      </p>
      <RetirementRanking
        study={input}
        options={options}
        reference="cash"
        referenceLabel="cash"
        start={input.today}
        through={r.through}
      />
      <p className="text-xs text-muted-foreground">
        Each destination gets up to {gbp(input.settings.monthlyBudget)}/month
        after bills, reserve and contribution limits. Any remainder stays in
        cash. The delay keeps the first 12 months in cash until{" "}
        {monthLabel(r.delay)} and leaves scheduled pension transfers unchanged.
        Wealth comparisons use planned returns at your original retirement date.
      </p>
      {r.unavailable.length > 0 && (
        <p>
          Couldn’t quote the full budget for{" "}
          {r.unavailable.map(name).join(", ")}.
        </p>
      )}
    </div>
  );
}

export function SavingTiming({ source, input, name }: Readonly<Props>) {
  const { run, result, status, pending, reset } = useComparison(
    source,
    "timing",
  );
  if (
    !input.split.transfers &&
    input.choices.length + (input.excluded?.length ?? 0) <=
      source.skipped.length
  )
    return null;
  return (
    <section className="space-y-3 border-y py-3">
      <h5 className="font-medium">Which choice brings retirement forward?</h5>
      {result ? (
        <TimingResults result={result} input={input} name={name} />
      ) : (
        <>
          <Button
            variant="outline"
            size="sm"
            type="button"
            onClick={() => (pending ? reset() : void run(input))}
          >
            {pending ? "Cancel timing comparison" : "Rank by retirement date"}
          </Button>
          {status && <output>{status}</output>}
        </>
      )}
    </section>
  );
}
