import { expect, it } from "vitest";
import { JobMoveScenarioInputSchema, JobMoveScenarioSchema } from "../src/jobMoveScenario";
import { FundScenarioSchema, fundLinkIssue } from "../src/plannerDrafts";

const departure = {
  name: "Career break",
  employmentStatus: "unemployed",
  currency: "GBP",
  transitionDate: "2027-04-01",
  replacedRecurringFlowIds: ["salary"],
  currentRole: {
    employer: "Old employer", annualTakeHomePay: 32000, annualEmployeePensionContribution: 2000,
    annualEmployerPensionContribution: 1200, currency: "GBP", jurisdiction: "England",
    activeFrom: "2024-01-01", activeTo: "2027-04-01",
  },
};
const offer = {
  ...departure, employmentStatus: "employed", employer: "New employer", roleStartDate: "2027-10-01",
  baseGrossPay: 40000, destinationAccountId: "current", pensionAccountId: "workplace",
  annualEmployerNationalInsuranceSaving: 300, annualEmployerNationalInsuranceSavingContribution: 300,
};
const metadata = { id: "move", createdAt: "2027-02-01T00:00:00Z", updatedAt: "2027-02-01T00:00:00Z" };

it("round-trips a break with or without a job offer", () => {
  for (const input of [departure, offer]) {
    const scenario = JobMoveScenarioInputSchema.parse(input);
    expect(JobMoveScenarioSchema.parse({ ...metadata, ...scenario })).toMatchObject(input);
  }
});

it.each([
  [{ currentRole: { ...departure.currentRole, activeTo: "2027-03-01" } }, "currentRole.activeTo"],
  [{ roleStartDate: undefined }, "roleStartDate"],
  [{ roleStartDate: "2027-03-01" }, "roleStartDate"],
  [{ employer: undefined }, "employer"],
  [{ baseGrossPay: 0 }, "baseGrossPay"],
  [{ destinationAccountId: undefined }, "destinationAccountId"],
  [{ pensionAccountId: undefined }, "pensionAccountId"],
  [{ employeePensionMethod: "netPay" }, "annualEmployerNationalInsuranceSaving"],
  [{ annualEmployerNationalInsuranceSavingContribution: 300.01 }, "annualEmployerNationalInsuranceSavingContribution"],
] as const)("rejects %j on both entry and reload at %s", (patch, field) => {
  const input = { ...offer, ...patch };
  for (const result of [
    JobMoveScenarioInputSchema.safeParse(input),
    JobMoveScenarioSchema.safeParse({ ...metadata, ...input }),
  ]) {
    expect(result.error?.issues.map(issue => issue.path.join("."))).toContain(field);
  }
});

const fund = FundScenarioSchema.parse({
  id: "first", name: "Index", memberId: "one", accountId: "broker-a", isin: "GB00BD3RZ582",
  date: "2026-06-01", jurisdiction: "wales", fund: "uk-accumulation", rules: "reviewed",
  amount: 120, pooledCost: 100.01, isa: 0, pay: 30000, totalReturn: 0.05, incomeYield: 0.02,
  dividends: 0, interest: 0, gains: 0, workingYears: 10, retirementYears: 25, retirementIncome: 0,
  draw: 5000, firstRoom: 0, laterRoom: 0, exemptOnly: false,
  entries: [
    { ref: "trade", date: "2026-04-10", kind: "buy", units: "1", amount: 8000, fees: 1 },
    { ref: "close", date: "2026-06-01", kind: "statement", units: "1", amount: 12000, fees: 0 },
  ],
});
const second = {
  ...fund, id: "second", accountId: "broker-b", pooledCost: 100,
  entries: fund.entries?.map(entry => entry.kind === "buy" ? { ...entry, amount: 12000, fees: 0 } : entry),
};

it("splits a £200.01 pool across brokers once and keeps another investor's units separate", () => {
  const other = { ...fund, id: "other", memberId: "two", accountId: "broker-c", pay: 40000, pooledCost: 80.01 };
  expect(fundLinkIssue([second, other, fund])).toBeUndefined();
  expect(fundLinkIssue([{ ...fund, pooledCost: 100 }, second])).toContain("Reconcile");
  expect(fundLinkIssue([fund, { ...second, entries: undefined }])).toContain("history for every");
});

it("rejects ambiguous positions and inconsistent income across linked accounts", () => {
  expect(fundLinkIssue([fund, { ...second, accountId: fund.accountId }])).toContain("Only one");
  expect(fundLinkIssue([fund, { ...second, accountId: fund.accountId, isin: undefined }])).toContain("distinct ISIN");
  expect(fundLinkIssue([fund, { ...second, pay: 40000 }])).toContain("same income");
  expect(fundLinkIssue([{ ...fund, isin: undefined }])).toContain("enter its ISIN");
});
