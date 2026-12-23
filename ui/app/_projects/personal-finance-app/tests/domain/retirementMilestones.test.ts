import { expect, it, vi } from "vitest";
import { execute } from "../../domain/comparisonTasks";
import { stopInput } from "../fixtures/retirementStop";

async function search(input = stopInput(), budgets = { lean: 360, fat: 1800 }) {
  const result = await execute(
    "stop",
    { ...input, budgets },
    new AbortController().signal,
    vi.fn(),
  );
  return result.milestones;
}

it("changes only the retired budget, leaving statement pay and working costs intact", async () => {
  const input = stopInput();
  const ordinary = await execute(
    "stop",
    input,
    new AbortController().signal,
    vi.fn(),
  );
  expect(await search(input)).toEqual({
    lean: "2027-01-31",
    full: "2027-03-01",
    fat: "2027-04-01",
    mortgageFree: null,
    hasMortgage: false,
  });
  expect(ordinary).toEqual({ date: "2027-03-01" });
  expect(input).toEqual(stopInput());
});

it("grows alternative budgets from valuation and keeps a retired statement in the horizon", async () => {
  const input = stopInput();
  input.assumption.annualSpendingChange = 0.12;
  expect(await search(input, { lean: 400, fat: 3600 })).toMatchObject({
    lean: "2027-03-01",
    fat: null,
  });
  input.facts.annualSpending = 0;
  expect(await search(input, { lean: 0, fat: 1200 })).toMatchObject({
    lean: "2027-01-31",
    full: "2027-01-31",
    fat: "2027-03-01",
  });
});

it("can defer higher spending even without earnings", async () => {
  const input = stopInput();
  input.facts.annualNetEmploymentIncome = 0;
  for (const account of input.facts.accounts) account.balance = 350;
  expect(await search(input)).toMatchObject({
    full: "2027-01-31",
    fat: "2027-04-01",
  });
});

it("never funds a bill before payday by changing the retirement budget", async () => {
  const input = stopInput();
  input.facts.plannedFlows = [
    { date: "2027-02-27", accountId: "cash", label: "Bill", amount: -101 },
  ];
  expect(await search(input)).toMatchObject({
    lean: null,
    full: null,
    fat: null,
  });
});

it.each([
  [-1, 1200],
  [1201, 1800],
  [0, 1199],
  [Number.NaN, 1200],
  [0, Infinity],
])("rejects invalid budgets %s and %s", async (lean, fat) => {
  await expect(search(stopInput(), { lean, fat })).rejects.toThrow(
    /annual budgets/,
  );
});

function withLoan(date = "2027-02-10", savings = 500) {
  const input = stopInput();
  for (const account of input.facts.accounts) account.balance = savings;
  addLoan(input, "loan", date);
  return input;
}

function addLoan(
  input: ReturnType<typeof stopInput>,
  id: string,
  date: string,
) {
  input.facts.accounts.push({
    id,
    name: id,
    provider: "Bank",
    assetType: "mortgage",
    liquidity: "illiquid",
    balance: -100,
    expectedAnnualReturn: 0,
  });
  input.facts.mortgagePayments = [
    ...(input.facts.mortgagePayments ?? []),
    { accountId: id, date, principal: 100, interest: 0, fees: 0 },
  ];
}

it("requires the last mortgage to clear before stopping, including mid-month payoffs", async () => {
  const input = withLoan();
  expect(await search(input)).toMatchObject({
    full: "2027-01-31",
    hasMortgage: true,
    mortgageFree: "2027-02-11",
  });
  addLoan(input, "second", "2027-03-31");
  expect((await search(input))?.mortgageFree).toBe("2027-04-01");
});

function withSale(paymentDate: string) {
  const input = withLoan(paymentDate);
  input.facts.accounts.push({
    id: "home",
    name: "Home",
    provider: "Bank",
    assetType: "property",
    liquidity: "illiquid",
    balance: 1000,
    expectedAnnualReturn: 0,
  });
  input.facts.housingReleases = [
    {
      id: "sale",
      date: "2027-02-10",
      grossProceeds: 1000,
      retainedHousingValue: 900,
      fees: 0,
      tax: 0,
      sourcePropertyAccountId: "home",
      destinationAccountId: "cash",
      liabilitySettlements: [{ accountId: "loan", amount: 100 }],
    },
  ];
  return input;
}

it("uses an early sale settlement even when the statement also has a later scheduled payment", async () => {
  expect((await search(withSale("2027-02-28")))?.mortgageFree).toBe(
    "2027-02-11",
  );
});

it("uses the last actual payoff when a sale and another loan's instalment share a statement", async () => {
  const input = withSale("2027-02-28");
  addLoan(input, "second", "2027-02-20");
  expect((await search(input))?.mortgageFree).toBe("2027-02-21");
});

it("ignores a later sale when the mortgage was already repaid", async () => {
  expect((await search(withSale("2027-02-05")))?.mortgageFree).toBe(
    "2027-02-06",
  );
});

it("requires a funded retirement as well as repayment", async () => {
  expect(await search(withLoan("2027-02-28", 100))).toMatchObject({
    full: "2027-04-01",
    mortgageFree: "2027-04-01",
  });
  expect((await search(withLoan("2027-04-30")))?.mortgageFree).toBeNull();
});

it.each([
  { lean: 1200, fat: 1200, savings: 100, total: 3 },
  { lean: 1200, fat: 1800, savings: 100, total: 6 },
  { lean: 360, fat: 1200, savings: 500, total: 9 },
  { lean: 360, fat: 1800, savings: 500, total: 12 },
])(
  "counts only the milestone searches needed for $lean/$fat with $savings saved",
  async ({ lean, fat, savings, total }) => {
    const progress = vi.fn<(done: number, total: number) => void>();
    let time = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => {
      time += 60;
      return time;
    });
    try {
      await execute(
        "stop",
        { ...withLoan("2027-02-28", savings), budgets: { lean, fat } },
        new AbortController().signal,
        progress,
      );
    } finally {
      clock.mockRestore();
    }
    expect(progress).toHaveBeenLastCalledWith(total, total);
    const fractions = progress.mock.calls.map(([done, count]) => done / count);
    expect(fractions).toEqual(fractions.toSorted((a, b) => a - b));
    expect(progress.mock.calls.map(([done]) => done)).toContain(total - 3);
  },
);

it("avoids reporting a zero denominator for an opening snapshot with no statements", async () => {
  const input = stopInput();
  const progress = vi.fn();
  await execute(
    "stop",
    {
      ...input,
      endDate: input.facts.startDate,
      budgets: { lean: 0, fat: 1200 },
    },
    new AbortController().signal,
    progress,
  );
  expect(progress).not.toHaveBeenCalled();
});

it("drops the payoff search when no full-budget stop is funded", async () => {
  const input = withLoan("2027-02-28", 100);
  input.facts.annualNetEmploymentIncome = 0;
  const progress = vi.fn();
  const result = await execute(
    "stop",
    { ...input, budgets: { lean: 1200, fat: 1200 } },
    new AbortController().signal,
    progress,
  );
  expect(result.milestones).toMatchObject({
    full: null,
    mortgageFree: null,
    hasMortgage: true,
  });
  expect(progress).toHaveBeenLastCalledWith(3, 3);
});

it("distinguishes an outstanding mortgage from a plan without debt", async () => {
  const input = withLoan();
  input.facts.mortgagePayments = [];
  expect(await search(input)).toMatchObject({
    hasMortgage: true,
    full: "2027-01-31",
    mortgageFree: null,
  });
  expect(await search(withLoan("2027-02-10", 50))).toMatchObject({
    hasMortgage: true,
    full: null,
    mortgageFree: null,
  });
});
