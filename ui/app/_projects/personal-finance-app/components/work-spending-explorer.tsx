import {
  type Jurisdiction,
  type PensionContributionMethod,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { taxJurisdiction } from "../domain/jobMoveScenario";
import { activeSpendingBaseline } from "../domain/spendingBaseline";
import {
  annualPension,
  statementsBefore,
  type TrialRole,
} from "../domain/workSpending";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import {
  Amount,
  fieldGrid,
  gbp,
  selection,
  type TradeoffProps,
} from "./tradeoff-fields";
import { useComparison } from "./use-comparison";
import { WorkResults } from "./work-spending-results";

type Props = Pick<TradeoffProps, "plan">;
function pensionMethod(value?: string | null): PensionContributionMethod {
  if (value === "netPay") return "net-pay";
  if (value === "reliefAtSource") return "relief-at-source";
  return "salary-sacrifice";
}

function initialTrial({ plan, pay }: TradeoffProps, essential: number) {
  const days = pay?.savedWorkingDaysPerWeek ?? 5;
  const employee = pay?.annualEmployeePension ?? 0;
  const net = plan.facts.annualNetEmploymentIncome;
  return {
    days,
    normal: days,
    employee,
    essential,
    gross: pay?.annualGrossSalary ?? pay?.annualRecordedGrossPay ?? 0,
    employer: pay?.annualEmployerPension ?? 0,
    startAfter: 0,
    breakMonths: 0,
    higher: Math.ceil(plan.facts.annualSpending * 1.1),
    other: Math.max(0, net - (pay?.annualTakeHome ?? net)),
    otherPension: Math.max(
      0,
      annualPension(plan) - employee - (pay?.annualEmployerPension ?? 0),
    ),
  };
}

const selectWork = selectAssetTrackerFields(
  "spendingBaselines",
  "jobMoveScenarios",
);
function useWorkTrial({ plan, pay }: TradeoffProps) {
  const { spendingBaselines: baselines = [], jobMoveScenarios: moves = [] } =
    useAssetTracker(selectWork);
  const pensions = plan.facts.accounts.filter(
    (a) => a.taxWrapper === "pension",
  );
  const [selectedPensionId, setSelectedPensionId] = useState("");
  const pension =
    pensions.length === 1
      ? pensions[0]
      : pensions.find((account) => account.id === selectedPensionId);
  const active = activeSpendingBaseline(baselines, plan.facts.startDate);
  const [draft, setDraft] = useState(() =>
    initialTrial(
      { plan, pay },
      active?.currency === "GBP"
        ? active.annualEssentialSpending
        : Math.floor(plan.facts.annualSpending * 0.8),
    ),
  );
  const [region, setRegion] = useState<Jurisdiction>(
    pay?.jurisdiction ?? "england-and-northern-ireland",
  );
  const [method, setMethod] = useState(() => pensionMethod(pay?.pensionMethod));
  const comparison = useComparison(plan, "work");
  const { gross, days, normal, essential, higher } = draft;
  const field = (key: keyof typeof draft) => ({
    value: draft[key],
    onChange: (value: number) => setDraft({ ...draft, [key]: value }),
  });
  const role: TrialRole = {
    pensionAccountId: pension?.id ?? "",
    gross: normal > 0 ? Math.round((gross * days) / normal) : 0,
    annualEmployeePension: draft.employee,
    annualEmployerPension: draft.employer,
    pensionMethod: method,
    jurisdiction: region,
    date: todayIsoDate(),
    otherNet: draft.other,
    otherPension: draft.otherPension,
    startAfter: draft.startAfter,
    breakMonths: draft.breakMonths,
  };
  const budgets = [
    { label: "Essential", amount: essential },
    { label: "Current", amount: plan.facts.annualSpending },
    { label: "Higher", amount: higher },
  ];
  const jobMoves = moves.filter(
    (m) =>
      m.employmentStatus === "employed" &&
      m.currency === "GBP" &&
      (!m.householdMemberId || m.householdMemberId === pay?.id),
  );
  return {
    plan,
    pay,
    draft,
    setDraft,
    method,
    setMethod,
    region,
    setRegion,
    role,
    field,
    budgets,
    jobMoves,
    pensions,
    setSelectedPensionId,
    comparison,
  };
}
type WorkModel = ReturnType<typeof useWorkTrial>;
function JobMovePicker({ model }: Readonly<{ model: WorkModel }>) {
  const { jobMoves, draft, setDraft, region, setRegion, setMethod, plan } =
    model;
  const { normal } = draft;
  if (!jobMoves.length) return null;
  return (
    <select
      className={selection}
      value=""
      aria-label="Use pay and dates from a job move"
      onChange={(e) => {
        const job = jobMoves.find((m) => m.id === e.target.value);
        if (!job) return;
        const salary = job.baseGrossPay + job.variableGrossPay;
        const startAfter = statementsBefore(plan, job.transitionDate);
        const back = statementsBefore(
          plan,
          job.roleStartDate ?? job.transitionDate,
        );
        setDraft({
          ...draft,
          gross: salary,
          days: normal,
          employee: Math.round(job.employeePensionRate * salary),
          employer: Math.round(job.employerPensionRate * salary),
          startAfter,
          breakMonths: Math.max(0, back - startAfter),
        });
        setRegion(taxJurisdiction(job.jurisdiction) ?? region);
        setMethod(pensionMethod(job.employeePensionMethod));
      }}
    >
      <option value="">Use pay and dates from a job move…</option>
      {jobMoves.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </select>
  );
}

function PayrollFields({ model }: Readonly<{ model: WorkModel }>) {
  const { role, field, method, setMethod, region, setRegion } = model;
  return (
    <details>
      <summary className="cursor-pointer">
        Trial payroll · {gbp(role.gross)}/yr gross
      </summary>
      <div className={fieldGrid}>
        {model.pensions.length > 1 && (
          <select
            className={selection}
            aria-label="Trial pension account"
            value={role.pensionAccountId}
            onChange={(e) => model.setSelectedPensionId(e.target.value)}
          >
            <option value="">Choose trial pension…</option>
            {model.pensions.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        <Amount label="Employee pension (£/yr)" {...field("employee")} />
        <Amount label="Employer pension (£/yr)" {...field("employer")} />
        <select
          className={selection}
          aria-label="Payroll tax region"
          value={region}
          onChange={(e) => setRegion(e.target.value as Jurisdiction)}
        >
          <option value="england-and-northern-ireland">
            England or Northern Ireland
          </option>
          <option value="scotland">Scotland</option>
          <option value="wales">Wales</option>
        </select>
        <select
          className={selection}
          aria-label="Employee pension method"
          value={method}
          onChange={(e) =>
            setMethod(e.target.value as PensionContributionMethod)
          }
        >
          <option value="salary-sacrifice">Salary sacrifice</option>
          <option value="net-pay">Net pay</option>
          <option value="relief-at-source">Relief at source</option>
        </select>
      </div>
    </details>
  );
}

function WorkAssumptions({ model }: Readonly<{ model: WorkModel }>) {
  const {
    pay,
    plan,
    role,
    draft: { gross, normal, days, essential, higher },
  } = model;
  const spending = plan.facts.annualSpending;
  const invalidBudgets = essential > spending || higher < spending;
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {!gross && "No recorded salary. Enter full-time pay. "}
        {pay?.annualTakeHome == null &&
          "Check the other household pay before comparing. "}
        {!pay?.jurisdiction && "Check the assumed tax region. "}
        {!pay?.pensionMethod && "Check the assumed pension method. "}
        Each budget applies from the start of the forecast. Without a recorded
        budget, essentials start 20% below current spending. Higher spending
        starts 10% above current. Debt payments are separate.{" "}
        {ukTaxYearForDate(role.date)} payroll rules and annual pension amounts
        stay fixed after returning. Take-home pay rises with inflation. Time off
        pauses this job’s pay and pension. Check the other household pension
        amount. It is split across accounts in the same proportions as the
        original plan. Job moves use gross pay × pension rates and exclude
        one-off receipts.
      </p>
      {model.comparison.pending ? (
        <Button
          key="cancel"
          size="sm"
          type="button"
          variant="outline"
          onClick={model.comparison.reset}
        >
          Cancel
        </Button>
      ) : (
        <Button
          key="submit"
          size="sm"
          type="submit"
          disabled={!role.gross || !days || !normal || invalidBudgets}
        >
          Compare retirement dates
        </Button>
      )}
      {invalidBudgets && (
        <p>
          Keep current spending ({gbp(spending)}) between the two trial budgets.
        </p>
      )}
    </>
  );
}

const selectPay = selectAssetTrackerFields("employmentPayReferences");
function HouseholdTrial({ plan }: Props) {
  const { employmentPayReferences: people = [] } = useAssetTracker(selectPay);
  const [id, setId] = useState("");
  const pay = people.find((person) => person.id === id) ?? people[0];
  return (
    <div className="space-y-3 pt-3">
      {people.length > 1 && (
        <select
          aria-label="Whose job changes?"
          className={selection}
          value={pay?.id}
          onChange={(event) => setId(event.target.value)}
        >
          {people.map((person) => (
            <option key={person.id} value={person.id}>
              {person.displayName}
            </option>
          ))}
        </select>
      )}
      <TrialForm
        key={JSON.stringify([
          plan.facts.startDate,
          plan.facts.annualSpending,
          plan.facts.annualNetEmploymentIncome,
          plan.facts.contributionPlans,
          pay,
        ])}
        plan={plan}
        pay={pay}
      />
    </div>
  );
}
export function WorkSpendingExplorer({ plan }: Props) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details
      className="space-y-3 rounded-lg border p-4 text-sm"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        Compare work, career breaks and spending
      </summary>
      {expanded && <HouseholdTrial plan={plan} />}
    </details>
  );
}
function WorkFields({ model }: Readonly<{ model: WorkModel }>) {
  const { plan, field } = model;
  return (
    <div className={fieldGrid}>
      <Amount label="Full-time gross (£/yr)" {...field("gross")} />
      <Amount label="Full-time days/week" {...field("normal")} max={7} />
      <Amount label="Trial days/week" {...field("days")} max={7} />
      <Amount
        label="Months in current role"
        {...field("startAfter")}
        max={1200}
        step={1}
      />
      <Amount
        label="Months off before return"
        {...field("breakMonths")}
        max={1200}
        step={1}
      />
      {annualPension(plan) > 0 && (
        <Amount
          label="Other household pension (£/yr)"
          {...field("otherPension")}
        />
      )}
      <Amount label="Other household net pay (£/yr)" {...field("other")} />
      <Amount label="Essential spending (£/yr)" {...field("essential")} />
      <Amount label="Higher spending (£/yr)" {...field("higher")} />
    </div>
  );
}

function TrialForm({ plan, pay }: TradeoffProps) {
  const model = useWorkTrial({ plan, pay });
  const { comparison, budgets, role } = model;
  const { result, reset, run, status } = comparison;
  return (
    <div className="space-y-3">
      <form
        className="space-y-3"
        onChange={reset}
        onSubmit={(event) => {
          event.preventDefault();
          void run({ plan, role, budgets });
        }}
      >
        <JobMovePicker model={model} />
        <WorkFields model={model} />
        <PayrollFields model={model} />
        <WorkAssumptions model={model} />
      </form>
      <output aria-label="Work comparison status">
        {result === null
          ? "Check pension contributions against salary and confirm the tax year is supported."
          : status}
      </output>
      {result && (
        <WorkResults
          plan={plan}
          role={role}
          analysis={result}
          budgets={budgets}
        />
      )}
    </div>
  );
}
