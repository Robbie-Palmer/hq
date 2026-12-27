import { it, expect } from "vitest";
import { landlordTax, purchaseDuty, residenceRelief } from "../src/rental";

it.each([
  ["england-ni", false, 1500],
  ["england-ni", true, 11500],
  ["scotland", false, 1100],
  ["scotland", true, 17100],
  ["wales", false, 0],
  ["wales", true, 10700],
] as const)(
  "charges duty once on the whole £200k dwelling in %s (additional %s)",
  (region, additional, expected) => {
    expect(purchaseDuty(200000, region, additional)).toBe(expected);
  },
);
it("carries rental losses and restricted finance costs without offsetting employment income", () => {
  const loss = landlordTax("2026-27", 60000, -500, 1000, 0);
  expect(loss).toMatchObject({ incomeTax: 0, carry: { loss: 500, interest: 1000 } });
  const next = landlordTax("2027-28", 60000, 1500, 300, 0, loss.carry);
  expect(next).toMatchObject({ incomeTax: 200, carry: { loss: 0, interest: 300 } });
});

it.each([
  ["home", "rental", 1],
  ["home", "second", 1],
  ["vacant", "rental", 0],
  ["rental", "home", 275 / 366],
] as const)("counts qualifying days only once for %s then %s", (first, next, expected) => {
  // Equal half-years in a leap year, final nine months overlap occupation.
  const history = [
    { date: "2024-01-01", use: first },
    { date: "2024-07-02", use: next },
  ];
  expect(residenceRelief(history, "2025-01-01")).toBe(expected);
});
it.each([
  ["2020-01-01", 1],
  ["2020-04-05", 1],
  ["2020-04-06", (365 + 275) / 826],
  ["2021-01-01", (365 + 275) / 1096],
] as const)("uses the final exemption applying on disposal on %s", (sold, expected) => {
  const history = [
    { date: "2018-01-01", use: "home" },
    { date: "2019-01-01", use: "rental" },
  ];
  expect(residenceRelief(history, sold)).toBe(expected);
});

it("handles standard pre-2014 sales and rejects dates before the supported schedules", () => {
  const history = [{ date: "2000-01-01", use: "home" }, { date: "2001-01-01", use: "rental" }];
  expect(residenceRelief(history, "2004-01-01")).toBe(1);
  expect(() => residenceRelief(history, "2003-12-09")).toThrow(/Unsupported/);
});
