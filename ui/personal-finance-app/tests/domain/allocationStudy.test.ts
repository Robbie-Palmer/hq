// @vitest-environment node
import type { HouseholdPlan } from "finance-portfolio";
import { monthlyFundTax } from "finance-tax-rules/taxable-fund";
import { expect, it, vi } from "vitest";
import {
  type AllocationChoice,
  equivalentSacrifice,
} from "../../domain/allocationStudy";
import { execute } from "../../domain/comparisonTasks";
import { allocateOpeningCash } from "../../domain/savingAllocation";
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

it.each([false, true])(
  "gives a £5,000 opening allocation the same gain as a recorded purchase (mixed fund %s)",
  (mixed) => {
    const { plan } = savingsInput();
    const fund = plan.accounts.find((a) => a.id === "fund");
    if (!fund) throw new Error("No fund");
    fund.balance = 10000;
    fund.fundTax = {
      jurisdiction: "wales",
      taxYear: "2026-27",
      rules: "reviewed",
      incomePence: 6000000,
      retirementIncomePence: 6000000,
      interestPence: 0,
      otherGainsPence: 0,
      otherDividendsPence: 0,
      pooledCostPence: 600000,
      incomeYield: 0,
      positions: mixed
        ? [
            {
              isin: "B",
              amountPence: 750000,
              pooledCostPence: 450000,
              incomeYield: 0,
            },
            {
              isin: "A",
              amountPence: 250000,
              pooledCostPence: 150000,
              incomeYield: 0,
            },
          ]
        : undefined,
    };
    const before = structuredClone(plan);
    const allocation = allocateOpeningCash(
      plan,
      "cash",
      { label: "Fund", accountId: "fund" },
      { cost: 5000, isaRoom: 0, pensionRoom: 0, pension: 0 },
    );
    if (typeof allocation === "string") throw new Error(allocation);
    const updated = allocation.next.accounts.find((a) => a.id === "fund");
    if (!updated?.fundTax) throw new Error("Missing fund tax");
    expect(updated.balance).toBe(15000);
    expect(allocation.next.periods).toEqual(plan.periods);
    expect(plan).toEqual(before);
    const sale = {
      date: "2027-01-05",
      priceIndex: 1,
      accrueIncome: false,
      disposals: 15000,
      closing: 0,
    };
    const reference = monthlyFundTax(
      fund.fundTax,
      plan.retirementDate,
    )({
      ...sale,
      opening: fund.balance,
      purchases: 5000,
    });
    expect(reference.gainPence).toBe(400000);
    expect(
      monthlyFundTax(
        updated.fundTax,
        plan.retirementDate,
      )({
        ...sale,
        opening: updated.balance,
        purchases: 0,
      }),
    ).toEqual(reference);
  },
);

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

it("uses the same ISA room for one-off and monthly deposits without changing the reference", async () => {
  const { plan } = savingsInput();
  const isa = plan.accounts.find((a) => a.id === "isa");
  if (!isa) throw new Error("Missing ISA");
  isa.annualRealReturn = 0.2;
  plan.retirementDate = "2027-04-01";
  plan.work = [
    {
      memberId: "a",
      startDate: plan.startDate,
      annualNetPay: 36000,
      annualPension: 0,
      endDate: plan.retirementDate,
    },
  ];
  const room = { 2026: 500 };
  plan.savingPolicy = {
    cashIds: ["cash"],
    start: plan.startDate,
    budget: 500,
    reserve: 0,
    targets: [{ id: "isa", cost: 500, isa: { owner: "a", room } }],
  };
  const request = { ...choice("isa"), owner: "a", isaRoom: 500 };
  const result = await compare(plan, [request]);
  const opening = result.rows.find((r) => r.id === "isa");
  expect(opening?.displaced).toBe(500);
  expect(opening?.net).toBeGreaterThan(result.baseline.net);
  const without = await compare({ ...plan, savingPolicy: undefined }, [
    request,
  ]);
  expect(opening?.net).toEqual(without.rows.find((r) => r.id === "isa")?.net);
  expect(room[2026]).toBe(500);
  plan.savingPolicy.targets = [
    { id: "p", cost: 100, pension: { memberId: "a", gross: 120 } },
  ];
  const pension = await compare(plan, [
    { ...choice("p"), owner: "a", manualPension: 600 },
  ]);
  expect(pension.skipped[0]).toMatch(/same tax year/);
});
