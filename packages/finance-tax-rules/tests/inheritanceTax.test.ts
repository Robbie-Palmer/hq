import { describe, expect, it } from "vitest";
import { inheritanceTax } from "../src/inheritanceTax";

const base = {
  openingDate: "2026-04-06",
  deathDate: "2045-01-01",
  annualInflation: 0,
  netWealth: 500_000,
  homeEquity: 200_000,
  pensionPots: 100_000,
  scenario: "standard",
} as const;

describe("UK estate in today's pounds", () => {
  it.each([
    { changes: { netWealth: 325_000 }, tax: 0 },
    { changes: { deathDate: "2027-04-05" }, tax: 30_000 },
    { changes: { deathDate: "2027-04-06" }, tax: 70_000 },
    { changes: { scenario: "descendants" }, tax: 0 },
    { changes: { scenario: "descendants", homeEquity: 40_000 }, tax: 54_000 },
    {
      changes: { scenario: "descendants", netWealth: 2_100_000 },
      tax: 660_000,
    },
    {
      changes: { scenario: "descendants", netWealth: 2_500_000 },
      tax: 870_000,
    },
    { changes: { scenario: "exempt", netWealth: 2_500_000 }, tax: 0 },
  ] as const)("assesses $changes", ({ changes, tax }) => {
    const input = { ...base, ...changes };
    const result = inheritanceTax(input);
    expect(result.tax).toBeCloseTo(tax, 2);
    expect(result.inherited + result.tax).toBeCloseTo(input.netWealth, 2);
  });
  it("deflates the nominal bands until the end of the freeze only", () => {
    const later = inheritanceTax({ ...base, annualInflation: 0.025 });
    const end = inheritanceTax({
      ...base,
      annualInflation: 0.025,
      deathDate: "2031-04-06",
    });
    expect(later.basic).toBeLessThan(325_000);
    expect(later.basic).toBe(end.basic);
  });
});

it("indexes the bands into opening-date pounds when starting after the freeze", () => {
  const result = inheritanceTax({ ...base, openingDate: "2032-04-06", annualInflation: 0.025 });
  expect(result.basic).toBeCloseTo(325000 * 1.025 ** (366 / 365.2425), 2);
});
