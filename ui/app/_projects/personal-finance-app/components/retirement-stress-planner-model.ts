"use client";

import { addYears, format } from "date-fns";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { z } from "zod";
import {
  type AccountAccessPolicy,
  type AccountDetailView,
  compareRetirementProjectionRanges,
  isLiability,
  type RetirementAssumptionSet,
  type RetirementCapitalAccount,
  type RetirementHousingRelease,
  type RetirementProjectionFacts,
  type RetirementProjectionRangeComparison,
} from "@/app/_projects/personal-finance-app/domain";

const STORAGE_KEY = "assettracker:retirement-stress-planner:v2";

export type RetirementStressDraft = {
  startDate: string;
  plannedRetirementDate: string;
  annualSpending: number;
  annualNetEmploymentIncome: number;
  delayedIncomeAnnual: number;
  delayedIncomeStartDate: string;
  pensionAccessDate: string;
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
>;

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
  pensionAccessDate: z.iso.date(),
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

function initialDraft(annualSpending: number): RetirementStressDraft {
  const start = new Date();
  start.setDate(1);
  return {
    startDate: format(start, "yyyy-MM-dd"),
    plannedRetirementDate: dateYearsFrom(start, 10),
    annualSpending,
    annualNetEmploymentIncome: 48_000,
    delayedIncomeAnnual: 12_000,
    delayedIncomeStartDate: dateYearsFrom(start, 15),
    pensionAccessDate: dateYearsFrom(start, 10),
    taxableWithdrawalTaxRate: 0.1,
    pensionWithdrawalTaxRate: 0.2,
    annualEmployeePensionContribution: 0,
    annualEmployerPensionContribution: 0,
    lowerIncomeRate: 0.5,
    housingStrategy: "retain-home",
    housingReleaseDate: dateYearsFrom(start, 15),
    housingReleaseTax: 0,
    housingReleaseFees: 5_000,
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

function readStoredDraft(): RetirementStressDraft | null {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored == null) return null;
    const parsed = RetirementStressDraftSchema.safeParse(JSON.parse(stored));
    if (parsed.success) return parsed.data;
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    return null;
  }
  return null;
}

function writeStoredDraft(draft: RetirementStressDraft): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // The comparison remains usable in memory when storage is blocked or full.
  }
}

export function useStoredRetirementStressDraft(
  annualSpending: number,
): [RetirementStressDraft, Dispatch<SetStateAction<RetirementStressDraft>>] {
  const [draft, setDraft] = useState(() => initialDraft(annualSpending));
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const stored = readStoredDraft();
    if (stored != null) setDraft(stored);
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (loaded) writeStoredDraft(draft);
  }, [draft, loaded]);

  return [draft, setDraft];
}

function fallbackAccessPolicy(
  account: RetirementPlannerAccount,
  draft: RetirementStressDraft,
): AccountAccessPolicy | undefined {
  // The projection derives this policy from the individual owner's access date.
  if (account.taxWrapper === "lifetime-isa") return;
  if (isLiability(account.assetType) || account.assetType === "property") {
    return {
      accessDelayMonths: 0,
      withdrawalFeeRate: 0,
      taxTreatment: {
        kind: "unsupported",
        reason: "This account cannot fund ordinary retirement spending",
      },
      canFundOrdinarySpending: false,
    };
  }
  if (account.taxWrapper === "pension") {
    return {
      accessibleFromDate: draft.pensionAccessDate,
      accessDelayMonths: 0,
      withdrawalFeeRate: 0,
      taxTreatment: {
        kind: "fixed-rate",
        rate: draft.pensionWithdrawalTaxRate,
      },
      canFundOrdinarySpending: true,
    };
  }
  if (account.taxWrapper === "isa" || account.assetType === "cash") {
    return {
      accessDelayMonths: 0,
      withdrawalFeeRate: 0,
      taxTreatment: { kind: "tax-free" },
      canFundOrdinarySpending: true,
    };
  }
  return {
    accessDelayMonths: 0,
    withdrawalFeeRate: 0,
    taxTreatment: {
      kind: "fixed-rate",
      rate: draft.taxableWithdrawalTaxRate,
    },
    canFundOrdinarySpending: true,
  };
}

function withdrawalPriority(account: RetirementCapitalAccount): number {
  if (account.taxWrapper === "lifetime-isa") return 2;
  if (account.assetType === "cash") return 0;
  if (account.taxWrapper === "taxable" || account.taxWrapper == null) return 1;
  if (account.taxWrapper === "isa") return 2;
  return 3;
}

export function buildRetirementProjectionFacts(
  draft: RetirementStressDraft,
  availableAccounts: readonly RetirementPlannerAccount[],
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
        accessPolicy:
          account.accessPolicy ?? fallbackAccessPolicy(account, draft),
        expectedAnnualReturn: account.expectedAnnualReturn,
        expectedReturnChanges: account.expectedReturnChanges,
        balance: account.latestBalance ?? 0,
      }),
    );
  const withdrawalOrder = accounts
    .filter(
      (account) =>
        !isLiability(account.assetType) && account.assetType !== "property",
    )
    .toSorted(
      (left, right) =>
        withdrawalPriority(left) - withdrawalPriority(right) ||
        left.name.localeCompare(right.name),
    )
    .map(({ id }) => id);
  const pension = accounts.find(({ taxWrapper }) => taxWrapper === "pension");
  const property = accounts.find(({ assetType }) => assetType === "property");
  const releaseDestination = accounts.find(
    ({ id, taxWrapper }) =>
      taxWrapper !== "lifetime-isa" && withdrawalOrder.includes(id),
  );
  const contributionPlan = {
    accountId: pension?.id ?? "",
    annualEmployeeGross: draft.annualEmployeePensionContribution,
    annualEmployer: draft.annualEmployerPensionContribution,
  };
  let housingReleases: RetirementHousingRelease[] | undefined;
  if (draft.housingStrategy === "release-equity") {
    if (property == null || releaseDestination == null) {
      throw new Error(
        "Releasing home equity needs a valued property and a withdrawal account",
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
    contributionPlan,
    housingReleases,
    accounts,
    withdrawalOrder,
  };
}

export function calculateRetirementStressComparison(input: {
  draft: RetirementStressDraft;
  accounts: readonly RetirementPlannerAccount[];
}): {
  comparison: RetirementProjectionRangeComparison | null;
  error: string | null;
} {
  try {
    return {
      comparison: compareRetirementProjectionRanges({
        facts: buildRetirementProjectionFacts(input.draft, input.accounts),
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
