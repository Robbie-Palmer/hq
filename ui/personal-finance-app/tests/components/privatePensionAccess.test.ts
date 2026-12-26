import { expect, it } from "vitest";
import {
  buildRetirementProjectionFacts,
  calculateRetirementStressComparison,
  initialDraft,
  type RetirementPlannerAccount,
  retirementAccounts,
} from "../../components/retirement-stress-planner-model";
import { AssetTrackerDataSchema } from "../../domain/assetTrackerData";
import { buildRepository } from "../../domain/assetTrackerRepository";
import {
  equalSharedOwnership,
  type Household,
  personalOwnership,
  scopeAssetTrackerData,
} from "../../domain/household";
import { getCurrentCompensationAmounts } from "../../domain/portfolioReconciliation";
import { ukPensionAccess } from "../../domain/profileAge";
import type { RecurringFlow } from "../../domain/recurringFlow";
import { projectRetirementCapital } from "../../domain/retirementCapital";
import { retirementDefaults } from "../../domain/retirementDefaults";

const household: Household = {
  id: "home",
  activeScope: { kind: "household" },
  members: [
    { id: "a", displayName: "Alex", birthMonth: "1971-03" },
    { id: "b", displayName: "Sam", birthMonth: "1995-11" },
    { id: "c", displayName: "Jo" },
  ],
};
const tracker = {
  household,
  baseCurrency: "GBP" as const,
  householdAccounts: [
    ...household.members.map(({ id }) => ({
      id,
      ownership: personalOwnership(id),
    })),
    { id: "shared", ownership: equalSharedOwnership(household.members) },
  ],
};
function pension(
  id: string,
  changes: Partial<RetirementPlannerAccount> = {},
): RetirementPlannerAccount {
  return {
    id,
    name: id,
    provider: "Work",
    assetType: "stocks",
    taxWrapper: "pension",
    currency: "GBP",
    isOpen: true,
    latestBalance: 5000,
    expectedAnnualReturn: 0,
    liquidity: "illiquid",
    ...changes,
  };
}
const draft = initialDraft(retirementDefaults("2026-01-01", 12000, []));
it.each([
  ["1971-03", "2026-03-01"],
  ["1971-04", "2028-04-01"],
  ["1972-12", "2029-12-01"],
  ["1995-11", "2052-11-01"],
])(
  "uses a sustained access date for a UK owner born in %s",
  (birthMonth, date) => {
    const home = {
      ...household,
      members: [{ id: "a", displayName: "Alex", birthMonth }],
    };
    expect(ukPensionAccess(home, personalOwnership("a"))?.date).toBe(date);
  },
);
it("keeps each pension in net worth and only draws on it from its owner's access month", () => {
  const accounts = retirementAccounts(
    {
      ...tracker,
      accountDetails: [
        pension("b"),
        pension("a"),
        pension("c"),
        pension("shared"),
        pension("missing"),
        pension("closed", { isOpen: false }),
        pension("dollar", { currency: "USD" }),
      ],
    },
    draft.startDate,
  );
  const facts = buildRetirementProjectionFacts(draft, accounts);
  expect(facts.openingSnapshot).toBe(true);
  expect(facts.accounts.map((a) => a.accessPolicy?.accessibleFromDate)).toEqual(
    ["2052-11-01", "2026-03-01", undefined, undefined, undefined],
  );
  expect(facts.withdrawalOrder).toEqual(["a", "b"]);
  const result = projectRetirementCapital({
    id: "pensions",
    label: "Test",
    startDate: "2026-02-01",
    endDate: "2026-03-01",
    annualSpending: 12000,
    accounts: facts.accounts,
    withdrawalOrder: facts.withdrawalOrder,
  });
  expect(result.openingRestrictedPensionCapital).toBe(25000);
  expect(result.points[0]?.spendingShortfall).toBe(1000);
  expect(result.points[1]?.withdrawals).toMatchObject([
    { accountId: "a", grossWithdrawal: 1250, tax: 250 },
  ]);
});
it("keeps account rules ahead of an override and leaves ISA rules alone", () => {
  const saved = {
    accessibleFromDate: "2060-05-01",
    canFundOrdinarySpending: true,
    withdrawalFeeRate: 0.01,
    accessDelayMonths: 2,
    taxTreatment: { kind: "tax-free" as const },
  };
  const accounts = retirementAccounts(
    {
      ...tracker,
      accountDetails: [
        pension("a", { accessPolicy: saved }),
        pension("b", {
          accessPolicy: { ...saved, canFundOrdinarySpending: false },
        }),
        pension("c", {
          accessPolicy: { ...saved, accessibleFromDate: undefined },
        }),
        pension("missing"),
        pension("lisa", {
          taxWrapper: "lifetime-isa",
          lifetimeIsaAccessDate: "2055-01-01",
        }),
      ],
    },
    draft.startDate,
  );
  const facts = buildRetirementProjectionFacts(
    { ...draft, pensionAccessOverride: "2040-01-01" },
    accounts,
  );
  expect(facts.accounts[0]?.accessPolicy).toEqual(saved);
  expect(facts.accounts[3]?.accessPolicy?.accessibleFromDate).toBe(
    "2040-01-01",
  );
  expect(facts.accounts[4]?.accessPolicy).toMatchObject({
    accessibleFromDate: "2055-01-01",
    canFundOrdinarySpending: true,
    taxTreatment: { kind: "tax-free" },
  });
  expect(facts.withdrawalOrder).toEqual(["lisa", "a", "missing"]);
});

const plan = {
  ...draft,
  startDate: "2026-01-01",
  plannedRetirementDate: "2027-01-01",
  annualSpending: 0,
  delayedIncomeAnnual: 0,
  annualEmployeePensionContribution: 1200,
  annualEmployerPensionContribution: 600,
  assumptionSets: draft.assumptionSets
    .filter((a) => a.id === "central")
    .map((a) => ({
      ...a,
      annualReturn: 0,
      annualInflation: 0,
      annualFeeRate: 0,
    })),
};

function payment(
  id: string,
  changes: Partial<RecurringFlow> = {},
): RecurringFlow {
  return {
    id,
    name: id,
    startDate: plan.startDate,
    toAccountId: "b",
    amount: 75,
    currency: "GBP",
    frequency: "monthly",
    compensationKind: "employeePension",
    ...changes,
  };
}

it("splits each contribution type by its active destinations and keeps the younger owner's share locked", () => {
  const accounts = retirementAccounts(
    {
      ...tracker,
      accountDetails: [pension("a"), pension("b"), pension("c")],
    },
    plan.startDate,
  );
  const recurringFlows = [
    payment("Alex", {
      toAccountId: "a",
      amount: 300,
      frequency: "yearly",
      endDate: plan.startDate,
    }),
    payment("Sam"),
    payment("Employer", { compensationKind: "employerPension", amount: 50 }),
    payment("Future", { toAccountId: "a", startDate: "2026-01-02" }),
    payment("Old", { toAccountId: "a", endDate: "2025-12-31" }),
    payment("Salary", {
      compensationKind: "takeHomeIncome",
      toAccountId: "cash",
    }),
  ];
  expect(
    buildRetirementProjectionFacts(plan, accounts, recurringFlows)
      .contributionPlans,
  ).toEqual([
    { accountId: "a", annualEmployeeGross: 300, annualEmployer: 0 },
    { accountId: "b", annualEmployeeGross: 900, annualEmployer: 600 },
  ]);
  const result = calculateRetirementStressComparison({
    draft: plan,
    accounts,
    recurringFlows,
  });
  expect(result.error).toBeNull();
  expect(
    result.comparison?.assumptionComparisons[0]?.outcomes[0],
  ).toMatchObject({
    // The January valuation precedes eleven payments from February through
    // December. Full contributions stop on the following January 1.
    restrictedPensionCapital: 10000 + 11 * 125,
    liquidWithdrawalCapital: (5000 + 11 * 25) * 0.8,
  });
});

it("weights both pension amounts only by payroll included in the plan", () => {
  const flows = (["employeePension", "employerPension"] as const).flatMap(
    (compensationKind) => [
      payment("estimated", {
        compensationKind,
        toAccountId: "a",
        endDate: "2026-04-30",
        projection: { kind: "payroll", memberId: "a", method: "net-pay" },
      }),
      payment("recorded", { compensationKind }),
    ],
  );
  const accounts = [pension("a"), pension("b")];
  expect(
    buildRetirementProjectionFacts(plan, accounts, flows).contributionPlans,
  ).toEqual([
    { accountId: "b", annualEmployeeGross: 1200, annualEmployer: 600 },
  ]);
  expect(
    buildRetirementProjectionFacts(
      { ...plan, continueEstimatedPayroll: true },
      accounts,
      flows,
    ).contributionPlans,
  ).toEqual([
    { accountId: "a", annualEmployeeGross: 600, annualEmployer: 300 },
    { accountId: "b", annualEmployeeGross: 600, annualEmployer: 300 },
  ]);
});

it("keeps the sole recorded employer destination when payroll identifies another pension", () => {
  const flows = [
    payment("estimated", {
      toAccountId: "a",
      projection: { kind: "payroll", memberId: "a", method: "net-pay" },
    }),
  ];
  const accounts = retirementAccounts(
    {
      ...tracker,
      accountDetails: [pension("a", { taxWrapper: undefined }), pension("b")],
      recurringFlows: flows,
    },
    plan.startDate,
  );
  expect(accounts[0]?.taxWrapper).toBe("pension");
  expect(
    buildRetirementProjectionFacts(plan, accounts, flows).contributionPlans,
  ).toEqual([
    { accountId: "a", annualEmployeeGross: 1200, annualEmployer: 0 },
    { accountId: "b", annualEmployeeGross: 0, annualEmployer: 600 },
  ]);
});

it("uses a sole pension without a split and rejects unavailable destinations", () => {
  const accounts = [pension("a")];
  expect(
    buildRetirementProjectionFacts(plan, accounts).contributionPlans,
  ).toEqual([
    { accountId: "a", annualEmployeeGross: 1200, annualEmployer: 600 },
  ]);
  expect(() => buildRetirementProjectionFacts(plan, [])).toThrow(
    /tracked pension/,
  );
  expect(() =>
    buildRetirementProjectionFacts(plan, accounts, [payment("Old scheme")]),
  ).toThrow(/Old scheme/);
});

it("only requires a split for the kinds of contributions being projected", () => {
  const accounts = [pension("a"), pension("b")];
  const flows = [payment("Sam")];
  expect(() => buildRetirementProjectionFacts(plan, accounts, flows)).toThrow(
    /employer pension/,
  );
  expect(
    buildRetirementProjectionFacts(
      { ...plan, annualEmployerPensionContribution: 0 },
      accounts,
      flows,
    ).contributionPlans,
  ).toEqual([{ accountId: "b", annualEmployeeGross: 1200, annualEmployer: 0 }]);
});

it.each([10, undefined])(
  "weights shared conversions by the member's received amount with fee %s",
  (fee) => {
    const accounts = [pension("joint"), pension("personal")];
    const shared = equalSharedOwnership(household.members.slice(0, 2));
    const data = AssetTrackerDataSchema.parse({
      household,
      accounts: accounts.map((a) => ({ ...a, createdAt: plan.startDate })),
      snapshots: [],
      ownership: {
        accounts: { joint: shared, personal: personalOwnership("a") },
      },
      recurringFlows: [
        payment("converted", {
          toAccountId: "joint",
          amount: 1250,
          currency: "USD",
          conversion: {
            provider: "Work",
            received: { currency: "GBP", amount: 1000 },
            fee: fee == null ? undefined : { currency: "USD", amount: fee },
          },
        }),
        payment("ordinary", { toAccountId: "personal", amount: 500 }),
      ],
    });
    const member = buildRepository(
      scopeAssetTrackerData({
        ...data,
        household: {
          ...household,
          activeScope: { kind: "member", memberId: "a" },
        },
      }),
    );
    const allocations = (flows: readonly RecurringFlow[]) =>
      buildRetirementProjectionFacts(
        { ...plan, annualEmployerPensionContribution: 0 },
        accounts,
        flows,
      ).contributionPlans?.map((p) => p.annualEmployeeGross);
    expect(allocations(member.recurringFlows)).toEqual([600, 600]);
    expect(member.recurringFlows[0]).toMatchObject({
      amount: 625,
      conversion: {
        provider: "Work",
        received: { currency: "GBP", amount: 500 },
      },
    });
    expect(member.recurringFlows[0]?.conversion?.fee).toEqual(
      fee == null ? undefined : { currency: "USD", amount: 5 },
    );
    expect(allocations(scopeAssetTrackerData(data).recurringFlows)).toEqual([
      800, 400,
    ]);
    expect(data.recurringFlows[0]?.conversion?.fee?.amount).toBe(fee);
  },
);

it.each([
  { sent: 0.02, received: 0.01, annual: 0 },
  { sent: 0.01, received: 0.02, annual: 0.12 },
])(
  "annualises the member's receipt when a share of $sent to $received rounds to zero",
  ({ sent, received, annual }) => {
    const data = AssetTrackerDataSchema.parse({
      household: {
        ...household,
        activeScope: { kind: "member", memberId: "a" },
      },
      accounts: [{ ...pension("joint"), createdAt: plan.startDate }],
      snapshots: [],
      ownership: {
        accounts: { joint: equalSharedOwnership(household.members) },
      },
      recurringFlows: [
        payment("small", {
          toAccountId: "joint",
          currency: "USD",
          amount: sent,
          conversion: {
            provider: "Work",
            received: { currency: "GBP", amount: received },
          },
        }),
      ],
    });
    const member = buildRepository(scopeAssetTrackerData(data));
    expect(
      getCurrentCompensationAmounts(member, plan.startDate)
        ?.annualEmployeePensionContribution,
    ).toBeCloseTo(annual);
  },
);
