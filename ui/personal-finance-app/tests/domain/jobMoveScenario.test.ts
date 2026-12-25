import { assert, describe, expect, it } from "vitest";
import {
  AssetTrackerCommandError,
  type AssetTrackerData,
  AssetTrackerDataSchema,
  applyDeleteFutureCashFlow,
  applyDeleteJobMoveScenario,
  applyDeletePlannedExpenditure,
  applyDuplicateJobMoveScenario,
  applySaveJobMoveScenario,
  buildRepository,
  calculateJobMoveCompensation,
  compareJobMoveScenario,
  type EmergencyFundAnalysis,
  type JobMoveScenario,
} from "@/personal-finance-app/domain";

import { replacedPayIds } from "../../domain/jobMoveScenario";

function data(): AssetTrackerData {
  return AssetTrackerDataSchema.parse({
    accounts: [
      {
        id: "current",
        name: "Current account",
        provider: "Bank",
        currency: "GBP",
        assetType: "cash",
        liquidity: "cash",
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
      {
        id: "pension",
        name: "Workplace pension",
        provider: "Pension provider",
        currency: "GBP",
        assetType: "stocks",
        liquidity: "illiquid",
        taxWrapper: "pension",
        accessPolicy: {
          accessibleFromDate: "2026-01-01",
          accessDelayMonths: 0,
          withdrawalFeeRate: 0,
          taxTreatment: { kind: "tax-free" },
          canFundOrdinarySpending: true,
        },
        expectedAnnualReturn: 0,
        createdAt: "2025-01-01",
      },
    ],
    snapshots: [
      { accountId: "current", date: "2026-01-01", balance: 12_000 },
      { accountId: "pension", date: "2026-01-01", balance: 20_000 },
    ],
    recurringFlows: [
      {
        id: "current-salary",
        name: "Current salary",
        toAccountId: "current",
        amount: 3_000,
        grossAmount: 4_000,
        currency: "GBP",
        compensationKind: "takeHomeIncome",
        frequency: "monthly",
        startDate: "2025-01-01",
      },
    ],
    settings: {
      expectedAnnualInflation: 0,
      withdrawalRate: 0.04,
      baseCurrency: "GBP",
      valuationMaxAgeDays: 7,
    },
  });
}

function employedScenario(): JobMoveScenario {
  return {
    id: "new-role",
    name: "New role",
    employmentStatus: "employed",
    transitionDate: "2026-02-01",
    roleStartDate: "2026-03-01",
    employer: "Example Ltd",
    baseGrossPay: 72_000,
    variableGrossPay: 6_000,
    payFrequency: "monthly",
    currency: "GBP",
    jurisdiction: "Ireland",
    employeePensionRate: 0.08,
    employeePensionMethod: "salarySacrifice",
    employeePensionBasis: "grossPay",
    employerPensionRate: 0.1,
    employerPensionBasis: "grossPay",
    annualTakeHomeOverride: 48_000,
    destinationAccountId: "current",
    pensionAccountId: "pension",
    replacedRecurringFlowIds: ["current-salary"],
    currentRole: {
      employer: "Current Ltd",
      annualTakeHomePay: 36_000,
      baseGrossPay: 48_000,
      variableGrossPay: 0,
      annualEmployeePensionContribution: 0,
      annualEmployerPensionContribution: 0,
      currency: "GBP",
      jurisdiction: "England",
      activeFrom: "2025-01-01",
      activeTo: "2026-02-01",
    },
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
  };
}

function comparison(
  scenario: JobMoveScenario,
  emergencyFundAnalysis: EmergencyFundAnalysis | null = null,
  records = data(),
  fiPlanning?: Parameters<typeof compareJobMoveScenario>[0]["fiPlanning"],
) {
  return compareJobMoveScenario({
    repository: buildRepository(records),
    fiPlanning,
    scenario,
    horizonMonths: 12,
    startDate: "2026-01-01",
    annualExpenditure: 12_000,
    annualCurrentExpenditure: 12_000,
    financialIndependenceTarget: 60_000,
    emergencyFundAnalysis,
    baselineCompensation: {
      annualTakeHomeIncome: 36_000,
      annualEmployeePensionContribution: 0,
      annualEmployerPensionContribution: 0,
    },
  });
}

describe("job-move scenarios", () => {
  it.each([
    [0, "2026-03-01"],
    [3, "2026-04-01"],
  ] as const)(
    "respects the Lifetime ISA age boundary and %i months of delay",
    (accessDelayMonths, firstDate) => {
      const records = data();
      const [member] = records.household.members;
      const [current] = records.accounts;
      assert.isDefined(member);
      assert.isDefined(current);
      member.birthMonth = "1966-03";
      records.accounts.push({
        ...current,
        id: "lifetime",
        name: "Lifetime",
        taxWrapper: "lifetime-isa",
        accessPolicy: { accessDelayMonths, withdrawalFeeRate: 0 },
      });
      records.snapshots.push({
        accountId: "lifetime",
        date: "2026-01-01",
        balance: 1500,
      });
      const { timeline } = comparison(
        employedScenario(),
        null,
        AssetTrackerDataSchema.parse(records),
      );
      expect(timeline[0]?.date).toBe("2026-02-01");
      for (const { date, baseline, scenario } of timeline) {
        for (const path of [baseline, scenario]) {
          expect(
            path.totalBalance - path.accessibleRetirementCapital,
          ).toBeCloseTo(date < firstDate ? 1500 : 0);
        }
      }
    },
  );

  it("uses an explicit take-home fallback and keeps its reason", () => {
    const result = calculateJobMoveCompensation(employedScenario());

    expect(result.annualTakeHomePay).toBe(48_000);
    expect(result.annualEmployeePensionContribution).toBe(6_240);
    expect(result.annualEmployerPensionContribution).toBe(7_800);
    expect(result.calculation).toEqual({
      kind: "manual-override",
      reasons: [
        "The jurisdiction is not covered by the reviewed UK salary rules.",
      ],
    });
  });

  it("uses the shared reviewed tax rules when they cover the offer", () => {
    const result = calculateJobMoveCompensation({
      ...employedScenario(),
      roleStartDate: "2026-10-01",
      jurisdiction: "England",
      annualTakeHomeOverride: undefined,
    });

    expect(result.calculation).toMatchObject({
      kind: "tax-derived",
      taxYear: "2026-27",
    });
    expect(result.annualTakeHomePay).toBeGreaterThan(0);
    expect(result.annualTakeHomePay).toBeLessThan(78_000);
  });

  it("uses the same qualifying-earnings calculator for a bonus offer", () => {
    const result = calculateJobMoveCompensation({
      ...employedScenario(),
      roleStartDate: "2026-10-01",
      jurisdiction: "England",
      baseGrossPay: 24_000,
      variableGrossPay: 6_000,
      employeePensionRate: 0.05,
      employeePensionBasis: "qualifyingEarnings",
      employerPensionRate: 0.03,
      employerPensionBasis: "qualifyingEarnings",
      variablePayPensionTreatment: "singlePayment",
      annualTakeHomeOverride: undefined,
    });

    expect(result).toMatchObject({
      annualEmployeePensionContribution: 997.45,
      annualEmployerPensionContribution: 598.47,
      annualProviderPensionTaxRelief: 0,
      calculation: { kind: "tax-derived" },
    });
  });

  it("supports explicit pension amounts and employer matching policies", () => {
    const fixed = calculateJobMoveCompensation({
      ...employedScenario(),
      annualEmployeePensionOverride: 4_000,
      annualEmployerPensionOverride: 6_000,
    });
    const matched = calculateJobMoveCompensation({
      ...employedScenario(),
      employeePensionRate: 0.05,
      employerPensionPolicy: {
        kind: "matching",
        basis: "gross-pay",
        tiers: [
          {
            employeeRateUpToBasisPoints: 300,
            matchRatioBasisPoints: 10_000,
          },
          {
            employeeRateUpToBasisPoints: 500,
            matchRatioBasisPoints: 5_000,
          },
        ],
        schemeMinimumRateBasisPoints: 0,
        maximumRateBasisPoints: 350,
      },
    });

    expect(fixed).toMatchObject({
      annualEmployeePensionContribution: 4_000,
      annualEmployerPensionContribution: 6_000,
    });
    expect(matched.annualEmployerPensionContribution).toBe(2_730);
  });

  it("keeps relief-at-source provider relief separate in a job forecast", () => {
    const result = calculateJobMoveCompensation({
      ...employedScenario(),
      roleStartDate: "2026-10-01",
      jurisdiction: "England",
      baseGrossPay: 60_000,
      variableGrossPay: 0,
      employeePensionRate: 0.05,
      employeePensionMethod: "reliefAtSource",
      employerPensionRate: 0,
      annualTakeHomeOverride: undefined,
    });

    expect(result).toMatchObject({
      annualEmployeePensionContribution: 3_000,
      annualEmployerPensionContribution: 0,
      annualProviderPensionTaxRelief: 600,
      annualFurtherPensionTaxRelief: 600,
      calculation: { kind: "tax-derived" },
    });
  });

  it("keeps employer NI sharing separate from the contractual pension", () => {
    const result = calculateJobMoveCompensation({
      ...employedScenario(),
      roleStartDate: "2026-10-01",
      jurisdiction: "England",
      annualEmployerNationalInsuranceSaving: 900,
      annualEmployerNationalInsuranceSavingContribution: 450,
      annualTakeHomeOverride: undefined,
    });

    expect(result).toMatchObject({
      annualContractualEmployerPensionContribution: 7_800,
      annualEmployerPensionContribution: 8_250,
      annualEmployerNationalInsuranceSaving: 900,
      annualEmployerNationalInsuranceSavingContribution: 450,
    });
  });

  it("applies employee NI to the period containing a bonus", () => {
    const scenario = {
      ...employedScenario(),
      roleStartDate: "2026-10-01",
      jurisdiction: "England",
      baseGrossPay: 36_000,
      variableGrossPay: 24_000,
      employeePensionRate: 0,
      employerPensionRate: 0,
      annualTakeHomeOverride: undefined,
    };
    const singlePayment = calculateJobMoveCompensation({
      ...scenario,
      variablePayPensionTreatment: "singlePayment",
    });
    const spreadEvenly = calculateJobMoveCompensation({
      ...scenario,
      variablePayPensionTreatment: "spreadEvenly",
    });

    expect(singlePayment.annualTakeHomePay).toBeGreaterThan(
      spreadEvenly.annualTakeHomePay,
    );
  });

  it("refuses to apply a rate when the scheme basis is unknown", () => {
    expect(() =>
      calculateJobMoveCompensation({
        ...employedScenario(),
        employeePensionBasis: undefined,
      }),
    ).toThrow("employee contribution rule is unknown");
  });

  it("compares a role with an employment gap against unchanged baseline flows", () => {
    const result = comparison(employedScenario());
    const horizon = result.timeline.at(-1);

    expect(horizon?.scenario.totalBalance).toBeGreaterThan(
      horizon?.baseline.totalBalance ?? Number.POSITIVE_INFINITY,
    );
    expect(result.compensation).toMatchObject({
      baselineAnnualTakeHomePay: 36_000,
      scenarioAnnualTakeHomePay: 48_000,
      scenarioAnnualEmployeePensionContribution: 6_240,
      scenarioAnnualEmployerPensionContribution: 7_800,
    });
    expect(horizon?.scenario.accessibleRetirementCapital).toBeGreaterThan(0);
    expect(horizon?.scenario.pensionCapital).toBeGreaterThan(20_000);
  });

  it("compares FI beyond the selected chart horizon using each job path", () => {
    const scenario = {
      ...employedScenario(),
      annualTakeHomeOverride: 18_000,
      employeePensionRate: 0,
      employerPensionRate: 0,
    };
    const short = comparison(scenario);
    const result = comparison(scenario, null, data(), {
      expectedRealReturn: 0,
      mortgageCashFlow: null,
      retirementDate: "2038-01-01",
    });

    expect(result.timeline).toEqual(short.timeline);
    expect(result.forecast?.timeline.at(-1)?.date).toBe("2056-02-01");
    expect(result.forecast?.timeline.slice(0, result.timeline.length)).toEqual(
      result.timeline,
    );
    expect(result.fiComparison).toEqual({
      throughDate: "2056-02-01",
      retirementDate: "2038-01-01",
      currentPath: {
        fullFiDate: "2027-03-01",
        coastFiDate: "2027-03-01",
        fundingGapDate: null,
      },
      jobScenario: {
        fullFiDate: "2030-12-01",
        coastFiDate: "2030-12-01",
        fundingGapDate: null,
      },
    });
  });

  it("reserves an unpaid job-specific cost only on the path that incurs it", () => {
    const repository = buildRepository(
      AssetTrackerDataSchema.parse({
        ...data(),
        futureCashFlows: [
          {
            id: "relocation",
            name: "Moving",
            kind: "commitment",
            status: "active",
            changeability: "fixed",
            refundable: false,
            labels: [],
            currency: "GBP",
            stages: [
              {
                id: "move",
                direction: "payment",
                fromAccountId: "current",
                dueDate: "2028-02-01",
                amount: 8_000,
                actuals: [],
              },
            ],
          },
        ],
      }),
    );
    const result = compareJobMoveScenario({
      repository,
      scenario: {
        ...employedScenario(),
        includedFutureCashFlowIds: ["relocation"],
      },
      startDate: "2026-01-01",
      horizonMonths: 12,
      annualExpenditure: 12_000,
      annualCurrentExpenditure: 12_000,
      financialIndependenceTarget: 60_000,
      emergencyFundAnalysis: null,
      baselineCompensation: null,
      fiPlanning: {
        expectedRealReturn: 0,
        mortgageCashFlow: null,
        retirementDate: "2038-01-01",
      },
    });
    expect(result.fiComparison?.currentPath.coastFiDate).toBe("2027-03-01");
    // The move is due after both dates, but £8k takes two extra months to save.
    expect(result.fiComparison?.jobScenario.coastFiDate).toBe("2026-11-01");
  });

  function jobLoss() {
    const unemployed: JobMoveScenario = {
      ...employedScenario(),
      id: "unemployed",
      name: "Leave work",
      employmentStatus: "unemployed",
      roleStartDate: undefined,
      employer: undefined,
      baseGrossPay: 0,
      variableGrossPay: 0,
      employeePensionRate: 0,
      employerPensionRate: 0,
      annualTakeHomeOverride: undefined,
      destinationAccountId: undefined,
      pensionAccountId: undefined,
    };
    return unemployed;
  }

  it("records the loss of FI before borrowing starts after a job loss", () => {
    const records = data();
    records.snapshots = [
      { accountId: "current", date: "2026-01-01", balance: 61_000 },
    ];
    const result = comparison(jobLoss(), null, records, {
      expectedRealReturn: 0,
      mortgageCashFlow: null,
    });
    expect(result.fiComparison?.currentPath.fullFiDate).toBe("2026-02-01");
    expect(result.fiComparison?.jobScenario.fullFiDate).toBeNull();
    expect(result.fiComparison?.jobScenario.fundingGapDate).toBe("2031-03-01");
    expect(result.forecast?.milestones).toContainEqual(
      expect.objectContaining({ kind: "fi-target-lost", date: "2026-03-01" }),
    );
  });

  it("keeps pension access assumptions separate between new households", () => {
    const [member] = data().household.members;
    assert.isDefined(member);
    member.birthMonth = "1966-03";
    expect(data().household.members[0]?.birthMonth).toBeUndefined();
  });

  it("deducts each uncovered month from FI capital while leaving the locked pension intact", () => {
    const locked = data();
    const pension = locked.accounts.find((a) => a.id === "pension");
    if (!pension) throw Error("Missing pension");
    pension.accessPolicy = undefined;
    const forecast = compareJobMoveScenario({
      repository: buildRepository(locked),
      scenario: jobLoss(),
      emergencyFundAnalysis: null,
      horizonMonths: 36,
      startDate: "2026-01-01",
      annualExpenditure: 12_000,
      annualCurrentExpenditure: 12_000,
      financialIndependenceTarget: 60_000,
      baselineCompensation: {
        annualTakeHomeIncome: 36_000,
        annualEmployeePensionContribution: 0,
        annualEmployerPensionContribution: 0,
      },
    });
    const end = forecast.timeline.at(-1);

    expect(end?.scenario).toMatchObject({
      liquidBalance: 0,
      pensionCapital: 20_000,
    });
    expect(end?.baseline.shortfallDebt).toBe(0);
    const monthlyRate = 1.07 ** (1 / 12) - 1;
    const debt = (1000 * ((1 + monthlyRate) ** 25 - 1)) / monthlyRate;
    expect(end?.scenario.shortfallDebt).toBeCloseTo(debt, 2);
    expect(end?.scenario.fiCapital).toBeCloseTo(20_000 - debt, 2);
    expect(end?.scenario.totalBalance).toBeCloseTo(20_000 - debt, 2);
  });

  it("keeps a manual net redundancy receipt inside its selected path", () => {
    const withRedundancy = AssetTrackerDataSchema.parse({
      ...data(),
      futureCashFlows: [
        {
          id: "redundancy-cash",
          name: "Employer-confirmed net redundancy cash",
          kind: "commitment",
          status: "active",
          changeability: "fixed",
          refundable: false,
          labels: ["redundancy"],
          currency: "GBP",
          stages: [
            {
              id: "redundancy-cash-stage",
              direction: "receipt",
              toAccountId: "current",
              dueDate: "2026-02-15",
              amount: 10_000,
              actuals: [],
            },
          ],
        },
      ],
    });
    const scenario = {
      ...employedScenario(),
      employmentStatus: "unemployed" as const,
      roleStartDate: undefined,
      employer: undefined,
      baseGrossPay: 0,
      variableGrossPay: 0,
      employeePensionRate: 0,
      employerPensionRate: 0,
      annualTakeHomeOverride: undefined,
      destinationAccountId: undefined,
      pensionAccountId: undefined,
      includedFutureCashFlowIds: ["redundancy-cash"],
    };
    const result = compareJobMoveScenario({
      repository: buildRepository(withRedundancy),
      scenario,
      horizonMonths: 12,
      startDate: "2026-01-01",
      annualExpenditure: 12_000,
      annualCurrentExpenditure: 12_000,
      financialIndependenceTarget: null,
      emergencyFundAnalysis: null,
      baselineCompensation: null,
    });
    const afterPayment = result.timeline.find(
      ({ date }) => date === "2026-03-01",
    );

    expect(afterPayment?.scenario.totalBalance).toBe(
      (afterPayment?.baseline.totalBalance ?? 0) + 4_000,
    );
  });

  it("keeps path events isolated across multiple job offers", () => {
    const input = AssetTrackerDataSchema.parse({
      ...data(),
      futureCashFlows: [
        {
          id: "offer-a-signing-bonus",
          name: "Offer A signing bonus",
          kind: "commitment",
          status: "active",
          changeability: "fixed",
          refundable: false,
          labels: [],
          currency: "GBP",
          stages: [
            {
              id: "offer-a-signing-bonus-stage",
              direction: "receipt",
              toAccountId: "current",
              dueDate: "2026-03-15",
              amount: 5_000,
              actuals: [],
            },
          ],
        },
      ],
      jobMoveScenarios: [
        {
          ...employedScenario(),
          includedFutureCashFlowIds: ["offer-a-signing-bonus"],
        },
        { ...employedScenario(), id: "offer-b", name: "Offer B" },
      ],
    });
    const repository = buildRepository(input);
    const compare = (scenario: JobMoveScenario) =>
      compareJobMoveScenario({
        repository,
        scenario,
        horizonMonths: 12,
        startDate: "2026-01-01",
        annualExpenditure: 12_000,
        annualCurrentExpenditure: 12_000,
        financialIndependenceTarget: null,
        emergencyFundAnalysis: null,
        baselineCompensation: null,
      });
    const offerA = compare(repository.jobMoveScenarios[0] as JobMoveScenario);
    const offerB = compare(repository.jobMoveScenarios[1] as JobMoveScenario);

    expect(offerA.timeline.at(-1)?.scenario.totalBalance).toBeGreaterThan(
      offerB.timeline.at(-1)?.scenario.totalBalance ?? Number.POSITIVE_INFINITY,
    );
    expect(offerA.timeline.at(-1)?.baseline.totalBalance).toBe(
      offerB.timeline.at(-1)?.baseline.totalBalance,
    );
  });

  it("removes deleted future cash flows from saved paths", () => {
    const withSelectedFlow = AssetTrackerDataSchema.parse({
      ...data(),
      plannedExpenditures: [
        {
          id: "redundancy-cash",
          name: "Employer-confirmed net redundancy cash",
          amount: 10_000,
          date: "2026-02-15",
          fromAccountId: "current",
        },
      ],
      futureCashFlows: [
        {
          id: "redundancy-cash",
          name: "Employer-confirmed net redundancy cash",
          kind: "commitment",
          status: "active",
          changeability: "fixed",
          refundable: false,
          labels: ["redundancy"],
          currency: "GBP",
          stages: [
            {
              id: "redundancy-cash-stage",
              direction: "receipt",
              toAccountId: "current",
              dueDate: "2026-02-15",
              amount: 10_000,
              actuals: [],
            },
          ],
        },
      ],
      jobMoveScenarios: [
        {
          ...employedScenario(),
          includedFutureCashFlowIds: ["redundancy-cash"],
        },
      ],
    });

    const withoutFlow = applyDeleteFutureCashFlow(withSelectedFlow, {
      id: "redundancy-cash",
    });
    const withoutExpenditure = applyDeletePlannedExpenditure(withSelectedFlow, {
      id: "redundancy-cash",
    });

    expect(
      withoutFlow.jobMoveScenarios?.[0]?.includedFutureCashFlowIds,
    ).toEqual([]);
    expect(
      withoutExpenditure.jobMoveScenarios?.[0]?.includedFutureCashFlowIds,
    ).toEqual([]);
    expect(() => buildRepository(withoutFlow)).not.toThrow();
    expect(() => buildRepository(withoutExpenditure)).not.toThrow();
  });

  it("distinguishes immediate re-employment, a long gap, and no later job", () => {
    const immediate = comparison({
      ...employedScenario(),
      roleStartDate: "2026-02-01",
    });
    const longGap = comparison({
      ...employedScenario(),
      roleStartDate: "2026-11-01",
    });
    const noLaterJob = comparison({
      ...employedScenario(),
      employmentStatus: "unemployed",
      roleStartDate: undefined,
      employer: undefined,
      baseGrossPay: 0,
      variableGrossPay: 0,
      employeePensionRate: 0,
      employerPensionRate: 0,
      annualTakeHomeOverride: undefined,
      destinationAccountId: undefined,
      pensionAccountId: undefined,
    });

    expect(immediate.timeline.at(-1)?.scenario.totalBalance).toBeGreaterThan(
      longGap.timeline.at(-1)?.scenario.totalBalance ??
        Number.POSITIVE_INFINITY,
    );
    expect(longGap.timeline.at(-1)?.scenario.totalBalance).toBeGreaterThan(
      noLaterJob.timeline.at(-1)?.scenario.totalBalance ??
        Number.POSITIVE_INFINITY,
    );
  });

  it("starts the selected horizon when current income stops", () => {
    const scenario = {
      ...employedScenario(),
      transitionDate: "2027-01-01",
      roleStartDate: "2027-01-01",
    };
    const result = comparison(scenario);

    expect(result.timeline[0]?.date).toBe("2027-01-01");
    expect(result.timeline.at(-1)?.date).toBe("2028-01-01");
    expect(result.timeline).toHaveLength(13);
    expect(result.milestones.slice(0, 2)).toMatchObject([
      { date: "2027-01-01", kind: "income-stops" },
      { date: "2027-01-01", kind: "new-role-starts" },
    ]);
  });

  it("models unemployment by ending selected current-role flows", () => {
    const unemployed: JobMoveScenario = {
      ...employedScenario(),
      id: "unemployed",
      name: "Leave work",
      employmentStatus: "unemployed",
      roleStartDate: undefined,
      employer: undefined,
      baseGrossPay: 0,
      variableGrossPay: 0,
      employeePensionRate: 0,
      employerPensionRate: 0,
      annualTakeHomeOverride: undefined,
      destinationAccountId: undefined,
      pensionAccountId: undefined,
    };
    const result = comparison(unemployed);
    const horizon = result.timeline.at(-1);

    expect(result.calculation).toEqual({ kind: "not-applicable" });
    expect(result.compensation.scenarioAnnualTakeHomePay).toBe(0);
    expect(horizon?.scenario.liquidMonths).toBeLessThan(
      horizon?.baseline.liquidMonths ?? Number.NEGATIVE_INFINITY,
    );
    expect(horizon?.scenario.totalBalance).toBeLessThan(
      horizon?.baseline.totalBalance ?? Number.NEGATIVE_INFINITY,
    );
  });

  it("does not subtract more current-role compensation than the baseline", () => {
    const currentRole = employedScenario().currentRole;
    if (currentRole == null) throw new Error("Expected current-role facts");
    const unemployed: JobMoveScenario = {
      ...employedScenario(),
      employmentStatus: "unemployed",
      roleStartDate: undefined,
      employer: undefined,
      baseGrossPay: 0,
      variableGrossPay: 0,
      employeePensionRate: 0,
      employerPensionRate: 0,
      annualTakeHomeOverride: undefined,
      destinationAccountId: undefined,
      pensionAccountId: undefined,
      currentRole: {
        ...currentRole,
        annualTakeHomePay: 50_000,
        annualEmployeePensionContribution: 1_000,
        annualEmployerPensionContribution: 2_000,
      },
    };

    expect(comparison(unemployed).compensation).toMatchObject({
      scenarioAnnualTakeHomePay: 0,
      scenarioAnnualEmployeePensionContribution: 0,
      scenarioAnnualEmployerPensionContribution: 0,
    });
  });

  it("keeps another household member's income in a job-loss scenario", () => {
    const householdData = AssetTrackerDataSchema.parse({
      ...data(),
      household: {
        members: [
          { id: "primary", displayName: "Alex" },
          { id: "partner", displayName: "Sam" },
        ],
        activeScope: { kind: "household" },
      },
      recurringFlows: [
        ...data().recurringFlows,
        {
          id: "partner-salary",
          name: "Partner salary",
          toAccountId: "current",
          amount: 2_500,
          currency: "GBP",
          compensationKind: "takeHomeIncome",
          frequency: "monthly",
          startDate: "2025-01-01",
        },
      ],
      ownership: {
        ...data().ownership,
        recurringFlows: {
          "current-salary": { kind: "personal", memberId: "primary" },
          "partner-salary": { kind: "personal", memberId: "partner" },
        },
      },
    });
    const scenario: JobMoveScenario = {
      ...employedScenario(),
      id: "primary-job-loss",
      name: "Alex loses job",
      householdMemberId: "primary",
      employmentStatus: "unemployed",
      roleStartDate: undefined,
      employer: undefined,
      baseGrossPay: 0,
      variableGrossPay: 0,
      employeePensionRate: 0,
      employerPensionRate: 0,
      annualTakeHomeOverride: undefined,
      destinationAccountId: undefined,
      pensionAccountId: undefined,
    };
    const result = compareJobMoveScenario({
      repository: buildRepository(householdData),
      scenario,
      horizonMonths: 12,
      startDate: "2026-01-01",
      annualExpenditure: 24_000,
      annualCurrentExpenditure: 24_000,
      financialIndependenceTarget: null,
      emergencyFundAnalysis: null,
      baselineCompensation: {
        annualTakeHomeIncome: 66_000,
        annualEmployeePensionContribution: 0,
        annualEmployerPensionContribution: 0,
      },
    });

    expect(result.compensation.scenarioAnnualTakeHomePay).toBe(30_000);
  });

  it("tracks configured emergency-fund accounts throughout the forecast", () => {
    const emergencyFundAnalysis: EmergencyFundAnalysis = {
      monthlyEssentialNeed: 1_000,
      accessibleFunds: 12_000,
      accessibleCoverageMonths: 12,
      sources: [
        {
          accountId: "current",
          accountName: "Current account",
          included: true,
          exclusionReason: null,
          balance: 12_000,
          effectiveBalance: 12_000,
          protectedBalance: null,
          policy: {
            accountId: "current",
            included: true,
            kind: "cash",
            accessDelayDays: 0,
            capitalRiskRate: 0,
            withdrawalFee: 0,
            protectionGroup: "Bank",
          },
        },
      ],
      selectedDecisionCosts: 0,
      unconvertedDecisionCostIds: [],
      policyTargets: [],
      currentResults: [],
      policyResults: [],
    };
    const result = comparison(employedScenario(), emergencyFundAnalysis);
    const horizon = result.timeline.at(-1);

    expect(horizon?.baseline.emergencyFundMonths).not.toBeNull();
    expect(horizon?.scenario.emergencyFundBalance).not.toBeNull();
  });

  it("creates, edits, duplicates, and deletes without touching salary history", () => {
    const original = data();
    const saved = applySaveJobMoveScenario(
      original,
      { scenario: employedScenario() },
      "2026-01-02T00:00:00Z",
    );
    const scenario = saved.jobMoveScenarios?.[0];
    if (scenario == null) throw new Error("Expected saved scenario");
    const edited = applySaveJobMoveScenario(
      saved,
      {
        id: scenario.id,
        scenario: { ...scenario, name: "Edited role" },
      },
      "2026-01-03T00:00:00Z",
    );
    const duplicated = applyDuplicateJobMoveScenario(
      edited,
      { id: scenario.id },
      "2026-01-04T00:00:00Z",
    );
    const removed = applyDeleteJobMoveScenario(duplicated, { id: scenario.id });

    expect(edited.jobMoveScenarios?.[0]?.name).toBe("Edited role");
    expect(duplicated.jobMoveScenarios).toHaveLength(2);
    expect(removed.jobMoveScenarios).toHaveLength(1);
    expect(removed.salaryHistory).toEqual(original.salaryHistory);
  });

  it("reports an unknown selected future cash flow with its specific code", () => {
    let failure: unknown;
    try {
      applySaveJobMoveScenario(
        data(),
        {
          scenario: {
            ...employedScenario(),
            includedFutureCashFlowIds: ["missing-flow"],
          },
        },
        "2026-01-02T00:00:00Z",
      );
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AssetTrackerCommandError);
    expect(failure).toMatchObject({ code: "FUTURE_CASH_FLOW_NOT_FOUND" });
  });
});

it("does not forecast pay into a missing destination", () => {
  const result = comparison({
    ...employedScenario(),
    destinationAccountId: "removed",
  });
  expect(result.warnings[0]).toMatch(/destination account/);
  expect(result.timeline).toEqual([]);
});

it("does not project job loss when an offer cannot be valued", () => {
  const offer = { ...employedScenario(), currency: "USD" as const };
  const result = comparison(offer, null, data(), {
    expectedRealReturn: 0,
    mortgageCashFlow: null,
  });
  expect(result.warnings.join(" ")).toMatch(/USD offer could not be converted/);
  expect(result.forecast?.timeline).toEqual([]);
  expect(result.forecast?.milestones).toEqual([]);
  expect(result.financialIndependenceDates.scenario).toBeNull();
  expect(result.fiComparison).toBeUndefined();
});

it("reduces the job FI target on the instalment date only for completed rows", () => {
  const scenario = { ...employedScenario(), transitionDate: "2026-01-01" };
  const records = data();
  records.accounts.push({
    id: "mortgage",
    name: "Mortgage",
    provider: "Bank",
    currency: "GBP",
    assetType: "mortgage",
    createdAt: "2025-01-01",
    expectedAnnualReturn: 0,
    mortgageTerms: {
      firstPaymentDate: "2026-01-01",
      remainingTermMonths: 2,
      fees: [],
      overpayments: [],
      termChanges: [],
    },
  });
  records.snapshots.push({
    accountId: "mortgage",
    date: "2026-01-01",
    balance: -2000,
  });
  const result = comparison(scenario, null, records, {
    expectedRealReturn: 0,
    mortgageCashFlow: null,
    mortgageReserve: 2000,
    mortgagePaymentsInTodaysMoney: [
      { date: "2026-01-01", amount: 1000 },
      { date: "2026-02-01", amount: 1000 },
    ],
  });
  expect(result.timeline[0]).toMatchObject({
    date: "2026-01-01",
    fiTarget: 60000,
  });
  expect(result.timeline[1]).toMatchObject({
    date: "2026-02-01",
    fiTarget: 58000,
    scenario: { fiCapital: 29000 },
  });
});

it("replaces pay that started after the valuation but is in current compensation", () => {
  const repository = buildRepository(data());
  const flow = repository.recurringFlows[0];
  assert(flow);
  flow.startDate = "2026-01-15";
  const result = compareJobMoveScenario({
    repository,
    scenario: { ...employedScenario(), currentRole: undefined },
    horizonMonths: 12,
    startDate: "2026-01-01",
    compensationDate: "2026-01-20",
    annualExpenditure: 12000,
    annualCurrentExpenditure: 12000,
    financialIndependenceTarget: 60000,
    emergencyFundAnalysis: null,
    baselineCompensation: {
      annualTakeHomeIncome: 36000,
      annualEmployeePensionContribution: 0,
      annualEmployerPensionContribution: 0,
    },
  });
  expect(result.compensation.scenarioAnnualTakeHomePay).toBe(48000);
});

it("ends only the moving member's projected payroll without persisting synthetic ids", () => {
  const repository = buildRepository(data());
  const flow = repository.recurringFlows[0];
  assert(flow);
  for (const memberId of ["a", "b"])
    repository.recurringFlows.push({
      ...flow,
      id: memberId,
      projection: { kind: "payroll", method: "net-pay", memberId },
    });
  const scenario = { ...employedScenario(), householdMemberId: "b" };
  expect([...replacedPayIds(repository, scenario)]).toEqual([
    "current-salary",
    "b",
  ]);
  expect(scenario.replacedRecurringFlowIds).toEqual(["current-salary"]);
});
