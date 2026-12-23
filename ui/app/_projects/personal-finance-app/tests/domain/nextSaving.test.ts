import * as funds from "finance-tax-rules/taxable-fund";
import { describe, expect, it, vi } from "vitest";
import {
  allowanceRecovery,
  annualisedPensionOutcome,
  nextSaving,
  payrollTarget,
  taxYearSalary,
} from "../../domain/nextSaving";

import { sacrificeQuote } from "../../domain/savingTradeoffs";

const offer = {
  date: "2026-12-14",
  jurisdiction: "england-and-northern-ireland",
  gross: 110000,
  employee: 7000,
  employer: 4000,
  employerMatch: 0,
  isaUsed: 0,
} as const;
const input = {
  offer,
  extra: 3000,
  investmentRate: 0.05,
  pensionExitRate: 0.2,
  incomeYield: 0.02,
  isaConfirmed: true,
  debts: [{ name: "Loan", rate: 0.055, balance: 100000 }],
};
describe("Where to save next", () => {
  it.each([
    [107000, undefined],
    [110000, 3000],
    [132140, 25140],
    [135000, undefined],
  ])("identifies taper exposure on %i gross", (gross, extra) => {
    expect(allowanceRecovery({ ...offer, gross })?.extra).toBe(extra);
  });
  it.each([
    [0, "Your ISA"],
    [20000, "Taxable investment"],
  ])("prioritises access with %i ISA used", (isaUsed, label) => {
    expect(
      nextSaving({
        ...input,
        accessibleOnly: true,
        offer: { ...offer, isaUsed },
      })?.preferred?.label,
    ).toBe(label);
  });
  it.each([
    [1, 1192.6],
    [10, 1789.83],
    [26, 3680.46],
    [60, 15388.89],
  ])(
    "compares a single deposit after %i years on the same cash cost",
    (years, net) => {
      const trial = nextSaving(input);
      const result = trial?.atWithdrawal(years);
      expect(result?.isa.proceeds).toBeCloseTo(1140 * 1.05 ** years, 2);
      expect(result?.taxable?.proceeds).toBe(net);
      expect(result?.pension.proceeds).toBeCloseTo(
        3000 * 1.05 ** years * 0.8,
        2,
      );
      expect(result?.isa.rateDifferencePoints).toBeCloseTo(
        105 * ((2400 / 1140) ** (1 / years) - 1),
        6,
      );
      if (years === 1)
        expect(trial?.choices.map((c) => c.value)).toEqual([
          result?.pension.proceeds,
          1202.7,
          result?.isa.proceeds,
          result?.taxable?.proceeds,
        ]);
    },
  );
  it("matches ISA compounding while all distributions and gains fit in the allowances", () => {
    const result = nextSaving({
      ...input,
      offer: { ...offer, gross: 85000 },
    })?.atWithdrawal(12);
    expect(result?.taxable).toMatchObject({
      proceeds: result?.isa.proceeds,
      incomeTax: 0,
      cgt: 0,
    });
  });
  it("shows a pension disadvantage and never treats an unconfirmed ISA as available", () => {
    const trial = nextSaving({
      ...input,
      pensionExitRate: 0.75,
      isaConfirmed: false,
    });
    expect(trial?.atWithdrawal(1)).toMatchObject({
      isaAvailable: false,
      isa: { pensionDifference: -409.5 },
      taxable: { pensionDifference: -405.1, incomeTax: 4.4, cgt: 0 },
    });
    expect(trial?.choices.some((c) => c.label === "Your ISA")).toBe(false);
    expect(trial?.atWithdrawal(0)).toBeNull();
  });
  it("caps employer matching and compares equal net cash", () => {
    const trial = nextSaving({
      ...input,
      offer: { ...offer, employerMatch: 0.5, remainingMatchable: 1000 },
    });
    expect(trial?.quote).toMatchObject({ pension: 3500, employerExtra: 500 });
    expect(trial?.quote.cost).toBeCloseTo(1140, 0);
    expect(trial?.choices.map((c) => c.label)).toEqual([
      "Workplace pension",
      "Overpay Loan",
      "Your ISA",
      "Taxable investment",
    ]);
    expect(trial?.preferred?.value).toEqual(2940);
  });
  it.each([
    [false, 0, 5000, false, false],
    [true, 0, 5000, true, false],
    [true, 20000, 5000, false, true],
    [true, 20000, 0, false, false],
    [true, 20000, 30000, false, false],
  ])(
    "checks ISA use and gift ownership (%s, %i, %i)",
    (isaConfirmed, isaUsed, room, own, gift) => {
      const model = nextSaving({
        ...input,
        isaConfirmed,
        offer: { ...offer, isaUsed },
        partner: { name: "Alex", room },
      });
      expect(model?.choices.some((c) => c.label === "Your ISA")).toBe(own);
      expect(model?.choices.some((c) => c.gift)).toBe(gift);
      expect(model?.preferred?.gift ?? false).toBe(false);
    },
  );
  it("excludes contributions above the allowance and loans with insufficient fee-free capacity", () => {
    const result = nextSaving({
      ...input,
      offer: { ...offer, employer: 52000 },
      debts: [{ name: "Home", balance: 10000, limit: 100, rate: 0.1 }],
    });
    expect(result?.choices.map((c) => c.label)).toEqual([
      "Your ISA",
      "Taxable investment",
    ]);
  });
});

describe("Pension timing", () => {
  const raised = { ...offer, gross: 127460, employee: 25492 };
  const salary = {
    id: "record",
    person: "person",
    employer: "employer",
    employmentId: "role",
    currency: "GBP",
    jurisdiction: "Northern Ireland",
    effectiveStart: "2025-09-16",
    payFrequency: "annual",
    amountKind: "annualSalary",
    grossPay: 120000,
    source: { kind: "manual" },
    acceptedAt: "2026-11-01T12:00:00Z",
  } as const;
  const latest = {
    ...salary,
    id: "latest",
    effectiveStart: "2026-10-16",
    grossPay: 127460,
  };
  it("ignores pay rises after the last working statement", () => {
    expect(taxYearSalary(raised, [latest, salary], "2026-10-15")?.gross).toBe(
      120000,
    );
  });
  it("prorates overlapping open-ended salaries without double counting", () => {
    expect(taxYearSalary(raised, [latest, salary])).toMatchObject({
      gross: 123515.4,
      after: 98812.32,
      threshold: 100000,
    });
    expect(taxYearSalary(raised, [latest])).toBeNull();
    expect(
      taxYearSalary(raised, [
        { ...salary, effectiveEnd: "2026-10-01" },
        latest,
      ]),
    ).toBeNull();
    expect(
      taxYearSalary(raised, [salary, { ...latest, employmentId: "other" }]),
    ).toBeNull();
  });
  it.each([
    [1, 21.55, 99992.37],
    [10, 21.6, 99928.64],
    [100, 22, 99418.8],
  ])("rounds up to %i basis points", (step, rate, estimatedIncome) => {
    expect(payrollTarget(raised, 0, raised.gross, 0, step)).toMatchObject({
      rate,
      estimatedIncome,
    });
  });
  it("skips irregular bonuses but rejects ambiguous dates, foreign pay or incomplete terms", () => {
    const bonus = {
      ...latest,
      amountKind: "periodPay",
      payFrequency: "irregular",
    } as const;
    expect(taxYearSalary(raised, [salary, bonus])?.gross).toBe(120000);
    expect(
      taxYearSalary(raised, [salary, { ...salary, id: "same-start" }]),
    ).toBeNull();
    expect(taxYearSalary(raised, [{ ...salary, currency: "USD" }])).toBeNull();
    expect(
      taxYearSalary(raised, [{ ...salary, grossPay: undefined }]),
    ).toBeNull();
  });
  it("handles unavailable payroll dates and unattainable targets", () => {
    const future = { ...offer, date: "2050-12-14" };
    expect(allowanceRecovery(future)).toBeNull();
    expect(taxYearSalary(future, [salary])).toBeNull();
    expect(nextSaving({ ...input, offer: future })).toBeNull();
    expect(payrollTarget(future)).toBeNull();
    expect(payrollTarget(offer, 100001, 1000)).toBeNull();
    expect(payrollTarget(offer, 0, 0.001)).toBeNull();
    expect(payrollTarget(offer, 0, 100000, 0, 0)).toBeNull();
    expect(payrollTarget(offer, 75000, 30000, 1000, 100)).toMatchObject({
      rate: 20,
      estimatedIncome: 100000,
    });
  });
  it("avoids reapplying the payroll benefit every year", () => {
    const quote = { cost: 747.84, pension: 1968 };
    expect(
      annualisedPensionOutcome(quote, 0.05, 0.2, 26)?.annualRate,
    ).toBeCloseTo(0.08049848, 7);
    expect(
      annualisedPensionOutcome({ ...quote, cost: 1968 }, 0.05, 0, 26)
        ?.annualRate,
    ).toBeCloseTo(0.05, 9);
    expect(annualisedPensionOutcome(quote, 0.05, 0.2, 0)).toBeNull();
  });
});

describe("Saving assumptions", () => {
  it("only treats unsupported projections as unavailable and propagates unexpected errors", () => {
    const projection = vi.spyOn(funds, "projectEquityFund");
    try {
      projection.mockReturnValueOnce([]);
      expect(
        nextSaving(input)?.choices.some(
          (c) => c.label === "Taxable investment",
        ),
      ).toBe(false);
      const error = new Error("Unexpected fund calculation failure");
      projection.mockImplementationOnce(() => {
        throw error;
      });
      expect(() => nextSaving(input)).toThrow(error);
    } finally {
      projection.mockRestore();
    }
  });
  it("uses the scheme basis and tier cap, keeping annual allowance taper separate", () => {
    const policy = {
      kind: "matching",
      basis: "pensionable-pay",
      schemeMinimumRateBasisPoints: 0,
      tiers: [
        { employeeRateUpToBasisPoints: 1000, matchRatioBasisPoints: 10000 },
      ],
    } as const;
    const job = { ...offer, policy: { ...policy, tiers: [...policy.tiers] } };
    expect(sacrificeQuote(job, 3000)).toBeNull();
    expect(
      sacrificeQuote({ ...job, annualPensionablePayPence: 8000000 }, 3000),
    ).toMatchObject({ employerExtra: 1000, pension: 4000 });
    expect(sacrificeQuote({ ...offer, gross: 400000 }, 1000)?.taper).toBe(true);
    expect(sacrificeQuote(offer, offer.gross)).toBeNull();
  });
  it("applies the employee rate to the employer base across different pay definitions", () => {
    const job = {
      ...offer,
      gross: 60000,
      employee: 2000,
      employer: 3000,
      employeeBasis: "pensionable-pay",
      policy: {
        kind: "matching",
        basis: "gross-pay",
        schemeMinimumRateBasisPoints: 0,
        tiers: [
          { employeeRateUpToBasisPoints: 1000, matchRatioBasisPoints: 10000 },
        ],
      },
    } satisfies Parameters<typeof sacrificeQuote>[0];
    expect(sacrificeQuote(job, 400)).toBeNull();
    expect(
      sacrificeQuote({ ...job, annualPensionablePayPence: 4000000 }, 400),
    ).toMatchObject({ employerExtra: 600, pension: 1000 });
    const banded = {
      ...job,
      employeeBasis: "qualifying-earnings",
      employee: 2201.5,
    } as const;
    expect(
      sacrificeQuote({ ...banded, pensionPayPeriod: null }, 440.3),
    ).toBeNull();
    expect(
      sacrificeQuote(
        {
          ...banded,
          pensionPayPeriod: "annual",
          policy: { ...job.policy, basis: "pensionable-pay" },
        },
        440.3,
      ),
    ).toBeNull();
    expect(
      sacrificeQuote(
        {
          ...job,
          pensionPayPeriod: null,
          policy: { ...job.policy, basis: "qualifying-earnings" },
          annualPensionablePayPence: 4000000,
        },
        400,
      ),
    ).toBeNull();
    expect(
      sacrificeQuote({ ...banded, pensionPayPeriod: "annual" }, 440.3),
    ).toMatchObject({ employerExtra: 600, pension: 1040.3 });
  });
  it("omits loans without a usable rate or enough balance", () => {
    const debts = [
      { name: "A", balance: 1, rate: 0.05 },
      { name: "B", balance: 5000, rate: Number.NaN },
      { name: "C", balance: 10000, rate: -0.02 },
    ];
    expect(
      nextSaving({ ...input, debts })?.choices.some((c) =>
        c.label.startsWith("Overpay"),
      ),
    ).toBe(false);
  });
  it("rejects invalid contribution and return assumptions", () => {
    for (const change of [
      { extra: NaN },
      { extra: 0 },
      { extra: offer.gross },
      { investmentRate: -1 },
      { investmentRate: 1.1 },
      { pensionExitRate: 1.01 },
      { incomeYield: 1.01 },
      { offer: { ...offer, employerMatch: 6 } },
    ]) {
      expect(nextSaving({ ...input, ...change })).toBeNull();
    }
    const model = nextSaving({ ...input, investmentRate: 1 });
    expect(model?.atWithdrawal(1.5)).toBeNull();
    expect(model?.atWithdrawal(60)).toBeNull();
  });
});
