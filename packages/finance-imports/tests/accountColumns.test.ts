import { expect, it } from "vitest";
import {
  balanceColumns,
  mapHistory,
  checkSheetTotals,
  pastedPaydays,
  previewPaydays,
  reviewBalances,
  suggestAccounts,
} from "finance-imports";

const sheet = pastedPaydays(
  "Date\tCurrent\tJoint\tCard\tPension\tTotal Cash\tIncrease\t% to FI\tMax Deposit\tTotal\n01/03/2023\t1600\t0\t-100\t\t1500\t\t0\t90\t1500\n24/03/2023\t1050\t0\t-150\t\t900\t\t1\t80\t900",
);
const accounts = ["Current", "Joint", "Card", "Pension"].map((name) => ({
  id: name.toLowerCase(),
  name,
  createdAt: "2023-03-01",
  snapshots: [],
  currency: "GBP" as const,
}));

it("keeps signed balances, omits derived fields and leaves joint and blank series unmapped", () => {
  const columns = balanceColumns(sheet);
  expect(columns.map((c) => c.label)).toEqual(accounts.map((a) => a.name));
  const mapping = suggestAccounts(columns, accounts);
  expect(mapping).toEqual({ 1: "current", 3: "card" });
  const review = reviewBalances(columns, mapping, accounts);
  expect(review.balances.map((b) => b.balance)).toEqual([1600, 1050, -100, -150]);
  expect(reviewBalances(columns, { 1: "current", 2: "current" }, accounts).errors).toHaveLength(1);
  expect(
    reviewBalances(
      columns,
      mapping,
      accounts.map((a) => ({ ...a, createdAt: "2023-03-02" })),
    ).errors,
  ).toHaveLength(2);
});
it("checks the preceding period without moving income, reusing stale snapshots or dropping negative spending", () => {
  const pay = pastedPaydays(
    "Date\tSalary After Tax & Pension\tExpenditure\n25/03/2023\t1100\t600\n25/04/2023\t1100\t-24",
  );
  expect(mapHistory(pay).rows).toEqual([
    { date: "2023-03-25", value: 1100 },
    { date: "2023-04-25", value: 1100 },
  ]);
  const result = previewPaydays(sheet, pay);
  expect(result?.[0]).toMatchObject({
    from: "2023-03-01",
    to: "2023-03-24",
    delta: 600,
    matched: true,
  });
  expect(result?.[1]).toEqual({
    date: "2023-04-25",
    value: 1100,
    expenditure: -24,
  });
});
it.each([
  "Date\tJoint\n01/03/2023\t-125.50\n24/03/2023\t0",
  "Account\t01/03/2023\t24/03/2023\nJoint\t-125.50\t0",
])("converts a shared series once in either orientation (%#)", (text) => {
  const columns = balanceColumns(pastedPaydays(text));
  const choices = { 1: "joint" };
  expect(reviewBalances(columns, choices, accounts, {}).errors).toHaveLength(1);
  const full = reviewBalances(columns, choices, accounts, { joint: 1 });
  expect(full.balances.map((r) => r.balance)).toEqual([-125.5, 0]);
  const half = reviewBalances(columns, choices, accounts, { joint: 0.5 });
  expect(half.balances.map((r) => r.balance)).toEqual([-251, 0]);
});

it("converts by date before detecting corrections and blocks dates with no member share", () => {
  const columns = balanceColumns(pastedPaydays("Date,Joint\n01/03/2023,50\n24/03/2023,50"));
  const choices = { 1: "joint" };
  const prior = [{
    id: "joint",
    name: "Joint",
    createdAt: "2023-03-01",
    snapshots: [{ date: "2023-03-01", balance: 50 }, { date: "2023-03-24", balance: 90 }],
  }];
  const review = reviewBalances(columns, choices, prior, (_, date) => date === "2023-03-01" ? 1 : 0.5);
  expect(review).toMatchObject({
    balances: [{ accountId: "joint", date: "2023-03-24", balance: 100 }],
    corrections: 1,
    errors: [],
  });
  expect(reviewBalances(columns, choices, prior, () => 0).errors).toEqual([
    "The selected member has no share of Joint on 2023-03-01.",
  ]);
});

it("checks replacement permission only for changed balances", () => {
  const columns = balanceColumns(pastedPaydays("Date,Current\n01/03/2023,50\n10/03/2023,60\n24/03/2023,75"));
  const prior = [{
    id: "current",
    name: "Current",
    createdAt: "2023-03-01",
    snapshots: [{ date: "2023-03-01", balance: 50 }, { date: "2023-03-24", balance: 90 }],
    canReplace: () => false,
  }];
  const review = reviewBalances(columns, { 1: "current" }, prior);
  expect(review.errors).toEqual([expect.stringContaining("different ownership on 2023-03-24")]);
  expect(review.corrections).toBe(0);
  expect(review.balances).toEqual([{ accountId: "current", date: "2023-03-10", balance: 60 }]);
});

it("offers a balancing amount only for a single invalid cell and skips incomplete rows", () => {
  const layout = pastedPaydays(
    "Date,Cash,Joint,Total\n01/01/2025,12,xx,21.52\n02/01/2025,10,,20\n03/01/2025,-2,3,1",
  );
  const columns = balanceColumns(layout);
  expect(checkSheetTotals(layout, columns)).toMatchObject({
    matched: 1,
    skipped: 1,
    differences: [{ column: "Joint", row: 0, index: 2, difference: 9.52 }],
  });
  expect(columns[1]?.issues).toHaveLength(1);
});
