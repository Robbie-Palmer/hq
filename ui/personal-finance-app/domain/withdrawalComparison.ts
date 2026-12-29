import { minorUnits } from "finance-money";
import {
  type HouseholdPlan,
  type PlanAccount,
  projectHousehold,
} from "finance-portfolio";
import {
  type Jurisdiction,
  ruleDataset,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import { incrementalIncomeTaxPence } from "finance-tax-rules/household-tax";
import type { Ownership } from "./household";

export type WithdrawalOwner = {
  memberId: string;
  jurisdiction?: Jurisdiction;
  /** Other taxable income for each fiscal year, already included in cash flows. */
  income?: Record<string, number>;
};

export type WithdrawalAssumptions = {
  ownership: Record<string, Ownership>;
  people: WithdrawalOwner[];
  /** Omit to apply each account's flat rate. */
  freezeBandsAt?: string;
};

type Draw = {
  year: string;
  accountId: string;
  memberId: string;
  gross: number;
  tax: number;
  fee: number;
  net: number;
};

function ownerShares(account: PlanAccount, owners: Record<string, Ownership>) {
  const owner = owners[account.id];
  if (owner?.kind === "shared") return owner.shares;
  return [{ memberId: owner?.memberId ?? account.ownerId ?? "", share: 1 }];
}

function addDraw(ledger: Map<string, Draw>, draw: Omit<Draw, "net">) {
  const { year, accountId, memberId } = draw;
  const key = JSON.stringify([year, accountId, memberId]);
  const row = ledger.get(key) ?? {
    year,
    accountId,
    memberId,
    gross: 0,
    tax: 0,
    fee: 0,
    net: 0,
  };
  row.gross += draw.gross;
  row.tax += draw.tax;
  row.fee += draw.fee;
  row.net = row.gross - row.tax - row.fee;
  ledger.set(key, row);
}

// The fund engine groups settlements by a single investor. Refuse ambiguous
// ownership before it can pool tax allowances or split an owner's ledger.
function linkedFundOwners(
  plan: HouseholdPlan,
  owners: Record<string, Ownership>,
) {
  const investors = new Map<string, string>();
  for (const account of plan.accounts) {
    if (!account.fundTax) continue;
    const owner = owners[account.id];
    if (
      !account.ownerId ||
      owner?.kind === "shared" ||
      (owner && owner.memberId !== account.ownerId)
    ) {
      throw new Error("Linked funds require one matching owner per account.");
    }
    investors.set(account.id, account.ownerId);
  }
  return investors;
}

/** Fresh ledgers for each run. The engine can quote provisional draws many times
 * while solving gross from net, but only committed draws consume tax bands. */
export function withdrawalComparison(
  plan: HouseholdPlan,
  assumptions: WithdrawalAssumptions,
) {
  const investors = linkedFundOwners(plan, assumptions.ownership);
  const ledger = new Map<string, Draw>();
  const used = new Map<string, number>();
  const frozenYear =
    assumptions.freezeBandsAt && ukTaxYearForDate(assumptions.freezeBandsAt);
  const rules = ruleDataset.incomeTax.filter(
    (rule) => rule.taxYear === frozenYear,
  );
  let usedFallback = false;
  function taxFor(
    account: PlanAccount,
    year: string,
    memberId: string,
    gross: number,
    commit: boolean,
  ) {
    const flat = gross * account.taxRate;
    if (account.kind !== "pension" || !frozenYear) return flat;
    const key = JSON.stringify([year, memberId]);
    const person = assumptions.people.find((p) => p.memberId === memberId);
    const before = used.get(key) ?? person?.income?.[year] ?? 0;
    const region = person?.jurisdiction;
    if (!region || !rules.some((rule) => rule.jurisdictions.includes(region))) {
      if (commit) usedFallback = true;
      return flat;
    }
    const after = before + gross;
    if (commit) used.set(key, after);
    const opening = minorUnits(before);
    return (
      incrementalIncomeTaxPence(
        frozenYear,
        region,
        opening,
        minorUnits(after) - opening,
      ) / 100
    );
  }
  const months = projectHousehold(plan, (account, date, amount, commit) => {
    const year = ukTaxYearForDate(date);
    let total = 0;
    for (const { memberId, share } of ownerShares(
      account,
      assumptions.ownership,
    )) {
      const gross = amount * share;
      const tax = taxFor(account, year, memberId, gross, commit);
      total += tax;
      if (!commit || gross <= 0) continue;
      addDraw(ledger, {
        year,
        accountId: account.id,
        memberId,
        gross,
        tax,
        fee: gross * account.feeRate,
      });
    }
    return total;
  });
  for (const month of months) {
    for (const [accountId, payment] of Object.entries(month.fundTaxes ?? {})) {
      if (!payment.sale && !payment.tax) continue;
      const memberId = investors.get(accountId);
      if (!memberId) throw new Error("Unknown linked fund settlement.");
      addDraw(ledger, {
        year: payment.taxYear,
        accountId,
        memberId,
        gross: payment.sale,
        tax: payment.tax,
        fee: 0,
      });
    }
  }
  const rows = Array.from(ledger.values());
  return {
    rows,
    usedFallback,
    months,
    tax: rows.reduce((sum, row) => sum + row.tax, 0),
    fees: rows.reduce((sum, row) => sum + row.fee, 0),
    shortfall: months.find((month) => month.shortfall >= 0.005),
    remaining: months.at(-1)?.netWorth ?? 0,
  };
}

export type DrawRequest = {
  base: HouseholdPlan;
  alt: string[];
  options: WithdrawalAssumptions;
};

export function compareWithdrawals({ base, alt, options }: DrawRequest) {
  const trial = {
    ...base,
    preRetirementOrder: base.preRetirementOrder ?? base.withdrawalOrder,
    surplusIncomeOrder: base.surplusIncomeOrder ?? base.withdrawalOrder,
    withdrawalOrder: alt,
  };
  return [base, trial].map((plan) => {
    const { rows, usedFallback, tax, fees, shortfall, remaining } =
      withdrawalComparison(plan, options);
    return { rows, usedFallback, tax, fees, shortfall, remaining };
  });
}
