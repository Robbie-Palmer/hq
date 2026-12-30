"use client";

import { addYears, format, parseISO } from "date-fns";
import { sumAmounts } from "finance-money";
import type { PlanAccount } from "finance-portfolio";
import type { FundScenario } from "personal-finance-contracts/planner-drafts";
import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import {
  type AccountDetailView,
  compareRetirementProjectionRanges,
  isLiability,
  type RetirementAssumptionSet,
  type RetirementCapitalAccount,
  type RetirementHousingRelease,
  type RetirementProjectionFacts,
  type RetirementProjectionRangeComparison,
} from "@/personal-finance-app/domain";
import { firstWithdrawalDate } from "../domain/account";
import { type Currency, DEFAULT_BASE_CURRENCY } from "../domain/currency";
import { fundTaxProfiles } from "../domain/equityFunds";
import {
  defaultWithdrawalOrder,
  housingReleaseDestination,
  plannerAccessPolicy,
} from "../domain/forecastAccess";
import {
  DEFAULT_HOUSEHOLD,
  type Household,
  type Ownership,
} from "../domain/household";
import { allocatePensions } from "../domain/pensionContributions";
import type { PlannedMovement } from "../domain/plannedMovements";
import type { SpendingForecastBasis } from "../domain/portfolioReconciliation";
import { ukPensionAccess } from "../domain/profileAge";
import type { TrackedMortgage } from "../domain/projectionMortgage";
import {
  pensionContributionAccounts,
  type RecurringFlow,
} from "../domain/recurringFlow";
import {
  includedMortgageSpending,
  isOngoingPayment,
  type RetirementDefaults,
} from "../domain/retirementDefaults";
import {
  type RetirementPlan,
  RetirementPlanSchema,
} from "../domain/retirementPlan";

// Older builds share these slots across all views. Only read them for migration.
const LEGACY_STORAGE_KEY = "assettracker:retirement-stress-planner:v2";
const SHARED_STORAGE_KEY = "assettracker:retirement-stress-planner:v3";
// A v4 reader would ignore the selected property and overwrite it on mount.
const PREVIOUS_STORAGE_KEY = "assettracker:retirement-stress-planner:v4";
const STORAGE_KEY = "assettracker:retirement-stress-planner:v5";

export type RetirementStressDraft = {
  startDate: string;
  plannedRetirementDate: string;
  annualSpending: number;
  annualNetEmploymentIncome: number;
  delayedIncomeAnnual: number;
  delayedIncomeStartDate: string;
  // Older drafts auto-filled a date ten years ahead, even without an owner.
  pensionAccessDate?: string;
  pensionAccessOverride: string;
  taxableWithdrawalTaxRate: number;
  pensionWithdrawalTaxRate: number;
  continueEstimatedPayroll?: boolean;
  annualEmployeePensionContribution: number;
  annualEmployerPensionContribution: number;
  lowerIncomeRate: number;
  housingStrategy: "retain-home" | "release-equity";
  housingPropertyId?: string;
  housingReleaseDate: string;
  housingReleaseTax: number;
  housingReleaseFees: number;
  housingRetainedValue: number;
  assumptionSets: RetirementAssumptionSet[];
};

export type RetirementPlannerAccount = Pick<
  AccountDetailView,
  | "id"
  | "name"
  | "provider"
  | "currency"
  | "assetType"
  | "liquidity"
  | "taxWrapper"
  | "lifetimeIsaAccessDate"
  | "accessPolicy"
  | "expectedAnnualReturn"
  | "expectedReturnChanges"
  | "linkedAccountId"
  | "isOpen"
  | "latestBalance"
> & {
  estimatedAccess?: ReturnType<typeof ukPensionAccess>;
  estimatedOnlyPension?: boolean;
  inferredPension?: boolean;
  ownerId?: PlanAccount["ownerId"];
  fundTax?: PlanAccount["fundTax"];
};

export function retirementAccounts(
  tracker: {
    accountDetails: readonly RetirementPlannerAccount[];
    baseCurrency: AccountDetailView["currency"];
    household: Household;
    recurringFlows?: readonly RecurringFlow[];
    householdAccounts: readonly { id: string; ownership: Ownership }[];
    fundScenarios?: readonly FundScenario[];
  },
  date: string,
): RetirementPlannerAccount[] {
  const pensions = pensionContributionAccounts(
    tracker.recurringFlows ?? [],
    date,
  );
  const recorded = pensionContributionAccounts(
    (tracker.recurringFlows ?? []).filter(
      (flow) => flow.projection?.kind !== "payroll",
    ),
    date,
  );
  const owners = new Map(
    tracker.householdAccounts?.map((a) => [a.id, a.ownership]),
  );
  const accounts: RetirementPlannerAccount[] = (tracker.accountDetails ?? [])
    .filter((a) => a.isOpen && a.currency === tracker.baseCurrency)
    .map((account) => {
      const inferredPension =
        account.taxWrapper == null &&
        pensions.has(account.id) &&
        !isLiability(account.assetType) &&
        account.assetType !== "property";
      if (!inferredPension && account.taxWrapper !== "pension") return account;
      return {
        ...account,
        taxWrapper: "pension",
        estimatedOnlyPension: inferredPension && !recorded.has(account.id),
        inferredPension,
        estimatedAccess:
          account.currency === "GBP" && !account.accessPolicy
            ? ukPensionAccess(tracker.household, owners.get(account.id))
            : undefined,
      };
    });
  const eligible = accounts.flatMap((account) => {
    const owner = owners.get(account.id);
    const policy = plannerAccessPolicy(account, {
      pensionAccessOverride: "",
      taxableWithdrawalTaxRate: 0,
      pensionWithdrawalTaxRate: 0,
    });
    return account.assetType === "stocks" &&
      account.taxWrapper === "taxable" &&
      account.currency === "GBP" &&
      policy?.canFundOrdinarySpending === true &&
      firstWithdrawalDate(policy, date) <= date &&
      owner?.kind === "personal"
      ? [{ id: account.id, memberId: owner.memberId }]
      : [];
  });
  const profiles = fundTaxProfiles(tracker.fundScenarios ?? [], eligible);
  return accounts.map((account) => {
    const linked = profiles.get(account.id);
    return {
      ...account,
      ownerId: linked?.memberId,
      fundTax: linked?.profile,
    };
  });
}

const AssumptionSetSchema: z.ZodType<RetirementAssumptionSet> = z.object({
  id: z.string().trim().min(1),
  name: z.string(),
  annualReturn: z.number(),
  annualInflation: z.number(),
  annualSpendingChange: z.number(),
  annualFeeRate: z.number(),
  longevityYears: z.number(),
  earlyReturnShock: z.number(),
  earlyReturnShockYears: z.number(),
});

const BrowserDraftSchema = z.object({
  previousPlan: RetirementPlanSchema.optional(),
  startDate: z.iso.date(),
  plannedRetirementDate: z.iso.date(),
  annualSpending: z.number(),
  annualNetEmploymentIncome: z.number(),
  delayedIncomeAnnual: z.number(),
  delayedIncomeStartDate: z.iso.date(),
  pensionAccessDate: z.iso.date().optional(),
  pensionAccessOverride: z.union([z.literal(""), z.iso.date()]).default(""),
  taxableWithdrawalTaxRate: z.number(),
  pensionWithdrawalTaxRate: z.number(),
  continueEstimatedPayroll: z.boolean().optional(),
  annualEmployeePensionContribution: z.number(),
  annualEmployerPensionContribution: z.number(),
  lowerIncomeRate: z.number(),
  housingStrategy: z.enum(["retain-home", "release-equity"]),
  housingPropertyId: z.string().optional(),
  housingReleaseDate: z.iso.date(),
  housingReleaseTax: z.number(),
  housingReleaseFees: z.number(),
  housingRetainedValue: z.number(),
  assumptionSets: z.array(AssumptionSetSchema),
});

function dateYearsFrom(date: Date, years: number): string {
  return format(addYears(date, years), "yyyy-MM-dd");
}

export function initialDraft(
  defaults: RetirementDefaults,
): RetirementStressDraft {
  const start = parseISO(defaults.startDate);
  return {
    ...defaults,
    plannedRetirementDate: defaults.startDate,
    delayedIncomeAnnual: 0,
    delayedIncomeStartDate: dateYearsFrom(start, 15),
    pensionAccessOverride: "",
    taxableWithdrawalTaxRate: 0.1,
    pensionWithdrawalTaxRate: 0.2,
    lowerIncomeRate: 0.5,
    housingStrategy: "retain-home",
    housingReleaseDate: dateYearsFrom(start, 15),
    housingReleaseTax: 0,
    housingReleaseFees: 0,
    housingRetainedValue: 0,
    assumptionSets: [
      {
        id: "conservative",
        name: "Severe downside",
        annualReturn: 0.03,
        annualInflation: 0.035,
        annualSpendingChange: 0.005,
        annualFeeRate: 0.0075,
        longevityYears: 35,
        earlyReturnShock: -0.2,
        earlyReturnShockYears: 1,
      },
      {
        id: "central",
        name: "Central",
        annualReturn: 0.065,
        annualInflation: 0.025,
        annualSpendingChange: 0,
        annualFeeRate: 0.005,
        longevityYears: 35,
        earlyReturnShock: 0,
        earlyReturnShockYears: 0,
      },
      {
        id: "optimistic",
        name: "Optimistic",
        annualReturn: 0.09,
        annualInflation: 0.02,
        annualSpendingChange: -0.005,
        annualFeeRate: 0.0025,
        longevityYears: 35,
        earlyReturnShock: 0,
        earlyReturnShockYears: 0,
      },
    ],
  };
}

type BrowserEdits = {
  draft: RetirementStressDraft;
  previous: RetirementPlan | undefined;
  source?: { key: string; raw: string };
};

function readStoredDraft(key: string): BrowserEdits | null {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored == null) return null;
    const parsed = BrowserDraftSchema.safeParse(JSON.parse(stored));
    if (!parsed.success) return null;
    const { previousPlan, ...draft } = parsed.data;
    return { draft, previous: previousPlan, source: { key, raw: stored } };
  } catch {
    return null;
  }
}

function usePersistEdits(key: string, edits: BrowserEdits | null) {
  const written = useRef<string | null>(null);
  useEffect(() => {
    try {
      if (edits?.source?.key === key) {
        // Opening a draft must not write over newer edits from another tab.
        written.current = edits.source.raw;
      } else if (edits) {
        const raw = JSON.stringify({
          ...edits.draft,
          previousPlan: edits.previous,
        });
        window.localStorage.setItem(key, raw);
        written.current = raw;
      } else if (written.current !== null) {
        // Saving or reverting must not clear edits another tab has since made.
        if (window.localStorage.getItem(key) === written.current)
          window.localStorage.removeItem(key);
        written.current = null;
      }
    } catch {
      // The comparison remains usable in memory when storage is blocked or full.
    }
  }, [key, edits]);
}

function earlierDraftKey(household: Household, currency: Currency) {
  const scope = household.activeScope;
  const member = scope.kind === "member" ? scope.memberId : null;
  return `${STORAGE_KEY}:${JSON.stringify([household.id, member, currency])}`;
}

export function retirementDraftKey(
  household: Household,
  currency: Currency,
  localDatasetId?: string,
) {
  return `${earlierDraftKey(household, currency)}:${localDatasetId ?? "unassigned"}`;
}

function readEarlierDraft(key: string) {
  const draft =
    readStoredDraft(key) ??
    readStoredDraft(key.replace(STORAGE_KEY, PREVIOUS_STORAGE_KEY));
  if (
    draft ||
    key !== earlierDraftKey(DEFAULT_HOUSEHOLD, DEFAULT_BASE_CURRENCY)
  )
    return draft;
  return (
    readStoredDraft(SHARED_STORAGE_KEY) ?? readStoredDraft(LEGACY_STORAGE_KEY)
  );
}

function editablePlan(plan: RetirementPlan): RetirementStressDraft {
  const { currency: _currency, exploration: _exploration, ...fields } = plan;
  return { ...fields, pensionAccessOverride: plan.pensionAccessOverride ?? "" };
}

export function useStoredRetirementStressDraft(
  defaults: RetirementDefaults,
  storageKey: string,
  tracker: {
    retirementDraft?: RetirementPlan;
    baseCurrency: Currency;
    household: Household;
  },
) {
  const { retirementDraft: plan, baseCurrency, household } = tracker;
  const earlierKey = earlierDraftKey(household, baseCurrency);
  const unassignedKey = retirementDraftKey(household, baseCurrency);
  const initial = useMemo(
    () =>
      plan?.currency === baseCurrency
        ? editablePlan(plan)
        : initialDraft(defaults),
    [defaults, plan, baseCurrency],
  );
  const [edits, setEdits] = useState<BrowserEdits | null>(null);
  const [earlier, setEarlier] = useState<RetirementStressDraft | null>(null);
  useEffect(() => {
    setEdits(readStoredDraft(storageKey));
    // Creating the first account may give an older workspace its first ID.
    const unassigned =
      storageKey === unassignedKey ? null : readStoredDraft(unassignedKey);
    setEarlier((unassigned ?? readEarlierDraft(earlierKey))?.draft ?? null);
  }, [storageKey, earlierKey, unassignedKey]);
  usePersistEdits(storageKey, edits);

  const draft = edits?.draft ?? initial;
  const setDraft: Dispatch<SetStateAction<RetirementStressDraft>> = (change) =>
    setEdits((current) => ({
      draft:
        typeof change === "function"
          ? change(current?.draft ?? initial)
          : change,
      // An absent plan is itself the baseline until this editor saves or reverts.
      previous: current ? current.previous : plan,
    }));
  function saved(next: RetirementPlan) {
    // Preserve edits made while waiting for the Web Lock.
    setEdits((current) =>
      current && current.draft !== draft
        ? { draft: current.draft, previous: next }
        : null,
    );
  }
  return {
    draft,
    setDraft,
    earlier: edits ? null : earlier,
    previous: edits ? edits.previous : plan,
    saved,
    revert: () => setEdits(null),
  };
}

type HousingAccount = Pick<
  RetirementPlannerAccount,
  "id" | "name" | "assetType" | "linkedAccountId" | "isOpen" | "latestBalance"
>;

// Only the count and original mortgage links span the household. A member's
// forecast must never use another member's property or mortgage balance.
export function retirementHousingAccounts(tracker: {
  accountDetails: readonly HousingAccount[];
  householdAccounts?: readonly { id: string; linkedAccountId?: string }[];
  householdOpenPropertyCount?: number;
}) {
  const links = new Map(
    tracker.householdAccounts?.map((a) => [a.id, a.linkedAccountId]),
  );
  const openPropertyCount =
    tracker.householdOpenPropertyCount ??
    tracker.accountDetails.filter((a) => a.isOpen && a.assetType === "property")
      .length;
  const mortgages = tracker.accountDetails
    .filter((a) => a.isOpen && a.assetType === "mortgage")
    .map((a) => ({
      ...a,
      linkedAccountId: a.linkedAccountId ?? links.get(a.id),
    }));
  return { openPropertyCount, mortgages };
}

type HousingAccounts = ReturnType<typeof retirementHousingAccounts>;

function mortgageSettlements(
  propertyId: string,
  accounts: readonly RetirementCapitalAccount[],
  source: HousingAccounts,
) {
  const balances = new Map(accounts.map((a) => [a.id, a.balance]));
  return source.mortgages.flatMap((loan) => {
    const balance = balances.get(loan.id);
    const outstanding = balance ?? loan.latestBalance;
    if (outstanding != null && outstanding >= 0) return [];
    if (loan.linkedAccountId && loan.linkedAccountId !== propertyId) return [];
    if (!loan.linkedAccountId && source.openPropertyCount !== 1) {
      throw new Error(
        "Link each mortgage to a property before releasing home equity.",
      );
    }
    if (balance == null) {
      throw new Error(
        `Releasing home equity needs a balance in the plan currency for ${loan.name}.`,
      );
    }
    return [{ accountId: loan.id, amount: -balance }];
  });
}

function housingPlan(
  draft: RetirementStressDraft,
  accounts: readonly RetirementCapitalAccount[],
  source: HousingAccounts,
): RetirementHousingRelease[] | undefined {
  if (draft.housingStrategy !== "release-equity") return undefined;
  const properties = accounts.filter(
    (a) => a.assetType === "property" && a.balance > 0,
  );
  const destination = housingReleaseDestination(
    accounts,
    draft.startDate,
    draft.housingReleaseDate,
  );
  if (!properties.length || !destination) {
    throw new Error(
      "Releasing home equity needs a valued property and a withdrawal account available on the release date outside a pension or Lifetime ISA",
    );
  }
  const property = properties.find((a) => a.id === draft.housingPropertyId);
  if (!property) throw new Error("Choose a property to release home equity.");
  return [
    {
      id: "planned-home-equity-release",
      date: draft.housingReleaseDate,
      sourcePropertyAccountId: property.id,
      destinationAccountId: destination.id,
      grossProceeds: property.balance,
      retainedHousingValue: draft.housingRetainedValue,
      tax: draft.housingReleaseTax,
      fees: draft.housingReleaseFees,
      liabilitySettlements: mortgageSettlements(property.id, accounts, source),
    },
  ];
}

export function buildRetirementProjectionFacts(
  draft: RetirementStressDraft,
  availableAccounts: readonly RetirementPlannerAccount[],
  recurringFlows: readonly RecurringFlow[] = [],
  housingAccounts: HousingAccounts = retirementHousingAccounts({
    accountDetails: availableAccounts,
  }),
): RetirementProjectionFacts {
  const valued = availableAccounts.filter(
    (account) =>
      account.isOpen &&
      account.latestBalance != null &&
      Number.isFinite(account.latestBalance),
  );
  const accounts = valued.map(
    (account): RetirementCapitalAccount => ({
      id: account.id,
      name: account.name,
      provider: account.provider,
      assetType: account.assetType,
      liquidity: account.liquidity,
      taxWrapper: account.taxWrapper,
      lifetimeIsaAccessDate: account.lifetimeIsaAccessDate,
      accessPolicy: plannerAccessPolicy(account, draft),
      expectedAnnualReturn: account.expectedAnnualReturn,
      expectedReturnChanges: account.expectedReturnChanges,
      balance: account.latestBalance ?? 0,
      ownerId: account.ownerId,
      fundTax: account.fundTax,
    }),
  );
  const withdrawalOrder = defaultWithdrawalOrder(accounts);
  const contributionPlans = allocatePensions(
    {
      annualEmployeeGross: draft.annualEmployeePensionContribution,
      annualEmployer: draft.annualEmployerPensionContribution,
    },
    valued.filter((a) => a.taxWrapper === "pension"),
    draft.continueEstimatedPayroll
      ? recurringFlows
      : recurringFlows.filter(isOngoingPayment),
    draft.startDate,
  );
  return {
    openingSnapshot: true,
    startDate: draft.startDate,
    plannedRetirementDate: draft.plannedRetirementDate,
    annualSpending: draft.annualSpending,
    annualNetEmploymentIncome: draft.annualNetEmploymentIncome,
    delayedIncomeAnnual: draft.delayedIncomeAnnual,
    delayedIncomeStartDate: draft.delayedIncomeStartDate,
    contributionPlans,
    housingReleases: housingPlan(draft, accounts, housingAccounts),
    accounts,
    withdrawalOrder,
  };
}

// When a scenario starts later, skip earlier instalments and start with
// the scheduled loan balance immediately before the first remaining payment.
export function retirementMortgagePlan(
  accounts: readonly RetirementPlannerAccount[],
  mortgages: readonly TrackedMortgage[],
  { startDate, valuationDate }: { startDate: string; valuationDate: string },
  basis?: SpendingForecastBasis,
) {
  const loans = new Set(
    accounts
      .filter(
        (a) =>
          a.assetType === "mortgage" &&
          a.isOpen &&
          a.latestBalance != null &&
          a.latestBalance < 0,
      )
      .map((a) => a.id),
  );
  const included = mortgages.filter((m) => loans.has(m.accountId));
  if (!included.length) return { accounts, mortgage: undefined };
  const opening = new Map<string, number>();
  const mortgagePayments = included.flatMap(({ accountId, payments }) => {
    const remaining = payments.filter((p) => p.date >= startDate);
    opening.set(accountId, remaining[0] ? -remaining[0].openingBalance : 0);
    return remaining.map(({ date, principal, interest, fees }) => ({
      accountId,
      date,
      principal,
      interest,
      fees,
    }));
  });
  return {
    mortgage: {
      valuationDate,
      includedSpending: includedMortgageSpending(included, basis),
      payments: mortgagePayments,
    },
    accounts: accounts.map((a) => {
      const balance = opening.get(a.id);
      // The full schedule already accounts for loan interest, even when
      // the first bill falls more than one statement after the start.
      return balance == null
        ? a
        : {
            ...a,
            latestBalance: balance,
            expectedAnnualReturn: 0,
            expectedReturnChanges: [],
          };
    }),
  };
}

export function calculateRetirementStressComparison(input: {
  draft: RetirementStressDraft;
  accounts: readonly RetirementPlannerAccount[];
  recurringFlows?: readonly RecurringFlow[];
  housingAccounts?: HousingAccounts;
  plannedFlows?: readonly PlannedMovement[];
  mortgage?: NonNullable<ReturnType<typeof retirementMortgagePlan>["mortgage"]>;
}): {
  comparison: RetirementProjectionRangeComparison | null;
  error: string | null;
} {
  try {
    if (
      input.mortgage &&
      input.draft.startDate < input.mortgage.valuationDate
    ) {
      throw new Error(
        `Set Projection start to ${input.mortgage.valuationDate} or later. Tracked mortgage payments are only available from that valuation date.`,
      );
    }
    const facts = buildRetirementProjectionFacts(
      input.draft,
      input.accounts,
      input.recurringFlows,
      input.housingAccounts,
    );
    const included = input.mortgage?.includedSpending ?? 0;
    if (
      !Number.isFinite(included) ||
      included < 0 ||
      included > facts.annualSpending
    )
      throw new Error(
        "Annual household spending must include the tracked mortgage amount shown above.",
      );
    facts.annualSpending = sumAmounts(facts.annualSpending, -included);
    facts.mortgagePayments = input.mortgage?.payments;
    facts.plannedFlows = input.plannedFlows;
    return {
      comparison: compareRetirementProjectionRanges({
        facts,
        assumptionSets: input.draft.assumptionSets,
        pathOptions: {
          lowerIncomeRate: input.draft.lowerIncomeRate,
        },
      }),
      error: null,
    };
  } catch (cause) {
    return {
      comparison: null,
      error:
        cause instanceof Error ? cause.message : "The assumptions are invalid",
    };
  }
}
