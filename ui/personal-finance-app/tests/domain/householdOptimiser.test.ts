// @vitest-environment node
import { projectHousehold } from "finance-portfolio";
import { expect, it } from "vitest";
import { applyScenarioSavings } from "../../domain/householdOptimiser";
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
const input: Parameters<typeof applyScenarioSavings>[0] = {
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
};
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

it("quotes direct contributions after workplace contributions and switches only the owner's pensions", () => {
  const trial = structuredClone(input);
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
        transferAmount: 100,
        intervalMonths: 1,
        fee: 5,
        cashMonth: false,
        workplaceFee: 0,
        sippFee: 0,
      },
    },
  ];
  const split = {
    ...schedule,
    transfers: true,
    targets: ["sipp", "work"].map((accountId) => ({
      accountId,
      amount: 100,
      start: "2027-01-01",
    })),
  };
  expect(() => applyScenarioSavings(trial, split)).toThrow(/ownership/);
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
