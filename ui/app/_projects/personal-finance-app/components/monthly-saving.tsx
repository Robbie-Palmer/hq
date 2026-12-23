"use client";

import { ukTaxYearForDate } from "finance-tax-rules/historical-salary";
import {
  type SavingScenario,
  SavingScenarioSchema,
} from "personal-finance-contracts/planner-drafts";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { salaryMemberId } from "../domain/household";
import { allowanceRecovery } from "../domain/nextSaving";
import {
  type compareSavingPaths,
  type PathInput,
  staleAllowances,
} from "../domain/savingPaths";
import type { SacrificeOffer } from "../domain/savingTradeoffs";
import { monthAt } from "../domain/workSpending";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import type { SavingProps } from "./saving-panel";
import {
  Amount,
  fieldGrid,
  gbp,
  monthLabel,
  selection,
} from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

const select = selectAssetTrackerFields(
  "savingScenarios",
  "saveSavingScenario",
  "household",
  "localDatasetId",
  "householdAccounts",
  "taxPosition",
  "accountDetails",
  "currentSalaryHistory",
  "taxEstimate",
);
type Tracker = ReturnType<typeof select>;
type Result = Awaited<ReturnType<typeof compareSavingPaths>>;
// A tier keeps its identity through edits and deletions. The scenario schema
// strips these UI-only keys before saving or sending a trial to the worker.
function editorDraft(scenario: SavingScenario) {
  return {
    ...scenario,
    tiers: scenario.tiers.map((tier) => ({
      ...tier,
      rowId: crypto.randomUUID(),
    })),
  };
}
type Draft = ReturnType<typeof editorDraft>;
type Update = (patch: Partial<Draft>) => void;
type TierProps = Readonly<{ tiers: Draft["tiers"]; update: Update }>;

function EmployerTiers({ tiers, update }: TierProps) {
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer font-medium">
        Employer match ·{" "}
        {tiers.length ? `${tiers.length} custom tiers` : "Use salary terms"}
      </summary>
      <p className="text-xs text-muted-foreground">
        Each tier matches the slice above the previous limit. Custom tiers
        replace the match on extra contributions only. Existing employer pay
        stays in the plan.
      </p>
      {tiers.map((tier) => {
        const change = (patch: Partial<typeof tier>) =>
          update({
            tiers: tiers.map((v) => (v === tier ? { ...v, ...patch } : v)),
          });
        return (
          <div
            key={tier.rowId}
            className="grid grid-cols-[1fr_1fr_auto] items-end gap-2"
          >
            <Amount
              label="Up to (% of gross)"
              value={tier.employeeRateUpToBasisPoints / 100}
              max={100}
              onChange={(v) =>
                change({ employeeRateUpToBasisPoints: Math.round(v * 100) })
              }
            />
            <Amount
              label="Match (%)"
              value={tier.matchRatioBasisPoints / 100}
              max={1000}
              onChange={(v) =>
                change({ matchRatioBasisPoints: Math.round(v * 100) })
              }
            />
            <Button
              variant="ghost"
              type="button"
              onClick={() => update({ tiers: tiers.filter((v) => v !== tier) })}
            >
              Remove
            </Button>
          </div>
        );
      })}
      <AddTier tiers={tiers} update={update} />
    </details>
  );
}

function PathResults({
  result,
  scenario: s,
}: Readonly<{
  result: Result;
  scenario: SavingScenario;
}>) {
  const [first, normal] = result.years;
  const baseline = result.rows.find((r) => !r.id);
  const bridge = baseline?.bridge.bridgeEnd;
  return (
    <div className="space-y-3" aria-live="polite">
      {first && (
        <p>
          {first.year} ·{" "}
          <strong>{gbp(first.cost / first.dates.length)}/mo</strong> less
          take-home for {gbp(first.pension / first.dates.length)}/mo extra
          pension.{" "}
          {normal && (
            <>
              From {monthLabel(normal.dates[0] ?? null)} ·{" "}
              {gbp(normal.cost / normal.dates.length)}/mo less take-home.
            </>
          )}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Earliest funded retirement after a {s.shockPercent}% market fall at
        retirement ranks first. Coast means pay covers spending and mortgage
        payments until {monthLabel(s.retirementDate)}.{" "}
        {bridge
          ? `Bridge gaps total missed spending from that retirement date until ${monthLabel(bridge)}.`
          : "No later pension access date in the plan."}
      </p>
      <PathTable result={result} bridge={bridge} />
      <TaxEstimates result={result} />
    </div>
  );
}

function Metric({
  label,
  value,
  detail,
}: Readonly<{
  label: string;
  value: string;
  detail?: string;
}>) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <strong>{value}</strong>
      {detail && (
        <p className="text-xs text-muted-foreground">Stress · {detail}</p>
      )}
    </div>
  );
}

function pensionToDate(t: Tracker, memberId: string, date: string) {
  return (
    t.taxPosition?.contributions
      .filter(
        (c) =>
          c.memberId === memberId &&
          c.kind === "pension" &&
          ukTaxYearForDate(c.date) === ukTaxYearForDate(date) &&
          c.date <= date,
      )
      .reduce((sum, c) => sum + c.amountPence / 100, 0) || undefined
  );
}

function useMonthlyEditor({
  plan,
  pay,
  t,
  offer,
}: Readonly<{
  plan: PathInput["plan"];
  pay: NonNullable<SavingProps["pay"]>;
  t: Tracker;
  offer: SacrificeOffer;
}>) {
  const saved = t.savingScenarios.filter((s) => s.memberId === pay.id);
  const recordedPension = pensionToDate(t, pay.id, offer.date);
  const fresh = (): SavingScenario => {
    const startDate = `${monthAt(
      plan.startDate > offer.date ? plan.startDate : offer.date,
      1,
    ).slice(0, 7)}-01`;
    const fallback = monthAt(startDate, 120);
    const target = fallback < plan.endDate ? fallback : plan.endDate;
    return {
      id: crypto.randomUUID(),
      name: "Monthly savings",
      memberId: pay.id,
      allowanceDate: offer.date,
      startDate,
      retirementDate:
        plan.retirementDate.slice(0, 7) > startDate.slice(0, 7)
          ? `${plan.retirementDate.slice(0, 7)}-01`
          : `${target.slice(0, 7)}-01`,
      annualExtra: allowanceRecovery(offer)?.extra ?? 1200,
      isaUsed: offer.isaUsed,
      pensionPaid: recordedPension,
      shockPercent: 20,
      tiers: [],
    };
  };
  const [draft, setDraft] = useState(() => editorDraft(saved[0] ?? fresh()));
  const [previous, setPrevious] = useState<SavingScenario | undefined>(
    saved[0],
  );
  const [generation] = useState(t.localDatasetId);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const comparison = useComparison(plan, "monthly");
  const existing = previous;
  const parsed = SavingScenarioSchema.safeParse(draft);
  const dirty =
    !existing ||
    JSON.stringify(SavingScenarioSchema.parse(existing)) !==
      JSON.stringify(parsed.data);
  const update: Update = (patch) => {
    comparison.reset();
    setStatus("");
    setDraft({ ...draft, ...patch });
  };
  const selectDraft = (next: SavingScenario) => {
    comparison.reset();
    setStatus("");
    setPrevious(saved.find((v) => v.id === next.id));
    setDraft(editorDraft(next));
  };
  const owned = plan.accounts.filter((a) => {
    const owner = t.householdAccounts.find((x) => x.id === a.id)?.ownership;
    if (
      !owner ||
      a.kind === "cash" ||
      a.kind === "property" ||
      a.excludeFromSurplus ||
      (a.kind === "debt" && !a.isMortgage)
    )
      return false;
    return owner.kind === "personal"
      ? owner.memberId === pay.id
      : a.isMortgage &&
          t.household.activeScope.kind === "household" &&
          owner.shares.some((x) => x.memberId === pay.id && x.share > 0);
  });
  const accounts = owned.filter(
    (a) => a.kind !== "pension" || plan.pensionIds.includes(a.id),
  );
  const history = t.currentSalaryHistory.filter(
    (r) => salaryMemberId(r, t.household.members) === pay.id,
  );
  const cappedLoans = new Set(
    t.accountDetails
      .filter((a) => a.mortgageTerms?.overpaymentAllowance?.chargeRate)
      .map((a) => a.id),
  );
  const outdated = staleAllowances(
    draft.allowanceDate,
    plan.startDate,
    offer.date,
  );
  async function save(remove = false) {
    setBusy(true);
    try {
      const scenario = remove ? undefined : SavingScenarioSchema.parse(draft);
      await t.saveSavingScenario({
        localDatasetId: generation,
        previous,
        scenario,
      });
      if (scenario) {
        setPrevious(scenario);
        setDraft({ ...draft, name: scenario.name });
      } else selectDraft(fresh());
      setStatus(remove ? "Scenario removed." : "Scenario saved.");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "Could not save scenario.");
    } finally {
      setBusy(false);
    }
  }
  function compare() {
    setStatus("");
    void comparison.run({
      plan,
      scenario: SavingScenarioSchema.parse(draft),
      accounts,
      cappedLoans,
      offer,
      history,
    });
  }
  return {
    saved,
    opening: plan.startDate,
    existing,
    s: draft,
    update,
    selectDraft,
    fresh,
    offer,
    recordedPension,
    outdated,
    accounts,
    parsed,
    comparison,
    dirty,
    save,
    busy,
    compare,
    status,
  };
}
type Editor = ReturnType<typeof useMonthlyEditor>;
function MonthlyEditor(
  props: Readonly<Parameters<typeof useMonthlyEditor>[0]>,
) {
  const { plan, pay, offer } = props;
  const model = useMonthlyEditor(props);
  const { accounts, busy, comparison, s, update, status, outdated, parsed } =
    model;
  return (
    <div className="space-y-3">
      {!accounts.length && (
        <p>
          Assign an investment account or workplace pension to {pay.displayName}{" "}
          in Settings to compare savings.
        </p>
      )}
      <p>
        {gbp(offer.gross)} gross · {gbp(offer.employee)} salary sacrifice ·{" "}
        {gbp(offer.employer)} employer pension each year.{" "}
        {offer.policy
          ? "Using the salary’s employer policy."
          : "No extra employer match assumed."}
      </p>
      <fieldset className="space-y-3" disabled={busy}>
        <MonthlyFields model={model} />
        <EmployerTiers tiers={s.tiers} update={update} />
        <AllowanceFields model={model} />
        <ScenarioActions model={model} />
      </fieldset>
      <p className="text-xs text-muted-foreground">
        Close older Asset Tracker tabs before saving. Older versions cannot
        read, clear or replace a workspace with saved scenarios.
      </p>
      <output className="block">
        {comparison.status ||
          status ||
          (outdated
            ? "Refresh this year’s allowances."
            : parsed.error?.issues[0]?.message)}
      </output>
      {comparison.pending && (
        <Button type="button" variant="outline" onClick={comparison.reset}>
          Cancel
        </Button>
      )}
      {plan.accounts.some((a) => a.kind === "pension" && !a.accessibleFrom) && (
        <p className="text-amber-600 dark:text-amber-400">
          Some pensions stay locked throughout. Set access dates under “Pension
          access, other income and market falls” above.
        </p>
      )}
      {comparison.result && (
        <PathResults scenario={s} result={comparison.result} />
      )}
    </div>
  );
}

export function MonthlySaving({ plan, pay }: SavingProps) {
  const t = useAssetTracker(select);
  const date = todayIsoDate();
  if (
    !pay?.jurisdiction ||
    !pay.annualGrossSalary ||
    pay.annualEmployerPension == null ||
    pay.pensionMethod !== "salarySacrifice"
  )
    return (
      <p>
        Monthly comparisons need a UK salary with salary sacrifice and a pension
        destination.
      </p>
    );
  if (
    t.taxPosition?.profiles.find((p) => p.memberId === pay.id)
      ?.flexiblyAccessedPension
  )
    return <p>Flexible access needs a separate pension allowance check.</p>;
  const isaUsed =
    t.taxEstimate?.taxYear === ukTaxYearForDate(date)
      ? (t.taxEstimate.people.find((p) => p.memberId === pay.id)?.allowances
          ?.isaContributionsPence ?? 0) / 100
      : 0;
  const offer = {
    date,
    jurisdiction: pay.jurisdiction,
    gross: pay.annualGrossSalary,
    employee: pay.annualEmployeePension,
    employer: pay.annualEmployerPension,
    employeeBasis: pay.employeeBasis,
    pensionPayPeriod: pay.pensionPayPeriod,
    annualPensionablePayPence: pay.annualPensionablePayPence,
    employerMatch: 0,
    policy:
      pay.employerPolicy?.kind === "unknown" ? undefined : pay.employerPolicy,
    isaUsed,
  };
  return <MonthlyEditor t={t} pay={pay} plan={plan} offer={offer} />;
}

function AddTier({ tiers, update }: TierProps) {
  return (
    <Button
      variant="outline"
      type="button"
      size="sm"
      disabled={tiers.length >= 20}
      onClick={() =>
        update({
          tiers: [
            ...tiers,
            {
              rowId: crypto.randomUUID(),
              employeeRateUpToBasisPoints: Math.min(
                10000,
                (tiers.at(-1)?.employeeRateUpToBasisPoints ?? 0) + 500,
              ),
              matchRatioBasisPoints: 10000,
            },
          ],
        })
      }
    >
      Add match tier
    </Button>
  );
}

function PathTable({
  result,
  bridge,
}: Readonly<{
  result: Result;
  bridge: string | null | undefined;
}>) {
  return (
    <>
      <div className="divide-y rounded-lg border">
        {result.rows.map((r) => (
          <div
            key={r.id ?? "baseline"}
            className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-4 lg:grid-cols-[1.4fr_repeat(4,1fr)]"
          >
            <strong className="col-span-2 sm:col-span-4 lg:col-span-1">
              {r.label}
            </strong>
            <Metric label="Full FI" value={monthLabel(r.full)} />
            <Metric
              label="After market fall"
              value={monthLabel(r.stress.full)}
            />
            <Metric
              label="Coast from"
              value={r.coast ? monthLabel(r.coast) : "No earlier coast"}
              detail={
                r.stress.coast ? monthLabel(r.stress.coast) : "No earlier coast"
              }
            />
            <Metric
              label={bridge ? "Bridge gap" : "Funding gap"}
              value={gbp(r.bridge.gap)}
              detail={gbp(r.stressedBridge.gap)}
            />
          </div>
        ))}
      </div>
      {result.unavailable.map((message) => (
        <p key={message}>{message}</p>
      ))}
    </>
  );
}

function TaxEstimates({ result }: Readonly<{ result: Result }>) {
  const [first] = result.years;
  return (
    <details>
      <summary className="cursor-pointer">
        Tax-year estimates while still working
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        Remaining room after each alternative, including planned receipts into
        the member’s ISAs and pensions.{" "}
        {first?.dated ? "First year uses dated salary." : "Uses annual salary."}{" "}
        Regular pay is estimated from the start of the tax year through the last
        statement before retirement. National Insurance savings apply only to
        pays with extra contributions. Current rules and rates stay fixed. No
        other taxable income or carry forward.
      </p>
      {result.years.map((y) => (
        <div
          key={y.year}
          className="grid grid-cols-2 gap-2 border-t py-2 sm:grid-cols-4"
        >
          <span>
            {y.year} · {y.dates.length} pays
          </span>
          <span>{gbp(y.cost)} net cost</span>
          <span>ISA {gbp(y.isaRoom)}</span>
          <span>Pension {gbp(y.pensionRoom)}</span>
        </div>
      ))}
    </details>
  );
}

function ScenarioName({ model }: Readonly<{ model: Editor }>) {
  const id = useId();
  const { existing, selectDraft, saved, fresh, s, update } = model;
  return (
    <>
      <select
        aria-label="Saved contribution scenario"
        className={selection}
        value={existing?.id ?? ""}
        onChange={(e) =>
          selectDraft(saved.find((v) => v.id === e.target.value) ?? fresh())
        }
      >
        <option value="">New scenario</option>
        {saved.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>
      <label htmlFor={`${id}-name`} className="grid gap-1 text-xs">
        <span>Scenario name</span>
        <Input
          id={`${id}-name`}
          value={s.name}
          onChange={(e) => update({ name: e.target.value })}
        />
      </label>
    </>
  );
}

function MonthlyFields({ model }: Readonly<{ model: Editor }>) {
  const id = useId();
  const { s, update } = model;
  return (
    <div className={fieldGrid}>
      <ScenarioName model={model} />
      <Amount
        label="Extra gross pension (£/yr)"
        value={s.annualExtra}
        onChange={(annualExtra) => update({ annualExtra })}
      />
      <label htmlFor={`${id}-start`} className="grid gap-1 text-xs">
        <span>First contribution</span>
        <Input
          id={`${id}-start`}
          type="month"
          value={s.startDate.slice(0, 7)}
          onChange={(e) => update({ startDate: `${e.target.value}-01` })}
        />
      </label>
      <label htmlFor={`${id}-stop`} className="grid gap-1 text-xs">
        <span>Target retirement</span>
        <Input
          id={`${id}-stop`}
          type="month"
          value={s.retirementDate.slice(0, 7)}
          onChange={(e) => update({ retirementDate: `${e.target.value}-01` })}
        />
      </label>
      <Amount
        label="Market fall at retirement (%)"
        value={s.shockPercent}
        max={100}
        onChange={(shockPercent) => update({ shockPercent })}
      />
    </div>
  );
}

function AllowanceFields({ model }: Readonly<{ model: Editor }>) {
  const id = useId();
  const { outdated, offer, recordedPension, s, update, opening } = model;
  return (
    <details open={outdated} className="space-y-3">
      <summary className="cursor-pointer font-medium">
        Tax year · {ukTaxYearForDate(offer.date)} · {gbp(s.isaUsed)} in ISAs ·{" "}
        {s.pensionPaid == null
          ? "Estimated pension"
          : `${gbp(s.pensionPaid)} in pensions`}
      </summary>
      <div className={fieldGrid}>
        <Amount
          label="ISA paid to date (£)"
          value={s.isaUsed}
          onChange={(isaUsed) => update({ isaUsed })}
        />
        <label htmlFor={`${id}-paid`} className="grid gap-1 text-xs">
          <span>Pension to date incl. employer (£)</span>
          <Input
            id={`${id}-paid`}
            type="number"
            min="0"
            placeholder="Estimate from salary"
            value={s.pensionPaid ?? ""}
            onChange={(e) =>
              update({
                pensionPaid:
                  e.target.value === "" ? undefined : Number(e.target.value),
              })
            }
          />
        </label>
        <Button
          type="button"
          variant="outline"
          onClick={() =>
            update({
              isaUsed: offer.isaUsed,
              pensionPaid: recordedPension,
              allowanceDate: offer.date,
            })
          }
        >
          Refresh from records
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Figures as of {s.allowanceDate}. Include payments through that date.
        {opening > offer.date &&
          ` Include expected payments up to the opening valuation on ${opening}.`}
      </p>
    </details>
  );
}

function ScenarioActions({ model }: Readonly<{ model: Editor }>) {
  const {
    accounts,
    parsed,
    comparison,
    outdated,
    compare,
    dirty,
    save,
    busy,
    existing,
  } = model;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        disabled={
          !accounts.length || !parsed.success || comparison.pending || outdated
        }
        onClick={compare}
      >
        Compare monthly savings
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!dirty || !parsed.success || outdated}
        onClick={() => save()}
      >
        {busy ? "Saving…" : "Save scenario"}
      </Button>
      {existing && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => {
            if (window.confirm("Remove this saving scenario?")) void save(true);
          }}
        >
          Remove scenario
        </Button>
      )}
    </div>
  );
}
