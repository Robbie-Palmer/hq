// @vitest-environment node
import { projectHousehold } from "finance-portfolio";
import { describe, expect, it } from "vitest";
import { execute, type Input } from "../../domain/comparisonTasks";
import { applyScenarioSavings } from "../../domain/householdOptimiser";
import { bootstrap } from "../../domain/retirementRisk";
import { scenarioProjection } from "../../domain/scenarioComparison";
import { plan } from "../fixtures/retirementRisk";

const startDate = plan.startDate;
const terms = {
  name: "Bank",
  balance: 0,
  annualRealReturn: 0,
  accessibleFrom: startDate,
  feeRate: 0,
  taxRate: 0,
};
const input: Input<"optimise"> = {
  plan: {
    ...plan,
    accounts: [
      { ...terms, id: "bank", kind: "cash" },
      ...plan.accounts,
      {
        ...terms,
        id: "work",
        kind: "pension",
        accessibleFrom: "2050-01-01",
        assetClass: "stocks",
      },
    ],
    withdrawalOrder: ["bank", "isa", "work"],
    work: [
      {
        memberId: "p",
        startDate,
        annualNetPay: 24000,
        annualPension: 3600,
        pensionAccountId: "work",
        endDate: plan.retirementDate,
      },
    ],
    annualSpending: 12000,
    flows: [{ date: "2027-02-15", label: "Home repairs", amount: -500 }],
  },
  choices: [
    {
      id: "work",
      name: "Work",
      owner: "p",
      isaIds: ["isa", "lisa"],
      pensionIds: ["work", "sipp"],
      offer: {
        date: startDate,
        gross: 40000,
        employee: 2400,
        employer: 1200,
        employerMatch: 0,
        isaUsed: 0,
        jurisdiction: "england-and-northern-ireland",
      },
    },
    {
      id: "isa",
      name: "ISA",
      owner: "p",
      isaIds: ["isa", "lisa"],
      pensionIds: ["work", "sipp"],
      isaUsedPence: 2000000,
    },
  ],
  cashIds: ["bank"],
  today: "2026-12-17",
  mix: { stocks: 80, cash: 0, cashRate: 0 },
  settings: {
    monthlyBudget: 400,
    reserveMonths: 2,
    essentialMonthly: 1000,
    minimumSuccess: 90,
  },
};

describe("household allocation worker", () => {
  it("resamples contiguous market blocks across gaps and keeps validation independent", () => {
    const sample = {
      years: 6,
      annual: [2000, 2001, 2002, 2004, 2005, 2006].map((year) => ({
        year,
        real: 0,
      })),
      excluded: [],
      trials: [],
    };
    const draw = (seed: number) =>
      bootstrap(
        sample,
        { kind: "simulation", seed, trials: 10, cut: 0, usePlanReturns: false },
        3,
      );
    expect(draw(100)).toEqual(draw(100));
    expect(draw(100)).not.toEqual(draw(999999));
    for (const { observations } of draw(100))
      for (const offset of [0, 3])
        expect([
          [2000, 2001, 2002],
          [2004, 2005, 2006],
        ]).toContainEqual(
          observations.slice(offset, offset + 3).map((o) => o.year),
        );
  });

  it("runs a serialisable scenario through reserve funding, UK payroll and the start of a fresh ISA year", {
    timeout: 20000,
  }, async () => {
    const trial = structuredClone(input);
    trial.plan.accounts.push({
      ...terms,
      id: "personal",
      kind: "pension",
      accessibleFrom: "2050-01-01",
      assetClass: "stocks",
    });
    trial.choices.push({
      id: "personal",
      owner: "p",
      isaIds: ["isa", "lisa"],
      pensionIds: ["work", "sipp"],
      name: "Personal",
    });
    trial.members = [
      {
        memberId: "p",
        monthlyTakeHome: 2000,
        monthlyLaterIncome: 0,
        monthlyPension: 300,
        stopDate: trial.plan.retirementDate,
        pensionAccountId: "work",
        sipp: {
          accountId: "personal",
          intervalMonths: 6,
          transferAmount: 500,
          fee: 10,
          cashMonth: true,
          workplaceFee: 0,
          sippFee: 0,
        },
      },
    ];
    const result = await execute(
      "optimise",
      trial,
      new AbortController().signal,
      () => {},
    );
    expect(result.transfer).toMatchObject({
      count: 2,
      amount: 1000,
      fees: 20,
      wealth: -20,
    });
    expect(result.compare?.selected.trials).toBe(1000);
    expect(
      result.marginal.find((m) => m.id === "personal")?.pension,
    ).toMatchObject({ gross: 125, claimedRelief: 0, providerRelief: 25 });
    expect(result.skipped).toEqual([]);
    expect(result.reserveDate).toBe("2027-03-01");
    expect(result.marginal.find((m) => m.id === "isa")?.deployed).toBe(900);
    expect(
      result.marginal.find((m) => m.id === "work")?.wealth,
    ).toBeGreaterThan(0);
    expect(result.reductions[0]?.accessible).toBeGreaterThan(0);
    expect(result.reductions[0]?.wealth).toBeLessThan(0);
    expect(result.frontier).toHaveLength(3);
    expect(structuredClone(result)).toEqual(result);
    const study: Input<"timing"> = {
      ...trial,
      split: {
        reserve: 2000,
        transfers: result.transfers,
        targets: result.targets.map((t) => ({
          accountId: t.id,
          amount: t.cost,
          start: t.from ?? trial.today,
          until: t.until,
        })),
      },
    };
    const timing = await execute(
      "timing",
      study,
      new AbortController().signal,
      () => {},
    );
    expect(timing.rows.find((r) => r.kind === "cash")?.now).toBe(
      result.cashDate,
    );
    expect(timing.rows.map((r) => r.id)).toEqual(
      expect.arrayContaining(["isa", "personal", "work"]),
    );
    expect(timing.delay).toBe("2028-01-01");
    expect(structuredClone(timing)).toEqual(timing);
  });

  it("reproduces the independent cash check and pairs every destination on the same sample", {
    timeout: 20000,
  }, async () => {
    const trial = {
      ...input,
      plan: {
        ...input.plan,
        endDate: "2027-08-01",
        retirementDate: "2027-06-01",
      },
    };
    const signal = new AbortController().signal;
    const result = await execute("optimise", trial, signal, () => {});
    if (!result.compare) throw new Error("Missing allocation check");
    const study: Input<"timing"> = {
      ...trial,
      split: {
        reserve: 2000,
        transfers: false,
        targets: [{ accountId: "isa", amount: 200, start: trial.today }],
      },
    };
    const timing = await execute("timing", study, signal, () => {});
    expect(timing.rows.map((r) => r.key)).toEqual(
      expect.arrayContaining([
        "cash",
        "destinationisa",
        "destinationwork",
        "split",
      ]),
    );
    const checked = await execute(
      "month",
      { study, date: result.compare.retirementDate, stress: "now" },
      new AbortController().signal,
      () => {},
    );
    const byKey = new Map(checked.rows.map((row) => [row.key, row]));
    expect(byKey.size).toBe(timing.rows.length);
    expect(byKey.get("cash")).toMatchObject(result.compare.reference);
    for (const row of timing.rows)
      expect(byKey.get(row.key)?.trials).toBe(1000);
    expect(structuredClone(checked)).toEqual(checked);
  });
});

it("replays an edited split after the reserve fills and stops contributions at retirement", () => {
  const schedule = {
    reserve: 2000,
    transfers: false,
    targets: [
      {
        accountId: "work",
        amount: 100,
        start: "2027-01-01",
        until: "2027-04-01",
      },
      { accountId: "isa", amount: 200, start: "2027-04-01" },
    ],
  };
  const rows = projectHousehold(applyScenarioSavings(input, schedule));
  const costs = (m: string) =>
    rows.find((r) => r.date.startsWith(m))?.saving?.costs;
  expect(costs("2027-01")).toEqual({});
  expect(costs("2027-02")).toEqual({});
  expect(costs("2027-03")).toEqual({ work: 100 });
  expect(costs("2027-04")).toEqual({ isa: 200 });
  expect(costs("2028-01") ?? {}).toEqual({});
  expect(input.plan.savingPolicy).toBeUndefined();
  expect(() =>
    applyScenarioSavings(input, {
      ...schedule,
      targets: [{ accountId: "closed", amount: 100, start: "2027-01-01" }],
    }),
  ).toThrow(/account/);
});

const schedule = {
  reserve: 0,
  transfers: false,
  targets: [{ accountId: "isa", amount: 200, start: "2027-01-01" }],
};
it("reserves scheduled deposits across the owner's wrappers only and uses actual statement dates", () => {
  const request = structuredClone(input);
  const choice = request.choices.find((c) => c.id === "isa");
  if (!choice) throw new Error("No ISA");
  choice.isaUsedPence = 1980000;
  request.plan.periods = ["2027-04-05", "2027-05-05"].map((date) => ({
    date,
    flows: [],
  }));
  request.plan.periods[0]?.flows.push(
    { date: "2027-01-31", accountId: "lisa", label: "LISA", amount: 70 },
    {
      date: "2027-02-01",
      accountId: "isa",
      fromAccountId: "bank",
      received: 30,
      label: "ISA",
      amount: -35,
    },
    { date: "2027-03-15", accountId: "partner", label: "Partner", amount: 300 },
  );
  request.plan.flows.push({
    date: "2027-04-06",
    accountId: "isa",
    label: "Next year",
    amount: 100,
  });
  const trial = applyScenarioSavings(request, schedule);
  expect(trial.savingPolicy?.targets[0]?.isa?.room).toEqual({
    2026: 100,
    2027: 19900,
  });
});
it("explains unavailable destinations, unconfirmed payroll and restricted cash", () => {
  const trial = structuredClone(input);
  const attempt = (accountId: string) => () =>
    applyScenarioSavings(trial, {
      ...schedule,
      targets: [{ accountId, amount: 100, start: startDate }],
    });
  expect(() =>
    applyScenarioSavings({ ...trial, cashIds: [] }, schedule),
  ).toThrow(/accessible cash/);
  trial.plan.work = [];
  expect(attempt("work")).toThrow(/differs/);
  trial.choices.forEach((c) => {
    c.offer = undefined;
    c.isaUsedPence = undefined;
  });
  expect(attempt("work")).toThrow(/salary sacrifice/);
  expect(attempt("isa")).toThrow(/subscriptions/);
  trial.plan.accounts.forEach((a) => {
    a.accessibleFrom = null;
  });
  expect(attempt("isa")).toThrow(/Restricted/);
  trial.plan.accounts.push(
    { ...terms, id: "loan", kind: "debt", isMortgage: true },
    { ...terms, id: "fund", kind: "taxable" },
  );
  for (const id of ["loan", "fund"])
    trial.choices.push({ id, name: id, isaIds: [], pensionIds: [] });
  expect(attempt("loan")).toThrow(/mortgage terms/);
  expect(attempt("fund")).toThrow(/acquisition cost/);
});

function pensionTrial() {
  const trial = structuredClone(input);
  trial.plan.accounts.push({
    ...terms,
    id: "sipp",
    kind: "pension",
    accessibleFrom: "2050-01-01",
  });
  trial.choices.push({
    id: "sipp",
    name: "SIPP",
    owner: "p",
    isaIds: [],
    pensionIds: ["work", "sipp"],
  });
  trial.members = [
    {
      memberId: "p",
      pensionAccountId: "work",
      monthlyPension: 300,
      monthlyTakeHome: 2000,
      monthlyLaterIncome: 0,
      stopDate: plan.retirementDate,
      sipp: {
        accountId: "sipp",
        transferAmount: 0,
        intervalMonths: 1,
        fee: 0,
        cashMonth: false,
        workplaceFee: 0,
        sippFee: 0,
      },
    },
  ];
  return trial;
}
const topUps = {
  ...schedule,
  targets: ["work", "sipp"].map((accountId) => ({
    accountId,
    amount: 100,
    start: "2027-01-01",
  })),
};

it("quotes direct contributions after workplace contributions and switches only the owner's pensions", () => {
  const trial = pensionTrial();
  const member = trial.members?.[0];
  if (!member?.sipp) throw new Error("Missing SIPP");
  member.sipp.transferAmount = 100;
  member.sipp.fee = 5;
  const split = {
    ...topUps,
    transfers: true,
    targets: [...topUps.targets].reverse(),
  };
  const unowned = structuredClone(trial);
  unowned.choices = unowned.choices.filter((c) => c.id !== "sipp");
  expect(() => applyScenarioSavings(unowned, split)).toThrow(/ownership/);
  const result = applyScenarioSavings(trial, split);
  expect(result.savingPolicy?.targets.map((t) => t.id)).toEqual([
    "work",
    "sipp",
  ]);
  const row = projectHousehold(result).find((r) => r.date === "2027-01-01");
  expect(row?.saving?.costs).toEqual({ work: 100, sipp: 100 });
  expect(row?.balances.sipp).toBe(220);
  expect(row?.ledger.pensionTransfers).toHaveLength(1);
});

it("protects each tax year's planned inputs and resumes both top-ups after the full year", () => {
  const trial = pensionTrial();
  trial.plan.retirementDate = "2028-10-01";
  trial.plan.work = trial.plan.work.map((w) => ({
    ...w,
    endDate: trial.plan.retirementDate,
  }));
  trial.plan.flows = [
    {
      date: "2027-10-01",
      accountId: "work",
      label: "Later deposit",
      amount: 26000,
    },
  ];
  trial.plan.periods = [
    "2027-04-05",
    "2027-05-05",
    "2028-04-05",
    "2028-05-05",
  ].map((date) => ({ date, flows: [] }));
  trial.plan.periods[1]?.flows.push({
    date: "2027-04-06",
    accountId: "sipp",
    label: "Other pension",
    amount: 30400,
  });
  const rows = projectHousehold(applyScenarioSavings(trial, topUps));
  expect(rows.slice(1).map((r) => r.saving?.costs)).toEqual([
    { work: 100, sipp: 100 },
    {},
    {},
    { work: 100, sipp: 100 },
  ]);
});
it("skips only the direct contribution when there is room for workplace saving alone", () => {
  const trial = pensionTrial();
  trial.plan.flows = [
    { date: "2027-06-09", accountId: "work", label: "Top-up", amount: 54500 },
  ];
  const rows = projectHousehold(applyScenarioSavings(trial, topUps));
  expect(rows.find((r) => r.date === "2027-05-01")?.saving?.costs).toEqual({
    work: 100,
  });
});
it("routes the saved cash result to the reserve even when the ISA comes first", () => {
  const trial = structuredClone(input);
  trial.plan.withdrawalOrder = ["isa", "bank", "work"];
  trial.plan.flows = [];
  trial.plan.periods = [{ date: "2027-01-20", flows: [] }];
  const saved = applyScenarioSavings(trial, {
    reserve: 2000,
    targets: [],
    transfers: false,
  });
  expect(saved.savingPolicy).toMatchObject({
    cashIds: ["bank"],
    reserve: 2000,
    targets: [],
    budget: 0,
  });
  expect(scenarioProjection(saved).rows.at(-1)?.balances).toMatchObject({
    bank: 1000,
    isa: 10000,
  });
  expect(scenarioProjection(trial.plan).rows.at(-1)?.balances).toMatchObject({
    bank: 0,
    isa: 11000,
  });
});

it("ignores expired instructions before checking cash or quoting the remaining schedule", () => {
  const trial = structuredClone(input);
  trial.choices = trial.choices.filter((c) => c.id !== "work");
  trial.today = "2027-03-01";
  const old = {
    accountId: "work",
    amount: 100,
    start: "2027-01-01",
    until: "2027-03-01",
  };
  const saved = { ...schedule, targets: [old, ...schedule.targets] };
  const result = applyScenarioSavings(trial, saved);
  expect(result.savingPolicy?.targets.map((t) => t.id)).toEqual(["isa"]);
  expect(result.savingPolicy?.budget).toBe(200);
  expect(saved.targets).toHaveLength(2);
  expect(
    applyScenarioSavings(
      { ...trial, cashIds: [] },
      { ...saved, targets: [old] },
    ),
  ).toBe(trial.plan);
});
it("resumes both payments after a break only while pay and pension still match", () => {
  const trial = pensionTrial();
  const job = trial.plan.work[0];
  if (!job) throw new Error("Missing job");
  trial.plan.work = [
    { ...job, endDate: "2027-02-01" },
    { ...job, startDate: "2027-03-01", endDate: "2027-04-01" },
    {
      ...job,
      startDate: "2027-04-01",
      endDate: "2027-05-01",
      annualNetPay: 23000,
    },
    { ...job, startDate: "2027-05-01", annualPension: 4200 },
  ];
  const rows = projectHousehold(applyScenarioSavings(trial, topUps));
  expect(rows.slice(1, 6).map((r) => r.saving?.costs)).toEqual([
    { work: 100, sipp: 100 },
    {},
    { work: 100, sipp: 100 },
    {},
    {},
  ]);
});

it("stops dated payroll at the requested month and never pays a bill from later earnings", async () => {
  const dated = {
    ...input.plan,
    accounts: input.plan.accounts
      .filter((a) => a.id === "bank")
      .map((a) => ({ ...a, balance: 0 })),
    withdrawalOrder: ["bank"],
    endDate: "2027-02-28",
    retirementDate: "2027-01-01",
    work: [
      {
        startDate: input.plan.startDate,
        endDate: "2027-01-01",
        annualNetPay: 24000,
        annualPension: 0,
      },
    ],
    periods: [
      { date: "2027-01-20", flows: [] },
      { date: "2027-02-20", flows: [] },
    ],
    flows: [],
  };
  const early = {
    ...dated,
    periods: dated.periods.map((p) =>
      p.date === "2027-01-20"
        ? { ...p, flows: [{ date: "2027-01-15", amount: -5, label: "Bill" }] }
        : p,
    ),
    flows: [{ date: "2027-01-20", amount: 5, label: "Refund" }],
  };
  const study = {
    today: input.today,
    mix: input.mix,
    candidates: [
      { key: "baseline", plan: dated },
      { key: "bill", plan: early },
    ],
  };
  const result = await execute(
    "month",
    { study, date: "2027-02-01", stress: "now" },
    new AbortController().signal,
    () => {},
  );
  expect(result.rows).toMatchObject([
    { funded: 1000 },
    { funded: 0, beforeRetirement: 1000, lost: 1000 },
  ]);
});
