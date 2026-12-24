"use client";
import { Button } from "@hq/ui/button";
import type { HouseholdPlan } from "finance-portfolio";
import { ukTaxYearForDate } from "finance-tax-rules/historical-salary";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { useMemo, useState } from "react";
import type { AllocationChoice } from "../domain/allocationStudy";
import type { Output } from "../domain/comparisonTasks";
import { planningMembers } from "../domain/statePension";
import { monthDistance } from "../domain/workSpending";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { Amount, gbp, monthLabel, selection } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

const allocationFields = selectAssetTrackerFields(
  "employmentPayReferences",
  "household",
  "householdAccounts",
  "accountDetails",
  "taxPosition",
  "taxEstimate",
);
type Tracker = ReturnType<typeof allocationFields>;
type Allocation = NonNullable<HouseholdScenario["allocation"]>;
type Props = Readonly<{
  plan: HouseholdPlan;
  allocation?: Allocation;
  change: (value: Allocation) => void;
}>;

function payrollFor(
  plan: HouseholdPlan,
  t: Tracker,
  account: string,
  memberId: string,
  date: string,
) {
  const pay = t.employmentPayReferences.find((p) => p.id === memberId);
  const gross = pay?.annualGrossSalary ?? pay?.annualRecordedGrossPay;
  const profile = t.taxPosition?.profiles.find((p) => p.memberId === memberId);
  if (
    !pay?.jurisdiction ||
    !gross ||
    pay.unsupportedPayroll ||
    profile?.flexiblyAccessedPension ||
    pay.pensionMethod !== "salarySacrifice"
  )
    return;
  const month = date.slice(0, 7);
  const linked = plan.work.find(
    (w) =>
      w.memberId === memberId &&
      w.pensionAccountId === account &&
      w.startDate.slice(0, 7) <= month &&
      month < (w.endDate ?? plan.retirementDate).slice(0, 7),
  );
  // A timeline can replace this job or change its hours while retaining the
  // same pension account. Only quote the recorded pay for matching roles.
  if (
    !linked ||
    pay.annualTakeHome == null ||
    Math.abs(linked.annualNetPay - pay.annualTakeHome) > 0.07 ||
    Math.abs(
      linked.annualPension -
        pay.annualEmployeePension -
        pay.annualEmployerPension,
    ) > 0.07
  )
    return;
  return {
    date,
    gross,
    jurisdiction: pay.jurisdiction,
    employee: pay.annualEmployeePension,
    employer: pay.annualEmployerPension,
    employerMatch: 0,
    isaUsed: 0,
    policy:
      pay.employerPolicy?.kind === "unknown" ? undefined : pay.employerPolicy,
    employeeBasis: pay.employeeBasis,
    pensionPayPeriod: pay.pensionPayPeriod,
    annualPensionablePayPence: pay.annualPensionablePayPence,
  };
}

function allocationOptions(plan: HouseholdPlan, t: Tracker, date: string) {
  const owners = new Map(
    t.householdAccounts.map(({ id, ownership }) => [
      id,
      ownership.kind === "personal" ? ownership.memberId : undefined,
    ]),
  );
  const people = planningMembers(t.household);
  const tax =
    t.taxEstimate?.taxYear === ukTaxYearForDate(date)
      ? t.taxEstimate
      : undefined;
  return plan.accounts.flatMap<AllocationChoice>((a) => {
    if (
      a.excludeFromSurplus ||
      (!["isa", "pension", "taxable"].includes(a.kind) && !a.isMortgage)
    )
      return [];
    const member = people.find((m) => m.id === owners.get(a.id));
    if (!member && !a.isMortgage) return [];
    const personal = t.accountDetails.filter(
      (d) => owners.get(d.id) === member?.id,
    );
    const details = t.accountDetails.find((d) => d.id === a.id);
    return [
      {
        id: a.id,
        owner: member?.id,
        name: [member?.displayName, a.name].filter(Boolean).join(" · "),
        isaIds: personal
          .filter(
            (d) => d.taxWrapper === "isa" || d.taxWrapper === "lifetime-isa",
          )
          .map((d) => d.id),
        pensionIds: personal
          .filter((d) => d.taxWrapper === "pension")
          .map((d) => d.id),
        isaUsedPence: tax?.people.find((p) => p.memberId === member?.id)
          ?.allowances?.isaContributionsPence,
        offer:
          a.kind === "pension" && member
            ? payrollFor(plan, t, a.id, member.id, date)
            : undefined,
        loan: details?.mortgageTerms
          ? {
              mortgageTerms: details.mortgageTerms,
              expectedAnnualReturn: details.expectedAnnualReturn,
              expectedReturnChanges: details.expectedReturnChanges,
            }
          : undefined,
      },
    ];
  });
}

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
  const input = useAllocationInput(plan, allocation, source, cost);
  const { pending, status, result, reset, run } = useComparison(
    input,
    "allocations",
  );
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
        Use remaining ISA room before planned deposits. Leave unconfirmed
        amounts at zero to skip them. Check eligibility and remaining pension
        allowance for manual contributions. The comparison assumes you can
        transfer cash between people. Saving the timeline keeps these inputs and
        leaves account balances unchanged.
      </p>
      <Button
        size="sm"
        disabled={!available || !cost || !input.choices.length}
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
    const choices = allocationOptions(plan, tracker, earliest).map((c) => ({
      ...c,
      manualPension: custom.get(c.id),
      isaRoom: custom.get(c.id),
    }));
    return { plan, source: source ?? "", earliest, cost, choices };
  }, [plan, source, cost, allocation, earliest, tracker]);
}
