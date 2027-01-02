export function financeSessionFixture() {
  const householdId = "30000000-0000-4000-8000-000000000001";
  const meta = { revision: 1, role: "owner" };
  const projection = {
    revision: 1,
    accounts: {
      ...meta,
      accounts: [],
      members: [{ id: "primary", displayName: "Me" }],
    },
    balances: { ...meta, balances: [] },
    capitalFlows: { ...meta, flows: [] },
    hmrc: { ...meta, labels: [], observations: [] },
    income: { ...meta, income: [] },
    planning: {
      revision: 1,
      decisionRecords: [],
      mortgageScenarios: [],
      foreignExchangeDecisions: [],
      jobMoveScenarios: [],
      futureCashFlows: [],
      planningCases: [],
      householdScenarios: [],
      savingScenarios: [],
      fundScenarios: [],
      emergencyFundPlans: [],
      forecastAssumptionSets: [],
      spendingBaselines: [],
    },
    recurringFlows: { ...meta, recurringFlows: [] },
    salary: { ...meta, records: [] },
    settings: {
      ...meta,
      settings: {
        baseCurrency: "GBP",
        expectedAnnualInflation: 0.025,
        targetIsReal: false,
        targetNetWorth: null,
        valuationMaxAgeDays: 7,
        version: 1,
        withdrawalRate: 0.04,
      },
    },
    transfers: { ...meta, transfers: [] },
  };
  return { projection, householdId, meta };
}
