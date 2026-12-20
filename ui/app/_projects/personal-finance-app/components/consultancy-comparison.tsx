"use client";

import {
  CONSULTANCY_TAX_YEAR,
  CONSULTANCY_YEAR_START,
  DEFAULT_DIRECTOR_SALARY,
  evaluateConsultancyComparison,
} from "personal-finance-contracts/consultancy-comparison";
import {
  type ConsultancyComparison,
  ConsultancyComparisonSchema,
  type JobMoveScenario,
  MAX_CONSULTANCY_DAY_RATE,
} from "personal-finance-contracts/job-move-scenarios";
import { type SubmitEvent, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatAssetTrackerError } from "../domain";
import {
  calculateJobMoveCompensation,
  taxJurisdiction,
} from "../domain/jobMoveScenario";
import { formatCurrency } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";

import { selectAssetTrackerFields } from "./asset-tracker-selectors";

const comparisonFields = selectAssetTrackerFields(
  "localDatasetId",
  "saveConsultancyComparison",
);

type Role = {
  name: string;
  pension: number;
  takeHome: number;
  jurisdiction: NonNullable<ReturnType<typeof taxJurisdiction>>;
};

function prospectiveRole(scenario: JobMoveScenario): Role | null {
  const jurisdiction = taxJurisdiction(scenario.jurisdiction);
  if (
    scenario.employmentStatus !== "employed" ||
    !scenario.employer ||
    scenario.currency !== "GBP" ||
    !jurisdiction
  )
    return null;
  try {
    const compensation = calculateJobMoveCompensation({
      ...scenario,
      roleStartDate: CONSULTANCY_YEAR_START,
    });
    return {
      name: scenario.employer,
      pension:
        compensation.annualEmployeePensionContribution +
        compensation.annualEmployerPensionContribution,
      takeHome: compensation.annualTakeHomePay,
      jurisdiction,
    };
  } catch {
    return null;
  }
}

function salariedRoles(scenario: JobMoveScenario) {
  const current = scenario.currentRole;
  const jurisdiction = current && taxJurisdiction(current.jurisdiction);
  const currentRole =
    current?.currency === "GBP" && jurisdiction
      ? {
          name: current.employer,
          pension:
            current.annualEmployeePensionContribution +
            current.annualEmployerPensionContribution,
          takeHome: current.annualTakeHomePay,
          jurisdiction,
        }
      : null;
  return { current: currentRole, prospective: prospectiveRole(scenario) };
}

function NumberField({
  label,
  value,
  onChange,
  placeholder,
  max,
  min = 0,
  readOnly = false,
}: Readonly<{
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  placeholder?: string;
  max?: number;
  min?: number;
  readOnly?: boolean;
}>) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step="any"
        placeholder={placeholder}
        readOnly={readOnly}
        required={!readOnly}
        className="tabular-nums"
        value={value ?? ""}
        onChange={(event) =>
          onChange(
            event.target.value === "" ? undefined : Number(event.target.value),
          )
        }
      />
    </div>
  );
}

type Result = ReturnType<typeof evaluateConsultancyComparison>;
const gbp = (value: number) => formatCurrency(value, "GBP");
const formatDays = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });

function ComparisonTable({
  role,
  result,
}: Readonly<{ role: Role; result: Result }>) {
  const report = result.available ? result.report : undefined;
  const rows = [
    [
      "Monthly take-home",
      role.takeHome / 12,
      report && report.household.spendableCashPence / 1200,
    ],
    [
      "Annual pension contribution",
      role.pension,
      report && result.companyPensionPence / 100,
    ],
  ] as const;
  return (
    <table className="w-full text-left text-sm">
      <thead className="text-xs text-muted-foreground">
        <tr className="border-b">
          <th scope="col" className="py-2 pr-2">
            <span className="sr-only">Measure</span>
          </th>
          <th scope="col" className="p-2 text-right font-medium">
            Salaried role
          </th>
          <th scope="col" className="py-2 pl-2 text-right font-medium">
            Contracting
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([label, salary, contract]) => (
          <tr className="border-b" key={label}>
            <th scope="row" className="py-2 pr-2 font-medium">
              {label}
            </th>
            <td className="p-2 text-right tabular-nums">{gbp(salary)}</td>
            <td className="py-2 pl-2 text-right font-medium tabular-nums">
              {contract == null ? "Unavailable" : gbp(contract)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ComparisonResults({
  role,
  result,
}: Readonly<{ role: Role; result: Result }>) {
  return (
    <div className="mt-4 space-y-2">
      <p className="text-sm">
        <strong className="tabular-nums">
          {formatDays.format(result.billableDays)} billable days
        </strong>
        {" · "}
        <strong className="tabular-nums">
          {gbp(result.revenuePence / 100)} invoiced
        </strong>
        <span className="text-muted-foreground"> before VAT</span>
      </p>
      <ComparisonTable role={role} result={result} />
      {!result.available && (
        <output className="block text-sm text-destructive">
          {result.issues.some(
            ({ code }) => code === "insufficient-company-cash",
          )
            ? "Revenue is too low to cover the company costs, salary and pension entered."
            : (result.issues[0]?.detail ??
              "This contractor case could not be calculated.")}
        </output>
      )}
    </div>
  );
}

type Draft = Partial<ConsultancyComparison> &
  Pick<ConsultancyComparison, "salariedRole"> & {
    sameTimeOff: boolean;
    samePension: boolean;
  };
type Roles = ReturnType<typeof salariedRoles>;

function initialDraft(
  saved: ConsultancyComparison | undefined,
  roles: Roles,
): Draft {
  const keepRole = saved && roles[saved.salariedRole];
  const fallback = roles.prospective ? "prospective" : "current";
  return {
    workingDaysPerWeek: 5,
    directorSalary: DEFAULT_DIRECTOR_SALARY,
    annualCosts: 0,
    ...saved,
    salariedRole: keepRole ? saved.salariedRole : fallback,
    salariedWeeksOff: keepRole ? saved.salariedWeeksOff : undefined,
    sameTimeOff: saved?.contractorWeeksOff == null,
    samePension: saved?.companyPension == null,
  };
}

function validatedComparison(draft: Draft) {
  if (!draft.sameTimeOff && draft.contractorWeeksOff == null) return;
  if (!draft.samePension && draft.companyPension == null) return;
  return ConsultancyComparisonSchema.safeParse({
    ...draft,
    contractorWeeksOff: draft.sameTimeOff
      ? undefined
      : draft.contractorWeeksOff,
    companyPension: draft.samePension ? undefined : draft.companyPension,
  }).data;
}

type EditorProps = Readonly<{
  scenario: JobMoveScenario;
  roles: Roles;
  tracker: ReturnType<typeof comparisonFields>;
}>;

const comparisonKeys = ConsultancyComparisonSchema.keyof().options;

function useConsultancyDraft({ scenario, roles, tracker }: EditorProps) {
  const saved = scenario.consultancyComparison;
  const [draft, setDraft] = useState(() => initialDraft(saved, roles));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const comparison = validatedComparison(draft);
  const changed =
    comparison != null &&
    comparisonKeys.some((key) => comparison[key] !== saved?.[key]);
  const update = (patch: Partial<Draft>) => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setError(undefined);
  };
  const selectRole = (salariedRole: Draft["salariedRole"]) => {
    update({
      salariedRole,
      salariedWeeksOff:
        saved?.salariedRole === salariedRole
          ? saved.salariedWeeksOff
          : undefined,
    });
  };
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!changed || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await tracker.saveConsultancyComparison({
        id: scenario.id,
        localDatasetId: tracker.localDatasetId,
        expectedUpdatedAt: scenario.updatedAt,
        comparison,
      });
    } catch (cause) {
      setError(formatAssetTrackerError(cause));
    } finally {
      setSaving(false);
    }
  };
  return {
    draft,
    roles,
    comparison,
    changed,
    saving,
    error,
    update,
    selectRole,
    submit,
  };
}

type Model = ReturnType<typeof useConsultancyDraft>;

function ContractTerms({ model }: Readonly<{ model: Model }>) {
  const { roles, draft, update } = model;
  const roleId = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="min-w-0 space-y-1">
        <label htmlFor={roleId} className="text-xs font-medium">
          Salaried role
        </label>
        <select
          id={roleId}
          className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          value={draft.salariedRole}
          onChange={(event) =>
            model.selectRole(
              event.target.value === "current" ? "current" : "prospective",
            )
          }
        >
          {roles.prospective && (
            <option value="prospective">{roles.prospective.name} (new)</option>
          )}
          {roles.current && (
            <option value="current">{roles.current.name} (current)</option>
          )}
        </select>
      </div>
      <NumberField
        label="Day rate (£, before VAT)"
        value={draft.dayRate}
        placeholder="500"
        min={0.01}
        max={MAX_CONSULTANCY_DAY_RATE}
        onChange={(value) => update({ dayRate: value })}
      />
      <NumberField
        label="Working days per week"
        value={draft.workingDaysPerWeek}
        min={0.01}
        max={7}
        onChange={(value) => update({ workingDaysPerWeek: value })}
      />
    </div>
  );
}

function LeaveFields({ model }: Readonly<{ model: Model }>) {
  const { draft, update } = model;
  const { sameTimeOff } = draft;
  return (
    <fieldset className="mt-3 rounded-md border bg-muted/30 p-3">
      <legend className="px-1 text-sm font-medium">Time off</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <NumberField
          label="Paid weeks off in salaried role"
          value={draft.salariedWeeksOff}
          max={52}
          onChange={(value) => update({ salariedWeeksOff: value })}
        />
        <NumberField
          label="Unpaid weeks off contracting"
          value={
            sameTimeOff ? draft.salariedWeeksOff : draft.contractorWeeksOff
          }
          max={52}
          readOnly={sameTimeOff}
          onChange={(value) => update({ contractorWeeksOff: value })}
        />
      </div>
      <label className="mt-2 flex w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={sameTimeOff}
          onChange={(event) =>
            update({
              sameTimeOff: event.target.checked,
              contractorWeeksOff:
                draft.contractorWeeksOff ?? draft.salariedWeeksOff,
            })
          }
        />
        <span>Match the salaried role’s time off</span>
      </label>
      <p className="mt-1 text-xs text-muted-foreground">
        Count annual leave, bank holidays you take off and expected sick days
        once each. Add gaps between contracts to contractor time off.
      </p>
    </fieldset>
  );
}

function CompanyFields({
  model,
  role,
}: Readonly<{ model: Model; role: Role }>) {
  const { draft, update } = model;
  const { samePension } = draft;
  return (
    <details className="mt-4 rounded-md border p-3">
      <summary className="cursor-pointer text-sm font-medium">
        Company salary, costs and pension
      </summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <NumberField
          label="Annual director salary (£)"
          value={draft.directorSalary}
          max={10_000_000}
          onChange={(value) => update({ directorSalary: value })}
        />
        <NumberField
          label="Annual allowable company costs (£)"
          value={draft.annualCosts}
          max={10_000_000}
          onChange={(value) => update({ annualCosts: value })}
        />
        <NumberField
          label="Annual company pension (£)"
          value={samePension ? role.pension : draft.companyPension}
          readOnly={samePension}
          max={10_000_000}
          onChange={(value) => update({ companyPension: value })}
        />
      </div>
      <label className="mt-2 flex w-fit items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={samePension}
          onChange={(event) =>
            update({
              samePension: event.target.checked,
              companyPension:
                draft.companyPension ?? Math.round(role.pension * 100) / 100,
            })
          }
        />
        <span>Match the salaried role’s total pension</span>
      </label>
      <p className="mt-2 text-xs text-muted-foreground">
        The estimate uses {CONSULTANCY_TAX_YEAR} rules and distributes all
        after-tax company profit. It assumes no other personal taxable income or
        loan deductions and treats company costs as deductible. Confirm the
        contract status separately.
      </p>
    </details>
  );
}

function ConsultancyEditor(props: EditorProps) {
  const model = useConsultancyDraft(props);
  const role = props.roles[model.draft.salariedRole];
  const titleId = useId();
  if (!role) return null;
  const result =
    model.comparison &&
    evaluateConsultancyComparison(
      model.comparison,
      role.jurisdiction,
      role.pension,
    );
  return (
    <section className="rounded-lg border p-4 sm:p-5" aria-labelledby={titleId}>
      <h3 id={titleId} className="text-base font-semibold">
        Salary vs outside-IR35 contracting
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">
        Full-year comparison through a single-director UK limited company.
      </p>
      <form
        className="mt-4"
        aria-label="Consultancy comparison"
        onSubmit={model.submit}
      >
        <fieldset disabled={model.saving} className="min-w-0">
          <ContractTerms model={model} />
          <LeaveFields model={model} />
          {result && <ComparisonResults role={role} result={result} />}
          <CompanyFields model={model} role={role} />
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button type="submit" size="sm" disabled={!model.changed}>
              {model.saving ? "Saving…" : "Save comparison"}
            </Button>
            {model.error && (
              <p className="text-sm text-destructive" role="alert">
                {model.error}
              </p>
            )}
            {model.comparison && !model.changed && (
              <output className="text-sm text-muted-foreground">
                Comparison saved.
              </output>
            )}
          </div>
        </fieldset>
      </form>
    </section>
  );
}

export function ConsultancyComparisonPanel({
  scenario,
}: Readonly<{ scenario: JobMoveScenario }>) {
  const roles = useMemo(() => salariedRoles(scenario), [scenario]);
  const tracker = useAssetTracker(comparisonFields);
  return (
    <ConsultancyEditor
      key={JSON.stringify([
        tracker.localDatasetId,
        scenario.id,
        scenario.updatedAt,
      ])}
      tracker={tracker}
      roles={roles}
      scenario={scenario}
    />
  );
}
