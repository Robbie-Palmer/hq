"use client";
import Link from "next/link";
import { HousingStrategyPlanner } from "./housing-strategy-planner";
import { MortgageCalculator } from "./mortgage-calculator";
import { MortgageInvestmentComparison } from "./mortgage-investment-comparison";
import { WorkspaceViews } from "./workspace-views";

export function MortgageRoute() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="mb-2 text-3xl font-bold sm:text-4xl">
          Mortgage planning
        </h1>
        <p className="text-lg text-muted-foreground">
          <Link
            className="text-sm font-medium underline underline-offset-4"
            href="/assettracker/decisions?tab=compare"
          >
            Compare household scenarios →
          </Link>
        </p>
      </div>
      <WorkspaceViews
        label="Mortgage views"
        views={[
          {
            id: "repayments",
            label: "Repayments",
            content: <MortgageCalculator />,
          },
          {
            id: "overpayments",
            label: "Overpay or invest",
            content: <MortgageInvestmentComparison />,
          },
          {
            id: "housing",
            label: "Housing choices",
            content: <HousingStrategyPlanner />,
          },
        ]}
      />
    </div>
  );
}
