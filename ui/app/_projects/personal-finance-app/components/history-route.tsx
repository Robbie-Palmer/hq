"use client";

import type {
  AssetAllocationDataPoint,
  Currency,
  IncomeRecord,
  PortfolioContributionDataPoint,
  SalaryHistoryRecord,
} from "@/app/_projects/personal-finance-app/domain";
import { AssetAllocationHistoryChart } from "./asset-allocation-history-chart";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import {
  HistoryRouteHeader,
  PortfolioHistoryHeader,
} from "./history-route-header";
import { NetWorthHistory } from "./net-worth-history";
import { PortfolioContributionChart } from "./portfolio-contribution-chart";
import { RealGrossSalaryHistory } from "./real-gross-salary-history";
import { RealIncomeHistoryChart } from "./real-income-history-chart";

const selectHistoryRoute = selectAssetTrackerFields(
  "contributionData",
  "assetAllocationHistory",
  "baseCurrency",
  "incomeHistory",
  "salaryHistory",
);

function IncomeHistorySection({
  salaryHistory,
  incomeHistory,
  currency,
}: Readonly<{
  salaryHistory: readonly SalaryHistoryRecord[];
  incomeHistory: readonly IncomeRecord[];
  currency: Currency;
}>) {
  return (
    <section aria-labelledby="income-history-heading" className="space-y-6">
      <div>
        <h2 id="income-history-heading" className="text-2xl font-semibold">
          Income history
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Salary rates, estimated take-home pay, and recorded income.
        </p>
      </div>
      <RealGrossSalaryHistory salaryHistory={salaryHistory} />
      <RealIncomeHistoryChart
        incomeHistory={incomeHistory}
        currency={currency}
      />
    </section>
  );
}

function PortfolioHistorySection({
  baseCurrency,
  contributionData,
  assetAllocationHistory,
}: Readonly<{
  baseCurrency: Currency;
  contributionData: readonly PortfolioContributionDataPoint[];
  assetAllocationHistory: AssetAllocationDataPoint[];
}>) {
  return (
    <section
      aria-labelledby="portfolio-history-heading"
      className="space-y-6 border-t pt-8"
    >
      <PortfolioHistoryHeader />
      <NetWorthHistory />
      <PortfolioContributionChart
        data={contributionData}
        currency={baseCurrency}
      />
      <AssetAllocationHistoryChart data={assetAllocationHistory} />
    </section>
  );
}

export function HistoryRoute() {
  const {
    contributionData,
    assetAllocationHistory,
    baseCurrency,
    incomeHistory,
    salaryHistory,
  } = useAssetTracker(selectHistoryRoute);
  return (
    <div className="space-y-10">
      <HistoryRouteHeader />
      <IncomeHistorySection
        salaryHistory={salaryHistory}
        incomeHistory={incomeHistory}
        currency={baseCurrency}
      />
      <PortfolioHistorySection
        baseCurrency={baseCurrency}
        contributionData={contributionData}
        assetAllocationHistory={assetAllocationHistory}
      />
    </div>
  );
}
