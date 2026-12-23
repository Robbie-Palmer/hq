import { type PlanAccount, projectHousehold } from "finance-portfolio";
import { expect, it, vi } from "vitest";
import { execute } from "../../domain/comparisonTasks";
import { type Allocation, allocateCash } from "../../domain/savingAllocation";
import {
  applySavingPath,
  type PathInput,
  savingYears,
} from "../../domain/savingPaths";
import { atTarget, firstSavingDate, savingPlan } from "../../domain/savingPlan";
import { sacrificeQuote } from "../../domain/savingTradeoffs";
import { stopInput } from "../fixtures/retirementStop";
import { loan, savingsForecast, savingsInput } from "../fixtures/saving";

function account(input: PathInput, kind: PlanAccount["kind"]) {
  const target = input.accounts.find((a) => a.kind === kind);
  if (!target) throw new Error("Missing target");
  return target;
}
function trial(input: PathInput, kind: PlanAccount["kind"]) {
  const result = applySavingPath(
    input,
    savingYears(input),
    account(input, kind),
  );
  if (typeof result === "string") throw new Error(result);
  return result;
}

it("groups the actual statement paydays around 6 April and stops before retirement", () => {
  const input = savingsInput();
  const years = savingYears(input);
  expect(years.map((y) => [y.year, y.dates, y.extra])).toEqual([
    ["2026-27", ["2027-01-05", "2027-02-05", "2027-03-05", "2027-04-05"], 400],
    ["2027-28", ["2027-05-05"], 100],
  ]);
  input.scenario.isaUsed = 500;
  input.scenario.pensionPaid = 1000;
  input.plan.periods[0]?.flows.push({
    date: "2027-01-01",
    accountId: "isa",
    label: "Transfer",
    amount: 450,
  });
  const first = savingYears(input)[0];
  expect(first?.isaRoom).toBeCloseTo(20000 - 500 - 450 - (first?.cost ?? 0), 2);
  expect(first?.pensionRoom).toBeCloseTo(60000 - 1000 - 5000 / 3 - 400, 2);
});

it("counts receipts into personal pensions outside the trial destinations", () => {
  const forecast = savingsForecast();
  const pensions = ["old", "partner"].map(
    (id) =>
      ({
        id,
        name: id,
        provider: "Fund",
        assetType: "stocks",
        taxWrapper: "pension",
        expectedAnnualReturn: 0,
        balance: 0,
        liquidity: "illiquid",
      }) as const,
  );
  forecast.facts.accounts = [...forecast.facts.accounts, ...pensions];
  forecast.facts.plannedFlows = pensions.map(({ id }) => ({
    accountId: id,
    date: "2027-02-01",
    amount: 500,
    label: "Pension top-up",
  }));
  const input = savingsInput();
  input.plan = savingPlan(forecast, new Set(["p", "old"]));
  expect(input.plan.pensionIds).toEqual(["p"]);
  expect(savingYears(input)[0]?.pensionRoom).toBe(54100);
});

it("matches only the extra tier and redirects the cost once, to the penny", () => {
  const input = savingsInput();
  input.scenario.tiers = [
    { employeeRateUpToBasisPoints: 600, matchRatioBasisPoints: 10000 },
  ];
  input.scenario.annualExtra = 1200.17;
  const years = savingYears(input);
  expect(years[0]?.pension).toBe(600.06);
  for (const kind of ["isa", "pension", "taxable"] as const) {
    const path = atTarget(trial(input, kind));
    const dates = path.periods.slice(0, 4);
    const cost = dates.reduce((n, p) => n + 3000 - (p.netIncome ?? 0), 0);
    expect(cost).toBeCloseTo(years[0]?.cost ?? 0, 6);
    const payments = dates.flatMap((p) =>
      p.flows.filter((f) => f.label === "Additional savings"),
    );
    expect(payments.reduce((n, f) => n + f.amount, 0)).toBeCloseTo(
      kind === "pension" ? 600.06 : cost,
      6,
    );
    expect(path.periods[5]).toMatchObject({ netIncome: 0, flows: [] });
    expect(projectHousehold(path).at(-1)?.shortfall).toBe(0);
  }
  expect(input.plan).toEqual(savingsInput().plan);
});

it("keeps earlier bills on their due date and charges interest on the reduced principal", () => {
  const input = savingsInput();
  const trialPlan = atTarget(trial(input, "debt"));
  const rows = projectHousehold(trialPlan).filter((r) => !r.openingSnapshot);
  const cost = (savingYears(input)[0]?.cost ?? 0) / 4;
  expect(rows[0]?.interest).toBe(20);
  expect(rows[0]?.balances.home).toBeCloseTo(-1000 + cost, 2);
  expect(rows[1]?.interest).toBeCloseTo((1000 - cost) / 100, 2);
  expect(rows[1]?.balances.home).toBe(0);
  expect(rows[2]?.instalments ?? 0).toBe(0);
  expect(
    rows[0]?.ledger.movements
      .filter((m) => m.kind === "instalment")
      .map((m) => m.date),
  ).toEqual(["2027-01-02", "2027-01-05"]);
});

it("compares the current plan against eligible accounts, skips blocked paths and honours cancellation", async () => {
  const input = savingsInput();
  input.scenario.isaUsed = 20000;
  input.scenario.pensionPaid = 60000;
  input.cappedLoans.add("home");
  const progress = vi.fn();
  const controller = new AbortController();
  const result = await execute("monthly", input, controller.signal, progress);
  expect(result.rows.map((row) => row.label)).toEqual(["Current plan", "Fund"]);
  expect(result.unavailable).toEqual([
    expect.stringMatching(/ISA allowance/),
    expect.stringMatching(/Pension allowance/),
    expect.stringMatching(/early repayment/),
  ]);
  expect(progress).toHaveBeenCalledWith(5, 5);
  controller.abort();
  await expect(
    execute("monthly", input, controller.signal, vi.fn()),
  ).rejects.toThrow();
});

it("guards stale allowances, invalid dates, impossible sacrifices and missing pay", () => {
  const input = savingsInput();
  const check = (patch: Partial<PathInput["scenario"]>) => () =>
    savingYears({ ...input, scenario: { ...input.scenario, ...patch } });
  expect(check({ allowanceDate: "2026-12-04" })).toThrow(/Refresh/);
  expect(check({ allowanceDate: "2025-12-05" })).toThrow(/Refresh/);
  expect(check({ retirementDate: "2028-02-01" })).toThrow(/retirement month/);
  expect(check({ startDate: "2027-05-06" })).toThrow(/future pay/);
  expect(check({ annualExtra: 60000 })).toThrow(/gross salary/);
  expect(check({ annualExtra: 0.01 })).toThrow(/sacrifice amount/);
  input.plan.working.forEach((p) => {
    p.netIncome = 0;
  });
  expect(() => trial(input, "isa")).toThrow(/take-home/);
});

it("switches income only after each payday and keeps a retired statement", async () => {
  const plan = savingPlan(stopInput());
  expect(await firstSavingDate(plan, vi.fn())).toBe("2027-03-01");
  expect(await firstSavingDate(plan, vi.fn(), true)).toBeNull();
  expect(await firstSavingDate(plan, vi.fn(), false, "2027-03-21")).toBe(
    "2027-03-21",
  );
  plan.working = plan.periods;
  expect(await firstSavingDate(plan, vi.fn())).toBeNull();
});

function allocation(): Allocation {
  const { offer, plan } = savingsInput();
  const quote = sacrificeQuote(offer, 1000);
  if (!quote) throw new Error("Missing quote");
  return {
    plan,
    cashId: "cash",
    quote,
    choices: [
      { label: "Missing" },
      { label: "ISA", accountId: "isa" },
      { label: "Pension", accountId: "p" },
      { label: "Home loan", accountId: "home", loan },
    ],
  };
}

it("uses equal opening cash for each one-off alternative and recasts only the selected loan", async () => {
  const input = allocation();
  const result = await execute(
    "saving",
    input,
    new AbortController().signal,
    vi.fn(),
  );
  expect(result.map((r) => r.value)).toMatchObject([
    "No matching account",
    { amount: input.quote.cost },
    { amount: 1000 },
    { amount: input.quote.cost, debt: 0 },
  ]);
  const trial = allocateCash(input, { label: "Loan", accountId: "home", loan });
  if (typeof trial === "string") throw new Error(trial);
  expect(trial.next.accounts[0]?.balance).toBe(10000 - input.quote.cost);
  expect(trial.next.periods[0]?.flows[0]).toMatchObject({
    date: "2027-01-02",
    principal: (2000 - input.quote.cost) / 2,
  });
  expect(input).toEqual(allocation());
});

it("rejects unavailable cash, excess subscriptions and reserved mortgage allowance", () => {
  const input = allocation();
  const price = (accountId: string) =>
    allocateCash(input, { label: "Trial", accountId });
  input.quote.isaRoom = 0;
  input.quote.pensionRoom = -1;
  expect(price("isa")).toMatch(/ISA allowance/);
  expect(price("p")).toMatch(/Pension allowance/);
  expect(price("home")).toMatch(/terms missing/);
  const capped = {
    ...loan,
    mortgageTerms: {
      ...loan.mortgageTerms,
      overpayments: [{ date: "2026-12-29", amount: 900 }],
      overpaymentAllowance: { amount: 1000, chargeRate: 0.1 },
    },
  };
  const repay = () =>
    allocateCash(input, { label: "Loan", accountId: "home", loan: capped });
  expect(repay()).toMatch(/penalty-free/);
  input.quote.cost = 3000;
  expect(repay()).toMatch(/outstanding/);
  input.quote.cost = 20000;
  expect(repay()).toMatch(/available cash/);
});

it("keeps the shock off the last working statement even if retirement falls later that month", () => {
  const input = savingsInput();
  input.plan.retirementDate = "2027-05-06";
  const target = atTarget(input.plan);
  expect(target.retirementDate).toBe("2027-06-05");
  expect(target.periods[4]?.netIncome).toBe(3000);
  expect(target.periods[5]?.netIncome).toBe(0);
});

it("retains valuation-day mortgage bills and declines unsupported monthly schedules", () => {
  const input = allocation();
  const sameDay = {
    ...loan,
    mortgageTerms: {
      ...loan.mortgageTerms,
      firstPaymentDate: input.plan.startDate,
    },
  };
  const result = allocateCash(input, {
    label: "Home",
    accountId: "home",
    loan: sameDay,
  });
  if (typeof result === "string") throw new Error(result);
  expect(result.next.periods[0]?.flows.map((f) => f.date)).toEqual([
    "2026-12-05",
    "2027-01-05",
  ]);
  const monthly = savingsInput();
  const bill = monthly.plan.periods[0]?.flows[0];
  if (!bill) throw new Error("Missing bill");
  bill.mortgageInterest = -10;
  expect(() => trial(monthly, "debt")).toThrow(/non-negative interest/);
  monthly.plan.periods.forEach((p) => {
    p.flows = [];
  });
  expect(() => trial(monthly, "debt")).toThrow(/repayment schedule/);
});

it("counts only regular pay before the target when using paid-to-date pension records", () => {
  const input = savingsInput();
  input.scenario.pensionPaid = 1000;
  input.scenario.retirementDate = "2027-03-01";
  expect(savingYears(input)[0]?.pensionRoom).toBeCloseTo(
    60000 - 1000 - 5000 / 6 - 200,
    2,
  );
});

it("prices income tax on earnings to retirement and NI on each affected pay", () => {
  const input = savingsInput();
  const years = savingYears(input);
  expect(years[0]).toMatchObject({ cost: 232, pensionRoom: 54600 });
  expect(years[1]).toMatchObject({ cost: 98, pensionRoom: 59483.33 });
  input.scenario.retirementDate = "2027-08-01";
  expect(savingYears(input)[1]).toMatchObject({
    cost: 234,
    extra: 300,
    pensionRoom: 58450,
  });
  input.scenario.startDate = "2027-07-01";
  expect(savingYears(input)[0]).toMatchObject({
    cost: 78,
    extra: 100,
    pensionRoom: 58650,
  });
});

it("includes earlier regular pay in the current year when the target cuts it short", () => {
  const input = savingsInput();
  input.scenario.retirementDate = "2027-03-01";
  expect(savingYears(input)[0]).toMatchObject({
    cost: 156,
    extra: 200,
    pensionRoom: 55633.33,
  });
});

it("reserves only future ISA deposits for the same year before a one-off trial", () => {
  const input = allocation();
  input.quote.isaRoom = 500;
  input.quote.cost = 400;
  const deposit = { accountId: "isa", label: "Transfer", amount: 500 };
  input.plan.periods[0]?.flows.push(
    { ...deposit, date: "2026-12-05" },
    { ...deposit, date: "2027-04-06" },
    { ...deposit, date: "2027-01-05", amount: -100 },
    { ...deposit, date: "2027-04-05" },
  );
  const trialIsa = () =>
    allocateCash(input, { label: "Shares", accountId: "isa" });
  expect(trialIsa()).toBe("ISA allowance exceeded");
  input.quote.isaRoom = 900;
  expect(trialIsa()).toMatchObject({ amount: 400 });
});
