import { addMonths, format, parseISO } from "date-fns";
import { AccountWrapperSchema } from "personal-finance-contracts/account-wrapper";
import { PropertyProfileSchema } from "personal-finance-contracts/property";
import { z } from "zod";
import { CurrencySchema } from "./currency";
import { MortgageTermsSchema } from "./mortgage";

export const AccountIdSchema = z.string().min(1);
export type AccountId = z.infer<typeof AccountIdSchema>;

export const AssetTypeSchema = z.enum([
  "cash",
  "stocks",
  "bonds",
  "reits",
  "crypto",
  "property",
  "mortgage",
  "debt",
]);
export type AssetType = z.infer<typeof AssetTypeSchema>;

export const LiquidityTierSchema = z.enum(["cash", "liquid", "illiquid"]);
export type LiquidityTier = z.infer<typeof LiquidityTierSchema>;

export const TaxWrapperSchema = z.enum(["taxable", "isa", "pension"]);
export type TaxWrapper = z.infer<typeof TaxWrapperSchema>;

export const WithdrawalTaxTreatmentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tax-free") }),
  z.object({
    kind: z.literal("fixed-rate"),
    rate: z.number().min(0).lt(1),
  }),
  z.object({
    kind: z.literal("unsupported"),
    reason: z.string().trim().min(1),
  }),
]);
export type WithdrawalTaxTreatment = z.infer<
  typeof WithdrawalTaxTreatmentSchema
>;

export const AccountAccessPolicySchema = z
  .object({
    /** First date on which the account can fund ordinary spending. */
    accessibleFromDate: z.iso.date().optional(),
    /** Operational delay before money can be withdrawn after the forecast starts. */
    accessDelayMonths: z.number().int().nonnegative().default(0),
    /** Fee deducted from each gross withdrawal. */
    withdrawalFeeRate: z.number().min(0).lt(1).default(0),
    /** Tax calculation supported for withdrawals from this account. */
    taxTreatment: WithdrawalTaxTreatmentSchema.optional(),
    /** Whether a forecast may use this account for ordinary spending. */
    canFundOrdinarySpending: z.boolean().optional(),
  })
  .refine(
    (policy) =>
      policy.taxTreatment?.kind !== "fixed-rate" ||
      policy.taxTreatment.rate + policy.withdrawalFeeRate < 1,
    { message: "Withdrawal tax and fee rates must total less than 100%" },
  );
export type AccountAccessPolicy = z.infer<typeof AccountAccessPolicySchema>;

/** Liabilities carry negative balances; their rate is the interest charged */
export function isLiability(assetType: AssetType): boolean {
  return assetType === "mortgage" || assetType === "debt";
}

/**
 * A change to the expected annual return from a given date, e.g. a savings
 * rate cut or a mortgage fix expiring. The account's base
 * expectedAnnualReturn applies before the first change.
 */
export const ExpectedReturnChangeSchema = z.object({
  date: z.iso.date(),
  rate: z.number().gt(-1, "Rate must be above -100%"),
});
export type ExpectedReturnChange = z.infer<typeof ExpectedReturnChangeSchema>;

export const AccountContentSchema = z
  .object({
    id: AccountIdSchema,
    name: z.string().min(1),
    provider: z.string().min(1),
    currency: CurrencySchema,
    assetType: AssetTypeSchema,
    /** Stable debt identity used to prevent duplicating an account as an obligation. */
    liabilityId: z.string().trim().min(1).optional(),
    /** UK tax treatment for income, disposals, and annual contributions. */
    taxWrapper: AccountWrapperSchema.optional(),
    /** How readily this account can fund spending without waiting or penalties. */
    liquidity: LiquidityTierSchema.optional(),
    /** Retirement withdrawal rules, separate from the account's net-worth value. */
    accessPolicy: AccountAccessPolicySchema.optional(),
    // For debt accounts this is the interest rate, compounding the (negative)
    // balance further from zero. Constrained like ExpectedReturnChange.rate —
    // a return at or below -100% can't compound.
    expectedAnnualReturn: z.number().gt(-1, "Rate must be above -100%"),
    expectedReturnChanges: z.array(ExpectedReturnChangeSchema).optional(),
    /**
     * Inter-linked accounts, e.g. a mortgage secured on a property. Lets the
     * tracker derive figures like home equity (property value + mortgage
     * balance) without the user maintaining them.
     */
    linkedAccountId: AccountIdSchema.optional(),
    /** Forward repayment assumptions anchored to the latest recorded balance. */
    mortgageTerms: MortgageTermsSchema.optional(),
    propertyProfile: PropertyProfileSchema.optional(),
    createdAt: z.iso.date(),
    closedAt: z.iso.date().optional(),
  })
  .refine((a) => !a.propertyProfile || a.assetType === "property", {
    message: "Only property accounts can have a use history.",
    path: ["propertyProfile"],
  })
  .refine(
    (account) =>
      account.taxWrapper !== "lifetime-isa" ||
      (account.assetType !== "property" && !isLiability(account.assetType)),
    {
      message: "Property and debt accounts cannot be Lifetime ISAs",
      path: ["taxWrapper"],
    },
  )
  .refine(
    (account) => account.liabilityId == null || isLiability(account.assetType),
    {
      message: "Only liability accounts can carry a liability ID",
      path: ["liabilityId"],
    },
  );

export type AccountContent = z.infer<typeof AccountContentSchema>;

export type Account = AccountContent & {
  /** Only present on projected equity deducted from the recorded owner's home. */
  allocatedFromPropertyId?: AccountId;
  /** Derived from current ownership when indexing, never stored in backups. */
  lifetimeIsaAccessDate?: string;
};

export function startsIlliquid(wrapper: Account["taxWrapper"]) {
  return wrapper === "pension" || wrapper === "lifetime-isa";
}

export function forecastAccessPolicy(
  account: Pick<
    Account,
    "taxWrapper" | "lifetimeIsaAccessDate" | "accessPolicy"
  >,
): AccountAccessPolicy | undefined {
  const saved = account.accessPolicy;
  if (account.taxWrapper !== "lifetime-isa") return saved;
  const earliest = account.lifetimeIsaAccessDate;
  const requested = saved?.accessibleFromDate;
  return {
    accessDelayMonths: 0,
    withdrawalFeeRate: 0,
    ...saved,
    accessibleFromDate:
      earliest && requested && requested > earliest ? requested : earliest,
    canFundOrdinarySpending:
      !!earliest && saved?.canFundOrdinarySpending !== false,
    taxTreatment: saved?.taxTreatment ?? { kind: "tax-free" },
  };
}

export function firstWithdrawalDate(
  policy: AccountAccessPolicy,
  startDate: string,
) {
  const delayed =
    policy.accessDelayMonths === 0
      ? startDate
      : format(
          addMonths(parseISO(startDate), policy.accessDelayMonths),
          "yyyy-MM-dd",
        );
  return policy.accessibleFromDate && policy.accessibleFromDate > delayed
    ? policy.accessibleFromDate
    : delayed;
}

type LiquidityAccount = Pick<
  Account,
  "assetType" | "liquidity" | "name" | "provider" | "taxWrapper"
>;

function hasPensionName(account: LiquidityAccount) {
  return /\b(pension|sipp)\b/i.test(`${account.name} ${account.provider}`);
}

/**
 * Resolve liquidity for new and previously stored accounts. Older data did
 * not have an explicit tier, so pension accounts need a small name-based
 * migration rule while ordinary investments remain liquid.
 */
export function accountLiquidity(account: LiquidityAccount): LiquidityTier {
  if (account.taxWrapper === "lifetime-isa") return "illiquid";
  if (account.liquidity != null) return account.liquidity;
  if (account.assetType === "cash") return "cash";
  if (account.assetType === "property" || account.assetType === "mortgage") {
    return "illiquid";
  }
  if (hasPensionName(account)) return "illiquid";
  return "liquid";
}

/** FI counts retirement savings even before their withdrawal date. */
export function countsTowardsFi(
  account: LiquidityAccount,
  payrollPension = false,
) {
  if (account.assetType === "property" || account.assetType === "mortgage")
    return false;
  return (
    accountLiquidity(account) !== "illiquid" ||
    account.taxWrapper === "pension" ||
    account.taxWrapper === "lifetime-isa" ||
    payrollPension ||
    (account.taxWrapper == null && hasPensionName(account)) ||
    account.assetType === "debt"
  );
}

export function defaultLiquidityForAssetType(
  assetType: AssetType,
): LiquidityTier {
  if (assetType === "cash") return "cash";
  if (assetType === "property" || assetType === "mortgage") return "illiquid";
  return "liquid";
}

/** The expected annual return in force on a given date */
export { effectiveExpectedReturn } from "finance-portfolio/history";
