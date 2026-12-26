import fc from "fast-check";
import { expect, it } from "vitest";
import { parameters } from "../../../scripts/testing/financeProperties";
import {
  createMonthlySalaryTakeHomeCalculator, distributePayPence, grossSalaryAtTakeHome,
} from "../src/historicalSalaryApi";

it("allocates signed pay exactly with extra pennies in the earliest periods", () => {
  fc.assert(fc.property(fc.integer(), fc.integer({ min: 1, max: 52 }), (total, periods) => {
    const pay = distributePayPence(total, periods);
    expect(pay).toHaveLength(periods);
    expect(pay.reduce((sum, amount) => sum + amount, 0)).toBe(total);
    expect(pay.every((v, i) => Number.isInteger(v) && (pay[i - 1] ?? v) >= v)).toBe(true);
    expect(Math.max(...pay) - Math.min(...pay)).toBeLessThanOrEqual(1);
  }), { ...parameters, examples: [[-2, 3], [2, 3], [0, 2]] });
});

const payroll = fc.record({
  region: fc.constantFrom("england-and-northern-ireland", "scotland", "wales"),
  sacrifice: fc.integer({ min: 0, max: 15000 }),
  deductions: fc.integer({ min: 0, max: 1200 }),
  target: fc.integer({ min: 1_000_000, max: 12_000_000 }),
});

// Vector also runs the normal test command with the full fuzz sample.
const payrollOptions = parameters.numRuns > 100 ? { timeout: 180_000 } : {};
it("finds the lowest whole-pound salary and reconciles net pay after salary sacrifice", payrollOptions, () => {
  fc.assert(fc.property(payroll, ({ region, sacrifice, deductions, target }) => {
    const net = (annualEmployeePension: number) => createMonthlySalaryTakeHomeCalculator(
      "2026-12-09", region, { annualEmployeePension, annualEmployerPension: 0,
        pensionMethod: "salary-sacrifice", annualOtherDeductions: deductions },
    );
    const pay = net(sacrifice);
    const withoutPension = net(0);
    if (!pay || !withoutPension) throw new Error("Missing payroll rules");
    const gross = grossSalaryAtTakeHome(target, pay, sacrifice);
    if (gross == null) throw new Error("Unreachable target");
    expect(pay(gross)).toBeGreaterThanOrEqual(target);
    expect(pay(gross - 1)).toBeLessThan(target);
    expect(pay(gross - 2)).toBeLessThan(target);
    expect(pay(gross)).toBe(withoutPension(gross - sacrifice));
  }), { ...parameters, examples: [
    [{ region: "wales", sacrifice: 2000, deductions: 1200, target: 3_447_600 }],
  ] });
});

it("expands the search when gross exceeds twice the required take-home", () => {
  expect(grossSalaryAtTakeHome(100_000, (salary) => salary * 40, 0)).toBe(2_500);
});

it("checks the salary immediately before a Scottish allowance and NI rounding dip", () => {
  const pay = createMonthlySalaryTakeHomeCalculator("2026-12-01", "scotland", {
    annualEmployeePension: 2001, annualEmployerPension: 0, pensionMethod: "relief-at-source",
  });
  if (!pay) throw new Error("Missing payroll rules");
  expect([pay(102014), pay(102015)]).toEqual([6522216, 6522214]);
  expect(grossSalaryAtTakeHome(6522216, pay, 2001)).toBe(102014);
});
