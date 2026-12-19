import { HmrcMoneySchema } from "../src/currency";
import { expect, it } from "vitest";
import { balanceRecordSchema, capitalFlowRecordSchema, createHouseholdContract, recurringFlowDefinitionSchema } from "../src/householdProjection";
import { PositionSchema, runningBalances } from "../src/positions";

it("rejects a mixed revision with the exact path to each inconsistent section", () => {
  const { householdProjectionSchema } = createHouseholdContract();
  const header = { revision: 4, role: "owner" };
  const household = {
    revision: 4,
    accounts: { ...header, accounts: [] },
    balances: { ...header, balances: [] },
    capitalFlows: { ...header, flows: [] },
    income: { ...header, income: [] },
    hmrc: { ...header, observations: [], labels: [] },
    planning: {
      revision: 4,
      futureCashFlows: [],
      planningCases: [],
      decisionRecords: [],
      mortgageScenarios: [],
      emergencyFundPlans: [],
      forecastAssumptionSets: [],
      spendingBaselines: [],
      foreignExchangeDecisions: [],
      jobMoveScenarios: [],
    },
    recurringFlows: { ...header, recurringFlows: [] },
    salary: { ...header, records: [] },
    transfers: { ...header, transfers: [] },
    settings: {
      ...header,
      settings: {
        baseCurrency: "GBP",
        expectedAnnualInflation: 0.02,
        targetIsReal: true,
        targetNetWorth: null,
        valuationMaxAgeDays: 30,
        version: 1,
        withdrawalRate: 0.04,
      },
    },
  };
  expect(householdProjectionSchema.parse(household)).toEqual(household);
  const mixed = householdProjectionSchema.safeParse({
    ...household,
    balances: { ...household.balances, revision: 3 },
    positions: { revision: 5, positions: [] },
  });
  expect(mixed.error?.issues.map((issue) => issue.path)).toEqual(
    expect.arrayContaining([
      ["balances", "revision"],
      ["positions", "revision"],
    ]),
  );
});

const income = {
  name: "Pay",
  currency: "GBP",
  startDate: "2025-01-01",
  frequency: "monthly",
  amount: 2000,
  toAccountId: "bank",
  compensationKind: "takeHomeIncome",
  grossAmount: 2500,
};
const conversion = {
  provider: "Bank",
  fee: { amount: 1, currency: "GBP" },
  received: { currency: "EUR", amount: 2300 },
};
const formula = { kind: "minimumPayment", percentOfBalance: 0.05, floor: 10 };

it("accepts external pay, a converted receipt and a monthly payment formula", () => {
  for (const flow of [
    income,
    { ...income, conversion },
    { ...income, amount: undefined, formula, compensationKind: undefined, grossAmount: undefined },
  ]) {
    expect(recurringFlowDefinitionSchema.safeParse(flow).success).toBe(true);
  }
});
it.each([
  [{ toAccountId: undefined }, "source or a destination"],
  [{ fromAccountId: "bank" }, "must differ"],
  [{ grossAmount: 1900 }, "Gross amount"],
  [{ fromAccountId: "broker" }, "Compensation"],
  [{ formula }, "either a fixed amount"],
  [{ formula, frequency: "weekly" }, "monthly frequency"],
  [{ endDate: "2024-12-31" }, "precedes"],
  [{ conversion, formula }, "Formula payments"],
  [{ conversion, toAccountId: undefined }, "needs a destination"],
  [
    { conversion: { ...conversion, received: { amount: 10, currency: "GBP" } } },
    "different currency",
  ],
  [{ conversion: { ...conversion, fee: { amount: 1, currency: "EUR" } } }, "sent currency"],
] as const)("reports the cause of an invalid recurring flow %j", (patch, message) => {
  const result = recurringFlowDefinitionSchema.safeParse({ ...income, ...patch });
  expect(result.error?.issues.some((issue) => issue.message.includes(message))).toBe(true);
});

it("keeps an observed loan balance distinct from subsequent payments", () => {
  const balance = { kind: "balance", date: "2025-01-01", amountPence: 10000 };
  const advance = { kind: "advance", date: "2025-01-02", amountPence: 2000, transferKey: "t" };
  const repayment = { kind: "repayment", date: "2025-02-01", amountPence: 12000 };
  const loan = {
    positionId: crypto.randomUUID(),
    kind: "loan",
    name: "Loan",
    creditor: "one",
    debtor: "two",
    entries: [balance, advance, repayment],
  };
  expect(runningBalances(PositionSchema.parse(loan).entries).map((row) => row.outstanding)).toEqual(
    [10000, 12000, 0],
  );
  for (const entries of [
    [balance, balance],
    [advance, balance],
    [balance, repayment],
    [advance, advance],
    [{ ...advance, accountKey: "current" }],
    [{ ...balance, transferKey: "t" }],
  ]) {
    expect(PositionSchema.safeParse({ ...loan, entries }).success).toBe(false);
  }
});

it("validates reported amounts without rounding fractional pence", () => {
  for (const amount of [0, 0.29, 12345.67]) {
    expect(HmrcMoneySchema.parse(amount)).toBe(amount);
  }
  for (const amount of [-0.01, 1.001, Number.MAX_SAFE_INTEGER]) {
    expect(HmrcMoneySchema.safeParse(amount).success).toBe(false);
  }
});

it.each([NaN, Infinity, -Infinity])("rejects non-finite balances and capital flows (%s)", (value) => {
  expect(balanceRecordSchema.shape.balance.safeParse(value).success).toBe(false);
  expect(capitalFlowRecordSchema.shape.amount.safeParse(value).success).toBe(false);
});
