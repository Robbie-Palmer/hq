// @vitest-environment node
import type { HouseholdPlan } from "finance-portfolio";
import { expect, it, vi } from "vitest";
import {
  type AllocationChoice,
  equivalentSacrifice,
} from "../../domain/allocationStudy";
import { execute } from "../../domain/comparisonTasks";
import { sacrificeQuote } from "../../domain/savingTradeoffs";
import { loan, savingsInput } from "../fixtures/saving";

const choice = (id: string): AllocationChoice => ({
  id,
  name: id,
  isaIds: ["isa", "lisa"],
  pensionIds: ["p", "other"],
});
function compare(
  plan: HouseholdPlan,
  choices: AllocationChoice[],
  cost = 500,
  signal = new AbortController().signal,
) {
  return execute(
    "allocations",
    { plan, choices, cost, earliest: plan.startDate, source: "cash" },
    signal,
    vi.fn(),
  );
}

it("compares the same spendable cash with two locked pensions and keeps the earlier bill unfunded", async () => {
  const { plan } = savingsInput();
  const pot = plan.accounts.find((a) => a.id === "p");
  if (!pot) throw new Error("No pension");
  pot.accessibleFrom = "2040-01-01";
  plan.accounts.push({ ...pot, id: "other" });
  plan.work = [
    {
      memberId: "a",
      startDate: plan.startDate,
      endDate: plan.retirementDate,
      annualNetPay: 60000,
      annualPension: 1200,
      pensionAccountId: "p",
    },
  ];
  plan.periods[0]?.flows.unshift({
    date: "2026-12-10",
    label: "Tuition",
    amount: -8500,
  });
  const before = structuredClone(plan);
  const result = await compare(
    plan,
    [
      { ...choice("p"), manualPension: 3000 },
      { ...choice("other"), manualPension: 2500 },
    ],
    2000,
  );
  expect(result.rows[0]?.name).toBe("Keep cash");
  expect(result.baseline.firstGap).toBeUndefined();
  expect(result.rows.find((r) => r.id === "p")).toMatchObject({
    fi: null,
    locked: 3500,
    firstGap: "2027-01-05",
  });
  expect(result.rows.find((r) => r.id === "other")).toMatchObject({
    fi: null,
    locked: 3000,
    firstGap: "2027-01-05",
  });
  expect(plan).toEqual(before);
});

it("keeps ISA deposits within confirmed and recorded room for one owner", async () => {
  const { plan } = savingsInput();
  const isa = plan.accounts.find((a) => a.id === "isa");
  if (!isa) throw new Error("No ISA");
  plan.accounts.push({ ...isa, id: "lisa" }, { ...isa, id: "partner" });
  for (const accountId of ["lisa", "partner"])
    plan.periods[0]?.flows.unshift({
      date: "2027-01-01",
      label: accountId,
      amount: 150,
      accountId,
    });
  const run = (isaRoom: number, isaUsedPence: number) =>
    compare(plan, [{ ...choice("isa"), isaRoom, isaUsedPence }]);
  expect((await run(650, 1935000)).rows).toHaveLength(2);
  expect((await run(650, 1935001)).skipped).toEqual([
    "isa · ISA allowance exceeded",
  ]);
  expect((await run(649.99, 0)).skipped).toEqual([
    "isa · ISA allowance exceeded",
  ]);
});

it("reserves ISA deposits in the allocation year even when retirement search starts earlier", async () => {
  const { plan } = savingsInput();
  plan.periods[0]?.flows.unshift({
    date: "2027-01-01",
    label: "Subscription",
    amount: 150,
    accountId: "isa",
  });
  const result = await execute(
    "allocations",
    {
      plan,
      choices: [{ ...choice("isa"), isaRoom: 600 }],
      cost: 500,
      earliest: "2026-04-05",
      source: "cash",
    },
    new AbortController().signal,
    vi.fn(),
  );
  expect(result.skipped).toEqual(["isa · ISA allowance exceeded"]);
});

it("prices an equal pension contribution with the recorded match and other planned deposits", async () => {
  const { plan, offer } = savingsInput();
  offer.employerMatch = 0.5;
  const quote = sacrificeQuote(offer, 1000);
  if (!quote) throw new Error("Expected quote");
  const pension = { ...choice("p"), offer };
  const result = await compare(plan, [pension], quote.cost);
  expect(result.rows.find((r) => r.id === "p")?.amount).toBeCloseTo(1500, 1);
  expect(equivalentSacrifice(offer, offer.gross)).toBeUndefined();
  plan.periods[0]?.flows.unshift({
    date: "2026-12-20",
    label: "Top up",
    amount: 54000,
    accountId: "p",
  });
  expect((await compare(plan, [pension], quote.cost)).skipped).toEqual([
    "p · Pension allowance exceeded",
  ]);
  expect(
    (
      await compare(plan, [
        { ...pension, offer: { ...offer, gross: 1000, employee: 1000 } },
      ])
    ).skipped[0],
  ).toMatch(/salary sacrifice/);
});

it("recasts the mortgage on its due dates and explains excluded choices", async () => {
  const { plan } = savingsInput();
  const result = await compare(plan, [
    { ...choice("home"), loan },
    choice("p"),
    choice("isa"),
    choice("fund"),
    choice("missing"),
  ]);
  expect(result.rows.find((r) => r.id === "home")?.net).toBeCloseTo(
    result.baseline.net + 30,
  );
  expect(result.skipped).toEqual([
    "p · Enter confirmed gross contribution",
    "isa · Enter unused ISA allowance",
    "fund · Link a taxable fund first",
    "missing · No matching account",
  ]);
  await expect(compare(plan, [], 500, AbortSignal.abort())).rejects.toThrow();
});

it.each([0, -1, 0.003, Number.NaN, Number.POSITIVE_INFINITY])(
  "rejects a cash budget of %s before comparing allocations",
  async (cost) => {
    await expect(compare(savingsInput().plan, [], cost)).rejects.toThrow(
      /pounds and pence/,
    );
  },
);
