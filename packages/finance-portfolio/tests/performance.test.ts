import { describe, expect, it } from "vitest";
import { computeLinkedModifiedDietz } from "../src/returns";
import { buildMortgageSchedule, scheduledAnnualMortgageInterest } from "../src/mortgage";

describe("linked Modified Dietz returns", () => {
  it("weights each cash flow by the days it can earn a return", () => {
    // CFA Institute's published Modified Dietz example.
    const points = computeLinkedModifiedDietz(
      [
        { date: "2026-05-31", balance: 100_000 },
        { date: "2026-06-30", balance: 135_000 },
        { date: "2026-07-31", balance: 148_500 },
      ],
      [
        { date: "2026-06-06", amount: -2_000 },
        { date: "2026-06-11", amount: 20_000 },
      ],
    );
    expect(points[1]?.totalReturn).toBeCloseTo(0.15306, 4);
    expect(points[2]?.totalReturn).toBeCloseTo(1.1 * (1 + 0.15306) - 1, 4);
  });
});

it("isolates scheduled mortgage interest from principal and fees", () => {
  const schedule = buildMortgageSchedule({
    openingBalance: 1_000,
    initialAnnualRate: 0.12,
    terms: {
      firstPaymentDate: "2026-02-01",
      remainingTermMonths: 1,
      fees: [{ date: "2026-02-01", amount: 25 }],
      overpayments: [],
      termChanges: [],
    },
  });
  expect(schedule[0]?.totalDue).toBe(1_035);
  expect(scheduledAnnualMortgageInterest(schedule, "2026-01-01")).toBe(10);
});
