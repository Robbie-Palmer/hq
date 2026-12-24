"use client";
import { Button } from "@hq/ui/button";
import type { HouseholdPlan } from "finance-portfolio";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { useMemo, useState } from "react";
import type { AllocationChoice } from "../domain/allocationStudy";
import type { Input, Output } from "../domain/comparisonTasks";
import { monthDistance } from "../domain/workSpending";
import { todayIsoDate } from "../lib";
import { allocationFields, allocationOptions } from "./allocation-options";
import { useAssetTracker } from "./asset-tracker-provider";
import { Amount, gbp, monthLabel, selection } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Allocation = NonNullable<HouseholdScenario["allocation"]>;
type Props = Readonly<{
  plan: HouseholdPlan;
  allocation?: Allocation;
  change: (value: Allocation) => void;
}>;

export function HouseholdAllocation(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="space-y-3 border-t pt-3"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">
        Where could the next {gbp(props.allocation?.cost ?? 1000)} go?
      </summary>
      {open && <AllocationTrial {...props} />}
    </details>
  );
}

function AllocationTrial({ plan, allocation, change }: Props) {
  const cash = plan.accounts.filter(
    (a) => a.kind === "cash" && !a.excludeFromSurplus,
  );
  const source = allocation?.source ?? cash[0]?.id;
  const cost = allocation?.cost ?? 1000;
  const available = cash.some((a) => a.id === source);
  const { input, skipped } = useAllocationInput(plan, allocation, source, cost);
  const settings = { cost, source, overrides: allocation?.overrides ?? [] };
  return (
    <>
      <p>
        Compare one use of the opening cash balance at a time. The planner ranks
        funded plans first, then the smallest pension bridge gap, earliest full
        FI and highest final net worth.
      </p>
      <AllocationFields
        plan={plan}
        allocation={settings}
        change={change}
        choices={input.choices}
        cash={cash}
        available={available}
      />
      <p className="text-xs text-muted-foreground">
        Enter the ISA room remaining on {plan.startDate}, before planned
        deposits. Leave unconfirmed amounts at zero to skip them. Check
        eligibility and remaining pension allowance for manual contributions.
        The comparison assumes you can transfer cash between people. Saving the
        timeline keeps these inputs and leaves account balances unchanged.
      </p>
      {skipped.map((reason, i) => (
        <p key={`${reason}-${i}`} className="text-xs text-muted-foreground">
          {reason}
        </p>
      ))}
      <RunAllocation input={input} available={available} />
    </>
  );
}

function RunAllocation({
  input,
  available,
}: Readonly<{ input: Input<"allocations">; available: boolean }>) {
  const [confirmed, setConfirmed] = useState<typeof input>();
  const manual = input.choices.some((c) => c.manualPension);
  const ready = !manual || confirmed === input;
  const { pending, status, result, reset, run } = useComparison(
    ready ? input : undefined,
    "allocations",
  );
  return (
    <>
      {manual && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={ready}
            onChange={(event) =>
              setConfirmed(event.target.checked ? input : undefined)
            }
          />
          <span>Confirm manual pension amounts for this forecast</span>
        </label>
      )}
      <Button
        size="sm"
        disabled={!ready || !available || !input.cost || !input.choices.length}
        onClick={() => (pending ? reset() : void run(input))}
      >
        {pending ? "Cancel allocation comparison" : "Compare allocations"}
      </Button>
      <output>{status}</output>
      {!input.choices.length && <p>No eligible accounts in this timeline.</p>}
      {result && <Rankings result={result} />}
    </>
  );
}

function AllocationFields({
  plan,
  allocation: settings,
  change,
  choices,
  cash,
  available,
}: Props & {
  allocation: Allocation;
  choices: AllocationChoice[];
  cash: HouseholdPlan["accounts"];
  available: boolean;
}) {
  const { source, cost } = settings;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="grid gap-1 text-xs">
        <span>Cash reserve to use</span>
        <select
          className={selection}
          value={source ?? ""}
          onChange={(e) => change({ ...settings, source: e.target.value })}
        >
          {!available && (
            <option value={source ?? ""}>Choose a cash account</option>
          )}
          {cash.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {gbp(a.balance)}
            </option>
          ))}
        </select>
      </label>
      <Amount
        label="Reduction in spendable cash"
        max={1_000_000_000}
        step={0.01}
        value={cost}
        onChange={(n) =>
          change({
            source,
            cost: Math.min(n, 1_000_000_000),
            overrides: settings.overrides.filter((o) =>
              plan.accounts.some(
                (a) => a.id === o.accountId && a.kind === "isa",
              ),
            ),
          })
        }
      />
      <Overrides
        plan={plan}
        allocation={settings}
        choices={choices}
        change={change}
      />
    </div>
  );
}
function Overrides({
  allocation,
  change,
  choices,
  plan,
}: Props & { allocation: Allocation; choices: AllocationChoice[] }) {
  return choices.map((c) => {
    const kind = plan.accounts.find((a) => a.id === c.id)?.kind;
    if (c.offer)
      return (
        <p key={c.id} className="text-xs">
          {c.name} · estimated from current annual salary sacrifice and recorded
          match rules. Check remaining payroll and allowances.
        </p>
      );
    if (kind !== "isa" && kind !== "pension") return null;
    return (
      <Amount
        key={c.id}
        max={1_000_000_000}
        step={0.01}
        label={`${c.name} · ${kind === "isa" ? "remaining ISA room" : "amount reaching pension, including any relief and match"}`}
        value={
          allocation.overrides.find((o) => o.accountId === c.id)?.amount ?? 0
        }
        onChange={(amount) =>
          change({
            ...allocation,
            overrides: [
              ...allocation.overrides.filter((o) => o.accountId !== c.id),
              { accountId: c.id, amount: Math.min(amount, 1_000_000_000) },
            ],
          })
        }
      />
    );
  });
}
function retirementImpact(base: string | null, option: string | null) {
  if (!option || !base) return "";
  const delta = monthDistance(base, option);
  if (!delta) return " · same month as cash";
  const count = Math.abs(delta);
  return ` · ${count} month${count === 1 ? "" : "s"} ${delta < 0 ? "earlier" : "later"} than cash`;
}
function Rankings({ result }: Readonly<{ result: Output<"allocations"> }>) {
  return (
    <>
      <div className="grid gap-2 md:grid-cols-2">
        {result.rows.map((r) => (
          <div key={r.id} className="rounded-md border p-3 tabular-nums">
            <h4 className="font-semibold">
              {r.name} · {gbp(r.amount)}
            </h4>
            <p>
              Full FI · {r.fi ? monthLabel(r.fi) : "Beyond plan"}
              {r.id && retirementImpact(result.baseline.fi, r.fi)}
            </p>
            <p>
              {r.accessible == null || r.locked == null
                ? "Retirement outside forecast"
                : `At retirement · ${gbp(r.accessible)} accessible · ${gbp(r.locked)} locked`}
            </p>
            <p className={r.gap ? "text-destructive" : ""}>
              Bridge gap {gbp(r.gap)} ·{" "}
              {r.firstGap
                ? `First shortfall ${monthLabel(r.firstGap)}`
                : "Spending covered"}
            </p>
            {r.displaced > 0 && (
              <p>
                Compared with keeping cash, scheduled payments are reduced or
                skipped by {gbp(r.displaced)} in total.
              </p>
            )}
            <p>Final net worth vs cash · {gbp(r.net - result.baseline.net)}</p>
          </div>
        ))}
      </div>
      {result.skipped.map((s, i) => (
        <p key={`${s}-${i}`} className="text-xs text-muted-foreground">
          {s}
        </p>
      ))}
    </>
  );
}

function useAllocationInput(
  plan: HouseholdPlan,
  allocation: Allocation | undefined,
  source: string | undefined,
  cost: number,
) {
  const tracker = useAssetTracker(allocationFields);
  const earliest = todayIsoDate();
  return useMemo(() => {
    const custom = new Map(
      allocation?.overrides.map((o) => [o.accountId, o.amount]),
    );
    const { choices, skipped } = allocationOptions(plan, tracker, custom);
    return {
      input: { plan, source: source ?? "", earliest, cost, choices },
      skipped,
    };
  }, [plan, source, cost, allocation, earliest, tracker]);
}
