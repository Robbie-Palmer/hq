import type {
  HouseholdScenario,
  TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import { useMemo } from "react";
import {
  projectRentAlternative,
  type ScenarioInput,
  type ScenarioTracker,
} from "./scenario-plan";
import { gbp, monthLabel } from "./tradeoff-fields";

type Move = Extract<TimelineEvent, { kind: "move" }>;
type Projection = ReturnType<typeof projectRentAlternative>;
const choices = [
  { key: "buy", label: "Buy replacement" },
  { key: "rent", label: "Rent after move" },
];

function gap(date?: string) {
  return date ? monthLabel(date) : "None";
}

function comparisonRows(buy: Projection, rent: Projection) {
  return [
    ["Final net worth", gbp(buy.summary.netWorth), gbp(rent.summary.netWorth)],
    ["Lowest accessible balance", gbp(buy.summary.low), gbp(rent.summary.low)],
    ["Peak borrowing", gbp(buy.summary.peakDebt), gbp(rent.summary.peakDebt)],
    [
      "First spending gap",
      gap(buy.summary.shortfall),
      gap(rent.summary.shortfall),
    ],
  ];
}

function HousingComparisonTable({
  buy,
  rent,
}: Readonly<{ buy: Projection; rent: Projection }>) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[34rem] text-right text-sm">
        <thead>
          <tr>
            <th scope="col" className="text-left">
              Measure
            </th>
            {choices.map((choice) => (
              <th scope="col" key={choice.key}>
                {choice.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {comparisonRows(buy, rent).map(([label, buyValue, rentValue]) => (
            <tr key={label}>
              <th scope="row" className="py-1 text-left font-normal">
                {label}
              </th>
              <td>{buyValue}</td>
              <td>{rentValue}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function HousingAlternatives({
  input,
  tracker,
  scenario,
  buy,
}: Readonly<{
  input: ScenarioInput;
  tracker: ScenarioTracker;
  scenario: HouseholdScenario;
  buy?: Projection;
}>) {
  const move = scenario.events?.findLast(
    (event): event is Move =>
      event.kind === "move" &&
      event.replacementPrice > 0 &&
      (event.monthlyRent ?? 0) > 0,
  );
  const rent = useMemo(() => {
    if (!move || !buy) return undefined;
    try {
      return projectRentAlternative(input, tracker, scenario, move.id);
    } catch {
      return undefined;
    }
  }, [buy, input, move, scenario, tracker]);
  if (!move || !buy || !rent) return null;
  return (
    <details className="space-y-3 border-t pt-3">
      <summary className="cursor-pointer font-medium">
        Compare buying and renting after this move
      </summary>
      <p className="text-xs text-muted-foreground">
        Both paths use the same sale, mortgage settlement, fees and household
        forecast. Buying uses the replacement price. For {move.label} in{" "}
        {monthLabel(move.date)}, renting releases that cash and pays{" "}
        {gbp(move.monthlyRent ?? 0)} on each forecast statement from the move
        month. Other moves keep their buying assumptions.
      </p>
      <HousingComparisonTable buy={buy} rent={rent} />
      <p>
        Renting changes final net worth by{" "}
        <strong>{gbp(rent.summary.netWorth - buy.summary.netWorth)}</strong>{" "}
        over this forecast.
      </p>
    </details>
  );
}
