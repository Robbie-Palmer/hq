"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  dueInMonth,
  type HouseholdMonth,
  type HouseholdPlan,
} from "finance-portfolio";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { useId } from "react";
import {
  planningStart,
  type ScenarioInput,
  type ScenarioTracker,
} from "./scenario-plan";
import { Amount, gbp, selection } from "./tradeoff-fields";

type Savings = NonNullable<HouseholdScenario["savings"]>;
type Target = Savings["targets"][number];
type Props = Readonly<{
  s: HouseholdScenario;
  tracker: ScenarioTracker;
  input: ScenarioInput;
  change: (next?: Savings) => void;
}>;

function destinations({ input, tracker }: Props) {
  return input.facts.accounts
    .filter(
      (a) =>
        a.taxWrapper === "pension" ||
        (!["property", "cash", "debt"].includes(a.assetType) &&
          a.taxWrapper !== "lifetime-isa"),
    )
    .map(({ id, name }) => {
      const owner = tracker.householdAccounts.find(
        (a) => a.id === id,
      )?.ownership;
      const person =
        owner?.kind === "personal" &&
        tracker.household.members.find((m) => m.id === owner.memberId);
      return { id, name: person ? person.displayName + " · " + name : name };
    });
}

function Payment({
  target: t,
  options,
  patch,
  remove,
}: Readonly<{
  target: Target;
  options: ReturnType<typeof destinations>;
  patch: (value: Partial<Target>) => void;
  remove: () => void;
}>) {
  return (
    <div className="grid grid-cols-2 items-end gap-2 border-t pt-2 lg:grid-cols-[minmax(0,2fr)_1fr_1.3fr_1.3fr_auto]">
      <label className="col-span-2 grid min-w-0 gap-1 text-xs lg:col-span-1">
        <span>Destination</span>
        <select
          value={t.accountId}
          className={selection}
          onChange={(e) => patch({ accountId: e.target.value })}
        >
          <option value="">Choose an account</option>
          {t.accountId && !options.some((a) => a.id === t.accountId) && (
            <option value={t.accountId}>Unavailable account</option>
          )}
          {options.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      <Amount
        label="Per month (£)"
        value={t.amount}
        step={0.01}
        onChange={(amount) => patch({ amount })}
      />
      <PaymentDates target={t} patch={patch} />
      <Button variant="ghost" size="sm" onClick={remove}>
        Remove
      </Button>
    </div>
  );
}

function PaymentDates({
  target,
  patch,
}: Readonly<{ target: Target; patch: (value: Partial<Target>) => void }>) {
  const start = useId();
  const stop = useId();
  return (
    <>
      <label htmlFor={start} className="grid min-w-0 gap-1 text-xs">
        <span>Start month</span>
        <Input
          id={start}
          type="month"
          value={target.start.slice(0, 7)}
          onChange={(e) =>
            patch({ start: e.target.value && e.target.value + "-01" })
          }
        />
      </label>
      <label htmlFor={stop} className="grid min-w-0 gap-1 text-xs">
        <span>Stop before</span>
        <Input
          id={stop}
          type="month"
          value={target.until?.slice(0, 7) ?? ""}
          onChange={(e) =>
            patch({
              until: e.target.value ? e.target.value + "-01" : undefined,
            })
          }
        />
      </label>
    </>
  );
}

function ScheduleSettings({
  s,
  change,
  savings,
}: Pick<Props, "s" | "change"> & Readonly<{ savings: Savings }>) {
  const cashOnly = !savings.targets.length && !savings.transfers;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">Monthly savings in this plan</h4>
        <Button variant="ghost" size="sm" onClick={() => change()}>
          {cashOnly ? "Use default cash routing" : "Remove plan split"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {cashOnly ? (
          "Surplus pay stays in the cash accounts selected for your reserve."
        ) : (
          <>
            This forecast moves no real money. Payments use spare pay above the
            cash reserve in the order shown, with direct SIPP payments last.
            Pension payments require the full amount and matching pay. Other
            payments can be smaller. To change a payment, stop it and start its
            replacement in the same month.
          </>
        )}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <Amount
          label="Cash reserve (£)"
          value={savings.reserve}
          onChange={(reserve) => change({ ...savings, reserve })}
        />
        {(savings.transfers ||
          s.members.some((m) => m.sipp?.transferAmount)) && (
          <label>
            <input
              type="checkbox"
              checked={savings.transfers}
              onChange={(e) =>
                change({ ...savings, transfers: e.target.checked })
              }
            />
            <span>Include configured SIPP transfers</span>
          </label>
        )}
      </div>
    </>
  );
}

function initialReserve({ s, tracker }: Props) {
  if (s.optimiser)
    return s.optimiser.reserveMonths * s.optimiser.essentialMonthly;
  const fund = tracker.emergencyFundAnalysis;
  return Math.ceil(
    (fund?.monthlyEssentialNeed ?? s.annualSpending / 12) *
      (fund?.policyTargets[0]?.months ?? 3),
  );
}

function newPayment(props: Props) {
  const { s, change, input } = props;
  const savings = s.savings;
  const targets = savings?.targets ?? [];
  return () =>
    change({
      reserve: savings?.reserve ?? initialReserve(props),
      transfers: savings?.transfers ?? false,
      targets: [
        ...targets,
        {
          accountId: "",
          amount: 0,
          start: planningStart(input.facts.startDate).slice(0, 7) + "-01",
        },
      ],
    });
}
export function SavingSchedule(props: Props) {
  const { s, change } = props;
  const savings = s.savings;
  const add = newPayment(props);
  if (!savings)
    return (
      <Button size="sm" variant="outline" onClick={add}>
        Set my own monthly split
      </Button>
    );
  const { targets } = savings;
  const options = destinations(props);
  const remove = (target: Target) =>
    change(
      targets.length === 1 && !savings.transfers
        ? undefined
        : { ...savings, targets: targets.filter((t) => t !== target) },
    );
  return (
    <section
      aria-label="Applied monthly savings"
      className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-3"
    >
      <ScheduleSettings s={s} savings={savings} change={change} />
      {targets.map((t, i) => (
        <Payment
          key={t.accountId + "-" + i}
          target={t}
          options={options}
          patch={(fields) =>
            change({
              ...savings,
              targets: targets.map((v) => (v === t ? { ...v, ...fields } : v)),
            })
          }
          remove={() => remove(t)}
        />
      ))}
      <Button
        size="sm"
        variant="outline"
        disabled={targets.length >= 100}
        onClick={add}
      >
        Add monthly payment
      </Button>
    </section>
  );
}

export function SavingSummary({
  plan,
  rows,
}: Readonly<{ plan: HouseholdPlan; rows: HouseholdMonth[] }>) {
  const policy = plan.savingPolicy;
  if (!policy) return null;
  const { paid, short, transfers } = paymentTotals(
    policy,
    plan.retirementDate,
    rows,
  );
  if (!policy.targets.length && !transfers) return null;
  return (
    <p>
      Projected monthly payments total <strong>{gbp(paid)}</strong> from
      take-home pay. Reduced or missed payments {short}. Pension transfers{" "}
      {transfers}. Pension quotes use current payroll terms throughout the
      matching job.
    </p>
  );
}

function paymentTotals(
  policy: NonNullable<HouseholdPlan["savingPolicy"]>,
  retirementDate: string,
  rows: HouseholdMonth[],
) {
  let paid = 0,
    short = 0,
    transfers = 0;
  for (const row of rows) {
    if (
      row.openingSnapshot ||
      row.date < policy.start ||
      row.date.slice(0, 7) >= retirementDate.slice(0, 7)
    )
      continue;
    transfers += row.ledger.pensionTransfers?.length ?? 0;
    for (const t of policy.targets) {
      if (!dueInMonth(t, row.date)) continue;
      const actual = row.saving?.costs[t.id] ?? 0;
      paid += actual;
      if (actual < t.cost) short++;
    }
  }
  return { paid, short, transfers };
}
