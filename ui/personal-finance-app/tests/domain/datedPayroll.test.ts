import { describe, expect, it } from "vitest";
import { AssetTrackerDataSchema } from "../../domain/assetTrackerData";
import { buildRepository } from "../../domain/assetTrackerRepository";
import {
  forecastPayroll,
  taxYearPayroll,
  withForecastPayroll,
} from "../../domain/datedPayroll";
import { employmentPayReferences } from "../../domain/employmentPayReferences";
import {
  personalOwnership,
  scopeAssetTrackerData,
} from "../../domain/household";
import {
  flowOccurrenceDates,
  type RecurringFlow,
} from "../../domain/recurringFlow";
import type { SalaryHistoryRecord } from "../../domain/salaryHistory";
import {
  buildHouseholdTaxRequest,
  defaultTaxProfile,
  EMPTY_TAX_POSITION,
  suggestedAnnualEmploymentIncomePence,
} from "../../domain/taxPosition";

const today = "2026-12-14";
const role = {
  id: "old",
  person: "Me",
  householdMemberId: "primary",
  employmentId: "work",
  employer: "Example",
  currency: "GBP",
  jurisdiction: "England",
  effectiveStart: "2025-01-01",
  payFrequency: "annual",
  amountKind: "annualSalary",
  grossPay: 120000,
  source: { kind: "manual" },
  acceptedAt: "2026-11-01T12:00:00Z",
  employeePension: {
    arrangement: "salarySacrifice",
    basis: "grossPay",
    rate: 0.2,
  },
} satisfies SalaryHistoryRecord;
const raise: SalaryHistoryRecord = {
  ...role,
  id: "raise",
  effectiveStart: "2026-10-16",
  grossPay: 127460,
};
const pay: RecurringFlow = {
  id: "pay",
  frequency: "monthly",
  startDate: "2026-01-01",
  amount: 5495,
  grossAmount: 10000,
  currency: "GBP",
  name: "Salary",
  compensationKind: "takeHomeIncome",
  toAccountId: "cash",
};
const employee: RecurringFlow = {
  ...pay,
  id: "employee",
  compensationKind: "employeePension",
  toAccountId: "pension",
  amount: 2000,
  grossAmount: undefined,
};
function example(history = [role, raise], flows = [pay, employee]) {
  return AssetTrackerDataSchema.parse({
    accounts: ["cash", "pension"].map((id) => ({
      id,
      name: id,
      provider: "Test",
      currency: "GBP",
      assetType: id === "cash" ? "cash" : "stocks",
      expectedAnnualReturn: 0,
      createdAt: "2020-01-01",
    })),
    snapshots: [],
    recurringFlows: flows,
    salaryHistory: history,
  });
}
function reference(data = example()) {
  return employmentPayReferences(
    data,
    buildRepository(scopeAssetTrackerData(data)),
    today,
  )[0];
}
const total = (rows: { amountPence: number }[]) =>
  rows.reduce((sum, row) => sum + row.amountPence, 0);
describe("Dated payroll", () => {
  it("deducts other payroll costs once, including deductions on each payslip", () => {
    const annual = reference(
      example([role, { ...raise, otherDeductions: 6000 }]),
    );
    const monthly = reference(
      example([
        role,
        {
          ...raise,
          amountKind: "periodPay",
          payFrequency: "monthly",
          grossPay: 10600,
          otherDeductions: 500,
        },
      ]),
    );
    const baseline = reference(example([role, { ...raise, grossPay: 127200 }]));
    expect(annual?.annualTakeHome).toBeCloseTo(
      (reference()?.annualTakeHome ?? 0) - 6000,
    );
    expect(monthly?.annualTakeHome).toBeCloseTo(
      (baseline?.annualTakeHome ?? 0) - 6000,
    );
  });
  it("retains reported cash pay for tax facts the payroll estimate cannot model", () => {
    for (const facts of [
      { otherTaxableIncome: 5000 },
      { nationalInsuranceCategory: "B" },
      { isCompanyDirector: true },
    ])
      expect(
        forecastPayroll(example([role, { ...raise, ...facts }]), today).has(
          "pay",
        ),
      ).toBe(false);
    for (const profile of [
      { nationalInsuranceCategory: "C" },
      { isCompanyDirector: true },
      { hasTaxableBenefits: true },
      { residence: "partial-year" as const },
    ]) {
      const data = example();
      data.taxPosition = {
        ...EMPTY_TAX_POSITION,
        profiles: [
          {
            ...defaultTaxProfile("primary"),
            ...profile,
            evidence: {
              kind: "observed",
              sourceRecordId: "profile",
              detail: "Confirmed",
            },
          },
        ],
      };
      expect(forecastPayroll(data, today).has("pay")).toBe(false);
    }
  });
  it("starts the estimate on the raise date and keeps the original paydays", () => {
    const flows: RecurringFlow[] = [
      { ...pay, startDate: "2026-08-31" },
      { ...employee, startDate: "2026-08-31" },
      {
        ...employee,
        id: "match",
        compensationKind: "employerPension",
        frequency: "weekly",
        startDate: "2026-09-02",
        amount: 50,
      },
    ];
    const data = example(
      [
        role,
        {
          ...raise,
          effectiveStart: "2026-11-15",
          employerPensionPolicy: {
            kind: "explicit-amount",
            amountPence: 520000,
          },
        },
      ],
      flows,
    );
    const schedule = withForecastPayroll(flows, forecastPayroll(data, today));
    for (const flow of flows) {
      const periods = schedule.filter(
        (f) => f.compensationKind === flow.compensationKind,
      );
      expect(periods).toHaveLength(2);
      expect(periods[0]).toMatchObject({
        amount: flow.amount,
        startDate: flow.startDate,
        endDate: "2026-11-14",
      });
      expect(periods[1]).toMatchObject({
        id: flow.id,
        startDate: "2026-11-15",
      });
      expect(periods[1]?.amount).not.toBe(flow.amount);
      expect(
        periods.flatMap((f) => flowOccurrenceDates(f, "2027-03-31")),
      ).toEqual(flowOccurrenceDates(flow, "2027-03-31"));
    }
  });
  it("waits for later pension terms before applying each amount", () => {
    const data = example(
      [
        role,
        {
          ...raise,
          employeePension: {
            ...role.employeePension,
            effectiveStart: "2026-11-01",
          },
          employerPension: {
            arrangement: "other",
            basis: "grossPay",
            effectiveStart: "2026-12-01",
          },
          employerPensionPolicy: {
            kind: "explicit-amount",
            amountPence: 520000,
          },
        },
      ],
      [
        pay,
        employee,
        { ...employee, id: "match", compensationKind: "employerPension" },
      ],
    );
    const changes = forecastPayroll(data, today);
    expect(changes.get("pay")?.startDate).toBe("2026-11-01");
    expect(changes.get("employee")?.startDate).toBe("2026-11-01");
    expect(changes.get("match")?.startDate).toBe("2026-12-01");
  });
  it("keeps both the payroll estimate and the untouched recorded pay", () => {
    const data = example();
    const current = reference(data);
    expect(current?.annualTakeHome).toBeGreaterThan(5495 * 12);
    expect(current).toMatchObject({
      annualRecordedGrossPay: 120000,
      recordedTakeHome: 5495 * 12,
      annualGrossSalary: 127460,
      annualEmployeePension: 25492,
    });
    expect(data.recurringFlows.map((f) => f.amount)).toEqual([5495, 2000]);
  });
  it("weights the tax year by the days at each salary, including amounts to date", () => {
    const data = example();
    const request = buildHouseholdTaxRequest(data, "2026-10-15");
    const gross = (120000 * 193 + 127460 * 172) / 365;
    expect(request.incomes[0]?.evidence.detail).toContain("dated gross salary");
    expect(request.contributions[1]?.evidence.detail).toContain(
      "dated salary and sacrifice rates",
    );
    expect(total(request.incomes)).toBe(Math.round(gross * 80));
    expect(total(request.contributions)).toBe(Math.round(gross * 20));
    expect(request.incomes[0]?.amountPence).toBe(
      Math.round(((120000 * 193) / 365) * 80),
    );
    expect(request.contributions[0]?.amountPence).toBe(
      Math.round(((120000 * 193) / 365) * 20),
    );
    expect(
      suggestedAnnualEmploymentIncomePence(data, "primary", "2026-27"),
    ).toEqual({ taxable: total(request.incomes), ni: total(request.incomes) });
  });
  it("updates the annual match and pay per period without editing the schedule", () => {
    const employer: RecurringFlow = {
      ...employee,
      id: "employer",
      frequency: "quarterly",
      compensationKind: "employerPension",
      amount: 800,
    };
    const current: SalaryHistoryRecord = {
      ...raise,
      employerPensionPolicy: { kind: "explicit-amount", amountPence: 400000 },
    };
    const data = example([role, current], [pay, employee, employer]);
    const changes = forecastPayroll(data, today);
    expect(changes.get("employer")).toMatchObject({
      frequency: "quarterly",
      amount: 1000,
    });
    expect(reference(data)?.annualEmployerPension).toBe(4000);
    expect(data.recurringFlows[2]?.amount).toBe(800);
    data.salaryHistory = [
      {
        ...current,
        employerPension: {
          arrangement: "other",
          basis: "unknown",
          effectiveEnd: "2026-11-30",
        },
      },
    ];
    expect(forecastPayroll(data, today).has("employer")).toBe(false);
    const extra = {
      ...pay,
      id: "side",
      compensationKind: "sideIncome" as const,
    };
    expect(withForecastPayroll([extra], changes)[0]).toBe(extra);
  });
  it("uses each rate in effect and splits a leap year on the salary date", () => {
    const first = { ...role, effectiveStart: "2023-01-01" };
    const second = {
      ...raise,
      effectiveStart: "2024-02-29",
      employeePension: { ...role.employeePension, rate: 0.1 },
    };
    const data = example(
      [first, second],
      [pay, employee].map((f) => ({ ...f, startDate: "2023-01-01" })),
    );
    const estimate = taxYearPayroll(
      data,
      "primary",
      "2023-04-06",
      "2024-04-05",
      "2024-04-05",
    );
    expect(estimate?.employee).toBe(
      Math.round((120000 * 329 * 20 + 127460 * 37 * 10) / 366),
    );
  });
  it("leaves the old transfer alone when newer pay already matches and handles missing gross", () => {
    const current = { ...raise, grossPay: 120000 };
    expect(forecastPayroll(example([current]), today).has("pay")).toBe(false);
    expect(
      forecastPayroll(
        example([current], [{ ...pay, grossAmount: undefined }]),
        today,
      ).has("pay"),
    ).toBe(true);
    const changed = {
      ...current,
      employeePension: { ...role.employeePension, rate: 0.1 },
    };
    expect(forecastPayroll(example([changed]), today).has("pay")).toBe(true);
  });
  it("ignores corrections superseded by later facts and irregular bonuses", () => {
    const correction = {
      ...raise,
      id: "fixed",
      acceptedAt: "2026-11-02T12:00:00Z",
      correctsId: raise.id,
      grossPay: 130000,
    };
    const bonus: SalaryHistoryRecord = {
      ...raise,
      id: "bonus",
      employmentId: "other",
      amountKind: "periodPay",
      payFrequency: "irregular",
    };
    const current = reference(example([role, raise, correction, bonus]));
    expect(current?.annualEmployeePension).toBeCloseTo(26000);
  });
  it("keeps recorded amounts for competing raises or unsupported tax years", () => {
    const ambiguous = example([role, raise, { ...raise, id: "other" }]);
    expect(forecastPayroll(ambiguous, today).size).toBe(0);
    expect(forecastPayroll(example(), "2050-01-01").size).toBe(0);
  });
  it.each([
    { ...raise, employmentId: "another" },
    { ...raise, currency: "USD" },
    { ...raise, effectiveEnd: "2026-12-01" },
    { ...raise, jurisdiction: "Ireland" },
    { ...raise, employeePension: undefined },
    {
      ...raise,
      employeePension: {
        ...role.employeePension,
        effectiveStart: "2027-01-01",
      },
    },
    {
      ...raise,
      employeePension: { ...role.employeePension, effectiveEnd: "2026-12-01" },
    },
  ] satisfies SalaryHistoryRecord[])(
    "skips ambiguous or unsupported roles %#",
    (job) => {
      expect(forecastPayroll(example([role, job]), today).size).toBe(0);
    },
  );
  it("keeps the recorded schedule when a rate or job does not cover the full tax year", () => {
    const partial = {
      ...raise,
      employeePension: { ...role.employeePension, effectiveEnd: today },
    };
    for (const data of [
      example([role, partial]),
      example([role, { ...raise, effectiveEnd: today }]),
      example([raise]),
      example([role, { ...raise, employmentId: "another" }]),
      example([role, raise], [pay, { ...employee, startDate: today }]),
      example([role, raise], [pay, { ...employee, endDate: today }]),
    ])
      expect(
        taxYearPayroll(data, "primary", "2026-04-06", "2027-04-05", today),
      ).toBeNull();
    expect(
      total(buildHouseholdTaxRequest(example([role, partial]), today).incomes),
    ).toBe(9600000);
  });
  it("does not assign one job to shared, duplicate or newer payments", () => {
    const data = example();
    data.household.members.push({ id: "other", displayName: "Other" });
    data.ownership.recurringFlows.pay = {
      kind: "shared",
      shares: [
        { memberId: "primary", share: 0.5 },
        { memberId: "other", share: 0.5 },
      ],
    };
    expect(forecastPayroll(data, today).size).toBe(0);
    data.ownership.recurringFlows.pay = personalOwnership("primary");
    data.household.activeScope = { kind: "member", memberId: "primary" };
    expect(reference(data)?.annualEmployeePension).toBe(25492);
    for (const flows of [
      [pay, employee, { ...pay, id: "another" }],
      [pay, employee, { ...employee, id: "another" }],
      [{ ...pay, startDate: today }, employee],
      [pay, { ...employee, startDate: today }],
    ]) {
      expect(forecastPayroll(example([role, raise], flows), today).size).toBe(
        0,
      );
    }
  });
});
