"use client";

import { ukTaxYearForDate } from "finance-tax-rules/historical-salary";
import Link from "next/link";
import { useState } from "react";
import { effectiveExpectedReturn } from "../domain/account";
import { ownershipShare, salaryMemberId } from "../domain/household";
import {
  allowanceRecovery,
  nextSaving,
  payrollTarget,
  remainingOverpaymentRoom,
  taxYearSalary,
} from "../domain/nextSaving";
import type { SacrificeOffer } from "../domain/savingTradeoffs";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { Amount, gbp, selection } from "./tradeoff-fields";

const select = selectAssetTrackerFields(
  "baseCurrency",
  "accountDetails",
  "household",
  "householdAccounts",
  "employmentPayReferences",
  "currentSalaryHistory",
  "taxPosition",
  "taxEstimate",
  "emergencyFundAnalysis",
);
type Context = ReturnType<typeof select>;
type Pay = Context["employmentPayReferences"][number];

function savingsInputs(t: Context, pay: Pay, date: string) {
  const { household } = t;
  const recipients =
    household.activeScope.kind === "household"
      ? household.members.filter((m) => m.id !== pay.id)
      : [];
  const debts = t.accountDetails.flatMap((a) => {
    if (
      !a.isOpen ||
      a.currency !== "GBP" ||
      !["mortgage", "debt"].includes(a.assetType) ||
      a.latestBalance == null ||
      a.latestBalance >= 0
    )
      return [];
    const owner = t.householdAccounts?.find((x) => x.id === a.id)?.ownership;
    if (!owner || ownershipShare(owner, pay.id) <= 0) return [];
    return [
      {
        name: a.name,
        rate: effectiveExpectedReturn(a, date),
        balance: -a.latestBalance,
        limit: remainingOverpaymentRoom(a.mortgageTerms, date),
      },
    ];
  });
  const person =
    t.taxEstimate?.taxYear === ukTaxYearForDate(date)
      ? t.taxEstimate.people.find((p) => p.memberId === pay.id)
      : undefined;
  return {
    recipients,
    debts,
    isaUsed: (person?.allowances?.isaContributionsPence ?? 0) / 100,
  };
}

type Trial = ReturnType<typeof nextSaving>;

function savingHeadline(
  t: Context,
  model: Trial,
  checked: boolean,
  extra: number,
) {
  const reserve = t.emergencyFundAnalysis?.policyTargets?.[0];
  if (reserve && reserve.fundingGap > 0)
    return `Check your ${reserve.months}-month reserve · ${gbp(reserve.fundingGap)} short`;
  if (!model) return "Check your assumptions";
  if (!checked) return "Check whether your employer will match more";
  const best = model.preferred;
  if (!best) return "No option fits the selected conditions";
  if (best.label === "Workplace pension") {
    if (model.quote.employerExtra > 0)
      return "Compare the extra employer match";
    if (model.recovery?.extra === extra)
      return "Compare restoring your Personal Allowance";
  }
  return `${best.label} leads the available one-year estimates`;
}

function taperPosition({
  threshold,
  after,
}: NonNullable<ReturnType<typeof taxYearSalary>>) {
  if (after === threshold) return "At the taper threshold";
  return `${gbp(Math.abs(threshold - after))} ${after > threshold ? "above" : "below"} the taper`;
}

function PayrollEstimate({
  base,
  t,
  pay,
}: Readonly<{
  base: SacrificeOffer;
  t: Context;
  pay: Pay;
}>) {
  const rows = (t.currentSalaryHistory ?? []).filter(
    (r) => salaryMemberId(r, t.household.members) === pay.id,
  );
  const current = taxYearSalary(base, rows);
  const next = payrollTarget(base);
  const whole = payrollTarget(base, 0, base.gross, 0, 100);
  if (!next || !whole) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {current && (
        <div>
          <p className="text-xs text-muted-foreground">
            {current.year} · dated salary estimate
          </p>
          <strong>{gbp(current.after)} after sacrifice</strong>
          <p>{taperPosition(current)}</p>
          <p className="text-xs text-muted-foreground">
            {gbp(current.gross)} gross prorated by day at{" "}
            {Number(((100 * base.employee) / base.gross).toFixed(2))}% sacrifice
            throughout. Excludes other income.
          </p>
        </div>
      )}
      <div>
        <p className="text-xs text-muted-foreground">
          Full year at {gbp(base.gross)} · salary only
        </p>
        <strong>{gbp(base.gross - base.employee)} after sacrifice</strong>
        {base.gross - base.employee > next.threshold && (
          <p>
            Estimated sacrifice to reach {gbp(next.threshold)} or less is{" "}
            {next.rate}% ({whole.rate}% for whole percentages).
          </p>
        )}
        <a
          className="underline text-xs text-muted-foreground"
          href="https://www.gov.uk/guidance/adjusted-net-income"
        >
          What else counts towards the taper?
        </a>
      </div>
    </div>
  );
}

function differenceText({
  pensionDifference: amount,
  rateDifferencePoints: points,
}: Readonly<{
  pensionDifference: number;
  rateDifferencePoints: number;
}>) {
  const direction = amount > 0 ? "ahead" : "behind";
  const difference =
    amount === 0
      ? "Same value"
      : `Pension ${gbp(Math.abs(amount))} ${direction}`;
  if (Math.abs(points) < 0.005) return difference;
  return `${difference} · ${points > 0 ? "+" : "−"}${Math.abs(points).toFixed(2)} percentage points/yr`;
}

type Withdrawal = NonNullable<ReturnType<NonNullable<Trial>["atWithdrawal"]>>;
function WithdrawalBars({ result }: Readonly<{ result: Withdrawal }>) {
  const { pension, isa, taxable, isaAvailable } = result;
  const maximum = Math.max(
    1,
    pension.proceeds,
    isa.proceeds,
    taxable?.proceeds ?? 0,
  );
  const rows = [
    { name: "Workplace pension", outcome: pension },
    {
      name: isaAvailable ? "ISA" : "ISA benchmark",
      outcome: isa,
      difference: differenceText(isa),
    },
    ...(taxable
      ? [
          {
            name: "Taxable account",
            outcome: taxable,
            difference: differenceText(taxable),
          },
        ]
      : []),
  ];
  return (
    <div aria-live="polite" className="space-y-3">
      {rows.map(({ name, outcome, difference }) => (
        <div key={name} className="space-y-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span>{name}</span>
            <span className="tabular-nums">
              <strong>{gbp(outcome.proceeds)}</strong>
              {" · "}
              <span className="text-xs">
                {(100 * outcome.annualRate).toFixed(2)}% annualised
              </span>
            </span>
          </div>
          <div aria-hidden="true" className="h-2 rounded-full bg-muted">
            <div
              className={
                outcome === pension
                  ? "h-full rounded-full bg-primary"
                  : "h-full rounded-full bg-muted-foreground"
              }
              style={{ width: `${(100 * outcome.proceeds) / maximum}%` }}
            />
          </div>
          {difference && (
            <p className="text-xs text-muted-foreground">{difference}</p>
          )}
        </div>
      ))}
    </div>
  );
}

function PensionReturn({
  model,
  growth,
  exit,
  incomeYield,
}: Readonly<{
  model: Trial;
  growth: number;
  exit: number;
  incomeYield: number;
}>) {
  const [years, setYears] = useState(25);
  if (!model || model.quote.pensionRoom < 0) return null;
  const result = model.atWithdrawal(years);
  return (
    <div className="rounded-md border p-3 space-y-3">
      <p className="font-semibold">
        After tax for the same {gbp(model.quote.cost)} of take-home
      </p>
      <label className="block">
        Years until withdrawal · {years}
        <input
          type="range"
          aria-label="Years until withdrawal"
          className="block w-full mt-2"
          min={1}
          max={60}
          value={years}
          onChange={(e) => setYears(Number(e.target.value))}
        />
      </label>
      {result ? (
        <>
          <WithdrawalBars result={result} />
          <WithdrawalAssumptions
            model={model}
            result={result}
            growth={growth}
            exit={exit}
            incomeYield={incomeYield}
          />
        </>
      ) : (
        <output className="block">
          Reduce the growth rate or withdrawal period to calculate this
          estimate.
        </output>
      )}
    </div>
  );
}

function WithdrawalAssumptions({
  model,
  result,
  growth,
  exit,
  incomeYield,
}: Readonly<{
  model: NonNullable<Trial>;
  result: Withdrawal;
  growth: number;
  exit: number;
  incomeYield: number;
}>) {
  const { taxable, isaAvailable } = result;
  return (
    <p className="text-xs text-muted-foreground">
      One deposit at {growth}% growth after fees. The full{" "}
      {gbp(model.quote.pension)} pension contribution grows before {exit}%
      withdrawal tax.{" "}
      {taxable ? (
        <>
          The UK accumulation fund’s {incomeYield}% dividend yield is included
          in the return. Estimated extra income tax {gbp(taxable.incomeTax)} and
          Capital Gains Tax {gbp(taxable.cgt)} through sale, using current pay
          and reviewed rules from {model.quote.taxYear} onwards.{" "}
        </>
      ) : (
        "Fund tax unavailable for this region or projection. "
      )}
      {!isaAvailable &&
        "The ISA is illustrative only. Check your unused allowance. "}
      Check when you can access your pension.
    </p>
  );
}

function SavingSummary({
  model,
  title,
  checked,
  extra,
}: Readonly<{
  model: Trial;
  title: string;
  checked: boolean;
  extra: number;
}>) {
  const quote = model?.quote;

  return (
    <>
      <h3 className="font-semibold text-base">{title}</h3>
      {quote && (
        <p aria-live="polite">
          {quote.pensionRoom >= 0 ? (
            <>
              Full-year illustration using {quote.taxYear} rules ·{" "}
              <strong>{gbp(quote.cost)} less take-home</strong> could put{" "}
              <strong>{gbp(quote.pension)} into your pension</strong> over a
              year. {gbp(extra - quote.cost)} less tax and NI (
              {(((extra - quote.cost) * 100) / extra).toFixed(1)}% of the
              sacrifice) · {gbp(quote.employerExtra)} extra employer
              contribution
              {!checked ? " assumed" : ""}. Before withdrawal tax.
            </>
          ) : (
            "This increase exceeds the modelled pension allowance. Pension excluded."
          )}
        </p>
      )}
    </>
  );
}

function SavingBars({
  model,
  confirmed,
}: Readonly<{ model: Trial; confirmed: boolean }>) {
  if (!model)
    return (
      <output className="block">
        Check the trial amounts, tax year and rates. Sacrifice must leave
        positive pay.
      </output>
    );
  const { quote, preferred: best } = model;
  const isaNote =
    quote.isaRoom < quote.cost ? " · too little for the full amount" : "";
  return (
    <div className="min-w-0 space-y-2">
      <p className="font-medium">
        First year including debt · {gbp(quote.cost)} upfront
      </p>
      {quote.pensionRoom >= 0 && (
        <p className="text-muted-foreground">
          Each £1 of take-home given up adds £
          {(quote.pension / quote.cost).toFixed(2)} to your pension before
          growth and withdrawal tax.
        </p>
      )}
      {model.choices.map((c, i) => (
        <div key={c.label + i} className="space-y-1">
          <div className="flex justify-between gap-2">
            <span>{c.label}</span>
            <strong className="tabular-nums">{gbp(c.value)}</strong>
          </div>
          <div className="h-1.5 rounded-full bg-muted">
            <div
              className={
                c === best
                  ? "h-full rounded-full bg-primary"
                  : "h-full rounded-full bg-muted-foreground"
              }
              style={{
                width: `${(100 * c.value) / Math.max(1, model.choices[0]?.value ?? 0)}%`,
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">{c.note}</p>
        </div>
      ))}
      <p>
        {quote.taxYear} ·{" "}
        {confirmed
          ? `${gbp(Math.max(0, quote.isaRoom))} ISA room${isaNote}`
          : "Confirm subscriptions to include your ISA"}{" "}
        · {gbp(quote.pensionRoom)} pension room after increase
      </p>
    </div>
  );
}

function useSavingTrial({
  t,
  pay,
  base,
  inputs,
}: Readonly<{
  inputs: ReturnType<typeof savingsInputs>;
  t: Context;
  pay: Pay;
  base: SacrificeOffer;
}>) {
  const { recipients, debts, isaUsed } = inputs;
  const [match, setMatch] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [checked, setChecked] = useState(false);
  const [subscriptions, setSubscriptions] = useState(isaUsed);
  const [confirmed, setConfirmed] = useState(false);
  const [recipientId, setRecipientId] = useState(recipients[0]?.id);
  const partner = recipients.find((m) => m.id === recipientId);
  const [room, setRoom] = useState(0);
  const [growth, setGrowth] = useState(5);
  const [exit, setExit] = useState(20);
  const [incomeYield, setIncomeYield] = useState(2);
  const [accessible, setAccessible] = useState(false);
  const [override, setOverride] = useState<number>();
  const recovery = allowanceRecovery(base);
  const extra =
    override ??
    (checked && match > 0 && remaining > 0
      ? remaining
      : (recovery?.extra ?? 1000));
  const model = nextSaving({
    offer: {
      ...base,
      isaUsed: subscriptions,
      employerMatch: checked ? match / 100 : 0,
      remainingMatchable: remaining,
      policy:
        checked || pay.employerPolicy?.kind === "unknown"
          ? undefined
          : pay.employerPolicy,
    },
    extra,
    investmentRate: growth / 100,
    pensionExitRate: exit / 100,
    incomeYield: incomeYield / 100,
    debts,
    isaConfirmed: confirmed,
    accessibleOnly: accessible,
    partner: partner ? { name: partner.displayName, room } : undefined,
  });
  const title = savingHeadline(
    t,
    model,
    checked || accessible || !!model?.quote.employerExtra,
    extra,
  );
  return {
    title,
    model,
    extra,
    checked,
    setChecked,
    match,
    setMatch,
    remaining,
    setRemaining,
    subscriptions,
    setSubscriptions,
    confirmed,
    setConfirmed,
    partner,
    recipients,
    setRecipientId,
    room,
    setRoom,
    growth,
    setGrowth,
    exit,
    setExit,
    incomeYield,
    setIncomeYield,
    override,
    setOverride,
    accessible,
    setAccessible,
  };
}

type TrialState = ReturnType<typeof useSavingTrial>;

type TrialProps = Readonly<{ trial: TrialState }>;

function EmployerFields({ trial }: TrialProps) {
  const { checked, setChecked, match, setMatch, remaining, setRemaining } =
    trial;
  return (
    <>
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
        />
        <span>
          I’ve checked my employer’s match and want to enter it manually
        </span>
      </label>
      {checked && (
        <div className="grid grid-cols-2 gap-3">
          <Amount
            label="Match on extra (%)"
            value={match}
            max={500}
            onChange={setMatch}
          />
          <Amount
            label="My remaining matchable pay (£/yr)"
            value={remaining}
            onChange={setRemaining}
          />
        </div>
      )}
    </>
  );
}

function GiftFields({ trial }: TrialProps) {
  const {
    partner,
    recipients,
    setRecipientId,
    room,
    setRoom,
    model,
    confirmed,
  } = trial;
  const quote = model?.quote;
  if (!confirmed || !quote || quote.isaRoom >= quote.cost || !partner)
    return null;
  return (
    <>
      {recipients.length > 1 && (
        <label className="grid gap-1">
          <span>Gift recipient</span>
          <select
            className={selection}
            value={partner.id}
            onChange={(e) => {
              setRecipientId(e.target.value);
              setRoom(0);
            }}
          >
            {recipients.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
          </select>
        </label>
      )}
      <Amount
        label={`${partner.displayName}’s confirmed unused ISA allowance (£)`}
        value={room}
        onChange={setRoom}
      />
      <p className="text-xs text-muted-foreground">
        Compare an outright cash gift. Only {partner.displayName} can choose to
        subscribe to their own ISA. No shared allowance or marriage tax relief
        assumed.
      </p>
    </>
  );
}

function ContributionFields({ trial }: TrialProps) {
  const {
    extra,
    subscriptions,
    setSubscriptions,
    confirmed,
    setConfirmed,
    setRoom,
    override,
    setOverride,
  } = trial;
  return (
    <>
      <EmployerFields trial={trial} />
      <div className="grid grid-cols-2 gap-3">
        <Amount
          label="Extra salary sacrifice (£/yr)"
          value={extra}
          onChange={setOverride}
        />
        <Amount
          label="My ISA subscriptions (£ this tax year)"
          value={subscriptions}
          onChange={(v) => {
            setSubscriptions(v);
            setConfirmed(false);
            setRoom(0);
          }}
        />
      </div>
      {override !== undefined && (
        <button
          type="button"
          className="underline"
          onClick={() => setOverride(undefined)}
        >
          Reset suggested amount
        </button>
      )}
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => {
            setConfirmed(e.target.checked);
            setRoom(0);
          }}
        />
        <span>I’ve checked ISA payments across all providers</span>
      </label>
      <GiftFields trial={trial} />
    </>
  );
}
function ReturnFields({ trial }: TrialProps) {
  const { growth, setGrowth, exit, setExit, incomeYield, setIncomeYield } =
    trial;
  return (
    <div className="grid grid-cols-3 gap-2">
      <Amount
        label="Growth after fees (%)"
        min={-100}
        max={100}
        value={growth}
        onChange={setGrowth}
      />
      <Amount
        label="Pension exit tax (%)"
        max={100}
        value={exit}
        onChange={setExit}
      />
      <Amount
        label="Dividend yield within return (%)"
        max={100}
        value={incomeYield}
        onChange={setIncomeYield}
      />
    </div>
  );
}

function SavingAssumptions() {
  return (
    <>
      <p className="mt-3 text-xs text-muted-foreground">
        Illustration only. Assumes even pay, salary sacrifice, no other income,
        pension inputs or carry forward. Check minimum pay, available cash and
        charges. Compares a single deposit plus growth after the taxes shown, or
        debt reduced plus a year’s interest at today’s rate. Returns can fall.
        Assumes unused dividend and capital gains allowances each year. Trial
        inputs reset on reload.
      </p>
      <Link href="/assettracker/planning" className="underline">
        Check retirement funding and access dates
      </Link>
    </>
  );
}

function SavingTrial(props: Parameters<typeof useSavingTrial>[0]) {
  const { base, t, pay } = props;
  const [opened, setOpened] = useState(false);
  const trial = useSavingTrial(props);
  const { title, model, extra, checked, accessible, setAccessible } = trial;
  return (
    <div className="min-w-0 space-y-2">
      <PayrollEstimate base={base} pay={pay} t={t} />
      <SavingSummary
        title={title}
        model={model}
        checked={checked}
        extra={extra}
      />
      <Link
        className="block underline"
        href="/assettracker/planning#monthly-saving"
      >
        Compare monthly savings and pension bridging
      </Link>
      <details onToggle={(e) => e.currentTarget.open && setOpened(true)}>
        <summary className="w-fit cursor-pointer rounded-md border px-3 py-1.5 font-medium">
          Compare the next contribution
        </summary>
        <label className="mt-3 flex items-center gap-2">
          <input
            type="checkbox"
            checked={accessible}
            onChange={(e) => setAccessible(e.target.checked)}
          />
          <span>Prioritise investments I can access before pension age</span>
        </label>
        <div className="mt-3 grid gap-4 lg:grid-cols-2">
          <div className="min-w-0 space-y-3">
            <p>
              {gbp(base.gross)} salary · {gbp(base.employee)} sacrificed ·{" "}
              {gbp(base.employer)} from employer per year
            </p>
            <ContributionFields trial={trial} />
            <ReturnFields trial={trial} />
          </div>
          <div className="min-w-0 space-y-4">
            {opened && (
              <PensionReturn
                model={model}
                growth={trial.growth}
                exit={trial.exit}
                incomeYield={trial.incomeYield}
              />
            )}
            <SavingBars model={model} confirmed={trial.confirmed} />
          </div>
        </div>
        <SavingAssumptions />
      </details>
    </div>
  );
}

function SavingsHeader({
  people,
  pay,
  setMember,
}: Readonly<{ people: Pay[]; pay: Pay; setMember: (id: string) => void }>) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-medium text-muted-foreground">
        Next saving opportunity
      </h2>
      {people.length > 1 && (
        <select
          className={selection}
          aria-label="Whose savings to compare"
          value={pay.id}
          onChange={(e) => setMember(e.target.value)}
        >
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function NextSaving() {
  const t = useAssetTracker(select);
  const [member, setMember] = useState("");
  const people = t.employmentPayReferences ?? [];
  const pay = people.find((p) => p.id === member) ?? people[0];
  if (t.baseCurrency !== "GBP" || !pay)
    return (
      <p>
        To compare UK savings options, select GBP and{" "}
        <Link className="underline" href="/assettracker/imports#salary">
          add current pay details
        </Link>
        .
      </p>
    );
  const { base, flexible } = savingOffer(t, pay);
  const inputs = base && savingsInputs(t, pay, base.date);
  return (
    <section
      aria-label="Next saving opportunity"
      className="space-y-2 rounded-lg border bg-card p-4 text-sm"
    >
      <SavingsHeader people={people} pay={pay} setMember={setMember} />
      {base && inputs ? (
        <SavingTrial
          inputs={inputs}
          key={JSON.stringify([
            pay.id,
            base,
            pay.employerPolicy,
            inputs.isaUsed,
            inputs.recipients.map((m) => m.id),
          ])}
          t={t}
          pay={pay}
          base={base}
        />
      ) : (
        <p>
          {flexible
            ? "Check your pension allowance after flexible access."
            : "This comparison needs a UK salary, tax region and salary sacrifice pension. It assumes full-year UK residence, category A NI, no directorship and no taxable benefits."}{" "}
          <Link className="underline" href="/assettracker/income">
            Review income
          </Link>
        </p>
      )}
    </section>
  );
}

function savingOffer(t: Context, pay: Pay) {
  const gross = pay.annualGrossSalary ?? pay.annualRecordedGrossPay;
  const profile = t.taxPosition?.profiles.find((p) => p.memberId === pay.id);
  const flexible = profile?.flexiblyAccessedPension;
  const supported =
    !profile ||
    (profile.residence === "full-year-uk" &&
      profile.nationalInsuranceCategory === "A" &&
      !profile.isCompanyDirector &&
      !profile.hasTaxableBenefits);
  const base: SacrificeOffer | null =
    gross &&
    pay.jurisdiction &&
    !flexible &&
    supported &&
    pay.pensionMethod === "salarySacrifice" &&
    pay.annualEmployerPension != null
      ? {
          date: todayIsoDate(),
          jurisdiction: pay.jurisdiction,
          gross,
          employee: pay.annualEmployeePension,
          employer: pay.annualEmployerPension,
          employeeBasis: pay.employeeBasis,
          pensionPayPeriod: pay.pensionPayPeriod,
          annualPensionablePayPence: pay.annualPensionablePayPence,
          employerMatch: 0,
          isaUsed: 0,
        }
      : null;
  return { base, flexible };
}
