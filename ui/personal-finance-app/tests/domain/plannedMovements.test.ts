import { expect, it } from "vitest";
import { FutureCashFlowSchema } from "../../domain/futureCashFlow";
import { plannedMovements } from "../../domain/plannedMovements";

it("uses only outstanding commitments and selected estimates in the forecast currency after valuation", () => {
  const start = "2027-01-01";
  const commitment = FutureCashFlowSchema.parse({
    id: "build",
    name: "Build",
    kind: "commitment",
    currency: "GBP",
    stages: [
      { id: "deposit", dueDate: start, fromAccountId: "bank", amount: 200 },
      {
        id: "materials",
        dueDate: "2027-01-05",
        fromAccountId: "bank",
        amount: 150,
        actuals: [
          { id: "paid", date: start, direction: "payment", amount: 50 },
        ],
      },
      {
        id: "labour",
        dueDate: "2027-01-07",
        fromAccountId: "bank",
        amount: 60,
        actuals: [
          { id: "settled", date: start, direction: "payment", amount: 60 },
        ],
      },
    ],
  });
  const decision = FutureCashFlowSchema.parse({
    id: "grant",
    kind: "decision",
    name: "Grant",
    status: "selected",
    currency: "GBP",
    stages: [
      {
        id: "grant-1",
        direction: "receipt",
        toAccountId: "savings",
        expectedDate: "2027-01-06",
        minimumAmount: 10,
        expectedAmount: 30,
        maximumAmount: 50,
      },
    ],
  });
  const records = [
    decision,
    commitment,
    FutureCashFlowSchema.parse({
      ...commitment,
      id: "cancelled",
      status: "cancelled",
    }),
    FutureCashFlowSchema.parse({ ...commitment, id: "usd", currency: "USD" }),
    FutureCashFlowSchema.parse({
      ...decision,
      id: "optional",
      status: "considering",
    }),
  ];
  expect(plannedMovements(records, "GBP", start)).toEqual([
    { label: "Build", date: "2027-01-05", accountId: "bank", amount: -100 },
    { label: "Grant", date: "2027-01-06", accountId: "savings", amount: 30 },
  ]);
});
