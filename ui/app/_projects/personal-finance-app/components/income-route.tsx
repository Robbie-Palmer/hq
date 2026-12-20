"use client";
import Link from "next/link";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { ConsultancyBreakEven } from "./consultancy-break-even";
import { RealGrossSalaryHistory } from "./real-gross-salary-history";
import { RealIncomeHistoryChart } from "./real-income-history-chart";
import { WorkspaceViews } from "./workspace-views";

const selectIncome = selectAssetTrackerFields(
  "baseCurrency",
  "incomeHistory",
  "salaryHistory",
);

const selectForecast = selectAssetTrackerFields("employmentPayReferences");

function IncomeForecast({ active }: Readonly<{ active: boolean }>) {
  const { employmentPayReferences } = useAssetTracker(selectForecast);
  return (
    <>
      <ConsultancyBreakEven
        references={employmentPayReferences}
        showChart={active}
      />
      <Link
        className="inline-flex rounded-md border px-3 py-2 font-medium hover:bg-muted"
        href="/assettracker/decisions?tab=jobs"
      >
        Job moves and income loss
      </Link>
    </>
  );
}

export function IncomeRoute() {
  const { baseCurrency, incomeHistory, salaryHistory } =
    useAssetTracker(selectIncome);
  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold sm:text-4xl">Income</h1>
      <WorkspaceViews
        label="Income views"
        views={[
          {
            id: "history",
            label: "Income history",
            content: (
              <>
                <Link
                  className="text-sm underline"
                  href="/assettracker/imports#salary"
                >
                  Manage salary records
                </Link>
                <RealGrossSalaryHistory salaryHistory={salaryHistory} />
                <RealIncomeHistoryChart
                  incomeHistory={incomeHistory}
                  currency={baseCurrency}
                />
              </>
            ),
          },
          {
            id: "forecast",
            label: "Income forecast",
            content: IncomeForecast,
          },
        ]}
      />
    </div>
  );
}
