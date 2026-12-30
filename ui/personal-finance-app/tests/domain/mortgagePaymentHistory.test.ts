import { describe, expect, it } from "vitest";
import {
  estimateMortgagePaymentHistory,
  estimateMortgageRateChangeImpact,
} from "@/personal-finance-app/domain/mortgagePaymentHistory";

import { mortgageRateChangeCases } from "../fixtures/mortgageRateChangeCases";

describe("estimateMortgageRateChangeImpact", () => {
  it.each(mortgageRateChangeCases)("$name", ({ input, expected }) => {
    expect(estimateMortgageRateChangeImpact(input)).toEqual(expected);
  });
});

describe("estimateMortgagePaymentHistory", () => {
  it("keeps the recorded monthly amount between full periods even beyond the last snapshot", () => {
    const history = estimateMortgagePaymentHistory(
      [{ date: "2026-06-20", balance: -120_000 }],
      [{ date: "2026-06-20", rate: 0.0221 }],
      "2026-10-08",
      [{ startDate: "2026-06-20", endDate: "2026-09-02", amount: 575 }],
    );
    const [partial, full, bridge] = history;
    expect(partial?.date).toBe("2026-07-08");
    expect(partial?.payment).toBeUndefined();
    expect(full).toMatchObject({
      date: "2026-08-08",
      payment: 575,
      carriesBalance: true,
    });
    expect((full?.interest ?? 0) + (full?.reduction ?? 0)).toBeCloseTo(575);
    expect(bridge?.date).toBe("2026-09-08");
    expect(bridge?.payment).toBeUndefined();
  });

  it("spreads a recorded balance reduction and accounts for a rate change within a payment period", () => {
    const periods = estimateMortgagePaymentHistory(
      [
        { date: "2026-07-08", balance: -120_000 },
        { date: "2026-08-08", balance: -119_690 },
      ],
      [
        { date: "2026-07-08", rate: 0.0221 },
        { date: "2026-09-03", rate: 0.0512 },
      ],
      "2026-10-08",
    );
    expect(periods).toHaveLength(2);
    expect(periods[0]).toMatchObject({
      date: "2026-08-08",
      reduction: 310,
      openingRate: 0.0221,
      closingRate: 0.0221,
      carriesBalance: false,
    });
    expect(periods[0]?.interest).toBeCloseTo((119_845 * 0.0221 * 31) / 365);
    expect(periods[1]).toMatchObject({
      date: "2026-09-08",
      reduction: undefined,
      openingRate: 0.0221,
      closingRate: 0.0512,
      carriesBalance: true,
    });
    expect(periods[1]?.interest).toBeCloseTo(
      (119_690 * (0.0221 * 26 + 0.0512 * 5)) / 365,
    );
  });

  it("leaves interest blank for a month with an incomplete rate record", () => {
    const [first] = estimateMortgagePaymentHistory(
      [{ date: "2021-07-01", balance: -100_000 }],
      [{ date: "2021-07-20", rate: 0.0221 }],
      "2021-09-01",
    );
    expect(first?.date).toBe("2021-08-01");
    expect(first?.interest).toBeUndefined();
    expect(first?.reduction).toBeUndefined();
  });

  it("uses recorded payment dates and totals across a remortgage", () => {
    const recorded = [
      { date: "2026-07-01", amount: 543.9 },
      { date: "2026-08-03", amount: 703.4 },
      { date: "2026-09-01", amount: 703.4 },
      { date: "2026-10-01", amount: 703.4 },
    ];
    const periods = estimateMortgagePaymentHistory(
      [{ date: "2026-06-01", balance: -120_000 }],
      [
        { date: "2026-06-01", rate: 0.0221 },
        { date: "2026-08-03", rate: 0.0512 },
      ],
      "2026-10-08",
      [{ startDate: "2026-06-01", endDate: "2026-09-02", amount: 575 }],
      recorded,
    );
    expect(periods).toHaveLength(5);
    const actuals = periods.filter(({ recorded }) => recorded);
    expect(
      actuals.map(({ date, payment }) => ({ date, amount: payment })),
    ).toEqual(recorded);
    for (const { interest, reduction, payment } of actuals) {
      expect(reduction).toBeGreaterThan(0);
      expect((interest ?? 0) + (reduction ?? 0)).toBeCloseTo(payment ?? NaN);
    }
    expect(actuals[1]?.interest).toBeCloseTo((120_000 * 0.0221 * 33) / 365);
    expect(actuals[2]?.interest).toBeCloseTo((120_000 * 0.0512 * 29) / 365);
    expect(actuals[3]?.interest).toBeCloseTo((120_000 * 0.0512 * 30) / 365);
  });
});
