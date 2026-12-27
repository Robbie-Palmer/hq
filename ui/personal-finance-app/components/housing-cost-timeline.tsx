import type {
  Currency,
  HousingPlanningPosition,
  HousingStrategyOutcome,
} from "@/personal-finance-app/domain";
import { projectHousingCosts } from "@/personal-finance-app/domain/housingCostProjection";
import { MortgageTimeline } from "./mortgage-timeline";

const MEASURES = [
  ["Net worth after housing costs", "netWorth"],
  ["Cumulative mortgage interest", "cumulativeInterest"],
  ["Mortgage debt", "mortgageDebt"],
] as const;

export function HousingCostTimeline({
  position,
  outcomes,
  moveDate,
  currency,
}: Readonly<{
  position: HousingPlanningPosition;
  outcomes: HousingStrategyOutcome[];
  moveDate: string;
  currency: Currency;
}>) {
  const startDate = moveDate < position.asOfDate ? position.asOfDate : moveDate;
  const needsMortgageTerms =
    position.mortgageBalance > 0 && position.mortgagePayments == null;
  const paths = outcomes.flatMap((outcome) =>
    outcome.fundingShortfall ||
    (needsMortgageTerms &&
      (outcome.kind === "stay" ||
        (outcome.kind === "equity-release" && startDate > position.asOfDate)))
      ? []
      : [
          {
            id: outcome.kind,
            label: outcome.label,
            points: projectHousingCosts(position, outcome, startDate, 120),
          },
        ],
  );
  const dates = paths[0]?.points.map(({ date }) => date) ?? [];
  return (
    <div className="space-y-2">
      <MortgageTimeline
        label="Housing costs over time"
        currency={currency}
        description="Ten years from the transaction. The forecast applies housing costs and holds house and investment values flat."
        views={MEASURES.map(([label, measure]) => ({
          label,
          series: paths.map(({ id, label: name }) => ({ id, label: name })),
          data: dates.map((date, index) => ({
            date,
            amounts: Object.fromEntries(
              paths.map(({ id, points }) => [id, points[index]?.[measure]]),
            ),
          })),
        }))}
      />
      {needsMortgageTerms && (
        <p className="text-sm text-muted-foreground">
          Add your current mortgage terms to project the cost of staying or a
          future equity release.
        </p>
      )}
    </div>
  );
}
