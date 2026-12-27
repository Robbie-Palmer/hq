import { minorUnits, sumAmounts } from "finance-money";
import type { PropertyPeriod } from "../domain/propertyForecast";
import type { FlowSankeyData } from "./flowSankeyData";
import { ACCOUNT_COLORS } from "./presentation";

type Leg = [label: string, value: number];

// Settle running totals so fractional forecast pennies cannot create or destroy
// a penny between inflows and outflows.
function side(
  nodes: FlowSankeyData["nodes"],
  name: string,
  legs: Leg[],
  inflow: boolean,
) {
  let total = 0;
  return legs.flatMap(([label, amount]) => {
    if (amount <= 0) return [];
    const previous = minorUnits(total);
    total = sumAmounts(total, amount);
    const value = (minorUnits(total) - previous) / 100;
    if (value <= 0) return [];
    const index = nodes.length;
    nodes.push({
      id: String(index),
      name: label,
      color: ACCOUNT_COLORS[index % ACCOUNT_COLORS.length] ?? ACCOUNT_COLORS[0],
    });
    return [
      {
        source: inflow ? index : 0,
        target: inflow ? 0 : index,
        value,
        label,
        sourceName: inflow ? label : name,
        targetName: inflow ? name : label,
      },
    ];
  });
}

function flows(name: string, incoming: Leg[], outgoing: Leg[]): FlowSankeyData {
  const nodes: FlowSankeyData["nodes"] = [
    { id: "centre", name, color: ACCOUNT_COLORS[0] },
  ];
  return {
    nodes,
    links: [
      ...side(nodes, name, incoming, true),
      ...side(nodes, name, outgoing, false),
    ],
  };
}

export function completionFlows(sale: NonNullable<PropertyPeriod["sale"]>) {
  const covered = sumAmounts(sale.cashRequired, -sale.gap);
  return flows(
    "Completion",
    [
      ["Sale price", sale.price],
      ["Income and accessible assets", covered],
      ["New borrowing", sale.gap],
    ],
    [
      ["Mortgage payoff", sale.loan],
      ["Fees", sale.fees],
      [sale.manualTax ? "Move tax" : "Capital Gains Tax", sale.tax],
      ["Replacement home", sale.replacement],
      ["Cash released", sale.releasedCapital],
    ],
  );
}

export function lettingFlows(rental: NonNullable<PropertyPeriod["rental"]>) {
  return flows(
    "Letting",
    [
      ["Rent after vacancy", rental.rent],
      ["Cash needed", -rental.netRent],
    ],
    [
      ["Management", rental.management],
      ["Repairs", rental.repairs],
      ["Insurance", rental.insurance],
      ["Mortgage interest", rental.interest],
      ["Principal", rental.principal],
      ["Mortgage fees", rental.resetFee],
      ["Income Tax reserve", rental.incomeTax],
      ["Surplus", rental.netRent],
    ],
  );
}

export function purchaseFlows(
  purchase: NonNullable<PropertyPeriod["purchase"]>,
) {
  return flows(
    "Purchase",
    [
      ["Cash needed", purchase.cash],
      ["Mortgage", purchase.loan],
    ],
    [
      ["Purchase price", purchase.price],
      ["Fees", purchase.fees],
      [purchase.manualTax ? "Move tax" : "Purchase duty", purchase.tax],
    ],
  );
}
