"use client";

import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { CashCalendar } from "./cash-calendar";
import { FlowSankeyChart } from "./flow-sankey-chart";
import { IncomeExpenditureChart } from "./income-expenditure-chart";
import { IncomeHistoryImportDrawer } from "./income-history-import-drawer";
import { PropertyFlows } from "./property-flows";
import { PropertyForecast } from "./property-forecast";
import { RecordTransferDrawer } from "./record-transfer-drawer";
import { RecurringFlowsManager } from "./recurring-flows-manager";
import { SpendingReview } from "./spending-review";
import { UpcomingFlows } from "./upcoming-flows";
import { WorkspaceViews } from "./workspace-views";

const selectFlow = selectAssetTrackerFields(
  "flowSankeyData",
  "baseCurrency",
  "incomeHistory",
  "financialIndependence",
);
export function CashFlowRoute() {
  const { flowSankeyData, baseCurrency, incomeHistory, financialIndependence } =
    useAssetTracker(selectFlow);
  return (
    <div className="space-y-8">
      <CashFlowHeader />
      <WorkspaceViews
        label="Cash flow views"
        views={[
          {
            id: "map",
            label: "Flow map",
            content: (
              <PropertyForecast
                regular={
                  <FlowSankeyChart
                    data={flowSankeyData}
                    currency={baseCurrency}
                  />
                }
              >
                {(periods) => <PropertyFlows periods={periods} />}
              </PropertyForecast>
            ),
          },
          {
            id: "spending",
            label: "Income and spending",
            content: (
              <>
                <IncomeExpenditureChart
                  incomeHistory={incomeHistory}
                  periods={financialIndependence.periods}
                  currency={baseCurrency}
                />
                <SpendingReview
                  periods={financialIndependence.periods}
                  currency={baseCurrency}
                  hasIncome={incomeHistory.length > 0}
                />
              </>
            ),
          },
          {
            id: "schedule",
            label: "Schedule",
            content: (
              <>
                <CashCalendar />
                <UpcomingFlows />
                <RecurringFlowsManager />
              </>
            ),
          },
        ]}
      />
    </div>
  );
}

function CashFlowHeader() {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h1 className="mb-2 text-3xl font-bold sm:text-4xl">Cash flow</h1>
        <p className="text-lg text-muted-foreground">
          Manage expected money movement, transfers, income, and spending.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <IncomeHistoryImportDrawer />
        <RecordTransferDrawer />
      </div>
    </div>
  );
}
