"use client";

import type { Dispatch, ReactNode, SetStateAction } from "react";
import type { RetirementAssumptionSet } from "@/app/_projects/personal-finance-app/domain";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type {
  RetirementPlannerAccount,
  RetirementStressDraft,
} from "./retirement-stress-planner-model";

type DraftSetter = Dispatch<SetStateAction<RetirementStressDraft>>;
type DraftDateKey =
  | "startDate"
  | "plannedRetirementDate"
  | "delayedIncomeStartDate"
  | "pensionAccessOverride"
  | "housingReleaseDate";
type DraftNumberKey =
  | "annualSpending"
  | "annualNetEmploymentIncome"
  | "delayedIncomeAnnual"
  | "taxableWithdrawalTaxRate"
  | "pensionWithdrawalTaxRate"
  | "annualEmployeePensionContribution"
  | "annualEmployerPensionContribution"
  | "lowerIncomeRate"
  | "housingReleaseTax"
  | "housingReleaseFees"
  | "housingRetainedValue";
type AssumptionNumberKey = Exclude<
  keyof RetirementAssumptionSet,
  "id" | "name"
>;

const DATE_FIELDS: Array<{ id: string; key: DraftDateKey; label: string }> = [
  { id: "retirement-start-date", key: "startDate", label: "Projection start" },
  {
    id: "planned-retirement-date",
    key: "plannedRetirementDate",
    label: "Planned retirement date",
  },
  {
    id: "delayed-income-start",
    key: "delayedIncomeStartDate",
    label: "Delayed income starts",
  },
  {
    id: "pension-access-date",
    key: "pensionAccessOverride",
    label: "Pension access date override (optional)",
  },
  {
    id: "housing-release-date",
    key: "housingReleaseDate",
    label: "Home equity release date",
  },
];

const NUMBER_FIELDS: Array<{
  id: string;
  key: DraftNumberKey;
  label: string;
  max?: number;
  scale?: number;
  step: number;
}> = [
  {
    id: "annual-household-spending",
    key: "annualSpending",
    label: "Annual household spending",
    step: 0.01,
  },
  {
    id: "annual-net-employment-income",
    key: "annualNetEmploymentIncome",
    label: "Annual net employment income",
    step: 0.01,
  },
  {
    id: "delayed-retirement-income",
    key: "delayedIncomeAnnual",
    label: "Annual delayed retirement income",
    step: 100,
  },
  {
    id: "taxable-withdrawal-tax",
    key: "taxableWithdrawalTaxRate",
    label: "Taxable withdrawal tax, %",
    max: 99,
    scale: 100,
    step: 0.1,
  },
  {
    id: "pension-withdrawal-tax",
    key: "pensionWithdrawalTaxRate",
    label: "Pension withdrawal tax, %",
    max: 99,
    scale: 100,
    step: 0.1,
  },
  {
    id: "employee-pension-contribution",
    key: "annualEmployeePensionContribution",
    label: "Annual gross employee pension contribution",
    step: 0.01,
  },
  {
    id: "employer-pension-contribution",
    key: "annualEmployerPensionContribution",
    label: "Annual employer pension contribution",
    step: 0.01,
  },
  {
    id: "lower-replacement-income",
    key: "lowerIncomeRate",
    label: "Reduced-work net income, %",
    max: 100,
    scale: 100,
    step: 1,
  },
  {
    id: "housing-release-tax",
    key: "housingReleaseTax",
    label: "Home equity release tax",
    step: 100,
  },
  {
    id: "housing-release-fees",
    key: "housingReleaseFees",
    label: "Home equity release fees",
    step: 100,
  },
  {
    id: "housing-retained-value",
    key: "housingRetainedValue",
    label: "Home value retained after release",
    step: 100,
  },
];

const ASSUMPTION_FIELDS: Array<{
  key: AssumptionNumberKey;
  label: string;
  min?: number;
  scale?: number;
  step: number;
}> = [
  { key: "annualReturn", label: "annual return, %", scale: 100, step: 0.1 },
  { key: "annualInflation", label: "inflation, %", scale: 100, step: 0.1 },
  {
    key: "annualSpendingChange",
    label: "real spending change, %",
    scale: 100,
    step: 0.1,
  },
  {
    key: "annualFeeRate",
    label: "annual fees, %",
    min: 0,
    scale: 100,
    step: 0.1,
  },
  {
    key: "longevityYears",
    label: "longevity horizon, years",
    min: 30,
    step: 1,
  },
  {
    key: "earlyReturnShock",
    label: "early return shock, %",
    scale: 100,
    step: 1,
  },
  {
    key: "earlyReturnShockYears",
    label: "shock duration, years",
    min: 0,
    step: 1,
  },
];

function Field({
  id,
  label,
  children,
}: Readonly<{ id: string; label: string; children: ReactNode }>) {
  return (
    <label className="grid gap-1.5 text-sm" htmlFor={id}>
      <span className="font-medium">{label}</span>
      {children}
    </label>
  );
}

function numberValue(value: string): number {
  return value === "" ? 0 : Number(value);
}

function updateFact(
  draft: RetirementStressDraft,
  key: DraftDateKey | DraftNumberKey,
  value: string | number,
) {
  if (
    key === "startDate" &&
    typeof value === "string" &&
    draft.startDate === draft.plannedRetirementDate
  ) {
    return { ...draft, startDate: value, plannedRetirementDate: value };
  }
  return { ...draft, [key]: value };
}

type StartingFactsProps = Readonly<{
  draft: RetirementStressDraft;
  setDraft: DraftSetter;
  accounts: readonly RetirementPlannerAccount[];
}>;

function HousingFields({ draft, setDraft, accounts }: StartingFactsProps) {
  const homes = accounts.filter(
    (a) =>
      a.assetType === "property" &&
      a.latestBalance != null &&
      Number.isFinite(a.latestBalance) &&
      a.latestBalance > 0,
  );
  const selected = homes.find((home) => home.id === draft.housingPropertyId);
  const onlyHomeId = homes.length === 1 ? homes[0]?.id : undefined;
  const chooseStrategy = (value: string) =>
    setDraft((current) => ({
      ...current,
      housingStrategy:
        value === "release-equity" ? "release-equity" : "retain-home",
      housingPropertyId:
        value === "release-equity"
          ? (current.housingPropertyId ?? onlyHomeId)
          : undefined,
    }));
  const chooseHome = (id: string) =>
    setDraft((current) => ({ ...current, housingPropertyId: id }));
  return (
    <>
      <Field id="housing-strategy" label="Housing strategy">
        <select
          className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
          id="housing-strategy"
          value={draft.housingStrategy}
          onChange={(event) => chooseStrategy(event.target.value)}
        >
          <option value="retain-home">Retain home</option>
          <option value="release-equity">Release home equity</option>
        </select>
      </Field>
      {draft.housingStrategy === "release-equity" && homes.length > 0 && (
        <Field id="housing-property" label="Property to release">
          <select
            className="h-9 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
            id="housing-property"
            value={selected?.id ?? ""}
            onChange={(event) => chooseHome(event.target.value)}
          >
            <option value="" disabled>
              Choose a property
            </option>
            {homes.map((home) => (
              <option key={home.id} value={home.id}>
                {home.name} · {home.provider}
              </option>
            ))}
          </select>
        </Field>
      )}
    </>
  );
}

function DraftFields(props: StartingFactsProps) {
  const { draft, setDraft } = props;
  const update = (key: DraftDateKey | DraftNumberKey, value: number | string) =>
    setDraft((current) => updateFact(current, key, value));
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <HousingFields {...props} />
      {DATE_FIELDS.map((field) => (
        <Field key={field.key} id={field.id} label={field.label}>
          <Input
            id={field.id}
            type="date"
            value={draft[field.key]}
            onChange={(event) => update(field.key, event.target.value)}
          />
        </Field>
      ))}
      {NUMBER_FIELDS.map((field) => {
        const scale = field.scale ?? 1;
        return (
          <Field key={field.key} id={field.id} label={field.label}>
            <Input
              id={field.id}
              min={0}
              max={field.max}
              step={field.step}
              type="number"
              value={draft[field.key] * scale}
              onChange={(event) =>
                update(field.key, numberValue(event.target.value) / scale)
              }
            />
          </Field>
        );
      })}
    </div>
  );
}

function StartingFacts(props: StartingFactsProps) {
  const previous = props.draft.pensionAccessDate;
  return (
    <fieldset className="space-y-3 rounded-lg border p-4">
      <legend className="px-1 font-semibold">Shared household facts</legend>
      <DraftFields {...props} />
      <p className="text-sm text-muted-foreground">
        The override applies to all private pensions without account rules.
        Clear the date to use owner estimates.
      </p>
      {props.draft.delayedIncomeAnnual === 12_000 && (
        <p className="text-sm">
          Earlier versions filled in 12,000 a year of delayed retirement income.
          Check the amount and start date, or enter zero if you do not expect
          this income.
        </p>
      )}
      {previous && !props.draft.pensionAccessOverride && (
        <div className="space-y-2 text-sm">
          <p>
            The previous planner could fill in a date automatically. Your old
            date is inactive.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              props.setDraft((draft) => ({
                ...draft,
                pensionAccessOverride: previous,
              }))
            }
          >
            Use previous date {previous}
          </Button>
        </div>
      )}
    </fieldset>
  );
}

function AssumptionSetEditor({
  assumption,
  update,
}: Readonly<{
  assumption: RetirementAssumptionSet;
  update(changes: Partial<RetirementAssumptionSet>): void;
}>) {
  return (
    <fieldset className="space-y-3 rounded-lg border p-4">
      <legend className="px-1 font-semibold">{assumption.name}</legend>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field id={`${assumption.id}-name`} label={`${assumption.name} name`}>
          <Input
            id={`${assumption.id}-name`}
            value={assumption.name}
            onChange={(event) => update({ name: event.target.value })}
          />
        </Field>
        {ASSUMPTION_FIELDS.map((field) => {
          const scale = field.scale ?? 1;
          return (
            <Field
              key={field.key}
              id={`${assumption.id}-${field.key}`}
              label={`${assumption.name} ${field.label}`}
            >
              <Input
                id={`${assumption.id}-${field.key}`}
                type="number"
                min={field.min}
                step={field.step}
                value={assumption[field.key] * scale}
                onChange={(event) =>
                  update({
                    [field.key]: numberValue(event.target.value) / scale,
                  })
                }
              />
            </Field>
          );
        })}
      </div>
    </fieldset>
  );
}

export function RetirementStressAssumptions(props: StartingFactsProps) {
  const { draft, setDraft } = props;
  const updateAssumption = (
    id: string,
    changes: Partial<RetirementAssumptionSet>,
  ) =>
    setDraft((current) => ({
      ...current,
      assumptionSets: current.assumptionSets.map((assumption) =>
        assumption.id === id ? { ...assumption, ...changes } : assumption,
      ),
    }));
  return (
    <div className="space-y-4">
      <StartingFacts {...props} />
      <section className="space-y-3">
        <div>
          <h3 className="font-semibold">Named stress assumptions</h3>
          <p className="text-sm text-muted-foreground">
            Default returns assume a 100% equity portfolio and apply across the
            whole portfolio. Adjust them for cash, bonds, or other asset mixes.
            Every input is explicit, and early shocks apply before the steady
            return. Pension contributions are gross deposits and do not infer
            tax relief beyond the entered amount. Releasing home equity repays
            mortgages on the selected property before adding the remainder to
            the first eligible withdrawal account. The planner assigns unlinked
            mortgages to the property only when the entire household has one
            open property.
          </p>
        </div>
        {draft.assumptionSets.map((assumption) => (
          <AssumptionSetEditor
            key={assumption.id}
            assumption={assumption}
            update={(changes) => updateAssumption(assumption.id, changes)}
          />
        ))}
      </section>
    </div>
  );
}
