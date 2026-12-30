import { expect, it } from "vitest";
import {
  buildAccountHistorySeries,
  buildBalanceEstimateSeries,
  buildExpectedTrajectory,
} from "../src/history";
import {
  annualizeHistoricalReturn,
  computeCagr,
  computeLinkedModifiedDietz,
  computeMoneyWeightedReturn,
  realRate,
} from "../src/returns";
import {
  advanceMortgageTerms,
  buildMortgageSchedule,
  summarizeMortgageCashFlow,
} from "../src/mortgage";

const start = "2020-01-01",
  middle = "2024-01-01",
  end = "2028-01-01";
const schedule = { expectedAnnualReturn: 0, expectedReturnChanges: [{ date: middle, rate: 0.1 }] };

it("keeps confirmed balances, estimates and opening forecasts distinct across rate changes", () => {
  const snapshots = [
    { date: start, balance: 100 },
    { date: middle, balance: 200 },
    { date: end, balance: 300 },
  ];
  const flows = [
    { date: start, amount: 100 },
    { date: middle, amount: 30 },
    { date: middle, amount: 20 },
  ];
  // Only the second four-year period earns 10%. Forecast £150, reset estimate £200.
  expect(buildExpectedTrajectory(schedule, snapshots, flows).at(-1)).toEqual({
    date: end,
    actual: 300,
    expected: 219.62,
  });
  expect(buildBalanceEstimateSeries(schedule, snapshots, flows, ["2019-01-01"])).toEqual([
    { date: start, actual: 100, estimated: 100, expected: 100 },
    { date: middle, actual: 200, estimated: 200, expected: 150 },
    { date: end, actual: 300, estimated: 300, expected: 292.82 },
  ]);
  expect(buildAccountHistorySeries(schedule, [snapshots[0]!], flows, [end]).at(-1)).toEqual({
    date: end,
    contributed: 150,
    expected: 219.62,
  });
  expect(buildAccountHistorySeries(schedule, [], flows)).toEqual([
    { date: start, contributed: 100 },
    { date: middle, contributed: 150 },
  ]);
  expect(buildExpectedTrajectory(schedule, [])).toEqual([]);
});

it("distinguishes account growth from the return earned on two deposits", () => {
  const opening = { date: start, balance: 100 };
  // 100 grows to 200, add 50 at the end. Use a single four-year period.
  const period = [opening, { date: middle, balance: 250 }];
  const flows = [{ date: middle, amount: 50 }];
  expect(computeCagr(period)).toBeCloseTo(2.5 ** 0.25 - 1);
  expect(computeMoneyWeightedReturn(period, [])).toBe(computeCagr(period));
  expect(computeMoneyWeightedReturn(period, flows)).toBeCloseTo(2 ** 0.25 - 1);
  expect(computeLinkedModifiedDietz(period, flows).at(-1)?.totalReturn).toBe(1);
  expect(annualizeHistoricalReturn(1, start, middle)).toBeCloseTo(2 ** 0.25 - 1);
  expect(annualizeHistoricalReturn(1, start, "2020-02-01")).toBeNull();
  expect(realRate(0.1, 0.1)).toBe(0);
  expect(computeMoneyWeightedReturn(period, [{ date: middle, amount: 251 }])).toBeNull();
  for (const invalid of [[], [period[0]!], [period[0]!, period[0]!]]) {
    expect(computeCagr(invalid)).toBeNull();
    expect(computeMoneyWeightedReturn(invalid, flows)).toBeNull();
    expect(computeLinkedModifiedDietz(invalid, flows)).toEqual([]);
  }
});

it("resumes after the recorded payment with the revised term and only future fees", () => {
  const terms = advanceMortgageTerms(
    {
      firstPaymentDate: start,
      remainingTermMonths: 24,
      fees: [
        { date: start, amount: 10 },
        { date: "2020-04-01", amount: 20 },
      ],
      termChanges: [{ date: "2020-02-01", remainingTermMonths: 3 }],
      overpayments: [{ date: start, amount: 1 }],
    },
    "2020-02-01",
  );
  expect(terms).toMatchObject({
    firstPaymentDate: "2020-03-01",
    remainingTermMonths: 2,
    overpayments: [],
  });
  const rows = buildMortgageSchedule({ openingBalance: 1000, initialAnnualRate: 0, terms });
  expect(summarizeMortgageCashFlow(rows, start)).toEqual({
    annualRequiredCashFlow: 1020,
    annualEconomicCost: 20,
    annualPrincipal: 1000,
    payoffDate: "2020-04-01",
  });
  expect(summarizeMortgageCashFlow(rows, end)).toBeNull();
});
