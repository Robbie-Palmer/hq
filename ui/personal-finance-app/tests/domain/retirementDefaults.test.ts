import { expect, it } from "vitest";
import type { RecurringFlow } from "../../domain/recurringFlow";
import {
  includedMortgageSpending,
  retirementDefaults,
  retirementPayments,
  retirementReceipts,
} from "../../domain/retirementDefaults";

const date = "2026-03-31";
function receipt(
  id: string,
  overrides: Partial<RecurringFlow> = {},
): RecurringFlow {
  return {
    id,
    name: id,
    toAccountId: "cash",
    amount: 100,
    currency: "GBP",
    frequency: "monthly",
    compensationKind: "takeHomeIncome",
    startDate: "2026-01-01",
    ...overrides,
  };
}

it("uses receipts in the plan currency for open accounts and keeps ended payments for identification", () => {
  const receipts = retirementReceipts({
    baseCurrency: "GBP",
    accountDetails: [
      { id: "cash", isOpen: true, currency: "GBP" },
      { id: "old", isOpen: false, currency: "GBP" },
      { id: "foreign", isOpen: true, currency: "EUR" },
    ],
    recurringFlows: [
      receipt("ended", { endDate: "2026-03-30" }),
      receipt("closed", { toAccountId: "old" }),
      receipt("foreign", { toAccountId: "foreign" }),
      receipt("converted", {
        currency: "USD",
        conversion: {
          provider: "Bank",
          received: { currency: "GBP", amount: 120 },
        },
      }),
      receipt("outward", {
        conversion: {
          provider: "Bank",
          received: { currency: "EUR", amount: 80 },
        },
      }),
      receipt("outgoing", {
        toAccountId: undefined,
        fromAccountId: "cash",
        compensationKind: undefined,
      }),
    ],
  });
  expect(receipts.map((f) => f.id)).toEqual(["ended", "converted"]);
  expect(
    retirementDefaults(date, 16500, receipts).annualNetEmploymentIncome,
  ).toBe(1440);
});

it("annualises active income and pension receipts separately even without spending history", () => {
  const defaults = retirementDefaults(date, null, [
    receipt("salary", { startDate: date, amount: 3200 }),
    receipt("side", {
      endDate: date,
      compensationKind: "sideIncome",
      frequency: "weekly",
      amount: 10.15,
    }),
    receipt("work", {
      compensationKind: "employeePension",
      frequency: "quarterly",
      amount: 401,
    }),
    receipt("match", {
      compensationKind: "employerPension",
      frequency: "yearly",
      amount: 1750,
    }),
    receipt("future", { startDate: "2026-04-01" }),
    receipt("other", { compensationKind: undefined }),
  ]);
  expect(defaults).toEqual({
    startDate: date,
    annualNetEmploymentIncome: 38927.8,
    annualSpending: 0,
    annualEmployeePensionContribution: 1604,
    annualEmployerPensionContribution: 1750,
  });
});

it("reports only active pension payments when destinations are missing", () => {
  const missing = receipt("Missing destination", {
    compensationKind: "employeePension",
    toAccountId: undefined,
  });
  const ended = receipt("Ended", {
    compensationKind: "employerPension",
    endDate: "2026-03-30",
  });
  expect(retirementPayments([], [missing, ended], date)).toEqual({
    recurringFlows: [],
    excluded: [missing.name],
  });
});

it("limits the mortgage offset to the principal and costs included in a saved budget", () => {
  const mortgages = [
    {
      accountId: "first",
      annualRequiredCashFlow: 260,
      annualPrincipal: 200,
      payments: [],
    },
    {
      accountId: "second",
      annualRequiredCashFlow: 300,
      annualPrincipal: 300,
      payments: [],
    },
  ];
  const basis = {
    kind: "manual" as const,
    baselineId: "saved",
    currency: "GBP",
    version: 1,
    effectiveDate: date,
    annualEssentialSpending: 1000,
    annualDiscretionarySpending: 400,
    annualDebtCashFlow: 100,
  };
  const credit = [
    {
      accountId: "credit",
      annualPrincipal: 1200,
      annualRequiredCashFlow: 1198.8,
      payments: [],
    },
  ];
  expect(
    includedMortgageSpending(credit, { ...basis, annualDebtCashFlow: 0 }),
  ).toBe(0);
  expect(
    includedMortgageSpending(credit, { ...basis, annualDebtCashFlow: 1200 }),
  ).toBe(1198.8);
  expect(includedMortgageSpending(mortgages)).toBe(560);
  expect(includedMortgageSpending(mortgages, basis)).toBe(160);
  expect(
    includedMortgageSpending(mortgages, { ...basis, annualDebtCashFlow: 800 }),
  ).toBe(560);
  expect(
    includedMortgageSpending(mortgages, {
      ...basis,
      annualDebtCashFlow: null,
      annualEssentialSpending: null,
      annualDiscretionarySpending: null,
    }),
  ).toBe(0);
});
