import { Decimal } from "finance-money";
import { add, dinero, GBP, toSnapshot } from "dinero.js/bigint";
import fc from "fast-check";
import { type HouseholdPlan, earliestRetirement, projectHousehold, simulateHousehold } from "../src";
import { household, planFor } from "./generatedHousehold";

const plans = fc.sample(household, { seed: 20261215, numRuns: 2000 }).map(planFor);
const longPlan: HouseholdPlan = {
  ...planFor({ cash: 60_000, pot: 80_000, pension: 500, salary: 3500, budget: 2200,
    unlock: 7, stop: 5, growth: 0.045, tax: 0.2 }),
  endDate: "2067-01-01", retirementDate: "2047-01-01",
};
const longPlans = Array<HouseholdPlan>(25).fill(longPlan);

function measure(label: string, run: () => number) {
  const result = run();
  const timings = Array.from({ length: 5 }, () => {
    const start = performance.now();
    if (run() !== result) throw new Error("Unstable benchmark result");
    return performance.now() - start;
  });
  console.log(label, timings.sort((a, b) => a - b)[2]?.toFixed(1), "ms");
  return result;
}

function forecast(inputs: HouseholdPlan[], project = projectHousehold) {
  return inputs.reduce((sum, plan) => sum + (project(plan).at(-1)?.netWorth ?? 0), 0);
}

measure("2,000 generated projections", () => forecast(plans));
const detailed = measure("25 detailed forty-year projections", () => forecast(longPlans));
const simulated = measure("25 simulated forty-year projections", () => forecast(longPlans, simulateHousehold));
if (Math.abs(detailed - simulated) >= 0.005) throw new Error("Projection totals disagree");
measure("Earliest retirement search", () => {
  const retirement = earliestRetirement(longPlan);
  if (!retirement) throw new Error("Expected a funded retirement");
  return Date.parse(retirement);
});

// Compare identical account postings at the database's eight-place scale.
// Prepare inputs outside the timed section so parsing doesn't favour either library.
const postings = [...plans, longPlan].flatMap(plan => {
  const rows = projectHousehold(plan);
  return rows.slice(1).flatMap((row, i) => plan.accounts.map(({ id }) =>
    [rows[i]?.balances[id], row.returns[id], row.deposits[id], row.principal[id],
      row.transfers[id], -(row.withdrawals[id] ?? 0)].map(x => new Decimal(x ?? 0).times(1e8).round().toNumber())));
});

function replay<T>(name: string, make: (n: number) => T, plus: (a: T, b: T) => T, units: (v: T) => number) {
  const inputs = postings.map(row => row.map(make));
  const results = new Float64Array(inputs.length);
  measure(name, () => {
    let sum = 0;
    for (const [i, parts] of inputs.entries()) {
      results[i] = units(parts.reduce(plus));
      sum += results[i] ?? 0;
    }
    return sum;
  });
  return results;
}

const reference = replay("Integer units", x => x, (a, b) => a + b, x => x);
const decimal = replay("decimal.js", x => new Decimal(x).div(1e8), (a, b) => a.plus(b),
  x => x.times(1e8).toNumber());
const fixed = replay("Dinero BigInt", x => dinero({ amount: BigInt(x), currency: GBP, scale: 8n }),
  (a, b) => add(a, b), x => Number(toSnapshot(x).amount));
if (reference.some((v, i) => !Number.isSafeInteger(v) || v !== decimal[i] || v !== fixed[i]))
  throw new Error("Account postings disagree");
console.log(reference.length, "account balances agree");
