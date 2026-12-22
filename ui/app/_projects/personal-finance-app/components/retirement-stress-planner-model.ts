"use client";

import { addYears, format, parseISO } from "date-fns";
import {
  type Dispatch,
  type SetStateAction,
  useEffect,
  useMemo,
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
} from "@/app/_projects/personal-finance-app/domain";
import { type Currency, DEFAULT_BASE_CURRENCY } from "../domain/currency";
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
import { ukPensionAccess } from "../domain/profileAge";
import {
  pensionContributionAccounts,
  type RecurringFlow,
} from "../domain/recurringFlow";
import type { RetirementDefaults } from "../domain/retirementDefaults";

// Older tabs still write v2 and reject drafts without the old access date.
const LEGACY_STORAGE_KEY = "assettracker:retirement-stress-planner:v2";
const STORAGE_KEY = "assettracker:retirement-stress-planner:v3";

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
  annualEmployeePensionContribution: number;
  annualEmployerPensionContribution: number;
  lowerIncomeRate: number;
  housingStrategy: "retain-home" | "release-equity";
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
  | "isOpen"
  | "latestBalance"
> & {
  estimatedAccess?: ReturnType<typeof ukPensionAccess>;
  inferredPension?: boolean;
};

export function retirementAccounts(
  tracker: {
    accountDetails: readonly RetirementPlannerAccount[];
    baseCurrency: AccountDetailView["currency"];
    household: Household;
    recurringFlows?: readonly RecurringFlow[];
    householdAccounts: readonly { id: string; ownership: Ownership }[];
  },
  date: string,
): RetirementPlannerAccount[] {
  const pensions = pensionContributionAccounts(
    tracker.recurringFlows ?? [],
    date,
  );
  const owners = new Map(
    tracker.householdAccounts?.map((a) => [a.id, a.ownership]),
  );
  return (tracker.accountDetails ?? [])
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
        inferredPension,
        estimatedAccess:
          account.currency === "GBP" && !account.accessPolicy
            ? ukPensionAccess(tracker.household, owners.get(account.id))
            : undefined,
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

const RetirementStressDraftSchema: z.ZodType<RetirementStressDraft> = z.object({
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
  annualEmployeePensionContribution: z.number(),
  annualEmployerPensionContribution: z.number(),
  lowerIncomeRate: z.number(),
  housingStrategy: z.enum(["retain-home", "release-equity"]),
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

function readStoredDraft(key: string): RetirementStressDraft | null {
  try {
    const stored = window.localStorage.getItem(key);
    if (stored == null) return null;
    const parsed = RetirementStressDraftSchema.safeParse(JSON.parse(stored));
    if (parsed.success) return parsed.data;
  } catch {
    return null;
  }
  return null;
}

function writeStoredDraft(key: string, draft: RetirementStressDraft): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // The comparison remains usable in memory when storage is blocked or full.
  }
}

// The original unscoped draft belongs to the default GBP household. Never
// carry those amounts into an individual member's or another currency's plan.
export function retirementDraftKey(household: Household, currency: Currency) {
  const scope = household.activeScope;
  const member = scope.kind === "member" ? scope.memberId : null;
  if (
    household.id === DEFAULT_HOUSEHOLD.id &&
    !member &&
    currency === DEFAULT_BASE_CURRENCY
  )
    return STORAGE_KEY;
  return `${STORAGE_KEY}:${JSON.stringify([household.id, member, currency])}`;
}

export function useStoredRetirementStressDraft(
  defaults: RetirementDefaults,
  storageKey: string,
): [RetirementStressDraft, Dispatch<SetStateAction<RetirementStressDraft>>] {
  const initial = useMemo(() => initialDraft(defaults), [defaults]);
  const [saved, setSaved] = useState<RetirementStressDraft | null>(null);

  useEffect(() => {
    setSaved(
      readStoredDraft(storageKey) ??
        (storageKey === STORAGE_KEY
          ? readStoredDraft(LEGACY_STORAGE_KEY)
          : null),
    );
  }, [storageKey]);

  // Until the first edit, follow the tracker without freezing a copy on disk.
  useEffect(() => {
    if (saved) writeStoredDraft(storageKey, saved);
  }, [saved, storageKey]);

  return [
    saved ?? initial,
    (change) =>
      setSaved((current) =>
        typeof change === "function" ? change(current ?? initial) : change,
      ),
  ];
}

export function buildRetirementProjectionFacts(
  draft: RetirementStressDraft,
  availableAccounts: readonly RetirementPlannerAccount[],
  recurringFlows: readonly RecurringFlow[] = [],
): RetirementProjectionFacts {
  const accounts = availableAccounts
    .filter(
      (account) =>
        account.isOpen &&
        account.latestBalance != null &&
        Number.isFinite(account.latestBalance),
    )
    .map(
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
      }),
    );
  const withdrawalOrder = defaultWithdrawalOrder(accounts);
  const property = accounts.find(({ assetType }) => assetType === "property");
  const contributionPlans = allocatePensions(
    {
      annualEmployeeGross: draft.annualEmployeePensionContribution,
      annualEmployer: draft.annualEmployerPensionContribution,
    },
    accounts.filter((a) => a.taxWrapper === "pension").map((a) => a.id),
    recurringFlows,
    draft.startDate,
  );
  let housingReleases: RetirementHousingRelease[] | undefined;
  if (draft.housingStrategy === "release-equity") {
    const releaseDestination = housingReleaseDestination(
      accounts,
      draft.startDate,
      draft.housingReleaseDate,
    );
    if (property == null || releaseDestination == null) {
      throw new Error(
        "Releasing home equity needs a valued property and a withdrawal account available on the release date outside a pension or Lifetime ISA",
      );
    }
    housingReleases = [
      {
        id: "planned-home-equity-release",
        date: draft.housingReleaseDate,
        sourcePropertyAccountId: property.id,
        destinationAccountId: releaseDestination.id,
        grossProceeds: property.balance,
        retainedHousingValue: draft.housingRetainedValue,
        tax: draft.housingReleaseTax,
        fees: draft.housingReleaseFees,
        liabilitySettlements: accounts
          .filter(
            ({ assetType, balance }) => assetType === "mortgage" && balance < 0,
          )
          .map(({ id, balance }) => ({ accountId: id, amount: -balance })),
      },
    ];
  }
  return {
    startDate: draft.startDate,
    plannedRetirementDate: draft.plannedRetirementDate,
    annualSpending: draft.annualSpending,
    annualNetEmploymentIncome: draft.annualNetEmploymentIncome,
    delayedIncomeAnnual: draft.delayedIncomeAnnual,
    delayedIncomeStartDate: draft.delayedIncomeStartDate,
    contributionPlans,
    housingReleases,
    accounts,
    withdrawalOrder,
  };
}

export function calculateRetirementStressComparison(input: {
  draft: RetirementStressDraft;
  accounts: readonly RetirementPlannerAccount[];
  recurringFlows?: readonly RecurringFlow[];
}): {
  comparison: RetirementProjectionRangeComparison | null;
  error: string | null;
} {
  try {
    return {
      comparison: compareRetirementProjectionRanges({
        facts: buildRetirementProjectionFacts(
          input.draft,
          input.accounts,
          input.recurringFlows,
        ),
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
