"use client";

import { Button } from "@hq/ui/button";
import { differenceInCalendarMonths, parseISO } from "date-fns";
import type { HouseholdMonth, HouseholdPlan } from "finance-portfolio";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { useMemo } from "react";
import type { Output } from "../domain/comparisonTasks";
import type { SavingSettings } from "../domain/householdOptimiser";
import { planningMembers } from "../domain/statePension";
import {
  allocationFields,
  allocationOptions,
  reserveAccounts,
} from "./allocation-options";
import { useAssetTracker } from "./asset-tracker-provider";
import { useMarketMix } from "./investment-mix";
import { JointOptimiser } from "./joint-optimiser";
import { SavingTiming } from "./saving-timing";
import { planningStart } from "./scenario-plan";
import { Amount, compact, gbp, monthLabel, selection } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Result = Output<"optimise">;
type Props = {
  jointPlan: HouseholdPlan;
  applyWork: (next: Pick<HouseholdScenario, "members" | "events">) => void;
  plan: HouseholdPlan;
  rows: HouseholdMonth[];
  scenario: HouseholdScenario;
  apply: (
    settings: SavingSettings,
    savings: HouseholdScenario["savings"],
  ) => void;
  change: (settings: SavingSettings) => void;
};

function Frontier({
  result,
  minimum,
  ages,
}: Readonly<{
  result: Result;
  minimum: number;
  ages: (date: string) => string;
}>) {
  return (
    <div className="space-y-2">
      <h5 className="font-medium">Retirement date and annual spending</h5>
      <p className="text-xs text-muted-foreground">
        Share of {result.trials} market paths that cover all spending through
        the scenario end. Mortgage payments are added separately. Highlighted
        cells meet your {minimum}% threshold.
      </p>
      <div
        className="grid gap-1 text-center text-xs tabular-nums break-words"
        style={{
          gridTemplateColumns:
            "minmax(0,1.35fr) repeat(" +
            result.dates.length +
            ",minmax(0,1fr))",
        }}
      >
        <span className="self-end text-left">Spend / yr</span>
        {result.dates.map((date) => (
          <div key={date}>
            {monthLabel(date)}
            <div className="text-muted-foreground">{ages(date)}</div>
          </div>
        ))}
        {result.frontier.map(({ annualSpending, rates }, i) => (
          <div key={annualSpending} className="contents">
            <div className="self-center text-left" title={gbp(annualSpending)}>
              {compact(annualSpending)}
              {i === 1 && <div>Plan</div>}
            </div>
            {rates.map((rate, j) => (
              <div
                key={result.dates[j]}
                className={
                  rate >= minimum
                    ? "rounded bg-emerald-500/20 py-3 font-semibold text-emerald-800 dark:text-emerald-300"
                    : "rounded bg-muted py-3"
                }
              >
                {rate}%
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

const percentage = (n: number) => `${Number(n.toFixed(2))}%`;

function verdictTitle(r: Result, minimum: number) {
  if (!r.earliest) return "No retirement date cleared the initial screen";
  if (!r.compare) return "Awaiting independent check";
  const { selected, reference } = r.compare;
  if (selected.rate < minimum)
    return "The screened date missed your target on fresh paths";
  if (selected.rate < reference.rate)
    return "Keeping the surplus in cash covered more paths";
  if (r.cashDate && r.cashDate > r.earliest) {
    const months = differenceInCalendarMonths(
      parseISO(r.cashDate),
      parseISO(r.earliest),
    );
    return `The initial screen puts retirement ${months} month${months === 1 ? "" : "s"} earlier than cash`;
  }
  return r.targets.length || r.transfers
    ? "The tested split cleared your target"
    : "Cash cleared your target";
}

function applyLabel(
  result: Result,
  settings: SavingSettings,
  scenario: HouseholdScenario,
) {
  if (result.compare && result.compare.selected.rate < settings.minimumSuccess)
    return "Try below-target split in draft";
  if (!result.targets.length && !result.transfers)
    return "Remove split and keep cash";
  return scenario.savings
    ? "Replace monthly split"
    : "Apply split to this plan";
}

function MarginalOutcome({
  r,
  name,
  stop,
}: Readonly<{
  r: Result;
  name: (id: string) => string;
  stop: string;
}>) {
  const best = r.marginal
    .filter((m) => m.deployed && (m.wealth ?? 0) > 0)
    .sort((a, b) => (b.wealth ?? 0) - (a.wealth ?? 0))[0];
  if (!best) return null;
  const direction = (best.accessible ?? 0) > 0 ? "rose by " : "fell by ";
  return (
    <p>
      Of the £100/month trials, <strong>{name(best.id)}</strong> added the most
      net worth by {monthLabel(stop)} versus cash ({gbp(best.wealth ?? 0)}).
      Accessible money{" "}
      {best.accessible
        ? direction + gbp(Math.abs(best.accessible))
        : "was unchanged"}
      . This uses planned returns and available surplus.
    </p>
  );
}

function SavingVerdict({
  result: r,
  minimum,
  name,
  stop,
}: Readonly<{
  result: Result;
  minimum: number;
  name: (id: string) => string;
  stop: string;
}>) {
  const test = r.compare;
  if (!test) return null;
  const { selected, reference, retirementDate } = test;
  const focus = selected.rate < minimum || !r.earliest;
  return (
    <aside
      aria-label="Saving decision"
      className="rounded-lg border bg-muted/40 p-3 space-y-2"
    >
      <h5 className="font-semibold">{verdictTitle(r, minimum)}</h5>
      <p>
        Retiring in {monthLabel(retirementDate)} covered spending in{" "}
        <strong>{percentage(selected.rate)}</strong> of{" "}
        {selected.trials.toLocaleString("en-GB")} fresh paths against your{" "}
        {minimum}% target. Cash covered {percentage(reference.rate)} at the same
        date.
      </p>
      {focus && (
        <p>
          {(selected.exhausted ?? 0) > 0
            ? "Try saving more outside pensions or retiring later."
            : "Try lower spending or a later retirement date."}
        </p>
      )}
      <MarginalOutcome r={r} name={name} stop={stop} />
      {r.skipped.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {r.skipped.length} {r.skipped.length === 1 ? "account" : "accounts"}{" "}
          excluded. Review the reasons below before choosing.
        </p>
      )}
    </aside>
  );
}

function Validation({
  result: r,
  ages,
  minimum,
}: Readonly<{
  result: Result;
  ages: (date: string) => string;
  minimum: number;
}>) {
  if (!r.compare) return null;
  return (
    <div className="space-y-3">
      <h5 className="font-medium">Earliest months for this allocation</h5>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {r.thresholds.map((t) => (
          <div
            key={t.minimum}
            className={
              t.minimum === minimum
                ? "rounded-md border border-primary p-2"
                : "rounded-md bg-muted/50 p-2"
            }
          >
            <div className="text-xs text-muted-foreground">
              {t.minimum}% funded
            </div>
            <strong>{t.date ? monthLabel(t.date) : "None found"}</strong>
            <div className="text-xs">{t.date && ages(t.date)}</div>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Screened monthly through {monthLabel(r.through ?? null)} using{" "}
        {r.trials} paths. A date can fail the independent check.
      </p>
      <IndependentCheck result={r} />
    </div>
  );
}

function IndependentCheck({ result: r }: Readonly<{ result: Result }>) {
  if (!r.compare) return null;
  const { selected, retirementDate } = r.compare;

  return (
    <div className="rounded-lg border p-3 space-y-2">
      <h5 className="font-medium">
        Independent check · {monthLabel(retirementDate)}
      </h5>
      <dl className="grid grid-cols-2 gap-3 tabular-nums sm:grid-cols-4">
        {selected.exhausted != null && (
          <div>
            <dt className="text-xs text-muted-foreground">
              Accessible assets exhausted before{" "}
              {monthLabel(selected.bridgeEnd ?? null)}
            </dt>
            <dd>{percentage(selected.exhausted)}</dd>
          </div>
        )}
        {selected.depleted != null && (
          <div>
            <dt className="text-xs text-muted-foreground">
              Cash reserve emptied after filling
            </dt>
            <dd>
              {percentage(selected.beforeStop)} before retirement
              <br />
              {percentage(selected.depleted)} through plan end
            </dd>
          </div>
        )}
        <div>
          <dt className="text-xs text-muted-foreground">
            Median net worth at retirement
          </dt>
          <dd>{gbp(selected.median)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">
            10th percentile at retirement
          </dt>
          <dd>{gbp(selected.adverse)}</dd>
        </div>
      </dl>
      {r.extra != null && (
        <p>
          To stop a year earlier, the screening estimate is{" "}
          <strong>{gbp(r.extra)} extra cash each month</strong> until then.
        </p>
      )}
    </div>
  );
}
type Report = {
  result: Result;
  settings: SavingSettings;
  stop: string;
  name: (id: string) => string;
  ages: (date: string) => string;
};

function Payment({
  t,
  name,
  stop,
}: Pick<Report, "name" | "stop"> & { t: Result["targets"][number] }) {
  return (
    <div className="flex justify-between gap-2">
      <span>
        {name(t.id)}
        {t.from && <small className="block">From {monthLabel(t.from)}</small>}
        {t.until && (
          <small className="block">Stop before {monthLabel(t.until)}</small>
        )}
        {t.gross != null && (
          <small className="block">
            {gbp(t.gross)} into pension
            {t.providerRelief != null && (
              <>
                {" "}
                · {gbp(t.providerRelief)} provider relief ·{" "}
                {gbp(t.claimedRelief ?? 0)} claimed relief
              </>
            )}
          </small>
        )}
      </span>
      <div className="text-right">
        <strong>Up to {gbp(t.cost)}/mo</strong>
        <small className="block text-muted-foreground">
          {gbp(t.deployed)} allocated by {monthLabel(stop)}
        </small>
      </div>
    </div>
  );
}

function AllocationSummary({
  result: r,
  settings: s,
  stop,
  name,
  ages,
}: Readonly<Report>) {
  const remaining = r.targets.some((t) => t.from || t.until)
    ? 0
    : s.monthlyBudget - r.targets.reduce((sum, t) => sum + t.cost, 0);

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div>
        <div className="text-xs text-muted-foreground">
          Earliest stop in the initial screen
        </div>
        <p className="text-lg font-semibold">
          {r.earliest
            ? `${monthLabel(r.earliest)} · ${r.rate}%`
            : "No qualifying date"}
        </p>
        <p className="text-xs">{r.earliest && ages(r.earliest)}</p>
        <p>
          Keeping surplus in cash ·{" "}
          {r.cashDate ? monthLabel(r.cashDate) : "No qualifying date"}
        </p>
      </div>
      <div className="space-y-1">
        <h5 className="font-medium">
          {r.earliest
            ? "Monthly plan once the reserve is full"
            : "Cash baseline shown below"}
        </h5>
        {r.targets.map((t) => (
          <Payment key={t.id + (t.from ?? "")} t={t} name={name} stop={stop} />
        ))}{" "}
        {remaining > 0 && (
          <p className="flex justify-between gap-2">
            Keep in cash <strong>{gbp(remaining)}</strong>
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Limited by actual surplus each month. Unused budget stays in cash.
        </p>
      </div>
    </div>
  );
}

function MarginalTable({
  result: r,
  name,
  stop,
}: Readonly<Pick<Report, "result" | "name" | "stop">>) {
  if (!r.marginal.length) return null;
  return (
    <div className="space-y-2">
      <h5 className="font-medium">What difference would £100 a month make?</h5>
      <p className="text-xs text-muted-foreground">
        Each option uses up to £100 of monthly surplus after the reserve.
        Changes at {monthLabel(stop)} are relative to leaving it in cash, using
        planned returns.
      </p>
      <div className="grid grid-cols-[minmax(0,1.5fr)_1fr_1fr] gap-2 text-right tabular-nums">
        <span className="text-left">Destination</span>
        <span>Accessible</span>
        <span>Net worth</span>
        {r.marginal.map((m) => (
          <div className="contents" key={m.id}>
            <div className="text-left break-words">
              {name(m.id)}
              {m.pension && (
                <small className="block">
                  {gbp(m.pension.gross)} gross / mo
                  {m.pension.providerRelief != null && (
                    <>
                      {" "}
                      · {gbp(m.pension.providerRelief)} provider relief ·{" "}
                      {gbp(m.pension.claimedRelief ?? 0)} claimed
                    </>
                  )}
                </small>
              )}
            </div>
            {m.deployed ? (
              <>
                <span>{gbp(m.accessible)}</span>
                <span>{gbp(m.wealth)}</span>
              </>
            ) : (
              <span className="col-span-2 text-muted-foreground">
                {m.deployed === 0 ? "No surplus directed here" : "No quote"}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function PensionReductions({
  result: r,
  name,
  stop,
}: Readonly<Pick<Report, "result" | "name" | "stop">>) {
  return (
    <>
      {r.reductions.map((row) => (
        <div className="space-y-1" key={row.id}>
          <h5 className="font-medium">
            £100 less salary sacrifice each month · {name(row.id)}
          </h5>
          <p>
            {gbp(row.cost)} more take-home per month.{" "}
            {row.isa ? (
              <>
                After filling the reserve, {gbp(row.deployed)} goes into{" "}
                {name(row.isa)} by {monthLabel(stop)}.{" "}
              </>
            ) : null}
            Any remainder stays in cash.
          </p>
          <p>
            Compared with current contributions at {monthLabel(stop)},
            accessible assets change by {gbp(row.accessible)} and net worth by{" "}
            {gbp(row.wealth)}. The funding gap{" "}
            {r.bridgeEnd ? "before pension access" : "through the scenario end"}{" "}
            is {gbp(row.bridge)}.
          </p>
          {row.fixedEmployer && (
            <p className="text-xs text-muted-foreground">
              Employer matching terms unknown. Assumes unchanged employer
              contributions.
            </p>
          )}
        </div>
      ))}
    </>
  );
}

function SearchMethod({ result: r }: Readonly<{ result: Result }>) {
  return (
    <details className="space-y-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        How we compared {r.combinations} allocations · {r.skipped.length}{" "}
        accounts excluded
      </summary>
      <p>
        We screen cash, individual accounts, pairs in 25% steps and an even
        split at the dates in the grid. We refine the best split down to 1%
        steps. With at least two years to save, we also test switching between
        that split and a single destination halfway to the screened date. We
        then check retirement dates monthly. The search ends up to four years
        after your planned stop. Ties favour higher success, then higher final
        net worth. Other splits may do better.
      </p>
      <p>
        Each path samples five consecutive UK market years at a time. The
        independent check uses a different seed. It tests the selected month or,
        if none qualifies, your planned date. Reserve depletion includes
        retirement spending. Market paths share the same investment mix, with
        the SIPP’s assumed growth difference relative to the workplace pension.
      </p>
      <p>
        Direct SIPP quotes use salary after sacrifice and share annual allowance
        with workplace contributions and employer matching. We assume further
        tax relief is claimed and spread over the year. This model counts
        planned deposits and excludes carry-forward. Transfers receive no new
        relief.
      </p>
      <p>
        Earlier dates stop all remaining jobs. Later dates extend only jobs
        ending at your planned stop. Existing contributions continue. Salary
        sacrifice uses current annual payroll terms for complete payments only.
        ISA room uses recorded subscriptions and scheduled payments. The
        comparison assumes current limits continue unless a reviewed change is
        available.
      </p>
      {r.skipped.map((reason) => (
        <p key={reason}>{reason}</p>
      ))}
    </details>
  );
}

function Results(props: Readonly<Report>) {
  const { result: r, stop, settings: s, ages } = props;
  return (
    <div className="space-y-5 border-t pt-4">
      <AllocationSummary {...props} />
      <p>
        At your planned stop in {monthLabel(stop)}, net worth changes by{" "}
        <strong>{gbp(r.wealthChange)}</strong> versus cash. Funding shortfall
        {r.bridgeEnd
          ? `before pension access in ${monthLabel(r.bridgeEnd)}`
          : "through the scenario end"}{" "}
        changes from {gbp(r.cashBridge)} to {gbp(r.bridge)}.
      </p>
      {r.transfer && (
        <div className="rounded-md border p-3">
          <h5 className="font-medium">
            Workplace to SIPP ·{" "}
            {r.transfers ? "Transfers selected" : "Keep workplace pot"}
          </h5>
          <p>
            With the same monthly allocation, {r.transfer.count} partial
            transfers move {gbp(r.transfer.amount)} and cost{" "}
            {gbp(r.transfer.fees)} in fees. Net worth at {monthLabel(stop)}{" "}
            changes by {gbp(r.transfer.wealth)} versus leaving the money at
            work.
          </p>
        </div>
      )}
      <Validation result={r} minimum={s.minimumSuccess} ages={ages} />
      <Frontier result={r} minimum={s.minimumSuccess} ages={ages} />
      <MarginalTable {...props} />
      <PensionReductions {...props} />
      <SearchMethod result={r} />
    </div>
  );
}
function useSavingStudy({ plan, scenario }: Props) {
  const tracker = useAssetTracker(allocationFields);
  const today = planningStart(plan.startDate);
  const policy = tracker.emergencyFundAnalysis;
  const { mix, ready } = useMarketMix(plan, scenario.riskMix);
  const settings = scenario.optimiser ?? {
    monthlyBudget: Math.max(
      0,
      Math.round(
        scenario.members.reduce((n, m) => n + m.monthlyTakeHome, 0) -
          scenario.annualSpending / 12,
      ),
    ),
    essentialMonthly: Math.ceil(
      policy?.monthlyEssentialNeed ?? scenario.annualSpending / 12,
    ),
    reserveMonths: policy?.policyTargets[0]?.months ?? 3,
    minimumSuccess: 90,
  };
  const comparison = useComparison(
    useMemo(
      () => ({ plan, scenario, tracker, today }),
      [plan, scenario, tracker, today],
    ),
    "optimise",
  );
  const { choices, skipped: excluded } = allocationOptions(
    plan,
    tracker,
    undefined,
    today,
  );
  const cash = reserveAccounts(plan, tracker);
  const cashIds = cash.map((a) => a.id);
  const study = {
    plan,
    choices,
    excluded,
    cashIds,
    settings,
    mix,
    today,
    members: scenario.members,
  };
  return { study, tracker, cash, comparison, ready };
}
type Search = ReturnType<typeof useSavingStudy>;
function ageLabels(tracker: Search["tracker"]) {
  return (date: string) =>
    planningMembers(tracker.household)
      .flatMap((m) =>
        m.birthMonth
          ? [
              m.displayName +
                " " +
                Math.floor(
                  differenceInCalendarMonths(
                    parseISO(date),
                    parseISO(m.birthMonth),
                  ) / 12,
                ),
            ]
          : [],
      )
      .join(" · ");
}

function BudgetFields({
  settings,
  change,
}: Readonly<{
  settings: SavingSettings;
  change: Props["change"];
}>) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Amount
        label="Monthly budget (£)"
        value={settings.monthlyBudget}
        onChange={(monthlyBudget) => change({ ...settings, monthlyBudget })}
      />
      <Amount
        label="Monthly essentials (£)"
        value={settings.essentialMonthly}
        onChange={(essentialMonthly) =>
          change({ ...settings, essentialMonthly })
        }
      />
      <Amount
        label="Reserve (months)"
        value={settings.reserveMonths}
        max={36}
        step={1}
        onChange={(v) =>
          change({ ...settings, reserveMonths: Math.min(36, Math.round(v)) })
        }
      />
      <Amount
        label="Minimum success (%)"
        value={settings.minimumSuccess}
        max={100}
        step={1}
        onChange={(v) =>
          change({
            ...settings,
            minimumSuccess: Math.min(100, Math.max(1, Math.round(v))),
          })
        }
      />
    </div>
  );
}

function searchStatus({ ready, cash, comparison }: Search) {
  if (!ready)
    return "Choose an investment mix in the household timeline comparison.";
  if (!cash.length) return "Include accessible cash in the reserve plan.";
  return comparison.status;
}

function SearchControls({
  search,
  change,
}: Readonly<{
  search: Search;
  change: Props["change"];
}>) {
  const { study, comparison, ready, cash } = search;
  const { settings } = study;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2 text-xs">
        <span>Independent paths</span>
        <select
          className={selection}
          value={settings.validationTrials ?? 1000}
          onChange={(e) =>
            change({ ...settings, validationTrials: Number(e.target.value) })
          }
        >
          {[1000, 5000, 10000].map((n) => (
            <option key={n} value={n}>
              {n.toLocaleString("en-GB")}
            </option>
          ))}
        </select>
      </label>
      <Button
        type="button"
        disabled={!ready || !cash.length || comparison.pending}
        onClick={() => comparison.run(study)}
      >
        Compare monthly allocations
      </Button>
      {comparison.pending && (
        <Button type="button" variant="outline" onClick={comparison.reset}>
          Cancel
        </Button>
      )}
      <output>{searchStatus(search)}</output>
    </div>
  );
}

function proposedSplit(
  result: Result,
  settings: SavingSettings,
  today: string,
) {
  return {
    reserve: settings.reserveMonths * settings.essentialMonthly,
    transfers: result.transfers,
    targets: result.targets.map(({ id, cost, from, until }) => ({
      accountId: id,
      amount: cost,
      start: from ?? today,
      until,
    })),
  };
}
function SearchReport({
  study,
  result,
  ages,
  apply,
  scenario,
}: { study: Search["study"]; result: Result; ages: Report["ages"] } & Pick<
  Props,
  "apply" | "scenario"
>) {
  const { settings, today, choices, plan } = study;
  const split = proposedSplit(result, settings, today);
  const accountName = (id: string) =>
    choices.find((c) => c.id === id)?.name ?? id;

  return (
    <>
      <SavingVerdict
        result={result}
        minimum={settings.minimumSuccess}
        stop={plan.retirementDate}
        name={accountName}
      />
      {result.earliest &&
        (result.targets.length > 0 || result.transfers || scenario.savings) && (
          <Button
            variant="outline"
            type="button"
            onClick={() =>
              apply(
                settings,
                split.targets.length || split.transfers ? split : undefined,
              )
            }
          >
            {applyLabel(result, settings, scenario)}
          </Button>
        )}
      <SavingTiming
        source={result}
        input={{ ...study, split }}
        name={accountName}
      />
      <Results
        result={result}
        settings={settings}
        stop={plan.retirementDate}
        ages={ages}
        name={accountName}
      />
    </>
  );
}

export function MonthlyOptimiser(props: Readonly<Props>) {
  const { jointPlan, applyWork, plan, rows, scenario, change, apply } = props;
  const search = useSavingStudy(props);
  const { study, tracker, cash, comparison, ready } = search;
  const { settings, today, mix, cashIds } = study;
  const result = comparison.result;
  const ages = ageLabels(tracker);

  return (
    <section className="space-y-4 rounded-lg border p-4 text-sm">
      <h4 className="font-semibold">Savings, work and retirement</h4>
      <BudgetFields settings={settings} change={change} />
      <Reserve
        plan={plan}
        rows={rows}
        today={today}
        cash={cash}
        settings={settings}
        result={result}
      />
      <SearchControls search={search} change={change} />
      <p className="text-xs text-muted-foreground">
        Search starts from your plan before any extra monthly split. Applying a
        result replaces that split and keeps your retirement dates. No money
        moves.
      </p>
      <JointOptimiser
        scenario={scenario}
        plan={jointPlan}
        settings={settings}
        ages={ages}
        apply={applyWork}
        today={today}
        mix={mix}
        cashIds={cashIds}
        ready={ready}
        tracker={tracker}
      />
      {result && (
        <SearchReport
          study={study}
          result={result}
          ages={ages}
          apply={apply}
          scenario={scenario}
        />
      )}
    </section>
  );
}

function ReserveProgress({
  target,
  balance,
}: Readonly<{
  target: number;
  balance: number;
}>) {
  const gap = target > balance;
  return (
    <div className="h-2 overflow-hidden rounded bg-muted">
      <div
        className={gap ? "h-full bg-amber-500" : "h-full bg-emerald-500"}
        style={{
          width: `${Math.max(0, Math.min(100, (balance / target) * 100))}%`,
        }}
      />
    </div>
  );
}
function reserveLabel(target: number, gap: number) {
  if (!target) return "Off";
  return gap > 0 ? `${gbp(gap)} short` : "Funded";
}
function Reserve({
  plan,
  rows,
  today,
  cash,
  settings,
  result,
}: Pick<Props, "plan" | "rows"> & {
  today: string;
  cash: HouseholdPlan["accounts"];
  settings: SavingSettings;
  result?: Result;
}) {
  const opening = rows.findLast((row) => row.date < today) ?? rows[0];
  const balance = cash.reduce(
    (n, a) => n + (opening?.balances[a.id] ?? a.balance),
    0,
  );
  const target = settings.reserveMonths * settings.essentialMonthly;
  const gap = Math.max(0, target - balance);
  return (
    <div className="rounded-md bg-muted/50 p-3 space-y-2">
      <div className="flex flex-wrap justify-between gap-1">
        <strong>Emergency fund · {reserveLabel(target, gap)}</strong>
        <span>
          {gbp(balance)} of {gbp(target)}
        </span>
      </div>
      {target > 0 && <ReserveProgress target={target} balance={balance} />}{" "}
      <p className="text-xs">
        Accessible cash at {monthLabel(opening?.date ?? plan.startDate)} ·{" "}
        {cash.map((a) => a.name).join(", ") || "No eligible accounts"}
      </p>
      {target > 0 && (
        <p>
          After bills and existing commitments, refill any gap before investing.{" "}
          {gap > 0 &&
            result &&
            (result.reserveDate
              ? `Projected to fill by ${monthLabel(result.reserveDate)}.`
              : "Still short at the planned stop.")}
        </p>
      )}
      {result?.first && (
        <p>
          First month · {gbp(result.first.spare)} available,{" "}
          {gbp(result.first.reserved)} towards the reserve.
        </p>
      )}
    </div>
  );
}
