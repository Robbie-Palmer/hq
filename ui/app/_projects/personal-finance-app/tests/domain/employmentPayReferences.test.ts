import { describe, expect, it } from "vitest";
import {
  type AssetTrackerData,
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

describe("employment pay references", () => {
  it("counts only active employment, applying ownership once in either scope", () => {
    const data = household();
    const [alex, sam] = pay(data);
    expect(alex).toMatchObject({
      annualTakeHome: 36000,
      annualGrossSalary: 72000,
      annualRecordedGrossPay: 54000,
      salaryNewerThanTakeHome: true,
      annualEmployeePension: 2400,
      annualPension: 6000,
    });
    expect(sam).toMatchObject({
      annualTakeHome: 12000,
      annualRecordedGrossPay: 18000,
      annualPension: 0,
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
      annualTakeHome: 48000,
    });
    salary.currency = "USD";
    salary.toAccountId = "us-brokerage";
    data.exchangeRateObservations = [];
    expect(pay(data)[0]?.annualTakeHome).toBeNull();
  });
});
