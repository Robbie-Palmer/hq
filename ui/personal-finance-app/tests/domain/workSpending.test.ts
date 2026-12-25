import { projectHousehold } from "finance-portfolio";
import { expect, it, vi } from "vitest";
import { execute } from "../../domain/comparisonTasks";
import {
  statementsBefore,
  type TrialRole,
  workSpendingAnalysis,
  workTrial,
} from "../../domain/workSpending";
import { stopInput } from "../fixtures/retirementStop";

const role: TrialRole = {
  date: "2026-06-01",
  jurisdiction: "england-and-northern-ireland",
  gross: 2400,
  annualEmployeePension: 0,
  annualEmployerPension: 0,
  pensionMethod: "salary-sacrifice",
  otherNet: 0,
  otherPension: 0,
  pensionAccountId: "",
  startAfter: 0,
  breakMonths: 0,
};

function request(change: Partial<TrialRole> = {}) {
  const plan = stopInput();
  plan.facts.plannedRetirementDate = "2027-03-15";
  return {
    plan,
    role: { ...role, ...change },
    budgets: [
      { label: "Free", amount: 0 },
      { label: "Current", amount: 1200 },
      { label: "Higher", amount: 1800 },
    ],
  };
}
it("compares dated statements, solves pay and spending and replays the selected cell", async () => {
  const input = request();
  const before = structuredClone(input);
  const progress = vi.fn();
  const result = await execute(
    "work",
    input,
    new AbortController().signal,
    progress,
  );
  expect(result).toMatchObject({
    baseline: "2027-03-01",
    selected: "2027-03-01",
    salary: { required: 2400, gross: 2400 },
    spending: [{ time: 2, amount: 1200 }],
    breaks: [
      { time: 0, date: "2027-03-01", delay: 0 },
      { time: 1, date: "2027-04-01", delay: 1 },
    ],
  });
  expect(result?.grid[2]?.dates).toEqual([
    "2027-01-31",
    "2027-03-01",
    "2027-04-01",
  ]);
  expect(progress).toHaveBeenLastCalledWith(19, 19);
  expect(input).toEqual(before);
  const trial = workTrial(
    input.plan,
    role,
    result?.net ?? 0,
    1200,
    result?.selected ?? "",
  );
  expect(projectHousehold(trial).every((row) => row.shortfall === 0)).toBe(
    true,
  );
});
it("cannot fund a bill from tomorrow's pay, even at the highest salary", async () => {
  const input = request();
  input.plan.facts.plannedFlows = [
    { date: "2027-02-27", accountId: "cash", label: "Bill", amount: -101 },
  ];
  const result = await workSpendingAnalysis(input);
  expect(result?.salary).toBeNull();
  expect(result?.grid.every((row) => row.dates.every((d) => d === null))).toBe(
    true,
  );
  expect(result?.shortfall?.shortfall).toBeGreaterThan(0);
  expect(result?.spending[0]?.amount).toBeUndefined();
});
it("keeps other pay and contributions during a break and stops on the chosen day", () => {
  const { plan } = request();
  const { facts } = plan;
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
  plan.endDate = "2027-05-31";
  const trial = workTrial(
    plan,
    {
      ...role,
      startAfter: 1,
      breakMonths: 1,
      otherNet: 600,
      otherPension: 1200,
      pensionAccountId: "pot",
      annualEmployeePension: 600,
      annualEmployerPension: 1200,
    },
    1200,
    1200,
    plan.endDate,
  );
  expect(trial.periods.map((p) => p.netIncome)).toEqual([200, 50, 150, 0]);
  expect(
    trial.periods.map((p) => p.flows.reduce((sum, f) => sum + f.amount, 0)),
  ).toEqual([200, 100, 250, 0]);
  expect(facts.contributionPlans?.[0]?.annualEmployeeGross).toBe(1200);
  facts.contributionPlans = [];
  expect(
    workTrial(
      plan,
      { ...role, pensionAccountId: "pot", annualEmployeePension: 600 },
      1200,
      1200,
      plan.endDate,
    ).periods[0]?.flows[0]?.amount,
  ).toBe(50);
});
it("keeps pay rises anchored to valuation after a break", () => {
  const { plan } = request();
  plan.endDate = "2028-02-29";
  plan.assumption.annualInflation = 0.1;
  const trial = workTrial(
    plan,
    { ...role, breakMonths: 10 },
    1200,
    1200,
    plan.endDate,
  );
  expect(trial.periods.slice(-3).map((p) => p.netIncome)).toEqual([
    100, 110, 0,
  ]);
});
it("reports missing payroll rules, invalid destinations and out-of-range breaks", async () => {
  expect(
    await workSpendingAnalysis(request({ date: "2050-04-06" })),
  ).toBeNull();
  await expect(
    workSpendingAnalysis(request({ annualEmployerPension: 120 })),
  ).rejects.toThrow(/tracked pension/);
  await expect(
    workSpendingAnalysis(request({ breakMonths: 3 })),
  ).rejects.toThrow(/return date/);
  await expect(
    workSpendingAnalysis(request(), AbortSignal.abort()),
  ).rejects.toThrow();
  expect(
    (await workSpendingAnalysis(request({ breakMonths: 1 })))?.salary,
  ).toBeNull();
});

it("maps a saved move to paydays still ahead, including a short February", () => {
  const plan = stopInput();
  expect(statementsBefore(plan, "2026-09-30")).toBe(0);
  expect(statementsBefore(plan, "2027-02-28")).toBe(0);
  expect(statementsBefore(plan, "2027-03-01")).toBe(1);
  plan.facts.startDate = "2027-01-15";
  expect(statementsBefore(plan, "2027-02-16")).toBe(1);
  plan.facts.openingSnapshot = false;
  expect(statementsBefore(plan, "2027-02-16")).toBe(2);
});
