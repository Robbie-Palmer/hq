import {
  type Account,
  type AccountAccessPolicy,
  AccountAccessPolicySchema,
  accountLiquidity,
  firstWithdrawalDate,
  forecastAccessPolicy,
  isLiability,
} from "./account";
import type { ukPensionAccess } from "./profileAge";
import type { RetirementCapitalAccount } from "./retirementCapital";

type ForecastAccount = Pick<
  Account,
  | "assetType"
  | "taxWrapper"
  | "liquidity"
  | "provider"
  | "name"
  | "accessPolicy"
  | "lifetimeIsaAccessDate"
> & {
  estimatedAccess?: ReturnType<typeof ukPensionAccess>;
};

type WithdrawalAssumptions = {
  pensionAccessOverride: string;
  taxableWithdrawalTaxRate: number;
  pensionWithdrawalTaxRate: number;
};

function spendingEnabled(account: ForecastAccount) {
  return (
    account.accessPolicy?.canFundOrdinarySpending ??
    accountLiquidity(account) !== "illiquid"
  );
}

export function pensionAccessDate(account: ForecastAccount, override: string) {
  if (account.accessPolicy)
    return spendingEnabled(account)
      ? account.accessPolicy.accessibleFromDate
      : undefined;
  return override || account.estimatedAccess?.date;
}

export function restrictedInvestment(account: ForecastAccount) {
  return (
    !isLiability(account.assetType) &&
    account.assetType !== "property" &&
    account.taxWrapper !== "pension" &&
    account.taxWrapper !== "lifetime-isa" &&
    !spendingEnabled(account)
  );
}

function withdrawalTax(
  account: ForecastAccount,
  draft: WithdrawalAssumptions,
): AccountAccessPolicy["taxTreatment"] {
  if (account.accessPolicy?.taxTreatment)
    return account.accessPolicy.taxTreatment;
  if (account.taxWrapper === "pension")
    return { kind: "fixed-rate", rate: draft.pensionWithdrawalTaxRate };
  if (account.taxWrapper === "isa" || account.assetType === "cash")
    return { kind: "tax-free" };
  return { kind: "fixed-rate", rate: draft.taxableWithdrawalTaxRate };
}

export function plannerAccessPolicy(
  account: ForecastAccount,
  draft: WithdrawalAssumptions,
): AccountAccessPolicy | undefined {
  if (account.taxWrapper === "lifetime-isa")
    return forecastAccessPolicy(account);
  const saved = account.accessPolicy ?? {
    accessDelayMonths: 0,
    withdrawalFeeRate: 0,
  };
  if (
    isLiability(account.assetType) ||
    account.assetType === "property" ||
    restrictedInvestment(account)
  ) {
    return { ...saved, canFundOrdinarySpending: false };
  }
  const pension = account.taxWrapper === "pension";
  const accessibleFromDate = pension
    ? pensionAccessDate(account, draft.pensionAccessOverride)
    : saved.accessibleFromDate;
  if (pension && !accessibleFromDate)
    return { ...saved, canFundOrdinarySpending: false };
  const policy = AccountAccessPolicySchema.safeParse({
    ...saved,
    accessibleFromDate,
    canFundOrdinarySpending: true,
    taxTreatment: withdrawalTax(account, draft),
  });
  if (!policy.success)
    throw new Error(`${account.name}: ${policy.error.issues[0]?.message}`);
  return policy.data;
}

export function housingReleaseDestination(
  accounts: readonly RetirementCapitalAccount[],
  startDate: string,
  releaseDate: string,
) {
  return accounts
    .filter(
      (a) =>
        a.taxWrapper !== "pension" &&
        a.taxWrapper !== "lifetime-isa" &&
        a.accessPolicy?.canFundOrdinarySpending &&
        firstWithdrawalDate(a.accessPolicy, startDate) <= releaseDate,
    )
    .toSorted(compareWithdrawals)[0];
}

function withdrawalPriority(account: RetirementCapitalAccount): number {
  if (account.taxWrapper === "pension") return 3;
  if (account.taxWrapper === "lifetime-isa") return 2;
  if (account.assetType === "cash") return 0;
  return account.taxWrapper === "isa" ? 2 : 1;
}

function compareWithdrawals(
  left: RetirementCapitalAccount,
  right: RetirementCapitalAccount,
) {
  return (
    withdrawalPriority(left) - withdrawalPriority(right) ||
    left.name.localeCompare(right.name)
  );
}

export function defaultWithdrawalOrder(
  accounts: readonly RetirementCapitalAccount[],
) {
  return accounts
    .filter((a) => a.accessPolicy?.canFundOrdinarySpending)
    .toSorted(compareWithdrawals)
    .map(({ id }) => id);
}
