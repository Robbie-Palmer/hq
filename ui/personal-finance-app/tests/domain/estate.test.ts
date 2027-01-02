import { describe, expect, it } from "vitest";
import { estateOutcomes, retirementEstates } from "../../domain/estate";
import { stopInput } from "../fixtures/retirementStop";

function estateInput() {
  const input = stopInput();
  input.facts.startDate = "2026-04-06";
  input.facts.plannedRetirementDate = "2027-07-24";
  input.facts.annualSpending = 12_000;
  input.facts.annualNetEmploymentIncome = 24_000;
  input.endDate = "2029-04-06";
  input.facts.accounts = [
    {
      id: "cash",
      name: "Cash",
      provider: "Bank",
      assetType: "cash",
      taxWrapper: "isa",
      liquidity: "liquid",
      expectedAnnualReturn: 0,
      balance: 250_000,
    },
    {
      id: "home",
      name: "Home",
      provider: "Home",
      assetType: "property",
      liquidity: "illiquid",
      expectedAnnualReturn: 0,
      balance: 200_000,
    },
    {
      id: "mortgage",
      name: "Mortgage",
      provider: "Bank",
      assetType: "mortgage",
      liquidity: "illiquid",
      expectedAnnualReturn: 0,
      balance: -150_000,
    },
    {
      id: "pension",
      name: "Pension",
      provider: "Pension",
      assetType: "stocks",
      taxWrapper: "pension",
      liquidity: "illiquid",
      expectedAnnualReturn: 0,
      balance: 200_000,
      accessPolicy: {
        accessibleFromDate: "2026-04-06",
        accessDelayMonths: 0,
        withdrawalFeeRate: 0,
      },
    },
  ];
  input.facts.withdrawalOrder = ["cash", "pension"];
  return input;
}

describe("retirement date and inheritance", () => {
  it("keeps the precise selected date, all pension assets and net home value", () => {
    const input = estateInput();
    const results = estateOutcomes(retirementEstates(input), "descendants");
    expect(results.map((result) => result.retirementDate)).toContain(
      "2027-07-24",
    );
    const selected = results.find(
      (result) => result.retirementDate === "2027-07-24",
    );
    expect(selected?.estimate?.residence).toBe(50_000);
    expect(selected?.estimate?.estate).toBeGreaterThan(400_000);
    expect(selected?.estimate?.inherited).toBeGreaterThan(0);
  });

  it("hides a path with a spending gap even when a pension survives", () => {
    const input = estateInput();
    input.facts.annualNetEmploymentIncome = 0;
    const cash = input.facts.accounts[0];
    const pension = input.facts.accounts[3];
    if (!cash || !pension) throw new Error("Missing estate accounts");
    input.facts.accounts = [
      { ...cash, balance: 0 },
      { ...pension, balance: 2_000_000 },
    ];
    input.facts.withdrawalOrder = ["cash"];
    const first = retirementEstates(input)[0];
    expect(first?.gap).toBeTruthy();
    expect(first?.estate).toBeUndefined();
  });

  it("reports closing balances in opening-date pounds", () => {
    const input = estateInput();
    input.assumption.annualInflation = 0.1;
    input.facts.annualSpending = 0;
    input.facts.annualNetEmploymentIncome = 0;
    input.endDate = "2027-04-06";
    const cash = input.facts.accounts[0];
    if (!cash) throw new Error("Missing cash account");
    input.facts.accounts = [{ ...cash, balance: 1_000_000 }];
    input.facts.withdrawalOrder = ["cash"];
    const first = retirementEstates(input)[0];
    expect(first?.estate?.netWealth).toBeCloseTo(1_000_000 / 1.1, 6);
  });

  it("moves taxable-fund employment income with each retirement date", () => {
    const input = estateInput();
    input.facts.annualSpending = 0;
    input.facts.annualNetEmploymentIncome = 0;
    const cash = input.facts.accounts[0];
    if (!cash) throw new Error("Missing cash account");
    input.facts.accounts = [
      { ...cash, balance: 100_000 },
      {
        id: "fund",
        name: "Taxable fund",
        provider: "Broker",
        assetType: "stocks",
        taxWrapper: "taxable",
        liquidity: "liquid",
        expectedAnnualReturn: 0,
        balance: 100_000,
        ownerId: "member",
        accessPolicy: {
          accessDelayMonths: 0,
          withdrawalFeeRate: 0,
          taxTreatment: { kind: "tax-free" },
          canFundOrdinarySpending: true,
        },
        fundTax: {
          jurisdiction: "england-and-northern-ireland",
          taxYear: "2026-27",
          rules: "reviewed",
          incomePence: 6_000_000,
          retirementIncomePence: 0,
          pooledCostPence: 10_000_000,
          incomeYield: 0.05,
          interestPence: 0,
          otherGainsPence: 0,
          otherDividendsPence: 0,
        },
      },
    ];
    input.facts.withdrawalOrder = ["cash", "fund"];
    const results = retirementEstates(input);
    const first = results[0]?.estate?.netWealth ?? 0;
    const planned = results.find(
      ({ retirementDate }) =>
        retirementDate === input.facts.plannedRetirementDate,
    )?.estate?.netWealth;
    expect(planned).toBeLessThan(first);
  });

  it("does not mutate the retirement input", () => {
    const input = estateInput();
    const before = structuredClone(input);
    retirementEstates(input);
    expect(input).toEqual(before);
  });
});
