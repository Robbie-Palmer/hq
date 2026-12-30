"use client";

import type {
  Jurisdiction,
  PensionContributionMethod,
} from "finance-tax-rules/historical-salary";
import {
  CONSULTANCY_TAX_YEAR,
  type ConsultancySalaryPayroll,
  DEFAULT_DIRECTOR_SALARY,
  estimateConsultancyBreakEven,
  estimateConsultancySalariedTakeHome,
} from "personal-finance-contracts/consultancy-comparison";
import { useId, useMemo, useState } from "react";
import { formatCurrency } from "../lib";
import type { AssetTrackerContextValue } from "./asset-tracker-provider";
import { ConsultancyNumberField as NumberField } from "./consultancy-number-field";
import { ConsultancySalaryChart } from "./consultancy-salary-chart";

type PayReference = AssetTrackerContextValue["employmentPayReferences"][number];
type Estimate = ReturnType<typeof estimateConsultancyBreakEven>;
const gbp = (amount: number) => formatCurrency(amount, "GBP");

const MAX_COMPANY_AMOUNT = 10_000_000;

function invalidAmount(amount: number | null | undefined) {
  return (
    amount != null &&
    (amount < 0 || !Number.isSafeInteger(Math.round(amount * 100)))
  );
}

const recordedMethods: Partial<
  Record<NonNullable<PayReference["pensionMethod"]>, PensionContributionMethod>
> = {
  salarySacrifice: "salary-sacrifice",
  netPay: "net-pay",
  reliefAtSource: "relief-at-source",
};

function recordedIncome(reference: PayReference) {
  return reference.recordedTakeHome ?? reference.annualTakeHome;
}

function selectTakeHomeBenchmark(
  reference: PayReference,
  latestTakeHome: number | null,
  selectedBasis: "latest" | "recorded" | undefined,
  manualTakeHome: number | undefined,
) {
  const latestGross = reference.annualGrossSalary;
  const recordedGross = reference.annualRecordedGrossPay ?? null;
  const recordedTakeHome = recordedIncome(reference);
  const differentGross =
    latestGross != null &&
    recordedGross != null &&
    Math.abs(latestGross - recordedGross) >= 1;
  const preferLatest =
    latestTakeHome != null &&
    (recordedTakeHome == null ||
      ((differentGross || recordedGross == null) &&
        reference.salaryNewerThanTakeHome));
  const basis = selectedBasis ?? (preferLatest ? "latest" : "recorded");
  const fallbackSource = recordedTakeHome == null ? "manual" : "recorded";
  const useLatest = basis === "latest" && latestTakeHome != null;
  return {
    annualTakeHome: useLatest
      ? latestTakeHome
      : (recordedTakeHome ?? manualTakeHome),
    basis,
    currentGross: useLatest ? latestGross : (recordedGross ?? latestGross),
    source: useLatest ? "estimate" : fallbackSource,
    latestGross,
    latestTakeHome,
    recordedGross,
    recordedTakeHome,
    differentGross,
  } as const;
}

function useSalaryBenchmark(
  reference: PayReference,
  jurisdiction: Jurisdiction | "",
  manualTakeHome: number | undefined,
) {
  const recordedMethod = recordedMethods[reference.pensionMethod ?? "unknown"];
  const [pensionMethod, setPensionMethod] = useState<PensionContributionMethod>(
    recordedMethod ?? "salary-sacrifice",
  );
  const [selectedBasis, setSelectedBasis] = useState<"latest" | "recorded">();
  const [employee, setEmployee] = useState<number | undefined>(
    reference.annualEmployeePension,
  );
  const [employer, setEmployer] = useState<number | undefined>(
    reference.annualEmployerPension,
  );
  const annualPension =
    employee != null && employer != null ? employee + employer : undefined;
  const payroll = useMemo<ConsultancySalaryPayroll>(
    () => ({
      annualEmployeePension: employee ?? 0,
      annualEmployerPension: employer ?? 0,
      pensionMethod,
    }),
    [employee, employer, pensionMethod],
  );
  const latestGross = reference.annualGrossSalary;
  const invalidPension =
    invalidAmount(employee) ||
    invalidAmount(employer) ||
    (annualPension != null && annualPension > MAX_COMPANY_AMOUNT);
  const canEstimate = !invalidPension && !invalidAmount(latestGross);
  const latestTakeHome = useMemo(
    () =>
      canEstimate && latestGross != null && jurisdiction !== ""
        ? estimateConsultancySalariedTakeHome(
            latestGross,
            jurisdiction,
            payroll,
          )
        : null,
    [canEstimate, latestGross, jurisdiction, payroll],
  );
  return {
    ...selectTakeHomeBenchmark(
      reference,
      latestTakeHome,
      selectedBasis,
      manualTakeHome,
    ),
    annualPension,
    invalidPension,
    employee,
    employer,
    setEmployee,
    setEmployer,
    payroll,
    setPensionMethod,
    setSelectedBasis,
    pensionMethodAssumed: recordedMethod == null,
  } as const;
}

function SalaryBenchmarkDetails({
  benchmark,
}: Readonly<{ benchmark: ReturnType<typeof useSalaryBenchmark> }>) {
  const {
    latestGross,
    latestTakeHome,
    recordedGross,
    recordedTakeHome,
    payroll,
  } = benchmark;
  const hasBothSources = latestTakeHome != null && recordedTakeHome != null;
  if (latestGross == null && payroll.annualEmployeePension === 0) return null;
  return (
    <div className="space-y-2 text-xs text-muted-foreground">
      {benchmark.differentGross &&
        latestGross != null &&
        recordedGross != null && (
          <p>
            Latest salary record {gbp(latestGross)} gross. Your recurring
            take-home is paired with {gbp(recordedGross)} gross.
          </p>
        )}
      {hasBothSources && (
        <label className="grid gap-1 font-medium text-foreground">
          <span>Take-home pay to match</span>
          <select
            className="h-9 w-full rounded-md border bg-background px-3 text-sm"
            value={benchmark.basis}
            onChange={(event) =>
              benchmark.setSelectedBasis(
                event.target.value === "latest" ? "latest" : "recorded",
              )
            }
          >
            <option value="latest">
              {gbp(latestTakeHome)} latest salary estimate
            </option>
            <option value="recorded">
              {gbp(recordedTakeHome)} recorded take-home
            </option>
          </select>
        </label>
      )}
      {payroll.annualEmployeePension > 0 && (
        <PensionDetails benchmark={benchmark} />
      )}
    </div>
  );
}

function PensionDetails({
  benchmark,
}: Readonly<{ benchmark: ReturnType<typeof useSalaryBenchmark> }>) {
  const { payroll } = benchmark;
  return (
    <div className="space-y-1">
      <p>
        {gbp(payroll.annualEmployeePension)} employee pension ·{" "}
        {gbp(payroll.annualEmployerPension)} employer pension per year
      </p>
      <label className="grid gap-1 font-medium text-foreground">
        <span>Employee pension tax treatment</span>
        <select
          className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          value={payroll.pensionMethod}
          onChange={(event) =>
            benchmark.setPensionMethod(
              event.target.value as PensionContributionMethod,
            )
          }
        >
          <option value="salary-sacrifice">Salary sacrifice</option>
          <option value="net-pay">Net pay arrangement</option>
          <option value="relief-at-source">Relief at source</option>
        </select>
      </label>
      {benchmark.pensionMethodAssumed && (
        <p>
          Salary history has no pension method. The estimate starts with salary
          sacrifice.
        </p>
      )}
    </div>
  );
}

function BreakEvenSummary({
  benchmark,
  estimate,
  daysOff,
  incomplete,
}: Readonly<{
  benchmark: ReturnType<typeof useSalaryBenchmark>;
  estimate: Estimate | null;
  daysOff?: number;
  incomplete: boolean;
}>) {
  const { annualTakeHome, annualPension, source } = benchmark;
  const sources = {
    estimate: " · latest salary estimate",
    recorded: " · recorded take-home",
    manual: "",
  };
  return (
    <output className="block rounded-md border-l-2 border-primary bg-muted/40 px-4 py-3">
      <span className="block text-sm font-medium">Break-even day rate</span>
      <EstimateValue
        estimate={estimate}
        missingInput={
          incomplete
            ? "Complete the working days, company costs and pension amounts."
            : missingInputMessage(annualTakeHome, daysOff)
        }
      />
      {annualTakeHome != null && annualPension != null && !incomplete && (
        <span className="block mt-3 text-xs text-muted-foreground">
          {gbp(annualTakeHome)} annual take-home · {gbp(annualPension)} annual
          pension{sources[source]}
        </span>
      )}
    </output>
  );
}

function EstimateValue({
  estimate,
  missingInput,
}: Readonly<{ estimate: Estimate | null; missingInput: string }>) {
  if (estimate?.kind === "estimate") {
    return (
      <>
        <span className="mt-2 flex flex-wrap items-baseline gap-x-2">
          <strong className="text-3xl font-semibold tabular-nums">
            {gbp(estimate.dayRate)}
          </strong>
          <span className="text-sm text-muted-foreground">
            per day before VAT
          </span>
        </span>
        <span className="block mt-1 text-sm text-muted-foreground">
          {estimate.billableDays.toLocaleString("en-GB")} billable days to match
          take-home pay and pension.
        </span>
      </>
    );
  }
  const messages = {
    unsupported:
      "The estimate is outside the supported company tax or pension rules for these inputs.",
    "no-billable-days": "Leave at least one billable day to calculate a rate.",
    unreachable: "No rate in the model covers this take-home pay and pension.",
    invalid: "Check the time off, working days and amounts entered.",
  };
  const message = estimate ? messages[estimate.kind] : missingInput;
  const detail =
    estimate?.kind === "unsupported" ? estimate.issues[0]?.detail : undefined;
  return (
    <span className="block mt-2 text-sm text-muted-foreground">
      {message} {detail}
    </span>
  );
}

function JurisdictionField({
  value,
  onChange,
}: Readonly<{
  value: Jurisdiction | "";
  onChange: (value: Jurisdiction | "") => void;
}>) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1">
      <label className="text-xs font-medium" htmlFor={id}>
        UK tax jurisdiction
      </label>
      <select
        id={id}
        className="h-9 w-full rounded-md border bg-background px-3 text-sm"
        value={value}
        onChange={(event) => onChange(event.target.value as Jurisdiction | "")}
      >
        <option value="">Choose a jurisdiction</option>
        <option value="england-and-northern-ireland">
          England or Northern Ireland
        </option>
        <option value="scotland">Scotland</option>
        <option value="wales">Wales</option>
      </select>
    </div>
  );
}

function missingInputMessage(annualTakeHome?: number, daysOff?: number) {
  if (annualTakeHome == null)
    return "Enter your annual take-home pay to calculate a rate.";
  if (daysOff == null) return "Enter your total days off in a typical year.";
  return "Choose your UK tax jurisdiction to calculate the rate.";
}

function useBreakEven(reference: PayReference) {
  const [daysOff, setDaysOff] = useState(reference.savedDaysOff ?? undefined);
  const [workingDaysPerWeek, setWorkingDaysPerWeek] = useState<
    number | undefined
  >(reference.savedWorkingDaysPerWeek ?? 5);
  const [jurisdiction, setJurisdiction] = useState<Jurisdiction | "">(
    reference.jurisdiction ?? "",
  );
  const [annualCosts, setAnnualCosts] = useState<number | undefined>(0);
  const [manualTakeHome, setManualTakeHome] = useState<number>();
  const benchmark = useSalaryBenchmark(reference, jurisdiction, manualTakeHome);
  const { annualTakeHome, annualPension, invalidPension } = benchmark;
  const invalid =
    invalidPension ||
    invalidAmount(annualTakeHome) ||
    invalidAmount(annualCosts) ||
    (annualCosts != null && annualCosts > MAX_COMPANY_AMOUNT);
  const pattern = useMemo(
    () =>
      !invalid &&
      daysOff != null &&
      jurisdiction !== "" &&
      workingDaysPerWeek != null &&
      annualCosts != null &&
      annualPension != null
        ? {
            annualPension,
            annualCosts,
            workingDaysPerWeek,
            daysOff,
            jurisdiction,
          }
        : null,
    [
      invalid,
      annualPension,
      annualCosts,
      workingDaysPerWeek,
      daysOff,
      jurisdiction,
    ],
  );
  const estimate = useMemo(() => {
    if (invalid) return { kind: "invalid" } as const;
    return pattern != null && annualTakeHome != null
      ? estimateConsultancyBreakEven({ ...pattern, annualTakeHome })
      : null;
  }, [invalid, pattern, annualTakeHome]);
  return {
    daysOff,
    setDaysOff,
    workingDaysPerWeek,
    setWorkingDaysPerWeek,
    jurisdiction,
    setJurisdiction,
    annualCosts,
    setAnnualCosts,
    manualTakeHome,
    setManualTakeHome,
    benchmark,
    estimate,
    pattern,
    reference,
  };
}

type Inputs = Readonly<{ model: ReturnType<typeof useBreakEven> }>;

function PatternFields({ model }: Inputs) {
  const {
    benchmark,
    manualTakeHome,
    setManualTakeHome,
    daysOff,
    workingDaysPerWeek,
    setDaysOff,
    setWorkingDaysPerWeek,
    reference,
    jurisdiction,
    setJurisdiction,
  } = model;
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {benchmark.source === "manual" && (
          <NumberField
            label="Annual take-home pay (£)"
            value={manualTakeHome}
            onChange={setManualTakeHome}
          />
        )}
        <NumberField
          label="Current days off per year"
          value={daysOff}
          max={workingDaysPerWeek == null ? undefined : 52 * workingDaysPerWeek}
          onChange={setDaysOff}
        />
        <NumberField
          label="Working days per week"
          value={workingDaysPerWeek}
          max={7}
          min={0.01}
          onChange={setWorkingDaysPerWeek}
        />
        {!reference.jurisdiction && (
          <JurisdictionField value={jurisdiction} onChange={setJurisdiction} />
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Count missed workdays once each, including annual leave, bank holidays
        you take off and expected sick days. Each day reduces your billable
        days.
        {reference.savedDaysOff != null &&
          " Days off are prefilled from your saved current-role comparison."}
      </p>
    </>
  );
}

function CompanyAssumptions({ model }: Inputs) {
  const {
    annualCosts,
    setAnnualCosts,
    reference,
    jurisdiction,
    setJurisdiction,
  } = model;
  return (
    <details className="rounded-md border px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">
        Company costs and tax assumptions
      </summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <NumberField
          label="Annual company costs (£)"
          value={annualCosts}
          max={MAX_COMPANY_AMOUNT}
          onChange={setAnnualCosts}
        />
        <NumberField
          label="Annual employee pension, gross (£)"
          value={model.benchmark.employee}
          max={MAX_COMPANY_AMOUNT}
          onChange={model.benchmark.setEmployee}
        />
        <NumberField
          label="Annual employer pension (£)"
          value={model.benchmark.employer}
          max={MAX_COMPANY_AMOUNT}
          onChange={model.benchmark.setEmployer}
        />
        {reference.jurisdiction && (
          <JurisdictionField value={jurisdiction} onChange={setJurisdiction} />
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Check both pension amounts. Missing contributions start at zero. Enter
        employee contributions including any provider tax relief.
      </p>
      <p className="mt-2 text-xs text-muted-foreground">
        Uses {CONSULTANCY_TAX_YEAR} rules for a single-director UK limited
        company with a {gbp(DEFAULT_DIRECTOR_SALARY)} director salary. The
        company pays the pension and distributes all after-tax profit. The
        estimate assumes no other personal taxable income or loan deductions.
      </p>
    </details>
  );
}

function BreakEvenInputs({
  reference,
  showChart,
}: Readonly<{ reference: PayReference; showChart: boolean }>) {
  const model = useBreakEven(reference);
  const { benchmark, estimate, daysOff, pattern } = model;
  return (
    <div className="mt-4 space-y-4">
      <div className="grid items-start gap-4 lg:grid-cols-[1fr_1.3fr]">
        <div className="space-y-3">
          <BreakEvenSummary
            benchmark={benchmark}
            estimate={estimate}
            daysOff={daysOff}
            incomplete={
              !pattern && daysOff != null && model.jurisdiction !== ""
            }
          />
          <SalaryBenchmarkDetails benchmark={benchmark} />
        </div>
        <div className="space-y-3">
          <PatternFields model={model} />
          <CompanyAssumptions model={model} />
        </div>
      </div>
      {showChart && (
        <ConsultancySalaryChart
          pattern={pattern}
          payroll={benchmark.payroll}
          currentGrossSalary={benchmark.currentGross}
          breakEvenRate={
            estimate?.kind === "estimate" ? estimate.dayRate : undefined
          }
        />
      )}
    </div>
  );
}

export function ConsultancyBreakEven({
  references,
  showChart,
}: Readonly<{ references: PayReference[]; showChart: boolean }>) {
  const heading = useId();
  const [selectedId, setSelectedId] = useState("");
  const selected =
    references.find(({ id }) => id === selectedId) ??
    references.find(
      (ref) => ref.annualTakeHome != null || ref.annualGrossSalary != null,
    ) ??
    references[0];
  if (selected == null) return null;
  return (
    <section className="rounded-lg border p-4 sm:p-5" aria-labelledby={heading}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={heading} className="text-lg font-semibold">
          Outside-IR35 day rate
        </h2>
        {references.length > 1 && (
          <label className="flex items-center gap-2 text-sm">
            <span>Current pay for</span>
            <select
              className="h-9 rounded-md border bg-background px-3 text-sm"
              value={selected.id}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {references.map(({ id, displayName }) => (
                <option key={id} value={id}>
                  {displayName}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <BreakEvenInputs
        key={JSON.stringify(selected)}
        reference={selected}
        showChart={showChart}
      />
    </section>
  );
}
