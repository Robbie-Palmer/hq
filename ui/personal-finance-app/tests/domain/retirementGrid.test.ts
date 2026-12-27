import { expect, it, vi } from "vitest";
import { retirementGrid } from "../../domain/retirementGrid";
import { retirementStopScenarios } from "../../domain/retirementProjectionRange";
import { retirementRiskPlan, runRiskStudy } from "../../domain/retirementRisk";
import { stopInput } from "../fixtures/retirementStop";

const settings = {
  annual: 1200,
  interval: 1,
  seed: 42,
  trials: 10,
  mix: { stocks: 60, cash: 0, cashRate: 0 },
};
const run = (input = stopInput(), patch = {}, progress = vi.fn()) =>
  retirementGrid(
    { input, settings: { ...settings, ...patch } },
    new AbortController().signal,
    progress,
  );

it("retains pay until each stop and compares five retirement budgets", async () => {
  const input = stopInput();
  input.endDate = "2029-01-31";
  input.facts.plannedRetirementDate = "2028-01-31";
  const progress = vi.fn();
  const result = await run(input, {}, progress);
  expect(result.selectedIndex).toBe(1);
  expect(result.budgets).toEqual([1440, 1320, 1200, 1080, 960]);
  expect(result.columns).toEqual([
    { retirementDate: "2027-01-31", counts: [0, 0, 0, 0, 0] },
    { retirementDate: "2028-01-31", counts: [0, 0, 0, 10, 10] },
    { retirementDate: "2029-01-31", counts: [10, 10, 10, 10, 10] },
  ]);
  expect(progress).toHaveBeenLastCalledWith(30, 30);
});
it("keeps working costs even when zero and includes the payday before a mid-month stop", async () => {
  const input = stopInput();
  input.facts.annualSpending = 0;
  input.facts.plannedRetirementDate = "2027-03-01";
  const result = await run(input, { annual: 1800 });
  expect(result.columns[0]?.counts).toEqual([0, 0, 10, 10, 10]);
});
it("rejects invalid grids and stops beyond the final statement", async () => {
  await expect(run(stopInput(), { interval: 0 })).rejects.toThrow(/spacing/);
  await expect(run(stopInput(), { annual: 0 })).rejects.toThrow(
    /annual budget/,
  );
  const input = stopInput();
  input.facts.plannedRetirementDate = "2027-05-01";
  await expect(run(input)).rejects.toThrow(/end date/);
});

it("pairs the planned stop with the same seeded returns as the risk explorer", async () => {
  const input = stopInput();
  input.endDate = "2032-01-31";
  input.assumption.annualInflation = 0.02;
  input.assumption.annualFeeRate = 0.005;
  for (const account of input.facts.accounts) {
    account.assetType = "stocks";
    account.balance = 5200;
  }
  const grid = await run(input, { trials: 40 });
  const plan = retirementRiskPlan(
    retirementStopScenarios(input).retired,
    input.assumption,
    input.facts.plannedRetirementDate,
  );
  const result = await runRiskStudy(
    plan,
    settings.mix,
    {
      kind: "simulation",
      seed: settings.seed,
      trials: 40,
      cut: 0,
      usePlanReturns: false,
    },
    new AbortController().signal,
    vi.fn(),
  );
  const count = result.pairs.filter((pair) => !pair.fixed.first).length;
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThan(40);
  expect(grid.columns[grid.selectedIndex]?.counts[2]).toBe(count);
});
