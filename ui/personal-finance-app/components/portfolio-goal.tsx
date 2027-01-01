"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@hq/ui/card";
import { Input } from "@hq/ui/input";
import { format, parseISO } from "date-fns";
import { type ReactNode, useEffect, useState } from "react";
import {
  type Currency,
  FI_PROJECTION_MAX_YEARS,
  formatAssetTrackerError,
} from "@/personal-finance-app/domain";
import {
  computeTotalBalance,
  formatCurrency,
} from "@/personal-finance-app/lib";
import { agesAtFi } from "../domain/profileAge";
import { currentCashRequirement } from "../domain/retirementDefaults";
import { useAssetTracker } from "./asset-tracker-provider";
import { CoastFiMilestone } from "./coast-fi-milestone";
import { EmergencyFundPlanner } from "./emergency-fund-planner";
import { FinancialRunwayChart } from "./financial-runway-chart";
import { IncomeExpenditureChart } from "./income-expenditure-chart";
import { IncomeHistoryImportDrawer } from "./income-history-import-drawer";
import { PortfolioFiProjectionChart } from "./portfolio-fi-projection-chart";
import { RunwayForecast } from "./runway-forecast";
import { SpendingBaselineManager } from "./spending-baseline-manager";
import { EmptyReconciliation } from "./spending-review";

function signedCurrency(value: number, currency: Currency): string {
  if (value === 0) return formatCurrency(0, currency);
  return `${value > 0 ? "+" : "−"}${formatCurrency(Math.abs(value), currency)}`;
}

function optionalCurrency(value: number | null, currency: Currency): string {
  return value == null ? "—" : formatCurrency(Math.round(value), currency);
}

function percentage(value: number | null, fractionDigits = 0): string {
  return value == null ? "—" : `${(value * 100).toFixed(fractionDigits)}%`;
}

function getYearsToFiLabel(
  yearsToFi: number | null,
  hasProjection: boolean,
): string {
  if (yearsToFi === 0) return "Reached";
  if (yearsToFi != null) return `${yearsToFi.toFixed(1)} years`;
  if (hasProjection) return `>${FI_PROJECTION_MAX_YEARS} years`;
  return "—";
}

function getAnnualSavingsDescription(
  annualSavings: number | null,
  currentCompensation: {
    annualTakeHomeSavings: number;
    annualEmployeePensionContribution: number;
    annualEmployerPensionContribution: number;
  } | null,
  currency: Currency,
): string {
  if (annualSavings == null) return "Personal capital ÷ entered income";
  if (currentCompensation != null) {
    return `${formatCurrency(Math.round(annualSavings), currency)}/yr saved: ${formatCurrency(Math.round(currentCompensation.annualTakeHomeSavings), currency)} from take-home pay, ${formatCurrency(Math.round(currentCompensation.annualEmployeePensionContribution), currency)} employee pension, and ${formatCurrency(Math.round(currentCompensation.annualEmployerPensionContribution), currency)} employer pension`;
  }
  return `${formatCurrency(Math.round(annualSavings), currency)}/yr median total capital added`;
}

function getProjectedFiDescription({
  household,
  projectedFiDate,
  target,
  yearsToFi,
}: {
  household: Parameters<typeof agesAtFi>[0];
  projectedFiDate: string | null;
  target: number | null;
  yearsToFi: number | null;
}): string {
  if (projectedFiDate != null) {
    if (yearsToFi === 0) return "Financial assets already meet the target";
    return [
      `Around ${format(parseISO(projectedFiDate), "MMM yyyy")}`,
      agesAtFi(household, projectedFiDate),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  if (target == null) return "Needs reconciled income and expenditure";
  return "At current real return and savings";
}

function PortfolioGoalHeader() {
  return (
    <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="space-y-1.5">
        <CardTitle>Financial independence</CardTitle>
        <CardDescription>
          Based on balances, income, and capital flows.
        </CardDescription>
      </div>
      <IncomeHistoryImportDrawer />
    </CardHeader>
  );
}

function PortfolioGoalFrame({
  children,
  showIncomeTools,
}: Readonly<{ children: ReactNode; showIncomeTools: boolean }>) {
  if (!showIncomeTools) {
    return (
      <Card className="min-w-0 border-0 shadow-none">
        <CardContent className="flex min-w-0 flex-col gap-5 px-0">
          {children}
        </CardContent>
      </Card>
    );
  }
  return (
    <Card className="min-w-0">
      <PortfolioGoalHeader />
      <CardContent className="flex min-w-0 flex-col gap-5 px-4 sm:px-6">
        {children}
      </CardContent>
    </Card>
  );
}

function expenditureDescription(kind: "manual" | "reconciled"): string {
  return kind === "manual"
    ? "Selected manual baseline. Excludes debt principal."
    : "Median of the latest 12 periods, annualised. Excludes debt principal.";
}

function usePortfolioGoal() {
  return useAssetTracker(
    ({
      accounts,
      netWorthData,
      baseCurrency,
      incomeHistory,
      household,
      valuationDate,
      retirementDraft,
      financialIndependence,
      withdrawalRate,
      setWithdrawalRate,
    }) => ({
      accounts,
      netWorthData,
      baseCurrency,
      incomeHistory,
      household,
      valuationDate,
      retirementDraft,
      financialIndependence,
      withdrawalRate,
      setWithdrawalRate,
    }),
  );
}

export function PortfolioGoal({
  showIncomeTools = true,
  section = "all",
}: Readonly<{
  showIncomeTools?: boolean;
  section?: "all" | "target" | "spending" | "runway";
}>) {
  const {
    accounts,
    netWorthData,
    baseCurrency,
    incomeHistory,
    household,
    valuationDate,
    retirementDraft,
    financialIndependence,
    withdrawalRate,
    setWithdrawalRate,
  } = usePortfolioGoal();
  const [error, setError] = useState<string | null>(null);
  const [withdrawalRateDraft, setWithdrawalRateDraft] = useState(() =>
    String(withdrawalRate * 100),
  );
  const latestNetWorth = netWorthData.at(-1)?.total;
  const currentNetWorth =
    latestNetWorth ??
    (netWorthData.length === 0
      ? computeTotalBalance(accounts.filter((account) => account.isOpen))
      : 0);
  const {
    periods,
    representativeAnnualExpenditure,
    representativeAnnualCurrentExpenditure,
    mortgageCashFlow,
    annualExpenditureAfterMortgage,
    representativeAnnualSavings,
    savingsRate,
    takeHomeSavingsRate,
    currentCompensation,
    runway,
    target,
    fiCapital,
    fiAnnualSavings,
    mortgageReserve,
    progress,
    expectedRealReturn,
    projection,
    projectedFiDate,
    yearsToFi,
  } = financialIndependence;

  const cashNeeded = currentCashRequirement(financialIndependence);
  const yearsToFiLabel = getYearsToFiLabel(yearsToFi, projection.length > 0);
  const projectedFiDescription = getProjectedFiDescription({
    household,
    projectedFiDate,
    target,
    yearsToFi,
  });

  useEffect(() => {
    setWithdrawalRateDraft(String(withdrawalRate * 100));
  }, [withdrawalRate]);

  async function handleWithdrawalRate(value: string) {
    const percent = Number(value);
    if (!Number.isFinite(percent) || percent < 0.1 || percent > 100) {
      setError("Withdrawal rate must be between 0.1% and 100%");
      return;
    }
    const rate = percent / 100;
    if (rate === withdrawalRate) return;
    try {
      await setWithdrawalRate(rate);
      setError(null);
    } catch (err) {
      setError(formatAssetTrackerError(err));
    }
  }

  const renderTarget = () => (
    <>
      <div
        id="fi-results"
        className="grid scroll-mt-4 gap-3 sm:grid-cols-2 lg:grid-cols-3"
      >
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">
            Representative annual expenditure
          </p>
          <p className="mt-1 text-xl font-semibold">
            {optionalCurrency(representativeAnnualExpenditure, baseCurrency)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {expenditureDescription(financialIndependence.spendingBasis.kind)}
          </p>
          {representativeAnnualCurrentExpenditure != null &&
            representativeAnnualCurrentExpenditure !==
              representativeAnnualExpenditure && (
              <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
                {formatCurrency(
                  Math.round(representativeAnnualCurrentExpenditure),
                  baseCurrency,
                )}
                /yr current spending, including debt principal
              </p>
            )}
        </div>
        <div className="rounded-md border p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">FI target</p>
            <label
              htmlFor="withdrawal-rate"
              className="flex items-center gap-1 text-xs text-muted-foreground"
            >
              <span>Withdrawal</span>
              <Input
                id="withdrawal-rate"
                aria-label="Withdrawal rate"
                type="number"
                inputMode="decimal"
                min="0.1"
                max="100"
                step="any"
                className="h-7 w-16 text-right"
                value={withdrawalRateDraft}
                onChange={(event) => {
                  setWithdrawalRateDraft(event.target.value);
                  setError(null);
                }}
                onBlur={(event) => handleWithdrawalRate(event.target.value)}
              />
              <span>%</span>
            </label>
          </div>
          <p className="mt-1 text-xl font-semibold">
            {optionalCurrency(target, baseCurrency)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Post-mortgage spending ÷ withdrawal rate
            {mortgageReserve
              ? ` plus ${formatCurrency(mortgageReserve, baseCurrency)} for remaining mortgage payments`
              : ""}
          </p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">FI progress</p>
          <p className="mt-1 text-xl font-semibold">{percentage(progress)}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {optionalCurrency(fiCapital ?? null, baseCurrency)} in financial
            assets, including pensions and excluding home equity. Total net
            worth is {formatCurrency(currentNetWorth, baseCurrency)}.
          </p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">
            {currentCompensation == null
              ? "Savings rate"
              : "All-in savings rate"}
          </p>
          <p className="mt-1 text-xl font-semibold">
            {percentage(savingsRate, 1)}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {takeHomeSavingsRate != null &&
              `${percentage(takeHomeSavingsRate, 1)} from take-home pay. `}
            {getAnnualSavingsDescription(
              representativeAnnualSavings,
              currentCompensation,
              baseCurrency,
            )}
          </p>
        </div>
        <div className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">Simple FI projection</p>
          <p className="mt-1 text-xl font-semibold">{yearsToFiLabel}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {projectedFiDescription}. Uses financial assets, projected saving
            and dated commitments. The target falls as mortgage payments are
            made.
          </p>
        </div>
      </div>

      {mortgageCashFlow != null && (
        <div className="rounded-md border p-4">
          <div className="flex flex-col justify-between gap-1 sm:flex-row sm:items-start">
            <div>
              <h3 className="text-sm font-medium">Mortgage cash flow</h3>
              <p className="text-xs text-muted-foreground">
                Next 12 scheduled payments, then the requirement after payoff in{" "}
                {format(parseISO(mortgageCashFlow.payoffDate), "MMM yyyy")}.
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              Principal builds home equity. Interest and fees are spending.
            </p>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <p className="text-xs text-muted-foreground">
                Cash needed while mortgaged
              </p>
              <p className="font-semibold">
                {optionalCurrency(cashNeeded, baseCurrency)}
                /yr
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">Mortgage payments</p>
              <p className="font-semibold">
                {formatCurrency(
                  Math.round(mortgageCashFlow.annualRequiredCashFlow),
                  baseCurrency,
                )}
                /yr
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                Of which principal
              </p>
              <p className="font-semibold">
                {formatCurrency(
                  Math.round(mortgageCashFlow.annualPrincipal),
                  baseCurrency,
                )}
                /yr
              </p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                Spending after payoff
              </p>
              <p className="font-semibold">
                {optionalCurrency(annualExpenditureAfterMortgage, baseCurrency)}
                /yr
              </p>
            </div>
          </div>
        </div>
      )}

      {progress != null && (
        <progress
          value={progress}
          max={1}
          aria-label="Financial independence progress"
          className="h-2 w-full overflow-hidden rounded-full bg-muted [appearance:none] [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
        />
      )}

      <CoastFiMilestone
        household={household}
        finance={financialIndependence}
        valuationDate={valuationDate ?? netWorthData.at(-1)?.date}
        plannedRetirementDate={retirementDraft?.plannedRetirementDate}
        currency={baseCurrency}
      />
      {target != null &&
        fiAnnualSavings != null &&
        expectedRealReturn != null && (
          <PortfolioFiProjectionChart
            projection={projection}
            mortgagePayoffDate={mortgageCashFlow?.payoffDate}
            annualSavings={fiAnnualSavings}
            expectedRealReturn={expectedRealReturn}
            currency={baseCurrency}
          />
        )}
    </>
  );
  const renderSpending = () => (
    <>
      <SpendingBaselineManager />
      {showIncomeTools && (
        <IncomeExpenditureChart
          incomeHistory={incomeHistory}
          periods={periods}
          currency={baseCurrency}
        />
      )}
      {periods.length > 0 ? (
        <div className="min-w-0 space-y-2">
          <div>
            <h3 className="text-sm font-medium">Period reconciliation</h3>
            <p className="text-xs text-muted-foreground">
              Opening net worth + income − long-term spending + external capital
              + valuation gain = closing net worth. Current spending adds debt
              principal back. When no classified capital exists, reconciliation
              falls back to the total net-worth change.
            </p>
          </div>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[1180px] text-sm">
              <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Period</th>
                  <th className="px-3 py-2 text-right font-medium">Opening</th>
                  <th className="px-3 py-2 text-right font-medium">Income</th>
                  <th className="px-3 py-2 text-right font-medium">
                    Retained from income
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    External capital
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    Debt principal
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    Valuation gain
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    Long-term spending
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    Current spending
                  </th>
                  <th className="px-3 py-2 text-right font-medium">Closing</th>
                </tr>
              </thead>
              <tbody>
                {periods.map((period) => (
                  <tr key={period.endDate} className="border-t">
                    <td className="whitespace-nowrap px-3 py-2">
                      {period.startDate} – {period.endDate}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {formatCurrency(period.openingNetWorth, baseCurrency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {formatCurrency(period.income, baseCurrency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      <span className="block">
                        {signedCurrency(
                          period.personalCapitalFlow,
                          baseCurrency,
                        )}
                      </span>
                      {period.retainedIncomeSource === "balance-change" && (
                        <span className="block text-[11px] text-muted-foreground">
                          Estimated from balances
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {signedCurrency(period.externalCapitalFlow, baseCurrency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {signedCurrency(period.debtPrincipalFlow, baseCurrency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {signedCurrency(period.valuationGain, baseCurrency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {formatCurrency(period.expenditure, baseCurrency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {formatCurrency(period.currentExpenditure, baseCurrency)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {formatCurrency(period.closingNetWorth, baseCurrency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <EmptyReconciliation hasIncome={incomeHistory.length > 0} />
      )}
    </>
  );
  const renderRunway = () => (
    <>
      <FinancialRunwayChart runway={runway} currency={baseCurrency} />
      {section === "all" && <EmergencyFundPlanner />}
      <RunwayForecast />
    </>
  );
  const panels = {
    target: renderTarget,
    spending: renderSpending,
    runway: renderRunway,
  };
  return (
    <PortfolioGoalFrame showIncomeTools={showIncomeTools}>
      {section === "all" ? (
        <>
          {renderTarget()}
          {renderSpending()}
          {renderRunway()}
        </>
      ) : (
        panels[section]()
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </PortfolioGoalFrame>
  );
}
