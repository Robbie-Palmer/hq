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

function switchPlan() {
  const input = stopInput();
  input.facts.plannedRetirementDate = input.endDate;
  return input;
}

async function switches(
  input = switchPlan(),
  barista = 600,
  progress = vi.fn(),
) {
  const result = await execute(
    "stop",
    { ...input, budgets: { lean: 1200, fat: 1200, barista } },
    new AbortController().signal,
    progress,
  );
  return result.milestones?.switches;
}

it("keeps full pay through the statement before the change and stops both jobs on retirement", async () => {
  const input = switchPlan();
  const progress = vi.fn();
  expect(await switches(input, 600, progress)).toEqual({
    coast: "2027-01-31",
    barista: "2027-03-01",
  });
  expect(progress).toHaveBeenLastCalledWith(7, 7);
  expect(input).toEqual(switchPlan());
  expect((await switches(input, 0))?.barista).toBe("2027-03-01");
  input.facts.plannedRetirementDate = "2027-03-31";
  expect(await switches(input, 1200)).toEqual({ coast: null, barista: null });
  input.facts.plannedRetirementDate = "2027-04-01";
  expect(await switches(input, 1200)).toEqual({
    coast: "2027-01-31",
    barista: "2027-01-31",
  });
});

it("requires a working statement and a retirement date within the horizon", async () => {
  const input = switchPlan();
  for (const date of ["2027-01-31", "2027-02-28", "2027-05-01"]) {
    input.facts.plannedRetirementDate = date;
    expect(await switches(input)).toBeUndefined();
  }
  input.facts.plannedRetirementDate = "2027-02-28";
  input.facts.openingSnapshot = false;
  expect(await switches(input, 3600)).toEqual({
    coast: null,
    barista: "2027-01-31",
  });
});

it.each([-1, Number.NaN, Infinity])(
  "rejects invalid Barista pay %s",
  async (pay) => {
    await expect(switches(switchPlan(), pay)).rejects.toThrow(/take-home pay/);
  },
);

it("uses other income, keeps one-off costs and never spends a later paycheck early", async () => {
  const input = switchPlan();
  input.facts.delayedIncomeAnnual = 600;
  input.facts.delayedIncomeStartDate = "2027-02-28";
  input.facts.plannedFlows = [
    { date: "2027-02-28", label: "Bill", accountId: "cash", amount: -101 },
  ];
  expect(await switches(input, 1200)).toEqual({
    coast: "2027-01-31",
    barista: "2027-01-31",
  });
  input.facts.plannedFlows = [
    { date: "2027-02-27", label: "Bill", accountId: "cash", amount: -101 },
  ];
  expect(await switches(input, 1200)).toEqual({ coast: null, barista: null });
});

it("matches only instalments before retirement, even on a later statement", async () => {
  const input = withLoan("2027-04-14", 100);
  input.facts.plannedRetirementDate = "2027-04-15";
  expect(await switches(input, 1200)).toEqual({
    coast: "2027-01-31",
    barista: "2027-03-01",
  });
  input.facts.plannedRetirementDate = "2027-04-14";
  expect((await switches(input))?.coast).toBe("2027-03-01");
});

it("does not credit an instalment that was cleared by a sale", async () => {
  const input = withSale("2027-02-28");
  input.facts.plannedRetirementDate = input.endDate;
  input.facts.plannedFlows = [
    { date: "2027-03-01", accountId: "cash", label: "Bill", amount: -401 },
  ];
  expect((await switches(input))?.coast).toBe("2027-03-01");
});

it("removes both pension contributions at the switch and preserves earlier deposits", async () => {
  const input = switchPlan();
  input.facts.accounts.push({
    id: "pot",
    name: "Pension",
    provider: "Provider",
    assetType: "stocks",
    taxWrapper: "pension",
    liquidity: "illiquid",
    expectedAnnualReturn: 0,
    balance: 0,
    accessPolicy: {
      accessibleFromDate: "2027-04-30",
      accessDelayMonths: 0,
      withdrawalFeeRate: 0,
      taxTreatment: { kind: "tax-free" },
      canFundOrdinarySpending: true,
    },
  });
  input.facts.withdrawalOrder.push("pot");
  input.facts.contributionPlans = [
    { accountId: "pot", annualEmployeeGross: 600, annualEmployer: 600 },
  ];
  input.facts.annualNetEmploymentIncome = 1200;
  for (const account of input.facts.accounts) account.balance = 0;
  expect(await switches(input, 1200)).toEqual({
    coast: "2027-03-01",
    barista: "2027-03-01",
  });
});

it("keeps pay rises anchored to the valuation when changing jobs after one payday", async () => {
  const input = switchPlan();
  input.endDate = "2028-02-29";
  input.facts.plannedRetirementDate = input.endDate;
  input.assumption.annualInflation = 1;
  input.assumption.annualSpendingChange = -0.5;
  // The first full paycheck covers the bill. The January pay rise covers
  // the final statement after retirement, even for a March switch.
  input.facts.plannedFlows = [
    { date: "2027-02-28", accountId: "cash", label: "Repair", amount: -200 },
  ];
  expect(await switches(input, 1200)).toEqual({
    coast: "2027-04-01",
    barista: "2027-03-01",
  });
});

it("tracks rising living costs during Coast without covering retired spending", async () => {
  const input = switchPlan();
  input.assumption.annualSpendingChange = 0.12;
  for (const account of input.facts.accounts) account.balance = 102;
  expect(await switches(input, 1200)).toEqual({
    coast: "2027-01-31",
    barista: "2027-03-01",
  });
});
