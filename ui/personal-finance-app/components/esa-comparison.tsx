import { useState } from "react";
import type { Output } from "../domain/comparisonTasks";
import { gbp, monthLabel, selection } from "./tradeoff-fields";

type Branches = NonNullable<
  Output<"quotes">["branches"] | Output<"insuranceRetirement">["branches"]
>;
type Row = Branches[number]["rows"][number];
type Branch = Branches[number];
const labels = {
  none: "No ESA",
  year: "Up to one year",
  support: "Support group",
  credits: "NI credits only",
};

type Retirement = Extract<Row, { extra: number | undefined }>;
function dateChange(row: Retirement, base: Retirement) {
  if (row.extra == null)
    return base.extra == null ? "Still unfunded" : "No longer funded";
  if (base.extra == null) return "Retirement now funded";
  const delta = base.extra - row.extra;
  if (!delta) return "Same date";
  return Math.abs(delta) + " mo " + (delta > 0 ? "earlier" : "later");
}

function impact(row: Row, base: Row) {
  if ("extra" in row && "extra" in base) {
    return {
      main: row.date ? monthLabel(row.date) : "No funded date",
      detail:
        row.extra == null
          ? "Shortfall at every tested date"
          : row.extra + " extra months of work",
      change: dateChange(row, base),
    };
  }
  if (!("peakDebt" in row && "peakDebt" in base))
    throw new Error("Inconsistent ESA comparison.");
  const delta = base.peakDebt - row.peakDebt;
  const debtChange =
    Math.abs(delta) < 0.005
      ? "Same peak debt"
      : gbp(Math.abs(delta)) + debtDirection(delta);
  return {
    main: gbp(row.peakDebt) + " peak debt",
    detail: row.shortfall
      ? "First shortfall " + monthLabel(row.shortfall)
      : "Spending covered",
    change: debtChange,
  };
}

function debtDirection(delta: number) {
  return delta > 0 ? " less debt" : " more debt";
}

function BranchCard({
  branch,
  first,
  index,
  baseline,
  max,
  trials,
  until,
}: Readonly<{
  branch: Branch;
  first: Branch;
  index: number;
  baseline: Row;
  max: number;
  trials: number;
  until?: string;
}>) {
  const row = branch.rows[index]!;
  const { main, detail, change } = impact(row, baseline);
  const gain = (branch.net ?? 0) - (first.net ?? 0);
  const branchIndex = branch.esa === first.esa ? 0 : 1;
  return (
    <div className="min-w-0 space-y-1 rounded-md bg-muted/50 p-2 text-xs tabular-nums">
      <strong>{labels[branch.esa!]}</strong>
      <p>
        {gbp(branch.net ?? 0)} net{" "}
        {branchIndex > 0 && gain > 0 && `(+${gbp(gain)})`}
      </p>
      <div className="h-1.5 overflow-hidden rounded bg-muted">
        <div
          className={
            branchIndex ? "h-full bg-primary" : "h-full bg-muted-foreground"
          }
          style={{ width: `${(100 * (branch.net ?? 0)) / max}%` }}
        />
      </div>
      <p className="pt-1 text-sm font-medium">{main}</p>
      <p>{branchIndex ? change : "Baseline"}</p>
      <p className="text-muted-foreground">{detail}</p>
      {trials > 0 && until && "failures" in row && (
        <p>
          {row.failures}/{trials} paths short if retiring {monthLabel(until)}
        </p>
      )}
    </div>
  );
}

function EsaHeader({
  debt,
  first,
  index,
  select,
}: Readonly<{
  debt: boolean;
  first: Branch;
  index: number;
  select: (index: number) => void;
}>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="text-sm font-semibold">
        {debt
          ? "How much borrowing could ESA prevent?"
          : "How much earlier could retirement be with ESA?"}
      </h4>
      <select
        aria-label={
          debt
            ? "Cover for borrowing comparison"
            : "Cover for retirement comparison"
        }
        className={`${selection} w-full sm:max-w-64`}
        value={index}
        onChange={(event) => select(Number(event.target.value))}
      >
        {first.rows.map((row, rowIndex) => (
          <option key={row.label} value={rowIndex}>
            {row.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export function EsaComparison({
  branches,
  trials = 0,
  until,
}: Readonly<{
  branches: Branches;
  trials?: number;
  until?: string;
}>) {
  const [choice, setChoice] = useState(0);
  const first = branches[0]!;
  const index = first.rows[choice] ? choice : 0;
  const baseline = first.rows[index]!;
  const debt = "peakDebt" in baseline;
  const max = Math.max(1, ...branches.map((b) => b.net ?? 0));
  return (
    <section
      aria-label={debt ? "ESA and borrowing" : "ESA and retirement"}
      className="space-y-3 rounded-md border p-3"
    >
      <EsaHeader debt={debt} first={first} index={index} select={setChoice} />
      <p className="text-xs text-muted-foreground">
        Total SSP and ESA after tax during the absence. Changes compare the same
        cover with no ESA.
      </p>
      {branches.every((b) => b.net === first.net) && (
        <p className="text-xs text-muted-foreground">
          ESA adds no cash here. Check whether the absence extends beyond SSP,
          when ESA stops and how much private pension income you entered.
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-3">
        {branches.map((branch) => (
          <BranchCard
            key={branch.esa}
            branch={branch}
            first={first}
            index={index}
            baseline={baseline}
            max={max}
            trials={trials}
            until={until}
          />
        ))}
      </div>
    </section>
  );
}
