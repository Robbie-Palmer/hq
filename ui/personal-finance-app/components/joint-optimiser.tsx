"use client";
import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { retirementMonths } from "finance-portfolio";
import { useId, useMemo, useState } from "react";
import type { Output, Input as Study } from "../domain/comparisonTasks";
import { type WorkTerms, workChanges } from "../domain/jointStudy";
import { pensionMethods } from "../domain/scenarioTaxes";
import { monthAt, monthDistance } from "../domain/workSpending";
import type { allocationFields } from "./allocation-options";
import { Amount, gbp, monthLabel, selection } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Props = Pick<
  Study<"joint">,
  "scenario" | "plan" | "settings" | "mix" | "today" | "cashIds"
> & {
  ready: boolean;
  tracker: ReturnType<typeof allocationFields>;
  ages: (date: string) => string;
  apply: (next: ReturnType<typeof workChanges>) => void;
};
type WorkerTerms = WorkTerms & { selected: boolean; flexible?: boolean };
type Result = Output<"joint">;
type Row = Result["rows"][number];

function payRates(pay?: Props["tracker"]["employmentPayReferences"][number]) {
  const gross = pay?.annualGrossSalary ?? pay?.annualRecordedGrossPay ?? 0;
  const percent = (v: number) =>
    gross ? Math.round((v * 10000) / gross) / 100 : 0;
  const employee = percent(pay?.annualEmployeePension ?? 0);
  return {
    gross,
    employee,
    employerPercent: percent(pay?.annualEmployerPension ?? 0),
  };
}

function initialPeople({ scenario, tracker }: Props): WorkerTerms[] {
  const names = new Map(
    tracker.household?.members.map((m) => [m.id, m.displayName]),
  );
  return scenario.members.map(
    ({ memberId, monthlyTakeHome, pensionAccountId }) => {
      const pay = tracker.employmentPayReferences.find(
        (p) => p.id === memberId,
      );
      const { gross, employee, employerPercent } = payRates(pay);
      const unsupportedPayroll = !!pay?.unsupportedPayroll;
      const flexible = !!tracker.taxPosition?.profiles.find(
        (p) => p.memberId === memberId,
      )?.flexiblyAccessedPension;
      return {
        memberId,
        name: pay?.displayName ?? names.get(memberId) ?? memberId,
        unsupportedPayroll,
        selected:
          !unsupportedPayroll && !flexible && !!(gross || monthlyTakeHome),
        flexible,
        gross,
        hours: "100, 80",
        employeeBasis: pay?.employeeBasis,
        pensionPayPeriod: pay?.pensionPayPeriod,
        annualPensionablePayPence: pay?.annualPensionablePayPence,
        annualOtherDeductions: pay?.annualOtherDeductions,
        pensions:
          pensionAccountId && employee <= 95
            ? [employee, Math.round((employee + 5) * 100) / 100].join(", ")
            : String(employee),
        employerPercent,
        method:
          pay?.pensionMethod === "none"
            ? ""
            : (pensionMethods.get(pay?.pensionMethod ?? "") ?? ""),
        policy:
          pay?.employerPolicy?.kind === "unknown"
            ? undefined
            : pay?.employerPolicy,
        jurisdiction: pay?.jurisdiction ?? "",
      };
    },
  );
}

type WorkerProps = {
  p: WorkerTerms;
  change: (patch: Partial<WorkerTerms>) => void;
};

function PayrollFields({ p, change }: Readonly<WorkerProps>) {
  return (
    <>
      {p.policy ? (
        <p className="text-xs">Using saved employer terms</p>
      ) : (
        <Amount
          label="Employer (% of gross)"
          value={p.employerPercent}
          max={100}
          onChange={(employerPercent) => change({ employerPercent })}
        />
      )}
      <label className="grid gap-1 text-xs">
        <span>Pension method</span>
        <select
          className={selection}
          value={p.method}
          onChange={(e) =>
            change({ method: e.target.value as WorkTerms["method"] })
          }
        >
          <option value="">Choose method</option>
          <option value="salary-sacrifice">Salary sacrifice</option>
          <option value="net-pay">Net pay</option>
          <option value="relief-at-source">Relief at source</option>
        </select>
      </label>
      <label className="grid gap-1 text-xs">
        <span>Tax region</span>
        <select
          className={selection}
          value={p.jurisdiction}
          onChange={(e) =>
            change({
              jurisdiction: e.target.value as WorkTerms["jurisdiction"],
            })
          }
        >
          <option value="">Choose region</option>
          <option value="england-and-northern-ireland">England / NI</option>
          <option value="scotland">Scotland</option>
          <option value="wales">Wales</option>
        </select>
      </label>
    </>
  );
}
function WorkerFields({
  p,
  change,
}: Readonly<{
  p: WorkerTerms;
  change: (patch: Partial<WorkerTerms>) => void;
}>) {
  const id = useId();
  return (
    <fieldset className="space-y-3 rounded-md border p-3">
      <legend className="px-1">
        <label className="flex items-center gap-2 font-medium">
          <input
            type="checkbox"
            checked={p.selected}
            disabled={p.flexible || p.unsupportedPayroll}
            onChange={(e) => change({ selected: e.target.checked })}
          />
          {p.name}
        </label>
      </legend>
      {p.unsupportedPayroll && (
        <p>
          We can’t estimate this payroll. This person keeps their existing
          timeline.
        </p>
      )}
      {p.flexible && (
        <p>Flexible pension access needs a separate allowance calculation.</p>
      )}
      {p.selected && (
        <div className="grid grid-cols-2 items-end gap-3 lg:grid-cols-3">
          <Amount
            label="Current gross (£/yr)"
            value={p.gross}
            onChange={(gross) => change({ gross })}
          />
          <label htmlFor={`${id}-hours`} className="grid gap-1 text-xs">
            Hours (% of current)
            <Input
              id={`${id}-hours`}
              value={p.hours}
              onChange={(e) => change({ hours: e.target.value })}
            />
          </label>
          <label htmlFor={`${id}-pensions`} className="grid gap-1 text-xs">
            Employee pension (% of gross)
            <Input
              id={`${id}-pensions`}
              value={p.pensions}
              onChange={(e) => change({ pensions: e.target.value })}
            />
          </label>
          <PayrollFields p={p} change={change} />
        </div>
      )}
    </fieldset>
  );
}

function Outcome({
  result,
  minimum,
}: Readonly<{ result: Result; minimum: number }>) {
  if (!result.check)
    return (
      <output>
        No tested combination covered planned spending, kept the cash reserve at
        retirement and met the {minimum}% threshold. Try a later range or more
        hours.
      </output>
    );
  const { chosen, draft } = result.check;
  return (
    <aside className="space-y-1 rounded-md bg-muted p-3">
      <p className="font-medium">
        {chosen.rate >= minimum
          ? "Top result met the threshold"
          : "Top result fell below the threshold on fresh paths"}
      </p>
      <p className="tabular-nums">
        Spending covered · {chosen.rate.toFixed(2)}% vs {draft.rate.toFixed(2)}%
        for your current draft
      </p>
      <p className="text-xs text-muted-foreground">
        Both ran on the same {chosen.trials.toLocaleString("en-GB")} independent
        paths. First shortfalls for the top result · {chosen.beforeRetirement}{" "}
        before household retirement, {chosen.beforeAccess} during the pension
        bridge, {chosen.later} later.
      </p>
    </aside>
  );
}

function WorkChanges({
  row,
  scenario,
}: Readonly<{
  row: Row;
  scenario: Props["scenario"];
}>) {
  return (
    <>
      {row.pattern.map((c) => {
        const prior = scenario.members.find((m) => m.memberId === c.memberId);
        const stop = monthAt(row.date, -c.earlier);
        const delta = prior ? monthDistance(prior.stopDate, stop) : 0;
        const direction = delta < 0 ? "earlier" : "later";
        return (
          <div
            key={c.memberId}
            className="flex flex-wrap justify-between gap-x-3"
          >
            <span>
              {c.name} · <strong>{c.hours}% hours</strong> · {c.pension}%
              pension
            </span>
            <span>{gbp(c.gross)}/yr gross</span>
            <span>
              {gbp(c.monthlyTakeHome)} net + {gbp(c.monthlyPension)} pension /
              mo
            </span>
            <p className="basis-full text-xs text-muted-foreground">
              Stop {monthLabel(stop)} ·{" "}
              {delta
                ? `${Math.abs(delta)} months ${direction} than draft`
                : "Same as draft"}
              {prior && (
                <>
                  {" "}
                  · {gbp(c.monthlyTakeHome - prior.monthlyTakeHome)} change in
                  monthly pay · {gbp(c.monthlyPension - prior.monthlyPension)}{" "}
                  change in monthly pension
                </>
              )}
            </p>
          </div>
        );
      })}
    </>
  );
}
function Option({
  row,
  ages,
  scenario,
  apply,
}: Readonly<{
  row: Row;
  ages: Props["ages"];
  scenario: Props["scenario"];
  apply: () => void;
}>) {
  const staggered = row.pattern.some((c) => c.earlier);
  return (
    <div className="space-y-2 border-t py-3 tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          <strong>
            {staggered ? "Both retired by " : "Stop "}
            {monthLabel(row.date)}
          </strong>{" "}
          · {ages(row.date) && `${ages(row.date)} · `}
          {row.workMonths.toFixed(1)} work months · {row.rate}% in search
        </p>
        <Button type="button" size="sm" variant="outline" onClick={apply}>
          Apply to draft
        </Button>
      </div>
      <WorkChanges row={row} scenario={scenario} />
      <p className="text-xs text-muted-foreground">
        {gbp(row.accessible)} accessible at the switch to retirement, including{" "}
        {gbp(row.cash)} reserve cash.
      </p>
    </div>
  );
}

const month = (date: string) => `${date.slice(0, 7)}-01`;
function initialDates({ plan, today }: Props) {
  const start = monthAt(
    month(today > plan.startDate ? today : plan.startDate),
    1,
  );
  const stop = month(plan.retirementDate);
  const first =
    monthDistance(start, stop) > 48 ? monthAt(stop, -48) : monthAt(start, 1);
  const end = retirementMonths(plan).at(-1) ?? month(plan.endDate);
  const last = monthDistance(stop, end) > 48 ? monthAt(stop, 48) : end;
  return { start, first, last };
}

function useWorkSearch(props: Props & { initial: WorkerTerms[] }) {
  const { plan, scenario, today, mix, tracker } = props;
  const id = useId();
  const [people, setPeople] = useState(props.initial);
  const [gap, setGap] = useState(0);
  const [dates, setDates] = useState(() => initialDates(props));
  const [objective, setObjective] =
    useState<Study<"joint">["objective"]>("earliest");
  const source = useMemo(
    () => ({
      people,
      dates,
      gap,
      objective,
      plan,
      scenario,
      tracker,
      today,
      mix,
    }),
    [people, dates, gap, objective, plan, scenario, tracker, today, mix],
  );
  const { run, pending, reset, status, result } = useComparison(
    source,
    "joint",
  );
  const selected = people.filter((p) => p.selected);
  return {
    id,
    people,
    setPeople,
    gap,
    setGap,
    dates,
    setDates,
    objective,
    setObjective,
    run,
    pending,
    reset,
    status,
    result,
    selected,
  };
}
type WorkForm = ReturnType<typeof useWorkSearch>;

function SearchDates({ form }: Readonly<{ form: WorkForm }>) {
  const { id, dates, setDates, objective, setObjective } = form;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {(["start", "first", "last"] as const).map((k, i) => (
        <label htmlFor={id + k} key={k} className="grid min-w-0 gap-1 text-xs">
          {
            [
              "Change hours and pension",
              "First retirement month",
              "Last retirement month",
            ][i]
          }
          <Input
            id={id + k}
            type="month"
            value={dates[k].slice(0, 7)}
            onChange={(e) =>
              setDates({
                ...dates,
                [k]: e.target.value ? month(e.target.value) : "",
              })
            }
          />
        </label>
      ))}
      <label className="grid gap-1 text-xs">
        <span>Rank by</span>
        <select
          className={selection}
          value={objective}
          onChange={(e) => setObjective(e.target.value as typeof objective)}
        >
          <option value="earliest">Earliest retirement</option>
          <option value="leastWork">Least work</option>
        </select>
      </label>
    </div>
  );
}

function SearchControls({
  form,
  props,
}: Readonly<{ form: WorkForm; props: Props }>) {
  const { plan, settings, scenario, today, cashIds, mix } = props;
  const { pending, selected, gap, objective, dates, run, reset, status } = form;
  return (
    <>
      <p className="text-xs text-muted-foreground">
        Gross pay scales with hours. Payroll uses today’s salary-only rules and
        annual allowance, without carry forward. Monthly pension includes
        employer payments. Each person at 80% for a year adds 9.6 work months.
        Existing saving instructions stay in place.
      </p>
      <p className="text-xs">
        Test up to 64 combinations on 100 shared market paths through{" "}
        {monthLabel(plan.endDate)}. Check the{" "}
        {gbp(settings.essentialMonthly * settings.reserveMonths)} cash reserve
        before the last selected person stops on the projected path. Search
        yearly, or monthly for a range under a year.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          disabled={!props.ready || pending || !selected.length}
          onClick={() =>
            run({
              plan,
              scenario,
              people: selected,
              gap: selected.length === 2 ? gap : 0,
              settings,
              today,
              cashIds,
              mix,
              objective,
              ...dates,
            })
          }
        >
          Compare work patterns
        </Button>
        {pending && (
          <Button type="button" variant="outline" onClick={reset}>
            Cancel search
          </Button>
        )}
        <output>{status}</output>
      </div>
    </>
  );
}

function WorkResults({
  props,
  form,
}: Readonly<{ props: Props; form: WorkForm }>) {
  const { result, dates } = form;
  if (!result) return null;
  const { scenario, settings } = props;
  const option = (row: Row) => (
    <Option
      key={JSON.stringify(row.pattern)}
      row={row}
      scenario={scenario}
      ages={props.ages}
      apply={() => props.apply(workChanges(scenario, dates.start, row))}
    />
  );

  return (
    <>
      <Outcome result={result} minimum={settings.minimumSuccess} />
      <p className="text-xs">
        {result.rows.length} of {result.patterns} patterns qualified ·{" "}
        {result.tested} projections · first qualifying month per pattern
      </p>
      {result.skipped.length > 0 && (
        <p>
          Excluded by payroll or pension limits · {result.skipped.join(" / ")}
        </p>
      )}
      {result.rows[0] && option(result.rows[0])}
      {result.rows.length > 1 && (
        <details>
          <summary className="cursor-pointer">
            Other qualifying patterns ({result.rows.length - 1})
          </summary>
          {result.rows.slice(1).map(option)}
        </details>
      )}
    </>
  );
}

function Search(props: Props & { initial: WorkerTerms[] }) {
  const form = useWorkSearch(props);
  const { people, setPeople, selected, gap, setGap } = form;
  return (
    <div className="mt-3 space-y-3">
      <p>
        Test a change in hours and pension rates for each person. Uncheck anyone
        to keep their timeline fixed. Separate choices with commas.
      </p>
      {people.map((p) => (
        <WorkerFields
          key={p.memberId}
          p={p}
          change={(patch) =>
            setPeople(people.map((q) => (p === q ? { ...q, ...patch } : q)))
          }
        />
      ))}
      <SearchDates form={form} />
      {selected.length === 2 && (
        <label className="flex flex-wrap items-center gap-2 text-xs">
          <span>Retirement dates</span>
          <select
            className={selection}
            value={gap}
            onChange={(e) => setGap(Number(e.target.value))}
          >
            <option value={0}>Together</option>
            {[6, 12, 24].map((n) => (
              <option key={n} value={n}>
                Together or {n} months apart, either order
              </option>
            ))}
          </select>
        </label>
      )}
      <SearchControls form={form} props={props} />
      <WorkResults form={form} props={props} />
    </div>
  );
}
export function JointOptimiser(props: Props) {
  const initial = initialPeople(props);
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer font-medium">
        Working hours, pension and retirement
      </summary>
      <Search
        key={JSON.stringify([props.scenario.id, initial])}
        {...props}
        initial={initial}
      />
    </details>
  );
}
