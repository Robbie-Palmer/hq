"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  CONSULTANCY_TAX_YEAR,
  DEFAULT_DIRECTOR_SALARY,
} from "personal-finance-contracts/consultancy-comparison";
import type {
  HouseholdScenario,
  TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import { useId, useState } from "react";
import { calculateJobMoveCompensation } from "../domain/jobMoveScenario";
import { fourDayPay } from "../domain/scenarioTaxes";
import {
  consultancyReport,
  consultancyTaxes,
} from "../domain/scenarioTimeline";
import { monthAt } from "../domain/workSpending";
import { todayIsoDate } from "../lib";
import type { AssetTrackerContextValue } from "./asset-tracker-provider";

import { Amount, gbp, monthLabel, selection } from "./tradeoff-fields";

type Sources = Pick<
  AssetTrackerContextValue,
  | "accountDetails"
  | "jobMoveScenarios"
  | "household"
  | "employmentPayReferences"
>;
type Props = Readonly<{
  scenario: HouseholdScenario;
  tracker: Sources;
  start: string;
  change: (events: TimelineEvent[] | undefined) => void;
}>;
type Update = (next: TimelineEvent) => void;

const names = {
  work: "Change pay or hours",
  break: "Career break",
  consultancy: "Outside-IR35 contract",
  cost: "Expense",
  receipt: "Receipt",
  move: "Move home",
  job: "Saved job",
};
function Choice({
  label,
  value,
  options,
  select,
}: Readonly<{
  label: string;
  value: string;
  options: { id: string; name: string }[];
  select: (v: string) => void;
}>) {
  const id = useId();
  return (
    <label className="grid min-w-0 gap-1 text-xs" htmlFor={id}>
      {label}
      <select
        id={id}
        className={selection}
        value={value}
        onChange={(e) => select(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function makeEvent(
  kind: string,
  { scenario: s, tracker: t, start }: Props,
): TimelineEvent {
  const date = monthAt(`${start.slice(0, 7)}-01`, 1);
  const person = s.members[0];
  if (!person) throw new Error("Add a household member first.");
  const base = { id: crypto.randomUUID(), date };
  const memberId = person.memberId;
  switch (kind) {
    case "work":
      return {
        ...base,
        kind,
        memberId,
        label: names.work,
        monthlyTakeHome: person.monthlyTakeHome,
        monthlyPension: person.monthlyPension,
      };
    case "break":
      return { ...base, kind, memberId, label: names.break, through: date };
    case "consultancy":
      return {
        ...base,
        kind,
        memberId,
        label: names.consultancy,
        dayRate: 500,
        daysPerWeek: 5,
        weeksOff: 6,
        annualCosts: 0,
        directorSalary: DEFAULT_DIRECTOR_SALARY,
        monthlyPension: 0,
        jurisdiction:
          t.employmentPayReferences.find((p) => p.id === memberId)
            ?.jurisdiction ?? "england-and-northern-ireland",
      };
    case "cost":
    case "receipt":
      return { ...base, kind, label: names[kind], amount: 0 };
    case "move":
      return {
        ...base,
        kind,
        label: names.move,
        propertyId: "",
        cashId: "",
        salePrice: 0,
        replacementPrice: 0,
        fees: 0,
        tax: 0,
      };
    default: {
      const job = t.jobMoveScenarios.find((j) => kind === `job:${j.id}`);
      if (!job) throw new Error("Select a job.");
      return {
        ...base,
        kind: "job",
        jobId: job.id,
        label: job.name.slice(0, 120),
        memberId: job.householdMemberId ?? "primary",
        date: job.transitionDate,
      };
    }
  }
}
type Contract = Extract<TimelineEvent, { kind: "consultancy" }>;
function contractNet(e: Contract) {
  try {
    const report = consultancyReport(e);
    const tax = consultancyTaxes(report);
    return `${gbp(report.household.spendableCashPence / 1200)} monthly take-home · Annual income and dividend tax ${gbp(tax.personal)} · Employee NI ${gbp(tax.ni)} · Employer NI ${gbp(tax.employer)} · Corporation tax ${gbp(tax.company)}`;
  } catch {
    return "Check the contract terms.";
  }
}
function ContractFields({
  event: e,
  update,
}: Readonly<{
  event: Contract;
  update: Update;
}>) {
  return (
    <>
      <Amount
        label="Day rate before VAT (£)"
        value={e.dayRate}
        onChange={(dayRate) => update({ ...e, dayRate })}
      />
      <Amount
        label="Days per week"
        max={7}
        value={e.daysPerWeek}
        onChange={(daysPerWeek) => update({ ...e, daysPerWeek })}
      />
      <Amount
        label="Weeks off per year"
        max={52}
        value={e.weeksOff}
        onChange={(weeksOff) => update({ ...e, weeksOff })}
      />
      <Amount
        label="Annual company costs (£)"
        value={e.annualCosts}
        onChange={(annualCosts) => update({ ...e, annualCosts })}
      />
      <Amount
        label="Annual director salary (£)"
        value={e.directorSalary}
        onChange={(directorSalary) => update({ ...e, directorSalary })}
      />
      <Choice
        label="Tax jurisdiction"
        options={[
          {
            id: "england-and-northern-ireland",
            name: "England or Northern Ireland",
          },
          { id: "wales", name: "Wales" },
          { id: "scotland", name: "Scotland" },
        ]}
        value={e.jurisdiction}
        select={(v) =>
          update({ ...e, jurisdiction: v as Contract["jurisdiction"] })
        }
      />
      <p className="col-span-full text-xs">
        {contractNet(e)} · Salary and distributed profit using{" "}
        {CONSULTANCY_TAX_YEAR} rules throughout.
      </p>
    </>
  );
}

type Move = Extract<TimelineEvent, { kind: "move" }>;
type MoveFieldProps = Readonly<{
  event: Move;
  update: Update;
  tracker: Sources;
  currency: string;
}>;

function moveAccounts(
  tracker: Sources,
  currency: string,
  kind: string,
  label: string,
) {
  return [
    { id: "", name: label },
    ...tracker.accountDetails.filter(
      (account) =>
        account.assetType === kind &&
        account.isOpen &&
        account.currency === currency &&
        account.latestBalance != null,
    ),
  ];
}

function MovePropertyFields({
  event: e,
  update,
  tracker: t,
  currency,
}: MoveFieldProps) {
  return (
    <>
      <Choice
        label="Current home"
        value={e.retain ? "let" : "sell"}
        options={[
          { id: "sell", name: "Sell" },
          { id: "let", name: "Keep and let" },
        ]}
        select={(value) => update({ ...e, retain: value === "let" })}
      />
      <Choice
        label={e.retain ? "Property to let" : "Property sold"}
        value={e.propertyId}
        options={moveAccounts(t, currency, "property", "Choose home")}
        select={(propertyId) =>
          update({
            ...e,
            propertyId,
            mortgageId: t.accountDetails.find(
              (account) =>
                account.isOpen &&
                account.assetType === "mortgage" &&
                account.linkedAccountId === propertyId &&
                account.latestBalance != null &&
                account.currency === currency,
            )?.id,
          })
        }
      />
    </>
  );
}

function MoveMortgageField({
  event: e,
  update,
  tracker: t,
  currency,
}: MoveFieldProps) {
  if (e.retain) return null;
  const linked = t.accountDetails.filter(
    (a) =>
      a.isOpen &&
      a.assetType === "mortgage" &&
      a.linkedAccountId === e.propertyId &&
      a.latestBalance != null &&
      a.currency === currency,
  );
  const profiled = t.accountDetails.some(
    (a) => a.id === e.propertyId && a.propertyProfile,
  );
  if (profiled && linked.length)
    return (
      <p className="text-xs">
        Mortgages to clear
        <br />
        {linked.map((a) => a.name).join(", ")}
      </p>
    );
  return (
    <Choice
      label="Mortgage to clear"
      value={e.mortgageId ?? ""}
      options={moveAccounts(t, currency, "mortgage", "No mortgage")}
      select={(mortgageId) =>
        update({ ...e, mortgageId: mortgageId || undefined })
      }
    />
  );
}

function MoveMoneyFields({
  event: e,
  update,
  tracker: t,
  currency,
}: MoveFieldProps) {
  return (
    <>
      <Choice
        label={e.retain ? "Buy from" : "Cash account for sale"}
        value={e.cashId}
        options={moveAccounts(t, currency, "cash", "Choose account")}
        select={(cashId) => update({ ...e, cashId })}
      />
      {!e.retain && (
        <Amount
          label="Sale price"
          value={e.salePrice}
          onChange={(salePrice) => update({ ...e, salePrice })}
        />
      )}
      <Amount
        label="Replacement home price"
        value={e.replacementPrice}
        onChange={(replacementPrice) => update({ ...e, replacementPrice })}
      />
      <Amount
        label="Monthly rent after move"
        value={e.monthlyRent ?? 0}
        onChange={(monthlyRent) => update({ ...e, monthlyRent })}
      />
      <Amount
        label="Moving and legal fees"
        value={e.fees}
        onChange={(fees) => update({ ...e, fees })}
      />
      <Amount
        label="Taxes on move"
        value={e.tax}
        onChange={(tax) => update({ ...e, tax })}
      />
      <p className="col-span-full text-xs text-muted-foreground">
        {e.retain
          ? "Set the letting start and rent in Recorded properties. The old mortgage continues. Enter the cash price of the new home and purchase taxes, or leave the price at zero to use the monthly rent."
          : "The selected cash account receives surplus sale proceeds or covers a shortfall first. Enter both a replacement price and monthly rent to compare buying with renting. Leave the replacement price at zero when the saved timeline rents after the move."}
      </p>
    </>
  );
}

function MoveFields(props: MoveFieldProps) {
  return (
    <>
      <MovePropertyFields {...props} />
      <MoveMortgageField {...props} />
      <MoveMoneyFields {...props} />
    </>
  );
}

function JobPayroll({
  tracker,
  id,
}: Readonly<{ tracker: Sources; id: string }>) {
  const job = tracker.jobMoveScenarios.find((j) => j.id === id);
  if (!job) return null;
  try {
    const { payroll, calculation, annualTakeHomePay } =
      calculateJobMoveCompensation(job);
    if (!payroll || calculation.kind !== "tax-derived")
      return calculation.kind === "manual-override"
        ? " Manual take-home pay has no tax breakdown."
        : null;
    return (
      <span className="block text-xs text-muted-foreground">
        Annual estimate ({calculation.taxYear}) · Income tax{" "}
        {gbp(payroll.incomeTax)} · Employee NI {gbp(payroll.employeeNI)} ·
        Take-home {gbp(annualTakeHomePay)}
      </span>
    );
  } catch {
    return null;
  }
}
function EventStart({
  event: e,
  update,
}: Readonly<{
  event: TimelineEvent;
  update: Update;
}>) {
  const id = useId();
  return (
    <>
      <label className="grid gap-1 text-xs" htmlFor={id}>
        Name
        <Input
          id={id}
          maxLength={120}
          value={e.label}
          onChange={(a) => update({ ...e, label: a.target.value })}
        />
      </label>
      <label className="grid gap-1 text-xs" htmlFor={`${id}-start`}>
        Starts
        <Input
          id={`${id}-start`}
          type="date"
          value={e.date}
          onChange={(a) => {
            const date = a.target.value;
            update(
              "through" in e &&
                e.through &&
                (e.through === e.date || e.through < date)
                ? { ...e, date, through: date }
                : { ...e, date },
            );
          }}
        />
      </label>
    </>
  );
}

function EventPayment({
  event: e,
  update,
}: Readonly<{
  event: TimelineEvent;
  update: Update;
}>) {
  const id = useId();
  return (
    <>
      {"amount" in e && (
        <Amount
          label={e.through ? "Monthly amount" : "Amount"}
          value={e.amount}
          onChange={(amount) => update({ ...e, amount })}
        />
      )}
      {(e.kind === "break" || "amount" in e) && (
        <label className="grid gap-1 text-xs" htmlFor={`${id}-end`}>
          {e.kind === "break"
            ? "Last month off"
            : "Monthly through (blank for once)"}
          <Input
            id={`${id}-end`}
            type="date"
            value={e.through ?? ""}
            onChange={(a) =>
              update(
                e.kind === "break"
                  ? { ...e, through: a.target.value }
                  : { ...e, through: a.target.value || undefined },
              )
            }
          />
        </label>
      )}
    </>
  );
}

function EventPerson({
  event: e,
  update,
  tracker: t,
  scenario: s,
}: Readonly<{
  event: TimelineEvent;
  update: Update;
  tracker: Sources;
  scenario: HouseholdScenario;
}>) {
  if (!("memberId" in e)) return null;
  return (
    <Choice
      label="Person"
      value={e.memberId}
      options={t.household.members
        .filter((p) => s.members.some((m) => p.id === m.memberId))
        .map((p) => ({ id: p.id, name: p.displayName }))}
      select={(memberId) => update({ ...e, memberId })}
    />
  );
}

function Fields({
  event: e,
  update,
  tracker: t,
  scenario: s,
}: Readonly<{
  event: TimelineEvent;
  update: Update;
  tracker: Sources;
  scenario: HouseholdScenario;
}>) {
  const person =
    "memberId" in e
      ? t.household.members.find((p) => p.id === e.memberId)
      : undefined;
  if (e.kind === "job")
    return (
      <p className="col-span-full text-sm">
        {person?.displayName} · {monthLabel(e.date)} · Edit pay, pension and
        linked costs in the Job moves tab. Set spending and pension destination
        in this plan.
        <JobPayroll tracker={t} id={e.jobId} />
      </p>
    );
  return (
    <>
      <EventStart event={e} update={update} />
      <EventPerson event={e} update={update} tracker={t} scenario={s} />
      {e.kind === "work" && (
        <Amount
          label="Monthly take-home"
          value={e.monthlyTakeHome}
          onChange={(monthlyTakeHome) => update({ ...e, monthlyTakeHome })}
        />
      )}
      {"monthlyPension" in e && (
        <Amount
          label="Total monthly pension in"
          value={e.monthlyPension}
          onChange={(monthlyPension) => update({ ...e, monthlyPension })}
        />
      )}
      {e.kind === "consultancy" && <ContractFields event={e} update={update} />}
      {e.kind === "move" && (
        <MoveFields
          event={e}
          update={update}
          tracker={t}
          currency={s.currency}
        />
      )}
      <EventPayment event={e} update={update} />
    </>
  );
}

function PersonChoice({
  scenario: s,
  tracker: t,
  memberId,
  set,
}: Pick<Props, "scenario" | "tracker"> & {
  memberId: string;
  set: (id: string) => void;
}) {
  return (
    <>
      {s.members.length > 1 && (
        <Choice
          label="Whose work changes?"
          value={memberId}
          select={set}
          options={s.members.map((m) => ({
            id: m.memberId,
            name:
              t.household.members.find((p) => p.id === m.memberId)
                ?.displayName ?? m.memberId,
          }))}
        />
      )}
    </>
  );
}

function Childcare({ date, add }: Readonly<{ date: string; add: Update }>) {
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        add({
          kind: "cost",
          id: crypto.randomUUID(),
          date,
          through: date,
          label: "Childcare",
          amount: 0,
        })
      }
    >
      Childcare
    </Button>
  );
}

function QuickChanges({ scenario: s, tracker: t, start, change }: Props) {
  const [id, setId] = useState("");
  const person = s.members.find((m) => m.memberId === id) ?? s.members[0];
  if (!person) return null;
  const { memberId } = person;
  const date = monthAt(`${start.slice(0, 7)}-01`, 1);
  const pay = t.employmentPayReferences.find((p) => p.id === memberId);
  const reduced =
    s.currency === "GBP" ? fourDayPay(pay, todayIsoDate()) : undefined;
  const add = (e: TimelineEvent) => change([...(s.events ?? []), e]);
  const role = (label: string, monthlyTakeHome = 0, monthlyPension = 0) =>
    add({
      kind: "work",
      id: crypto.randomUUID(),
      date,
      memberId,
      label,
      monthlyTakeHome,
      monthlyPension,
    });
  return (
    <div className="rounded-md bg-muted/40 p-3 space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <PersonChoice
          scenario={s}
          tracker={t}
          memberId={memberId}
          set={setId}
        />
        <Button size="sm" variant="outline" onClick={() => role("Leave work")}>
          Leave work
        </Button>
        {reduced && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              role(
                "Four-day week",
                reduced.monthlyTakeHome,
                reduced.monthlyPension,
              )
            }
          >
            Four-day week
          </Button>
        )}
        <Childcare date={date} add={add} />
      </div>
      <p className="text-xs text-muted-foreground">
        Start in {monthLabel(date)} and adjust below. Leaving work stops pay and
        contributions.
        {reduced &&
          ` Four days assumes 80% of gross salary and pension contributions, with estimated take-home of ${gbp(reduced.monthlyTakeHome)} a month under current payroll rules.`}
      </p>
    </div>
  );
}

function AddEvent(props: Props) {
  const { scenario: s, tracker: t, change } = props;
  const events = s.events ?? [];
  const [kind, setKind] = useState("cost");
  const options = Object.entries(names)
    .filter(
      ([id]) =>
        id !== "job" &&
        (id !== "consultancy" || s.currency === "GBP") &&
        (id !== "move" || !s.scopeMemberId),
    )
    .map(([id, name]) => ({ id, name }));
  for (const job of t.jobMoveScenarios ?? []) {
    if (
      job.currency === s.currency &&
      s.members.some((m) => m.memberId === (job.householdMemberId ?? "primary"))
    )
      options.push({ id: `job:${job.id}`, name: `Job · ${job.name}` });
  }
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Choice
        label="Add to timeline"
        options={options}
        value={kind}
        select={setKind}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={!s.members.length || !options.some((o) => o.id === kind)}
        onClick={() => change([...events, makeEvent(kind, props)])}
      >
        Add event
      </Button>
    </div>
  );
}

export function ScenarioEvents(props: Props) {
  const { scenario: s, tracker: t, change } = props;
  const events = s.events ?? [];

  return (
    <section className="space-y-3" aria-label="Plan timeline">
      <h3 className="font-semibold">What changes?</h3>
      <QuickChanges {...props} />
      <AddEvent {...props} />
      <p className="text-xs text-muted-foreground">
        Changes apply for whole months. A break pauses pay and pension until
        work resumes. A new role replaces the previous one.
      </p>
      {events.map((e) => (
        <div
          key={e.id}
          className="space-y-2 rounded-md border-l-4 border-primary/40 bg-muted/40 p-3"
        >
          <div className="flex items-center justify-between gap-2 text-sm">
            <strong>
              {e.date && monthLabel(e.date)} ·{" "}
              {e.kind === "move" ? "Move home" : names[e.kind]}
            </strong>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove ${e.label}`}
              onClick={() =>
                change(
                  events.length === 1
                    ? undefined
                    : events.filter((a) => a.id !== e.id),
                )
              }
            >
              Remove
            </Button>
          </div>
          <div className="grid min-w-0 grid-cols-1 items-end gap-2 sm:grid-cols-2 xl:grid-cols-3">
            <Fields
              tracker={t}
              scenario={s}
              event={e}
              update={(next) =>
                change(events.map((a) => (a.id === e.id ? next : a)))
              }
            />
          </div>
        </div>
      ))}
    </section>
  );
}
