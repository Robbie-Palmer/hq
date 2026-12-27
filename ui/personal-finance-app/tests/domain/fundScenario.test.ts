import type { FundScenario } from "personal-finance-contracts/planner-drafts";
import { expect, it } from "vitest";
import { createAssetTrackerBackup } from "../../domain/assetTrackerBackup";
import { saveFundScenarios } from "../../domain/fundScenario";
import { getDemoAssetTrackerData } from "../../lib/demoData";

function scenario(memberId: string): FundScenario {
  return {
    id: "fund",
    memberId,
    name: "Taxable fund",
    date: "2026-12-27",
    jurisdiction: "england-and-northern-ireland",
    fund: "uk-accumulation",
    rules: "reviewed",
    amount: 10_000,
    pooledCost: 8_000,
    isa: 0,
    pay: 60_000,
    totalReturn: 0.05,
    incomeYield: 0.02,
    dividends: 0,
    interest: 0,
    gains: 0,
    workingYears: 10,
    retirementYears: 30,
    retirementIncome: 0,
    draw: 0,
    firstRoom: 0,
    laterRoom: 0,
    exemptOnly: true,
  };
}

it("saves one member's fund comparisons and rejects a stale replacement", () => {
  const data = getDemoAssetTrackerData();
  const memberId = data.household.members[0]?.id;
  if (!memberId) throw new Error("Demo household has no member");
  const fund = scenario(memberId);
  const saved = saveFundScenarios(data, {
    localDatasetId: data.localDatasetId,
    memberId,
    previous: [],
    scenarios: [fund],
  });
  expect(saved.fundScenarios).toEqual([fund]);
  expect(createAssetTrackerBackup(saved)).toMatchObject({
    schemaVersion: 16,
    summary: {
      storedRecords: createAssetTrackerBackup(data).summary.storedRecords + 1,
    },
    data: { fundScenarios: [fund] },
  });
  expect(() =>
    saveFundScenarios(saved, {
      localDatasetId: saved.localDatasetId,
      memberId,
      previous: [],
      scenarios: [{ ...fund, amount: 12_000 }],
    }),
  ).toThrow(/changed/);
});

it("rejects comparisons belonging to another member", () => {
  const data = getDemoAssetTrackerData();
  const memberId = data.household.members[0]?.id;
  if (!memberId) throw new Error("Demo household has no member");
  expect(() =>
    saveFundScenarios(data, {
      localDatasetId: data.localDatasetId,
      memberId,
      previous: [],
      scenarios: [scenario("another-member")],
    }),
  ).toThrow(/changed/);
});

it("rejects deleting the final comparison after the member scope changes", () => {
  const data = getDemoAssetTrackerData();
  const [member, another] = data.household.members;
  if (!member || !another) throw new Error("Demo household needs two members");
  const fund = scenario(member.id);
  const saved = saveFundScenarios(data, {
    localDatasetId: data.localDatasetId,
    memberId: member.id,
    previous: [],
    scenarios: [fund],
  });
  const switched = {
    ...saved,
    household: {
      ...saved.household,
      activeScope: { kind: "member" as const, memberId: another.id },
    },
  };
  expect(() =>
    saveFundScenarios(switched, {
      localDatasetId: switched.localDatasetId,
      memberId: member.id,
      previous: [fund],
      scenarios: [],
    }),
  ).toThrow(/changed/);
});
