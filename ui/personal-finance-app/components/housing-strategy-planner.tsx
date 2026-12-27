"use client";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@hq/ui/card";
import { format, parseISO } from "date-fns";
import Link from "next/link";
import { useState } from "react";
import {
  compareHousingStrategy,
  type HousingStrategyKind,
} from "@/personal-finance-app/domain";
import { formatCurrency } from "@/personal-finance-app/lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { HousingCostTimeline } from "./housing-cost-timeline";
import {
  createInitialHousingAssumptions,
  HOUSING_STRATEGIES,
  HousingAssumptionControls,
  type HousingAssumptionEdits,
  type HousingMoneyField,
  missingHousingInput,
} from "./housing-strategy-assumptions";
import {
  HousingCalculatedMeasures,
  HousingPositionSummary,
  HousingStrategySummary,
  HousingTimelines,
  HousingWarnings,
} from "./housing-strategy-results";

function warningsFor(
  candidates: {
    outcome: ReturnType<typeof compareHousingStrategy>;
    complete: boolean;
  }[],
  moveDate: string,
  asOfDate: string,
  money: (amount: number) => string,
): string[] {
  const warnings: string[] = [];
  if (moveDate < asOfDate) {
    warnings.push("Move date cannot be before the household position date.");
  }
  for (const { outcome, complete } of candidates) {
    if (outcome.cashRequired > 0) {
      const equity = outcome.negativeEquity
        ? ` including ${money(outcome.negativeEquity)} of negative equity`
        : "";
      const funding = outcome.fundingShortfall
        ? "This comparison checks current liquid funds. Confirm completion-date funding in Decisions before relying on an FI date."
        : "Deducted from the portfolio. Check withdrawal costs in Decisions.";
      warnings.push(
        `${outcome.label} needs ${money(outcome.cashRequired)} at completion${equity}. ${funding}`,
      );
    } else if (outcome.fundingShortfall) {
      warnings.push(
        `${outcome.label} requires more funding than the strategy provides. Check the advance or replacement financing.`,
      );
    }
    if (complete && outcome.annualSavings < 0) {
      warnings.push(
        `${outcome.label} spends more than the modelled annual income.`,
      );
    }
  }
  return warnings;
}

const selectView = selectAssetTrackerFields(
  "baseCurrency",
  "housingPlanningPosition",
);

export function HousingStrategyPlanner() {
  const { baseCurrency, housingPlanningPosition } = useAssetTracker(selectView);
  const { edits, updateScenario } = useHousingEdits();
  const [editedMoveDate, setEditedMoveDate] = useState<string | null>(null);
  const [editedAnnualSpending, setEditedAnnualSpending] = useState<
    number | null
  >(null);

  if (housingPlanningPosition == null)
    return (
      <p>
        To compare housing choices, check your home value and any missing
        portfolio prices in{" "}
        <Link className="underline" href="/assettracker/accounts">
          Accounts
        </Link>
        .
      </p>
    );

  const position = {
    ...housingPlanningPosition,
    annualNonHousingExpenditure:
      editedAnnualSpending ??
      housingPlanningPosition.annualNonHousingExpenditure,
  };
  const moveDate = editedMoveDate ?? position.asOfDate;
  const { assumptions, rows, outcomes, warningCandidates } = strategyOptions(
    position,
    edits,
    moveDate,
  );

  const money = (value: number) =>
    formatCurrency(Math.round(value), baseCurrency);
  const fiDate = (date: string | null) =>
    date == null ? ">100 years" : format(parseISO(date), "MMM yyyy");

  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Housing strategy comparison</CardTitle>
        <CardDescription>
          Compare staying, renting, downsizing, and equity release.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 px-4 sm:px-6">
        <HousingPositionSummary position={position} money={money} />
        <HousingStrategySummary rows={rows} money={money} fiDate={fiDate} />
        <HousingAssumptionControls
          asOfDate={position.asOfDate}
          assumptions={assumptions}
          edits={edits}
          annualNonHousingExpenditure={position.annualNonHousingExpenditure}
          moveDate={moveDate}
          onAnnualSpendingChange={setEditedAnnualSpending}
          onMoveDateChange={setEditedMoveDate}
          onScenarioChange={updateScenario}
        />
        <HousingWarnings
          warnings={warningsFor(
            warningCandidates,
            moveDate,
            position.asOfDate,
            money,
          )}
        />
        <HousingCostTimeline
          position={position}
          outcomes={outcomes}
          moveDate={moveDate}
          currency={baseCurrency}
        />
        <HousingCalculatedMeasures
          outcomes={outcomes}
          money={money}
          fiDate={fiDate}
        />
        <HousingTimelines outcomes={outcomes} />
      </CardContent>
    </Card>
  );
}

function strategyOptions(
  position: Parameters<typeof createInitialHousingAssumptions>[1],
  edits: HousingAssumptionEdits,
  moveDate: string,
) {
  const assumptions = HOUSING_STRATEGIES.map((kind) => ({
    ...createInitialHousingAssumptions(kind, position),
    ...edits[kind],
    moveDate: kind === "stay" ? position.asOfDate : moveDate,
  }));
  const rows = assumptions.map((scenario) => {
    const missingInput = missingHousingInput(scenario, edits[scenario.kind]);
    return {
      kind: scenario.kind,
      missingInput,
      outcome: compareHousingStrategy(position, scenario),
    };
  });
  const outcomes = rows.flatMap(({ missingInput, outcome }) =>
    missingInput == null ? [outcome] : [],
  );
  const warningCandidates = rows.map(({ missingInput, outcome }) => ({
    outcome,
    complete: missingInput == null,
  }));

  return { assumptions, rows, outcomes, warningCandidates };
}

function useHousingEdits() {
  const [edits, setEdits] = useState<HousingAssumptionEdits>({});
  function updateScenario(
    kind: HousingStrategyKind,
    field: HousingMoneyField,
    value: number | null,
  ) {
    setEdits((previous) => {
      const next = { ...previous[kind] };
      if (value == null) delete next[field];
      else next[field] = value;
      return { ...previous, [kind]: next };
    });
  }

  return { edits, updateScenario };
}
