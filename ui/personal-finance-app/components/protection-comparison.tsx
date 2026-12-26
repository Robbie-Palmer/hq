import { Button } from "@hq/ui/button";
import type { HouseholdPlan } from "finance-portfolio";
import {
  type HouseholdScenario,
  ProtectionSchema,
} from "personal-finance-contracts/planner-drafts";
import { useMemo, useState } from "react";
import { quotes, withQuote } from "../domain/insuranceOptions";
import {
  type Cover,
  initialCover,
  protectionScenarios,
} from "../domain/protection";
import { monthDistance } from "../domain/workSpending";
import { EsaComparison } from "./esa-comparison";
import {
  amountField,
  type Fields,
  InsuranceLibrary,
  PolicyMonth,
} from "./insurance-library";
import { InsuranceRetirement } from "./insurance-retirement";
import {
  InsuranceCharts,
  type InsuranceRun,
  InsuranceSimulation,
} from "./insurance-studies";
import { ProtectionResults } from "./protection-results";
import type { ScenarioTracker } from "./scenario-plan";
import { SicknessSupport } from "./sickness-support";
import { gbp, selection } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Props = Readonly<{
  s: HouseholdScenario;
  change: (policy: Cover | undefined) => void;
  start: string;
  people: { id: string; displayName: string; birthMonth?: string }[];
  pay: ScenarioTracker["employmentPayReferences"];
  evidence: ReturnType<ScenarioTracker["pensionEvidence"]>;
  plan: HouseholdPlan;

  apply: (s: HouseholdScenario) => void;
}>;
function resetCover(type: Cover["type"]): Partial<Cover> {
  return {
    alternatives: undefined,
    provider: undefined,
    product: undefined,
    occupation: undefined,
    indexation: undefined,
    premiumBasis: undefined,
    premiumWaiver: undefined,
    sickness: undefined,
    retirementTest: undefined,
    reviewNotes: undefined,
    declinedPercent: undefined,
    combine: undefined,
    incidence: undefined,
    recovery: undefined,
    mortality: undefined,
    existingLump: undefined,
    both: undefined,
    support: undefined,
    type,
    lump: 0,
    monthly: 0,
    premium: 0,
    sickPay: undefined,
    sickMonths: undefined,
    coverEnd: undefined,
    exclusions: undefined,
    benefitTaxPercent: undefined,
    lumpDelay: undefined,
    wait: 3,
    limit: 12,
  };
}
function PersonAndPolicy({
  policy: p,
  update,
  people,
  s,
}: Fields & Pick<Props, "s" | "people">) {
  return (
    <>
      <label className="col-span-2 grid min-w-0 gap-1 text-xs sm:col-span-1">
        <span>Cover</span>
        <select
          className={selection}
          value={p.type}
          onChange={(e) => {
            if (
              (p.alternatives?.length || p.premium || p.lump || p.monthly) &&
              !window.confirm("Change cover type and clear these quote terms?")
            )
              return;
            update(resetCover(e.target.value as Cover["type"]));
          }}
        >
          {ProtectionSchema.shape.type.options.map((type) => (
            <option key={type}>{type}</option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-xs">
        <span>Whose income stops?</span>
        <select
          className={selection}
          value={p.memberId}
          onChange={(e) =>
            update({
              memberId: e.target.value,
              sickness: undefined,
              retirementTest: undefined,
              mortality: undefined,
              incidence: undefined,
            })
          }
        >
          {people
            .filter((a) => s.members.some((m) => m.memberId === a.id))
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
              </option>
            ))}
        </select>
      </label>
    </>
  );
}

type IncidentProps = Fields &
  Pick<Props, "s" | "people" | "pay" | "plan" | "evidence">;

function IncidentSupport({
  props,
  person,
}: Readonly<{
  props: IncidentProps;
  person?: HouseholdScenario["members"][number];
}>) {
  const { policy: p, update, s } = props;
  return (
    <>
      {s.currency === "GBP" && p.type !== "Life" && p.type !== "Redundancy" && (
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              update({
                absent: Math.max(1, monthDistance(p.incident, s.endDate) + 1),
                recovery: 0,
              })
            }
          >
            Off work through forecast end
          </Button>
          <SicknessSupport
            plan={props.plan}
            stop={person?.stopDate}
            evidence={props.evidence.find((e) => e.memberId === p.memberId)}
            policy={p}
            update={update}
            pay={props.pay.find((a) => a.id === p.memberId)}
            birth={props.people.find((a) => a.id === p.memberId)?.birthMonth}
          />
        </>
      )}
      {person && (
        <p className="text-xs text-muted-foreground">
          Include only extra employer or state benefits missing from the
          timeline. Starting pay {gbp(person.monthlyTakeHome)}/mo plus{" "}
          {gbp(person.monthlyPension)}/mo into pensions. Both pause during
          absence.
          {p.type === "Life"
            ? " Life cover models lost earnings and extra costs until the original stop date. Existing assets, later income and pension rights stay in the plan. It does not model an estate or survivor benefits."
            : " Extra costs and sick pay stop at return to work or planned retirement. ESA can continue during a longer absence."}
        </p>
      )}
    </>
  );
}

function Incident(props: IncidentProps) {
  const { policy: p, update, s } = props;
  const person = s.members.find((m) => m.memberId === p.memberId);
  const field = amountField(props);
  return (
    <fieldset className="space-y-3">
      <legend className="font-medium">Loss of income</legend>
      <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
        <PersonAndPolicy {...props} />
        <PolicyMonth
          label="Incident month"
          value={p.incident}
          onChange={(incident) => update({ incident })}
        />
        {p.type !== "Life" && field("absent", "Months off work", true)}
        {field("initialCost", "One-off costs (£)")}
        {field("monthlyCost", "Extra monthly costs while off (£)")}
        {field(
          "existingLump",
          p.type === "Life"
            ? "Death in service / other lump (£)"
            : "Existing lump sum (£)",
        )}
        {field("support", "Other net support while off (£/mo)")}
        {p.type === "Redundancy" && s.members.length > 1 && (
          <label className="text-xs">
            <input
              type="checkbox"
              checked={!!p.both}
              onChange={(e) => update({ both: e.target.checked })}
            />
            <span>
              All earners lose work together. Cover applies to the selected
              person.
            </span>
          </label>
        )}
        {p.type !== "Life" && p.type !== "Redundancy" && !p.sickness && (
          <>
            {field("sickPay", "Monthly sick pay after tax (£)")}
            {field("sickMonths", "Months of sick pay", true)}
          </>
        )}
      </div>
      <IncidentSupport props={props} person={person} />
    </fieldset>
  );
}

function useQuotes({ s, start, people, plan }: Props) {
  const policy = useMemo(
    () => s.protection ?? initialCover(s, start),
    [s, start],
  );
  const [editing, setEditing] = useState(0);
  const list = quotes(policy);
  const index = Math.min(editing, list.length - 1);
  const birth = people.find((m) => m.id === policy.memberId)?.birthMonth;
  const study = useMemo(
    () => ({ s, start, policy, plan, birth }),
    [s, start, policy, plan, birth],
  );
  const comparison = useComparison(study, "quotes");
  const [error, setError] = useState<{
    source: HouseholdScenario;
    message: string;
  }>();
  const results = comparison.result;
  const selected = results?.comparisons[index];
  function compare() {
    setError(undefined);
    try {
      for (const q of list)
        protectionScenarios(
          s,
          start,
          withQuote(policy, q),
          study.birth,
          plan.work,
        );
      void comparison.run(study);
    } catch (e) {
      setError({
        source: s,
        message: e instanceof Error ? e.message : "Check quote details.",
      });
    }
  }
  const paths =
    results && selected
      ? protectionScenarios(
          s,
          start,
          withQuote(policy, list[index]!),
          study.birth,
          plan.work,
        )
      : undefined;
  return {
    study,
    policy,
    pick: setEditing,
    index,
    comparison,
    compare,
    error,
    results,
    selected,
    paths,
  };
}
type QuoteStudy = ReturnType<typeof useQuotes>;
function Controls({
  model,
  change,
  s,
}: Pick<Props, "change" | "s"> & Readonly<{ model: QuoteStudy }>) {
  const { compare, comparison, pick, error } = model;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={compare} disabled={comparison.pending}>
          Compare cover
        </Button>
        {s.protection && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (
                window.confirm(
                  "Clear all quotes and the incident from this draft?",
                )
              ) {
                change(undefined);
                pick(0);
              }
            }}
          >
            Clear quotes
          </Button>
        )}
        {comparison.status &&
          (comparison.pending ? (
            <output>{comparison.status}</output>
          ) : (
            <span role="alert">{comparison.status}</span>
          ))}
      </div>
      {error?.source === s && <p role="alert">{error.message}</p>}
    </>
  );
}
function Detail({
  model,
  apply,
}: Readonly<{
  model: QuoteStudy;
  apply: Props["apply"];
}>) {
  const { results, selected, paths, study, pick, index } = model;
  return (
    <>
      {results && selected && paths && (
        <>
          <InsuranceCharts
            input={study}
            result={results}
            pick={pick}
            index={index}
          />
          <h4 className="font-semibold">{selected.label} · Claim details</h4>
          <ProtectionResults
            result={{
              ...selected,
              base: results.base,
              without: results.without,
              stop: results.stop,
              end: results.end,
            }}
            paths={paths}
            apply={apply}
          />
        </>
      )}
    </>
  );
}
export function ProtectionComparison(props: Props) {
  const { s, change, people, apply } = props;
  const model = useQuotes(props);
  const { study, policy, pick, index } = model;
  const risk: InsuranceRun = useComparison(study, "insuranceRisk");
  return (
    <section
      className="min-w-0 space-y-4 rounded-lg border p-3 sm:p-4"
      aria-label="Insurance and protection"
    >
      <div>
        <h3 className="text-base font-semibold">
          Would savings cover the gap?
        </h3>
        <p className="text-sm text-muted-foreground">
          Set the same loss of income for every provider. Save the scenario to
          keep up to three quotes. Only a new timeline applies the loss and
          payments.
        </p>
      </div>
      <Incident
        plan={props.plan}
        evidence={props.evidence}
        pay={props.pay}
        policy={policy}
        update={(patch) => change({ ...policy, ...patch })}
        s={s}
        people={people}
      />
      <InsuranceLibrary
        policy={policy}
        change={change}
        index={index}
        pick={pick}
      />
      <Controls model={model} change={change} s={s} />
      {model.results?.branches && (
        <EsaComparison branches={model.results.branches} />
      )}
      <InsuranceRetirement input={study} people={people} change={change} />
      <Detail model={model} apply={apply} />
      <InsuranceSimulation input={study} run={risk} change={change} />
    </section>
  );
}
