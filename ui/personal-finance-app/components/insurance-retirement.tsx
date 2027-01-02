import { Button } from "@hq/ui/button";
import { statePensionMonth } from "finance-portfolio";
import type { Output } from "../domain/comparisonTasks";
import type { Study } from "../domain/insuranceOptions";
import { ageInMonth } from "../domain/profileAge";
import { EsaComparison } from "./esa-comparison";
import { PolicyMonth } from "./insurance-library";
import { useMarketMix } from "./investment-mix";
import { gbp, monthLabel, selection } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Person = { id: string; displayName: string; birthMonth?: string };
type Result = Output<"insuranceRetirement">;

function dates({ s, policy, plan }: Study, a: Person, stop: string) {
  const spa =
    (a.birthMonth && statePensionMonth(a.birthMonth)?.startDate) ||
    plan.statePensions?.find((r) => r.memberId === a.id)?.startDate;
  const until =
    policy.retirementTest?.until ??
    (spa && spa > stop && spa <= s.endDate ? spa : stop);
  return { spa, until };
}
function duration(n: number) {
  return (
    [
      Math.floor(n / 12) ? `${Math.floor(n / 12)} yr` : "",
      n % 12 ? `${n % 12} mo` : "",
    ]
      .filter(Boolean)
      .join(" ") || "0 mo"
  );
}
function workChange(row: Result["rows"][number]) {
  if (row.extra == null) return "No tested date covers all spending.";
  const work = row.extra
    ? `${duration(row.extra)} extra work`
    : "Planned date works";
  if (!row.indices.length) return work;
  if (row.saved == null) return `${work} · no funded date without insurance`;
  if (!row.saved) return `${work} · same as self-insuring`;
  return `${work} · ${duration(Math.abs(row.saved))} ${row.saved > 0 ? "less" : "more"} than self-insuring`;
}
function Support({
  support: v,
}: Readonly<{ support: NonNullable<Result["support"]> }>) {
  const creditDescription = v.credit
    ? `NI credits add ${v.credit.years} qualifying ${yearLabel(v.credit.years)} · ${gbp(v.credit.pensionGain)} more State Pension per year`
    : "Add a qualifying-years estimate to see how NI credits affect State Pension.";
  return (
    <div className="space-y-1 text-sm">
      <p>
        Statutory support during absence ·{" "}
        <strong>{gbp(v.net)} after tax</strong>
      </p>
      <p className="text-xs text-muted-foreground">
        SSP {gbp(v.ssp)} + ESA {gbp(v.esa)} − income tax {gbp(v.tax)}
      </p>
      <p>{creditDescription}</p>
    </div>
  );
}

function yearLabel(years: number) {
  return years === 1 ? "year" : "years";
}

function OutcomeRow({
  row,
  result,
  person,
}: Readonly<{
  row: Result["rows"][number];
  result: Result;
  person: Person;
}>) {
  const age = row.date && ageInMonth(person.birthMonth, row.date);
  const ageLabel = age == null ? "" : ` · age ${age}`;
  const dateLabel = row.date
    ? monthLabel(row.date) + ageLabel
    : "No funded date found";
  return (
    <div className="space-y-1 border-t pt-2">
      <div className="flex flex-wrap justify-between gap-x-3 text-sm font-medium">
        <span>
          {row.label} · £{row.premium.toFixed(2)}/mo
        </span>
        <span>{dateLabel}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div
          className={
            row.extra == null ? "h-full bg-destructive" : "h-full bg-primary"
          }
          style={{
            width: `${(100 * (row.extra ?? result.months)) / Math.max(1, result.months)}%`,
          }}
        />
      </div>
      <p className="text-sm">{workChange(row)}</p>
      <p className="text-xs text-muted-foreground">
        At {monthLabel(result.until)} ·{" "}
        {row.gap
          ? `first shortfall ${monthLabel(row.gap)}`
          : "spending covered"}
        {result.trials > 0 &&
          ` · shortfall in ${row.failures}/${result.trials} market paths (${((100 * row.failures) / result.trials).toFixed(1)}%)`}
        {row.fullPremiums > 0 &&
          ` · ${gbp(row.claimPremiums)} premiums with this incident, ${gbp(row.fullPremiums)} without`}
        {row.skipped && " · some transfers could not be made"}
      </p>
    </div>
  );
}

function Outcomes({
  result: r,
  person,
}: Readonly<{ result: Result; person: Person }>) {
  return (
    <div className="space-y-3" aria-live="polite">
      {r.branches && (
        <EsaComparison
          branches={r.branches}
          trials={r.trials}
          until={r.until}
        />
      )}
      {r.support && <Support support={r.support} />}
      <p className="text-xs text-muted-foreground">
        Extra work from {monthLabel(r.stop)} · first month with spending funded
        through forecast end at planned returns
      </p>
      {r.rows.map((row) => (
        <OutcomeRow key={row.label} row={row} result={r} person={person} />
      ))}
    </div>
  );
}

type RetirementControlsProps = Readonly<{
  input: Study;
  people: Person[];
  person: Person;
  stop: string;
  spa?: string;
  until: string;
  change: (value: Study["policy"]) => void;
}>;

function WorkerSelect({
  input,
  people,
  person,
  change,
}: Pick<RetirementControlsProps, "input" | "people" | "person" | "change">) {
  const { policy, s } = input;
  if (people.length < 2) return null;
  return (
    <label className="grid gap-1 text-xs">
      <span>Who keeps working?</span>
      <select
        className={selection}
        value={person.id}
        onChange={(event) => {
          const memberId = event.target.value;
          change({
            ...policy,
            retirementTest: {
              memberId,
              until: s.members.find((member) => member.memberId === memberId)!
                .stopDate,
            },
          });
        }}
      >
        {people.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.displayName}
          </option>
        ))}
      </select>
    </label>
  );
}

function RetirementControls({
  input,
  people,
  person,
  stop,
  spa,
  until,
  change,
}: RetirementControlsProps) {
  const { policy, s } = input;
  return (
    <>
      <div className="flex flex-wrap items-end gap-2">
        <WorkerSelect
          input={input}
          people={people}
          person={person}
          change={change}
        />
        <PolicyMonth
          label="Latest retirement to test"
          value={until}
          onChange={(date) =>
            change({
              ...policy,
              retirementTest: { memberId: person.id, until: date || stop },
            })
          }
        />
        {spa && (
          <Button
            size="sm"
            variant="outline"
            disabled={
              spa.slice(0, 7) < stop.slice(0, 7) ||
              spa.slice(0, 7) > s.endDate.slice(0, 7)
            }
            onClick={() =>
              change({
                ...policy,
                retirementTest: { memberId: person.id, until: spa },
              })
            }
          >
            State Pension age · {monthLabel(spa)}
          </Button>
        )}
      </div>
      {spa && spa.slice(0, 7) > s.endDate.slice(0, 7) && (
        <p className="text-xs">
          Extend the forecast past {monthLabel(spa)} to test State Pension age.
        </p>
      )}
    </>
  );
}

function RetirementActions({
  pending,
  ready,
  until,
  reset,
  test,
}: Readonly<{
  pending: boolean;
  ready: boolean;
  until: string;
  reset: () => void;
  test: (trials: number) => void;
}>) {
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {pending ? (
          <Button size="sm" variant="outline" onClick={reset}>
            Cancel comparison
          </Button>
        ) : (
          <>
            <Button size="sm" onClick={() => test(0)}>
              Compare retirement dates
            </Button>
            {ready && (
              <Button size="sm" variant="outline" onClick={() => test(500)}>
                Stress test {monthLabel(until)} · 500 paths
              </Button>
            )}
          </>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {ready
          ? "The stress test uses the same five-year market blocks for each quote at the latest date. It holds the incident fixed."
          : "Choose a market mix in Results to stress test the latest date."}
      </p>
    </>
  );
}

type InsuranceRetirementProps = Readonly<{
  input: Study;
  people: Person[];
  change: (v: Study["policy"]) => void;
}>;

function ComparisonStatus({
  pending,
  status,
}: Readonly<{ pending: boolean; status?: string }>) {
  if (!status) return null;
  return pending ? <output>{status}</output> : <p role="alert">{status}</p>;
}

export function InsuranceRetirement({
  input,
  people,
  change,
}: InsuranceRetirementProps) {
  const { plan, policy: p, s } = input;
  const run = useComparison(input, "insuranceRetirement");
  const { mix, ready } = useMarketMix(plan, s.riskMix);
  const others = people.filter(
    (a) => a.id !== p.memberId && s.members.some((m) => m.memberId === a.id),
  );
  const person =
    others.find((a) => a.id === p.retirementTest?.memberId) ?? others[0];
  if (!person || (p.type === "Redundancy" && p.both)) return null;
  const stop = s.members.find((m) => m.memberId === person.id)!.stopDate;
  const { spa, until } = dates(input, person, stop);
  const memberId = person.id;
  function test(trials: number) {
    void run.run({
      ...input,
      memberId,
      until,
      market: trials ? { mix, trials } : undefined,
    });
  }
  return (
    <section className="space-y-3 rounded-md border bg-muted/20 p-3">
      <h4 className="font-semibold">
        How much longer would {person.displayName} need to work?
      </h4>
      <p className="text-xs text-muted-foreground">
        Keep everyone else’s dates fixed. Extend {person.displayName}’s final
        job month by month from {monthLabel(stop)}. Assume this incident happens
        and each insurer pays as entered.
      </p>
      <RetirementControls
        input={input}
        people={others}
        person={person}
        stop={stop}
        spa={spa}
        until={until}
        change={change}
      />
      <RetirementActions
        pending={run.pending}
        ready={ready}
        until={until}
        reset={run.reset}
        test={test}
      />
      <ComparisonStatus pending={run.pending} status={run.status} />
      {run.result && <Outcomes result={run.result} person={person} />}
    </section>
  );
}
