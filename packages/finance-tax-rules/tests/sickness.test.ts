import { expect, it } from "vitest";
import { esaContributionYears, sicknessSupport } from "../src/sickness";

const claim = {
  incident: "2027-01-01",
  annualPay: 96000,
  weeklyEarnings: 1800,
  jurisdiction: "england-and-northern-ireland",
  months: 24,
  untilStop: 120,
  untilEsaEnd: 120,
  esa: "none",
} as const;

it("settles 13 higher-rate weeks before April and 15 below the allowance afterwards", () => {
  // 13 × £123.25 × 60% plus 15 × £127.55.
  expect(sicknessSupport(claim)).toMatchObject({ ssp: 3515.5, tax: 640.9, net: 2874.6 });
  // A return to work puts the remaining SSP back into the higher-rate band.
  expect(sicknessSupport({ ...claim, months: 7 })).toMatchObject({ net: 2109.3 });
});

it.each([
  ["none", 0],
  ["credits", 0],
  ["year", 52 * 98.9],
  ["support", 13 * 98.9 + 63 * 151],
] as const)("reconciles the %s scenario through the SSP transition", (esa, expected) => {
  const result = sicknessSupport({ ...claim, esa });
  expect(result.esa).toBeCloseTo(expected, 2);
  expect(result.payments.reduce((v, p) => v + p.net * p.months, 0)).toBeCloseTo(result.net, 2);
  expect(result.credits?.first).toBe(esa === "none" ? undefined : 7);
});

it("applies the lower earnings cap and separates NI entitlement from cash", () => {
  const result = sicknessSupport({
    ...claim,
    weeklyEarnings: 100,
    esa: "support",
    pensionOffset: 0,
    weeklyPension: 410,
    creditSsp: true,
  });
  expect(result).toMatchObject({ ssp: 2240, esa: 0, credits: { first: 0, last: 23 } });
  expect(sicknessSupport({ ...claim, esa: "support", untilEsaEnd: 9, until25: 12 })).toMatchObject({
    esa: 861.3,
    credits: { first: 7, last: 8 },
  });
});

it("starts the ESA scenario when employment ends before the full SSP term", () => {
  const result = sicknessSupport({ ...claim, untilStop: 3, esa: "year" });
  expect(result).toMatchObject({ ssp: 1602.25, esa: 5142.8, credits: { first: 3, last: 14 } });
});

it.each([
  ["2026-06-01", "2040-01-01", ["2023-24", "2024-25"]],
  ["2026-07-01", "2040-01-01", ["2024-25", "2025-26"]],
  ["2026-07-01", "2027-01-01", ["2023-24", "2024-25"]],
  ["2026-07-01", "2027-01-03", ["2024-25", "2025-26"]],
] as const)(
  "estimates NI evidence years for SSP starting %s and employment ending %s",
  (incident, stop, years) => {
    expect(esaContributionYears(incident, stop)).toEqual(years);
  },
);

it("ends the final payment and credit run at the requested month", () => {
  const result = sicknessSupport({ ...claim, months: 2, creditSsp: true });
  expect(result.credits).toEqual({ first: 0, last: 1 });
  expect(result.payments.reduce((months, p) => months + p.months, 0)).toBe(2);
});
