import { type HouseholdPlan, statePensionEstimates } from "finance-portfolio";
import { expect, it } from "vitest";
import {
  EMPTY_HOUSEHOLD_OWNERSHIP,
  type Household,
} from "../../domain/household";
import { pensionEvidence } from "../../domain/pensionEvidence";
import {
  profilePensions,
  provisionalForecast,
} from "../../domain/statePension";

const today = "2026-12-01";
const household: Household = {
  id: "test",
  activeScope: { kind: "household" },
  members: ["a", "b"].map((id) => ({
    id,
    displayName: id,
    birthMonth: "1995-01",
  })),
};
const data = {
  household,
  ownership: EMPTY_HOUSEHOLD_OWNERSHIP,
  salaryHistory: [],
  incomeHistory: Array.from({ length: 12 }, (_, i) => ({
    date: `2025-${String(1 + i).padStart(2, "0")}-28`,
    currency: "GBP" as const,
    amount: 1500,
    memberId: "b",
  })),
};
const [second] = pensionEvidence(data, today);

it("keeps saved after-tax forecasts independent of inferred amounts and trial tax", () => {
  const saved = {
    asOfDate: today,
    startDate: "2062-02-01",
    annualNet: 5555,
    source: "DWP",
  };
  const person = { id: "b", displayName: "b", statePension: saved };
  const [p] = profilePensions(
    { ...household, members: [person] },
    [],
    pensionEvidence(data, today),
    { b: 90000 },
  );
  expect(p).toMatchObject(saved);
  expect(p?.rateTable).toBeUndefined();
});
it.each([
  { other: 0, net: 12547.6 },
  { other: 20000, net: 10038.08 },
  { other: 60000, net: 7528.56 },
])("taxes only the incremental pension above £$other", ({ other, net }) => {
  if (!second) throw Error("missing evidence");
  const p = provisionalForecast(second, "england-and-northern-ireland", other);
  expect(p.annualNet).toBeCloseTo(net);
  expect(p.rateTable[9]).toEqual({ gross: 0, net: 0 });
  expect(p.rateTable[10]?.gross).toBe(3585.03);
});
it("recalculates incremental tax at actual projected entitlement rather than prorating full-rate tax", () => {
  if (!second) throw Error("missing evidence");
  const p = provisionalForecast(
    { ...second, qualifyingYears: 10 },
    "england-and-northern-ireland",
    8500,
  );
  const plan: HouseholdPlan = {
    startDate: today,
    retirementDate: today,
    endDate: "2070-01-01",
    accounts: [],
    annualInflation: 0,
    annualSpending: 1,
    withdrawalOrder: [],
    withdrawalRate: 0.04,
    flows: [],
    work: [],
    statePensions: [{ ...p, memberId: "b", name: "B", working: false }],
  };
  expect(statePensionEstimates(plan)[0]).toMatchObject({
    annualGross: 3585.03,
    annualNet: 3585.03,
  });
});

it("applies a payment reduction before tax, preserving individual allowances", () => {
  const [member] = profilePensions(
    household,
    [],
    pensionEvidence(data, today),
    { b: 8000 },
    { age: 72, paymentPercent: 50 },
  );
  // £6,273.80 gross plus £8,000 other income leaves £1,703.80 taxable.
  expect(member?.startDate).toBe("2067-01-01");
  expect(member?.rateTable?.[35]).toEqual({ gross: 6273.8, net: 5933.04 });
  expect(member?.rateTable?.[10]).toEqual({ gross: 1792.51, net: 1792.51 });
  expect(member?.rateTable?.[9]).toEqual({ gross: 0, net: 0 });
});
