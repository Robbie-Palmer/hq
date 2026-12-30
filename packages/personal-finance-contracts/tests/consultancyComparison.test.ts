import { describe, expect, it } from "vitest";
import {
  DEFAULT_DIRECTOR_SALARY,
  estimateConsultancyBreakEven,
  estimateConsultancySalaryCurve,
  estimateConsultancySalariedTakeHome,
  evaluateConsultancyComparison,
} from "../src/consultancyComparison";
import type { ConsultancyComparison } from "../src/jobMoveScenario";

const base: ConsultancyComparison = {
  salariedRole: "prospective",
  salariedWeeksOff: 6,
  workingDaysPerWeek: 5,
  dayRate: 500,
  annualCosts: 2_000,
  directorSalary: DEFAULT_DIRECTOR_SALARY,
};

function compare(overrides: Partial<ConsultancyComparison> = {}) {
  return evaluateConsultancyComparison(
    { ...base, ...overrides },
    "england-and-northern-ireland",
    8_000,
  );
}

describe("outside-IR35 consultancy comparison", () => {
  it("matches the salaried role's time off and pension by default", () => {
    const result = compare();
    expect(result.issues).toEqual([]);
    expect(result).toMatchObject({
      billableDays: 230,
      weeksOff: 6,
      revenuePence: 11_500_000,
      companyPensionPence: 800_000,
      available: true,
    });
    expect(result.report?.household.spendableCashPence).toBeGreaterThan(0);
    expect(result.report?.companyCash.cashAfterTaxReservesPence).toBe(0);
    expect(result.report?.household.dividendsPence).toBe(
      result.report?.profit.distributableProfitBeforeDividendPence,
    );
  });

  it("accepts more or less unpaid time and keeps an explicit zero override", () => {
    expect(compare({ contractorWeeksOff: 8 }).revenuePence).toBe(11_000_000);
    expect(compare({ contractorWeeksOff: 4 }).revenuePence).toBe(12_000_000);
    const result = compare({ contractorWeeksOff: 0, companyPension: 0 });
    expect(result.billableDays).toBe(260);
    expect(result.companyPensionPence).toBe(0);
  });

  it("identifies when revenue cannot cover the planned costs and salary", () => {
    const result = compare({ contractorWeeksOff: 52 });
    expect(result.revenuePence).toBe(0);
    expect(result.available).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "insufficient-company-cash" }));
  });
});

describe("day rate to replace current take-home pay and pension", () => {
  const goal = {
    annualTakeHome: 52_000,
    annualPension: 8_000,
    annualCosts: 2_000,
    daysOff: 30,
    workingDaysPerWeek: 5,
    jurisdiction: "england-and-northern-ireland",
  } as const;

  it("finds the first whole-pound quote that funds both goals", () => {
    const result = estimateConsultancyBreakEven(goal);
    expect(result.kind).toBe("estimate");
    if (result.kind !== "estimate") return;
    expect(result.billableDays).toBe(230);
    expect(result.annualTakeHomePence).toBeGreaterThanOrEqual(5_200_000);
    const below = compare({ dayRate: result.dayRate - 1 });
    expect(below.report?.household.spendableCashPence).toBeLessThan(5_200_000);
  });

  it("raises the required rate for more days off, pension or costs", () => {
    const before = estimateConsultancyBreakEven(goal);
    expect(before.kind).toBe("estimate");
    if (before.kind !== "estimate") return;
    for (const inputs of [{ daysOff: 40 }, { annualPension: 15_000 }, { annualCosts: 5_000 }]) {
      const result = estimateConsultancyBreakEven({ ...goal, ...inputs });
      expect(result.kind).toBe("estimate");
      if (result.kind === "estimate") expect(result.dayRate).toBeGreaterThan(before.dayRate);
    }
  });

  it("asks for billable days and declines unsupported pension amounts", () => {
    expect(estimateConsultancyBreakEven({ ...goal, daysOff: 260 }).kind).toBe("no-billable-days");
    expect(estimateConsultancyBreakEven({ ...goal, annualPension: 90_000 }).kind).toBe("unsupported");
  });

  it("maps rates to PAYE gross salaries and lowers the equivalent when billable days fall", () => {
    const [low, high] = estimateConsultancySalaryCurve(goal, [400, 600]);
    expect(low?.grossSalary).toBeGreaterThan(low?.annualTakeHome ?? 0);
    expect(high?.grossSalary).toBeGreaterThan(low?.grossSalary ?? 0);
    const [moreLeave] = estimateConsultancySalaryCurve({ ...goal, daysOff: 40 }, [600]);
    expect(moreLeave?.grossSalary).toBeLessThan(high?.grossSalary ?? 0);
    const [unfunded] = estimateConsultancySalaryCurve(goal, [1]);
    expect(unfunded).toEqual({ dayRate: 1, grossSalary: null, annualTakeHome: null });
  });

  it("compares gross pay before employee pension sacrifice", () => {
    const pattern = { ...goal, annualPension: 30_000 };
    const payroll = {
      annualEmployeePension: 24_000,
      annualEmployerPension: 6_000,
      pensionMethod: "salary-sacrifice",
    } as const;
    const [employerOnly] = estimateConsultancySalaryCurve(pattern, [650]);
    const [employeeAndEmployer] = estimateConsultancySalaryCurve(pattern, [650], payroll);
    expect(employeeAndEmployer?.annualTakeHome).toBe(employerOnly?.annualTakeHome);
    expect(employeeAndEmployer?.grossSalary).toBe((employerOnly?.grossSalary ?? 0) + 24_000);
    const latestTakeHome = estimateConsultancySalariedTakeHome(127_000, goal.jurisdiction, payroll);
    expect(latestTakeHome).toBeGreaterThan(69_000);
    expect(latestTakeHome).toBeLessThan(70_000);
  });
});
