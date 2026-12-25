import { expect, it, vi } from "vitest";
import { execute } from "../../domain/comparisonTasks";
import {
  compareRetirementProjectionRanges,
  type RetirementStopSearchInput,
} from "../../domain/retirementProjectionRange";
import { stopInput } from "../fixtures/retirementStop";

function search(input: RetirementStopSearchInput) {
  return execute("stop", input, new AbortController().signal, vi.fn());
}

it("replays the first funded stop and the preceding day against the full central forecast", async () => {
  const { facts, assumption } = stopInput();
  facts.delayedIncomeAnnual = 1200;
  const compare = (plannedRetirementDate: string) =>
    compareRetirementProjectionRanges({
      facts: { ...facts, plannedRetirementDate },
      assumptionSets: [
        { ...assumption, id: "downside", annualInflation: 0.03 },
        assumption,
      ],
      pathOptions: { lowerIncomeRate: 0.5 },
    });
  const before = compare("2027-02-28");
  const input = structuredClone(before.stopSearch);
  expect(input.endDate).toBe("2057-01-31");
  expect(input.assumption.id).toBe("central");
  expect(
    before.centralForecast.forecast.points.some((p) => p.spendingShortfall > 0),
  ).toBe(true);
  const result = await search(input);
  expect(result.date).toBe("2027-03-01");
  expect(input).toEqual(before.stopSearch);
  expect(
    compare(result.date ?? "").centralForecast.forecast.points.every(
      (p) => p.spendingShortfall === 0,
    ),
  ).toBe(true);
});

it("tests the valuation first, and cannot use pay from the final statement to fund a stop", async () => {
  const input = stopInput();
  input.facts.annualNetEmploymentIncome = 0;
  expect(await search(input)).toEqual({ date: null });
  input.facts.annualNetEmploymentIncome = 1199;
  expect(await search(input)).toEqual({ date: null });
  input.facts.annualNetEmploymentIncome = 1200;
  expect(await search(input)).toEqual({ date: "2027-04-01" });
  input.facts.annualSpending = 396;
  expect(await search(input)).toEqual({ date: "2027-01-31" });
});

it("cannot pay a dated bill with the following day's salary", async () => {
  const input = stopInput();
  input.facts.plannedFlows = [
    { date: "2027-02-27", accountId: "cash", label: "Bill", amount: -101 },
  ];
  expect(await search(input)).toEqual({ date: null });
  input.facts.plannedFlows = [
    { date: "2027-02-28", accountId: "cash", label: "Bill", amount: -101 },
  ];
  expect(await search(input)).toEqual({ date: "2027-04-01" });
});

it("changes both pension contributions with the stop and respects pension access", async () => {
  const input = stopInput();
  const { facts } = input;
  facts.annualNetEmploymentIncome = 0;
  const accessPolicy = {
    accessibleFromDate: "2027-03-31",
    accessDelayMonths: 0,
    withdrawalFeeRate: 0,
    taxTreatment: { kind: "tax-free" as const },
    canFundOrdinarySpending: true,
  };
  facts.accounts.push({
    id: "pot",
    name: "Pension",
    provider: "Provider",
    assetType: "stocks",
    taxWrapper: "pension",
    liquidity: "illiquid",
    expectedAnnualReturn: 0,
    balance: 0,
    accessPolicy,
  });
  facts.withdrawalOrder.push("pot");
  facts.contributionPlans = [
    { accountId: "pot", annualEmployeeGross: 1200, annualEmployer: 1200 },
  ];
  expect(await search(input)).toEqual({ date: "2027-03-01" });
  accessPolicy.accessibleFromDate = "2027-04-01";
  expect(await search(input)).toEqual({ date: null });
});

it("still reports invalid receipts that only fall inside a longer stress forecast", () => {
  const { facts, assumption } = stopInput();
  facts.plannedFlows = [
    {
      date: "2060-01-01",
      accountId: "missing",
      label: "Inheritance",
      amount: 1000,
    },
  ];
  expect(() =>
    compareRetirementProjectionRanges({
      facts,
      assumptionSets: [
        assumption,
        { ...assumption, id: "longer", longevityYears: 35 },
      ],
      pathOptions: { lowerIncomeRate: 0.5 },
    }),
  ).toThrow(/opening balance.*Inheritance/);
});
