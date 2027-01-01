"use client";

import { AssetAllocationHistoryChart } from "./asset-allocation-history-chart";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { HistoryRouteHeader } from "./history-route-header";
import { NetWorthHistory } from "./net-worth-history";
import { PortfolioContributionChart } from "./portfolio-contribution-chart";

const selectHistoryRoute = selectAssetTrackerFields(
  "contributionData",
  "assetAllocationHistory",
  "baseCurrency",
);

export function HistoryRoute() {
  const { contributionData, assetAllocationHistory, baseCurrency } =
    useAssetTracker(selectHistoryRoute);
  return (
    <div className="space-y-6">
      <HistoryRouteHeader />
      <NetWorthHistory />
      <PortfolioContributionChart
        data={contributionData}
        currency={baseCurrency}
      />
      <AssetAllocationHistoryChart data={assetAllocationHistory} />
    </div>
  );
}
