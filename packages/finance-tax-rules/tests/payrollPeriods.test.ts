import { describe, expect, it } from "vitest";
import { ukTaxYearForDate } from "../src/payrollPeriods";

describe("ukTaxYearForDate", () => {
  it.each([
    ["2026-01-01", "2025-26"],
    ["2026-04-05T23:59:59.999Z", "2025-26"],
    ["2026-04-06", "2026-27"],
    ["2099-04-06", "2099-00"],
  ])("assigns %s to %s", (date, expected) => {
    expect(ukTaxYearForDate(date)).toBe(expected);
  });
});
