"use client";

import type { MemberStatePension } from "finance-portfolio";
import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  currentPension,
  type PensionStress,
  pensionRates,
  pensionTrial,
  profilePensions,
} from "../domain/statePension";
import { formatAccountCurrency, todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";

const select = selectAssetTrackerFields(
  "baseCurrency",
  "employmentPayReferences",
  "household",
  "localDatasetId",
  "pensionEvidence",
);
type Inputs = ReturnType<typeof select>;
const money = (amount: number) => formatAccountCurrency(amount, "GBP");

type Controls = Readonly<{
  stress: PensionStress;
  change: (next: PensionStress) => void;
  allowAge: boolean;
}>;
function PensionStressControls({ stress, change, allowAge }: Controls) {
  const id = useId();
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1" htmlFor={id}>
        <span>Earliest payment</span>
        <select
          id={id}
          className="h-9 rounded-md border bg-background px-2"
          disabled={!allowAge || stress.paymentPercent === 0}
          value={stress.age ?? ""}
          onChange={(event) => {
            const age = Number(event.target.value);
            change({ ...stress, age: age === 70 || age === 72 ? age : null });
          }}
        >
          <option value="">Usual date</option>
          <option value="70">Age 70</option>
          <option value="72">Age 72</option>
        </select>
      </label>
      <label className="grid gap-1" htmlFor={`${id}-payment`}>
        <span>Payment retained</span>
        <select
          id={`${id}-payment`}
          className="h-9 rounded-md border bg-background px-2"
          value={stress.paymentPercent}
          onChange={(event) =>
            change({ ...stress, paymentPercent: Number(event.target.value) })
          }
        >
          {[100, 90, 80, 75, 50, 25, 0].map((n) => (
            <option key={n} value={n}>
              {n ? `${n}%` : "No pension"}
            </option>
          ))}
        </select>
      </label>
      <Button
        variant="outline"
        size="sm"
        type="button"
        onClick={() => change(currentPension)}
      >
        Reset payments
      </Button>
      {!allowAge && (
        <p>
          Add a birth month for everyone with a forecast to test later payments.
        </p>
      )}
    </div>
  );
}

type Trial = ReturnType<typeof pensionTrial>;
function Payment({
  title,
  result,
}: Readonly<{ title: string; result?: Trial }>) {
  return (
    <div className="min-w-0 space-y-1">
      <dt className="text-muted-foreground">{title}</dt>
      <dd className="font-medium tabular-nums">
        {money(result?.annualNet ?? 0)} a year after tax
      </dd>
      {result && <dd>From {result.startDate.slice(0, 7)}</dd>}
      {result?.annualGross != null && (
        <dd>
          {money(result.annualGross)} gross ·{" "}
          {money(result.annualGross - result.annualNet)} extra Income Tax
        </dd>
      )}
      {result?.total != null && (
        <dd>
          {result.total} NI years, including {result.earned} projected
        </dd>
      )}
    </div>
  );
}

const regions = {
  "england-and-northern-ireland": "England and Northern Ireland",
  scotland: "Scotland",
  wales: "Wales",
};
type Reference = Inputs["employmentPayReferences"][number];
function ProvisionalIncome({
  name,
  region,
  change,
}: Readonly<{
  name: string;
  region: Reference["jurisdiction"];
  change: (value: number) => void;
}>) {
  const id = useId();
  return (
    <div className="space-y-2">
      <label className="grid gap-1" htmlFor={id}>
        {name} · other taxable retirement income (£/year)
        <Input
          id={id}
          className="max-w-56"
          type="number"
          min={0}
          max={10000000}
          step="0.01"
          required
          defaultValue={0}
          onChange={(event) =>
            change(
              event.target.validity.valid
                ? Number(event.target.value)
                : Number.NaN,
            )
          }
        />
      </label>
      <p className="text-muted-foreground">
        Uses {pensionRates.year} rates for{" "}
        {regions[region ?? "england-and-northern-ireland"]}
        {region == null ? " (assumed)" : ""}. Include earnings and taxable
        private pension income. Exclude savings and dividends.
      </p>
    </div>
  );
}

function MemberTrial({
  base,
  trial,
  pay,
  change,
  projectWork,
  invalid,
}: Readonly<{
  base: MemberStatePension;
  trial?: MemberStatePension;
  pay?: Reference;
  change: (value: number) => void;
  projectWork: boolean;
  invalid: boolean;
}>) {
  const today = todayIsoDate();
  const usual = pensionTrial(base, today, base.startDate, projectWork);
  const adjusted =
    trial && pensionTrial(trial, today, base.startDate, projectWork);
  return (
    <section className="space-y-3 border-t pt-3" aria-label={base.name}>
      <h3 className="font-semibold">
        {base.name} ·{" "}
        {base.rateTable ? "Provisional estimate" : "Saved forecast"}
      </h3>
      {base.rateTable && (
        <ProvisionalIncome
          name={base.name}
          region={pay?.jurisdiction ?? null}
          change={change}
        />
      )}
      {invalid ? (
        <p role="alert">
          Enter an amount from £0 to £10,000,000 with up to two decimal places.
        </p>
      ) : (
        <dl className="grid gap-3 sm:grid-cols-2" aria-live="polite">
          <Payment title="Baseline" result={usual} />
          <Payment title="Stress test" result={adjusted} />
        </dl>
      )}
    </section>
  );
}

function ProvisionalRules() {
  return (
    <p className="text-muted-foreground">
      Provisional estimates use pay records from April 2016 and the current
      pension age timetable. We model zero below 10 qualifying years and one
      thirty-fifth of the{" "}
      <a
        className="underline"
        href="https://www.gov.uk/new-state-pension/what-youll-get"
      >
        {money(pensionRates.weekly)} weekly rate
      </a>{" "}
      per year up to 35. Earlier rights, NI credits and missing records can
      change the result. Check your personal forecast.
    </p>
  );
}

type TrialInputs = Readonly<{
  tracker: Inputs;
  evidence: ReturnType<Inputs["pensionEvidence"]>;
}>;

function TrialPanel({ tracker, evidence }: TrialInputs) {
  const { household, employmentPayReferences: pay } = tracker;
  const [incomes, setIncomes] = useState<Record<string, number>>({});
  const [stress, setStress] = useState(currentPension);
  const [projectWork, setProjectWork] = useState(true);
  const forecasts = profilePensions(household, pay, evidence, incomes);
  const allowAge = forecasts.every((p) =>
    household.members.some((m) => m.id === p.memberId && m.birthMonth),
  );
  const trials =
    stress === currentPension
      ? forecasts
      : profilePensions(household, pay, evidence, incomes, stress);
  if (!forecasts.length)
    return (
      <p>
        Add a personal forecast or a birth month and UK pay history to compare
        payments.
      </p>
    );
  return (
    <>
      <PensionStressControls
        stress={stress}
        change={setStress}
        allowAge={allowAge}
      />
      {forecasts.some((p) => p.qualifyingYears != null && p.working) && (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={projectWork}
            onChange={(event) => setProjectWork(event.target.checked)}
          />
          <span>
            Assume each full future April to March year qualifies for people
            with recorded take-home pay until their usual pension date.
          </span>
        </label>
      )}
      {forecasts.map((base) => (
        <MemberTrial
          key={base.memberId}
          base={base}
          trial={trials.find((t) => t.memberId === base.memberId)}
          pay={pay.find((p) => p.id === base.memberId)}
          projectWork={projectWork}
          invalid={Number.isNaN(incomes[base.memberId])}
          change={(value) =>
            setIncomes((old) => ({ ...old, [base.memberId]: value }))
          }
        />
      ))}
      {forecasts.some((p) => p.rateTable) && <ProvisionalRules />}
    </>
  );
}

export function PensionTrials() {
  const tracker = useAssetTracker(select);
  const { pensionEvidence } = tracker;
  const evidence = useMemo(
    () => (tracker.baseCurrency === "GBP" ? pensionEvidence() : []),
    [pensionEvidence, tracker.baseCurrency],
  );
  if (tracker.baseCurrency !== "GBP") return null;
  const { household, localDatasetId } = tracker;
  return (
    <Card>
      <CardHeader>
        <CardTitle>State Pension stress test</CardTitle>
        <CardDescription>
          Compare lower or later payments in today’s pounds. Delaying the start
          adds no extra NI years or deferral bonus. These temporary figures stay
          separate from your retirement projection and saved forecasts.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <TrialPanel
          key={JSON.stringify([
            localDatasetId,
            household.activeScope,
            household.members.map(({ id, birthMonth, statePension }) => [
              id,
              birthMonth,
              !!statePension,
            ]),
            evidence.map((e) => e.memberId),
          ])}
          tracker={tracker}
          evidence={evidence}
        />
        <Link
          href="/assettracker/settings#state-pensions"
          className="underline"
        >
          Review State Pension records in Settings
        </Link>
      </CardContent>
    </Card>
  );
}
