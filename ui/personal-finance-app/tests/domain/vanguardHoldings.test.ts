// @vitest-environment node

import { globalAllCap } from "personal-finance-contracts/fund-market";
import { expect, it } from "vitest";
import {
  disclosureWeights,
  parseVanguardHoldings,
} from "../../domain/vanguardHoldings";

const today = "2026-12-16";
const sheet = [
  ["This file was downloaded on 16 Dec 2026"],
  ["Holdings details"],
  [globalAllCap.name],
  ["As at 30 Nov 2026"],
  [
    "Ticker",
    "Holding name",
    "% of market value",
    "Sector",
    "Region",
    "Market value",
    "Shares",
  ],
  ["AA", "First", "10.5%", "Tech", "US"],
  [null, "First", 0.2, null, "US"],
  [null, "Other", "0.00%", null, "GB"],
  ["Total allocation percentages shown…"],
];
it("reads the disclosure date, preserves blank cells and combines classes only for display", () => {
  const { snapshot, rounded } = parseVanguardHoldings(sheet, today);
  expect(snapshot.date).toBe("2026-11-30");
  expect(snapshot.holdings).toHaveLength(2);
  expect(rounded).toBe(1);
  const weights = disclosureWeights(snapshot);
  expect(weights).toHaveLength(3);
  expect(weights.find((w) => w.dimension === "holding")?.weight).toBeCloseTo(
    0.305,
  );
  expect(weights.find((w) => w.dimension === "sector")?.weight).toBeCloseTo(
    0.105,
  );
});
it.each([
  [2, ["Different fund"], "Global All Cap"],
  [3, ["As at 30 Nov 2027"], "date"],
  [4, ["Wrong"], "Holdings details"],
  [5, ["", "First", "n/a"], "row 6"],
  [5, ["", "First", "95%"], "100%"],
] as const)("rejects unsuitable workbook rows %s %s", (i, row, match) => {
  const changed = sheet.map((r, index) => (index === i ? [...row] : r));
  expect(() => parseVanguardHoldings(changed, today)).toThrow(match);
});
