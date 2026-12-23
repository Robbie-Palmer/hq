import { describe, expect, it } from "vitest";
import {
  type AssetTrackerData,
  AssetTrackerDataSchema,
  applyAddHouseholdMember,
  applyRenameHouseholdMember,
  applySaveSalaryRecord,
  buildRepository,
  type JobMoveScenario,
  scopeAssetTrackerData,
} from "../../domain";
import { employmentPayReferences } from "../../domain/employmentPayReferences";
import { getDemoAssetTrackerData } from "../../lib/demoData";

function pay(data: AssetTrackerData) {
  return employmentPayReferences(
    data,
    buildRepository(scopeAssetTrackerData(data)),
    "2026-10-01",
  );
}

function household() {
  const data = getDemoAssetTrackerData();
  const salary = data.recurringFlows.find((flow) => flow.id === "salary");
  if (!salary) throw new Error("Missing salary");
  salary.amount = 4000;
  salary.grossAmount = 6000;
  data.ownership.recurringFlows.salary = {
    kind: "shared",
    shares: [
      { memberId: "alex", share: 0.75 },
      { memberId: "sam", share: 0.25 },
    ],
  };
  data.recurringFlows.push(
    {
      ...salary,
      id: "employee",
      amount: 200,
      compensationKind: "employeePension",
    },
    {
      ...salary,
      id: "employer",
      amount: 300,
      compensationKind: "employerPension",
    },
  );
  data.ownership.recurringFlows.employee = {
    kind: "personal",
    memberId: "alex",
  };
  data.ownership.recurringFlows.employer = {
    kind: "personal",
    memberId: "alex",
  };
  return data;
}

function salaryOnly() {
  const data = household();
  data.jobMoveScenarios = [];
  data.recurringFlows = [];
  const role = data.salaryHistory.find((row) => row.grossPay === 72000);
  if (!role) throw new Error("Missing salary history");
  return { data, role };
}

describe("employment pay references", () => {
  it("keeps the salary with its member when another person takes the old name", () => {
    const { data, role } = salaryOnly();
    const renamed = applyRenameHouseholdMember(data, {
      memberId: "alex",
      displayName: "Al",
    });
    const swapped = applyRenameHouseholdMember(renamed, {
      memberId: "sam",
      displayName: "Alex",
    });
    const restored = AssetTrackerDataSchema.parse(swapped);
    expect(pay(restored).map((row) => row.annualTakeHome)).toEqual([
      47300, 36600,
    ]);
    restored.salaryHistory = applySaveSalaryRecord(
      restored.salaryHistory,
      { facts: { ...role, takeHomePay: 49000 }, correctsId: role.id },
      "correction",
      "2026-09-01T00:00:00Z",
    );
    expect(pay(restored).map((row) => row.annualTakeHome)).toEqual([
      49000, 36600,
    ]);
  });

  it("does not assign unlinked salary history when a new member joins", () => {
    const { data, role } = salaryOnly();
    role.person = "New person";
    const added = applyAddHouseholdMember(data, { displayName: role.person });
    expect(pay(added).at(-1)?.annualTakeHome).toBeNull();
  });

  it("keeps a regular gross salary when a bonus is paid on the forecast date", () => {
    const { data, role } = salaryOnly();
    data.salaryHistory.push({
      ...role,
      id: "one-off",
      grossPay: 1000,
      correctsId: undefined,
      amountKind: "periodPay",
      payFrequency: "irregular",
      effectiveStart: "2026-10-01",
      effectiveEnd: "2026-10-01",
    });
    expect(pay(data)[0]?.annualGrossSalary).toBe(72000);
  });

  it("leaves unsupported rate calculations editable when the pay basis is unavailable", () => {
    const { data, role } = salaryOnly();
    role.payFrequency = "irregular";
    expect(pay(data)[0]?.annualEmployeePension).toBe(4320);
    role.employeePension = {
      arrangement: "netPay",
      basis: "qualifyingEarnings",
      rate: 0.06,
    };
    expect(pay(data)[0]?.annualEmployeePension).toBe(0);
    delete role.grossPay;
    expect(pay(data)[0]?.annualEmployerPension).toBe(0);
    role.grossPay = 72000;
    role.employeePension = {
      arrangement: "reliefAtSource",
      rate: 1,
      basis: "grossPay",
    };
    expect(pay(data)[0]?.annualEmployeePension).toBe(0);
  });

  it("carries the employer rule and pensionable basis into the comparison", () => {
    const { data, role } = salaryOnly();
    role.payFrequency = "weekly";
    role.employeePension = {
      arrangement: "salarySacrifice",
      basis: "grossPay",
      rate: 0.05,
    };
    role.pensionablePay = 53000;
    role.employerPensionPolicy = {
      kind: "matching",
      basis: "pensionable-pay",
      schemeMinimumRateBasisPoints: 0,
      tiers: [
        { employeeRateUpToBasisPoints: 500, matchRatioBasisPoints: 10000 },
      ],
    };
    expect(pay(data)[0]).toMatchObject({
      employeeBasis: "gross-pay",
      pensionPayPeriod: "weekly",
      annualPensionablePayPence: 5300000,
      employerPolicy: role.employerPensionPolicy,
    });
  });
  it("uses the corrected annual salary, take-home and pension rates without recurring pay", () => {
    const { data } = salaryOnly();
    const [alex, sam] = pay(data);
    expect(alex).toMatchObject({
      annualTakeHome: 47300,
      annualGrossSalary: 72000,
      annualEmployeePension: 4320,
      annualEmployerPension: 5760,
      pensionMethod: "salarySacrifice",
      salaryNewerThanTakeHome: false,
    });
    expect(sam).toMatchObject({
      annualTakeHome: 36600,
      annualEmployeePension: 2400,
      annualEmployerPension: 2400,
      pensionMethod: "netPay",
    });
  });

  it("annualises net-only pay and explicit pension amounts without counting a later bonus", () => {
    const { data, role } = salaryOnly();
    delete role.grossPay;
    role.amountKind = "periodPay";
    role.takeHomePay = 3000;
    role.employeePension = {
      arrangement: "reliefAtSource",
      amount: 80,
      basis: "unknown",
    };
    role.employerPension = {
      arrangement: "other",
      amount: 150,
      basis: "unknown",
    };
    data.salaryHistory.push({
      ...role,
      id: "bonus",
      correctsId: undefined,
      payFrequency: "irregular",
      effectiveStart: "2026-09-01",
      takeHomePay: 999,
    });
    expect(pay(data)[0]).toMatchObject({
      annualTakeHome: 36000,
      annualGrossSalary: null,
      annualEmployeePension: 1200,
      annualEmployerPension: 1800,
    });
  });

  it("keeps independent recurring pension flows when only the pay comes from history", () => {
    const data = household();
    data.jobMoveScenarios = [];
    data.recurringFlows = data.recurringFlows.filter(
      ({ id }) => id === "employee",
    );
    expect(pay(data)[0]).toMatchObject({
      annualTakeHome: 47300,
      annualEmployeePension: 2400,
      annualEmployerPension: 5760,
    });
  });

  it("uses the active contribution on gross-only pay and ignores expired and future terms", () => {
    const { data, role } = salaryOnly();
    delete role.takeHomePay;
    role.employeePension = {
      arrangement: "netPay",
      amount: 1800,
      basis: "unknown",
    };
    role.employerPension = {
      arrangement: "other",
      amount: 900,
      basis: "unknown",
      effectiveStart: "2027-01-01",
    };
    expect(pay(data)[0]).toMatchObject({
      annualTakeHome: null,
      annualEmployeePension: 1800,
      annualEmployerPension: 0,
      pensionMethod: "netPay",
    });
    role.employeePension.effectiveEnd = "2026-09-30";
    expect(pay(data)[0]?.annualEmployeePension).toBe(0);
    role.currency = "USD";
    role.takeHomePay = 3000;
    expect(pay(data)[0]?.annualTakeHome).toBeNull();
  });

  it("counts only active employment, applying ownership once in either scope", () => {
    const data = household();
    const [alex, sam] = pay(data);
    expect(alex).toMatchObject({
      annualTakeHome: 36000,
      annualGrossSalary: 72000,
      annualRecordedGrossPay: 54000,
      salaryNewerThanTakeHome: true,
      annualEmployeePension: 2400,
      annualEmployerPension: 3600,
    });
    expect(sam).toMatchObject({
      annualTakeHome: 12000,
      annualRecordedGrossPay: 18000,
      annualEmployerPension: 2400,
    });
    data.household.activeScope = { kind: "member", memberId: "sam" };
    expect(pay(data)).toEqual([sam]);
  });

  it("takes leave from the newest saved current job for this member and employer", () => {
    const data = household();
    const role = data.salaryHistory.find((row) => row.grossPay === 72000);
    const scenario = data.jobMoveScenarios?.[0];
    if (!role || !scenario) throw new Error("Missing demo inputs");
    function saved(
      date: string,
      weeks: number,
      employer: string,
    ): JobMoveScenario {
      if (!scenario) throw new Error("Missing scenario");
      return {
        ...scenario,
        id: date,
        updatedAt: date,
        householdMemberId: "alex",
        currentRole: {
          employer,
          annualTakeHomePay: 36000,
          annualEmployeePensionContribution: 2400,
          annualEmployerPensionContribution: 3600,
          currency: "GBP",
          jurisdiction: "England",
          activeFrom: "2024-01-01",
          activeTo: scenario.transitionDate,
        },
        consultancyComparison: {
          salariedRole: "current",
          salariedWeeksOff: weeks,
          workingDaysPerWeek: 4,
          dayRate: 500,
          annualCosts: 0,
          directorSalary: 12570,
        },
      };
    }
    data.jobMoveScenarios = [
      saved("2026-04-03T00:00:00Z", 7, "Other"),
      saved("2026-04-01T00:00:00Z", 5, role.employer),
      saved("2026-04-02T00:00:00Z", 6, role.employer),
    ];
    for (const item of data.jobMoveScenarios) delete item.householdMemberId;
    const [alex, sam] = pay(data);
    expect(alex).toMatchObject({
      savedDaysOff: 24,
      savedWorkingDaysPerWeek: 4,
    });
    expect(sam?.savedDaysOff).toBeNull();
  });

  it("uses explicit person IDs, ignores expired pension terms and avoids combining separate jobs", () => {
    const data = household();
    const role = data.salaryHistory.find((row) => row.grossPay === 72000);
    if (!role?.employeePension) throw new Error("Missing active role");
    role.person = "alex";
    role.employeePension.effectiveEnd = "2026-09-30";
    data.taxPosition = undefined;
    role.jurisdiction = "Wales";
    expect(pay(data)[0]).toMatchObject({
      pensionMethod: null,
      jurisdiction: "wales",
      annualGrossSalary: 72000,
    });
    data.salaryHistory.push({
      ...role,
      id: "second-role",
      correctsId: undefined,
      source: { kind: "manual" },
      employmentId: "other",
      employer: "Other",
    });
    expect(pay(data)[0]?.annualGrossSalary).toBeNull();
  });

  it("does not assign an unmatched salary record to a member", () => {
    const data = household();
    for (const row of data.salaryHistory) row.person = "Someone else";
    expect(pay(data).map((row) => row.annualGrossSalary)).toEqual([null, null]);
  });
  it("leaves a missing or unconvertible pay basis unavailable", () => {
    const data = household();
    const salary = data.recurringFlows.find((flow) => flow.id === "salary");
    if (!salary) throw new Error("Missing salary");
    delete salary.grossAmount;
    data.jobMoveScenarios = undefined;
    delete data.ownership.recurringFlows.salary;
    expect(pay(data)[0]).toMatchObject({
      annualRecordedGrossPay: null,
      recordedTakeHome: 48000,
    });
    salary.currency = "USD";
    salary.toAccountId = "us-brokerage";
    data.exchangeRateObservations = [];
    expect(pay(data)[0]?.annualTakeHome).toBeNull();
  });
});
