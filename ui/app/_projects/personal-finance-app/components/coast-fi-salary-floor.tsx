"use client";

import { Decimal, sumAmounts } from "finance-money";
import {
  createMonthlySalaryTakeHomeCalculator,
  grossSalaryAtTakeHome,
  type Jurisdiction,
  type PensionContributionMethod,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import { useId, useMemo, useState } from "react";
import {
  formatCurrency,
  todayIsoDate,
} from "@/app/_projects/personal-finance-app/lib";
import { Input } from "@/components/ui/input";
import type { Currency } from "../domain/currency";
import type { PortfolioFinancialIndependence } from "../domain/portfolioReconciliation";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";

const selectPay = selectAssetTrackerFields("employmentPayReferences");

const TAX_REGIONS: Record<Jurisdiction, string> = {
  "england-and-northern-ireland": "England or Northern Ireland",
  scotland: "Scotland",
  wales: "Wales",
};

const PENSION_METHODS: Record<PensionContributionMethod, string> = {
  "salary-sacrifice": "Salary sacrifice",
  "net-pay": "Net pay",
  "relief-at-source": "Relief at source",
};

const selectClass =
  "block h-9 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring";
const gbp = (amount: number) => formatCurrency(amount, "GBP");

function AnnualAmountField({
  label,
  onChange,
}: Readonly<{
  label: string;
  onChange: (value: number) => void;
}>) {
  const id = useId();
  return (
    <label htmlFor={id} className="block space-y-1 text-xs">
      <span className="block">{label}</span>
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        min="0"
        step="0.01"
        placeholder="0"
        onChange={({ currentTarget }) =>
          onChange(
            currentTarget.validity.valid
              ? Number(currentTarget.value)
              : Number.NaN,
          )
        }
      />
    </label>
  );
}

function salaryEstimate(
  annualTarget: number,
  date: string,
  region: Jurisdiction,
  pensionMethod: PensionContributionMethod,
  pension: number,
  deductions: number,
): number | null {
  if (!Number.isFinite(annualTarget)) return null;
  if (annualTarget === 0) return 0;
  if (
    [pension, deductions].some(
      (amount) =>
        !Number.isFinite(amount) || amount * 100 > Number.MAX_SAFE_INTEGER,
    )
  )
    return null;
  const takeHome = createMonthlySalaryTakeHomeCalculator(date, region, {
    annualEmployeePension: pension,
    annualEmployerPension: 0,
    pensionMethod,
    annualOtherDeductions: deductions,
  });
  return takeHome
    ? grossSalaryAtTakeHome(
        new Decimal(annualTarget).times(100).ceil().toNumber(),
        takeHome,
        pension,
      )
    : null;
}

function grossSalaryLabel(salary: number | null): string {
  if (salary == null) return "Estimate unavailable";
  return salary === 0 ? "Covered by other income" : `${gbp(salary)} a year`;
}

function SalaryOption<T extends string>({
  label,
  value,
  options,
  onChange,
}: Readonly<{
  label: string;
  value: T;
  options: Record<T, string>;
  onChange: (option: T) => void;
}>) {
  return (
    <label className="block space-y-1 text-xs">
      <span className="block">{label}</span>
      <select
        value={value}
        className={selectClass}
        onChange={(event) => onChange(event.target.value as T)}
      >
        {(Object.keys(options) as T[]).map((key) => (
          <option key={key} value={key}>
            {options[key]}
          </option>
        ))}
      </select>
    </label>
  );
}

function useSalaryAssumptions() {
  const { employmentPayReferences: payReferences } = useAssetTracker(selectPay);
  const savedRegion =
    payReferences?.length === 1 ? payReferences[0]?.jurisdiction : null;
  const [regionOverride, setRegionOverride] = useState<Jurisdiction>();
  const [pensionMethod, setPensionMethod] =
    useState<PensionContributionMethod>("salary-sacrifice");
  const [pension, setPension] = useState(0);
  const [deductions, setDeductions] = useState(0);
  const [otherIncome, setOtherIncome] = useState(0);
  const region =
    regionOverride ?? savedRegion ?? "england-and-northern-ireland";
  return {
    region,
    setRegionOverride,
    pension,
    setPension,
    pensionMethod,
    setPensionMethod,
    otherIncome,
    setOtherIncome,
    deductions,
    setDeductions,
  };
}

function SalaryAssumptions({
  region,
  setRegionOverride,
  pension,
  setPension,
  pensionMethod,
  setPensionMethod,
  setOtherIncome,
  setDeductions,
}: Readonly<ReturnType<typeof useSalaryAssumptions>>) {
  return (
    <details className="text-sm">
      <summary className="w-fit cursor-pointer font-medium">
        Salary assumptions
      </summary>
      <div className="mt-2 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <SalaryOption
          label="UK tax region"
          value={region}
          options={TAX_REGIONS}
          onChange={setRegionOverride}
        />
        <AnnualAmountField
          label="Other take-home income (£/yr)"
          onChange={setOtherIncome}
        />
        <AnnualAmountField
          label="Other payroll deductions (£/yr)"
          onChange={setDeductions}
        />
        <AnnualAmountField
          label="Employee pension contribution (£/yr)"
          onChange={setPension}
        />
        {pension > 0 && (
          <SalaryOption
            label="Pension method"
            value={pensionMethod}
            options={PENSION_METHODS}
            onChange={setPensionMethod}
          />
        )}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Uses the standard personal allowance and category A National Insurance.
        Enter pension contributions and deductions such as student loan
        repayments for the job you&apos;re considering.
      </p>
    </details>
  );
}

function CoastFiSalaryFloor({
  annualSpending,
}: Readonly<{ annualSpending: number }>) {
  const options = useSalaryAssumptions();
  const { region, pension, pensionMethod, otherIncome, deductions } = options;
  const date = todayIsoDate();
  const remainingTakeHome = Math.max(
    sumAmounts(annualSpending, -otherIncome),
    0,
  );
  const salary = useMemo(
    () =>
      salaryEstimate(
        remainingTakeHome,
        date,
        region,
        pensionMethod,
        pension,
        deductions,
      ),
    [remainingTakeHome, date, region, pensionMethod, pension, deductions],
  );

  return (
    <div className="space-y-2">
      <div aria-live="polite">
        <p className="text-xs text-muted-foreground">
          Estimated gross salary to coast
        </p>
        <p className="text-xl font-semibold tabular-nums">
          {grossSalaryLabel(salary)}
        </p>
        <p className="text-xs text-muted-foreground">
          One job using {ukTaxYearForDate(date)} PAYE and National Insurance in{" "}
          {TAX_REGIONS[region]}.
        </p>
        {otherIncome > 0 && (
          <p className="text-xs text-muted-foreground">
            Take-home needed from the job is {gbp(remainingTakeHome)} a year.
          </p>
        )}
      </div>
      <SalaryAssumptions {...options} />
    </div>
  );
}

export function CoastSalary({
  finance,
  currency,
}: Readonly<{ finance: PortfolioFinancialIndependence; currency: Currency }>) {
  const {
    mortgageCashFlow,
    annualCashFlowWhileMortgage,
    representativeAnnualCurrentExpenditure,
  } = finance;
  const annual = mortgageCashFlow
    ? annualCashFlowWhileMortgage
    : (representativeAnnualCurrentExpenditure ?? annualCashFlowWhileMortgage);
  if (annual == null || !Number.isFinite(annual) || annual < 0) return null;
  return (
    <section aria-label="Coast FI" className="space-y-3 rounded-md border p-4">
      <h3 className="text-sm font-medium">Coast FI</h3>
      <p className="text-sm">
        Take-home income to cover current spending is{" "}
        {formatCurrency(annual, currency)} a year
        {mortgageCashFlow ? ", including scheduled mortgage payments" : ""}. Use
        the retirement planner to find when you could stop saving and earn just
        enough to cover these costs.
      </p>
      {currency === "GBP" && <CoastFiSalaryFloor annualSpending={annual} />}
    </section>
  );
}
