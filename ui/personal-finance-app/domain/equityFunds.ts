import { minorUnits } from "finance-money";
import type { HouseholdPlan } from "finance-portfolio";
import {
  type Jurisdiction,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import {
  type EquityFundPlan,
  projectEquityFund,
} from "finance-tax-rules/taxable-fund";
import type { Ownership } from "personal-finance-contracts/ownership";
import {
  type FundScenario,
  fundLinkIssue,
} from "personal-finance-contracts/planner-drafts";
import type { AccountDetailView } from "./assetTrackerViews";

/** UI amounts are pounds, rates are fractions. One annual tax position per investor. */
export type FundInputs = {
  date: string;
  rules?: EquityFundPlan["rules"];
  jurisdiction: Jurisdiction;
  pay: number;
  totalReturn: number;
  incomeYield: number;
  fund: EquityFundPlan["fund"];
  dividends: number;
  interest: number;
  gains: number;
};

function fundPurchase(
  inputs: FundInputs,
  amount: number,
  years: number,
): EquityFundPlan {
  return {
    taxYear: ukTaxYearForDate(inputs.date),
    rules: inputs.rules ?? "reviewed",
    jurisdiction: inputs.jurisdiction,
    incomePence: minorUnits(inputs.pay),
    otherDividendsPence: minorUnits(inputs.dividends),
    interestPence: minorUnits(inputs.interest),
    otherGainsPence: minorUnits(inputs.gains),
    fund: inputs.fund,
    totalReturn: inputs.totalReturn,
    incomeYield: inputs.incomeYield,
    marketPence: minorUnits(amount),
    pooledCostPence: minorUnits(amount),
    isaPence: 0,
    workingYears: years,
    retirementYears: 0,
    retirementIncomePence: 0,
    annualDrawPence: 0,
    withdrawal: "taxable-first",
    migration: "none",
    firstIsaRoomPence: 0,
    laterIsaRoomPence: 0,
  };
}

function results(plan: EquityFundPlan) {
  const years = projectEquityFund(plan);
  const last = years.at(-1);
  if (!last) throw new RangeError("Choose at least one year.");
  const incomeTax = years.reduce((sum, r) => sum + r.incomeTax, 0);
  const cgt =
    years.reduce((sum, r) => sum + r.capitalTax, 0) -
    last.capitalTax +
    last.liquidationCapitalTax;
  return { years, net: last.liquidated, incomeTax, cgt };
}

export function sellAfter(inputs: FundInputs, cost: number, years: number) {
  try {
    const { net, incomeTax, cgt } = results(fundPurchase(inputs, cost, years));
    const proceeds = net / 100;
    return {
      proceeds,
      annualRate: proceeds >= 0 ? (proceeds / cost) ** (1 / years) - 1 : null,
      incomeTax: incomeTax / 100,
      cgt: cgt / 100,
    };
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

export type FundTrial = FundInputs & {
  amount: number;
  pooledCost: number;
  isa: number;
  workingYears: number;
  retirementYears: number;
  retirementIncome: number;
  draw: number;
  firstRoom: number;
  laterRoom: number;
  exemptOnly: boolean;
};

export function compareFunds(trial: FundTrial) {
  if (trial.amount === 0 && trial.isa === 0)
    throw new RangeError("Enter the value of the fund or ISA to compare.");
  const plan = {
    ...fundPurchase(trial, trial.amount, trial.workingYears),
    pooledCostPence: minorUnits(trial.pooledCost),
    isaPence: minorUnits(trial.isa),
    retirementYears: trial.retirementYears,
    retirementIncomePence: minorUnits(trial.retirementIncome),
    annualDrawPence: minorUnits(trial.draw),
    firstIsaRoomPence: minorUnits(trial.firstRoom),
    laterIsaRoomPence: minorUnits(trial.laterRoom),
  };
  function path(
    withdrawal: EquityFundPlan["withdrawal"],
    migration: EquityFundPlan["migration"],
  ) {
    const { years, net, incomeTax, cgt } = results({
      ...plan,
      withdrawal,
      migration,
    });
    const firstGap = years.find((r) => r.shortfall > 0 || r.closing.cash < 0);
    return {
      withdrawal,
      migration,
      years,
      net,
      firstGap: firstGap?.year,
      paid: years.reduce((s, r) => s + r.paid, 0),
      moved: years.reduce((s, r) => s + r.transfer, 0),
      tax: incomeTax + cgt,
    };
  }
  const migration = trial.exemptOnly ? "exempt" : "room";
  const paths = [path("taxable-first", "none")];
  const canMove =
    trial.amount > 0 && (trial.firstRoom > 0 || trial.laterRoom > 0);
  const canDraw = trial.retirementYears > 0 && trial.draw > 0;
  if (canDraw && trial.isa && trial.amount)
    paths.push(path("isa-first", "none"));
  if (canMove) {
    paths.push(path("taxable-first", migration));
    if (canDraw) paths.push(path("isa-first", migration));
  }
  return paths;
}

type FundHousehold = {
  fundScenarios?: readonly FundScenario[];
  householdAccounts: readonly { id: string; ownership: Ownership }[];
  accountDetails: readonly Pick<
    AccountDetailView,
    "id" | "isOpen" | "assetType" | "taxWrapper" | "currency"
  >[];
};

export function eligibleFunds(
  t: FundHousehold,
  plan: HouseholdPlan,
  memberId: string,
) {
  return plan.accounts.filter((a) => {
    const owner = t.householdAccounts?.find((b) => b.id === a.id)?.ownership;
    const detail = t.accountDetails?.find((b) => b.id === a.id);
    return (
      a.kind === "taxable" &&
      a.accessibleFrom &&
      a.accessibleFrom <= plan.startDate &&
      owner?.kind === "personal" &&
      owner.memberId === memberId &&
      detail?.taxWrapper === "taxable" &&
      detail.currency === "GBP" &&
      detail.assetType === "stocks" &&
      detail.isOpen
    );
  });
}

export function linkFundTaxes(t: FundHousehold, plan: HouseholdPlan) {
  if (!t.fundScenarios?.length) return plan;
  const result = { ...plan, accounts: plan.accounts.map((a) => ({ ...a })) };
  const eligible = t.fundScenarios.flatMap((scenario) =>
    eligibleFunds(t, result, scenario.memberId).map((account) => ({
      id: account.id,
      memberId: scenario.memberId,
    })),
  );
  for (const [id, linked] of fundTaxProfiles(t.fundScenarios, eligible)) {
    const account = result.accounts.find((candidate) => candidate.id === id);
    if (!account) continue;
    account.ownerId = linked.memberId;
    account.taxRate = 0;
    account.fundTax = linked.profile;
  }
  return result;
}

type LinkedFundTax = NonNullable<HouseholdPlan["accounts"][number]["fundTax"]>;

export function fundTaxProfiles(
  scenarios: readonly FundScenario[],
  eligibleAccounts: readonly { id: string; memberId: string }[],
) {
  const issue = fundLinkIssue(scenarios);
  if (issue) throw new Error(issue);
  const profiles = new Map<
    string,
    { memberId: string; profile: LinkedFundTax }
  >();
  const accountOwners = new Map(
    eligibleAccounts.map((account) => [account.id, account.memberId]),
  );
  const accountIds = new Set(
    scenarios.flatMap((scenario) =>
      scenario.accountId ? [scenario.accountId] : [],
    ),
  );
  for (const accountId of accountIds) {
    const links = scenarios.filter((row) => row.accountId === accountId);
    const first = links[0];
    const memberId = accountOwners.get(accountId);
    if (!first || memberId !== first.memberId) continue;
    const positions = links.map((row) => ({
      isin: row.isin,
      amountPence: minorUnits(row.amount),
      pooledCostPence: minorUnits(row.pooledCost),
      incomeYield: row.incomeYield,
    }));
    const total = positions.reduce((n, pos) => n + pos.amountPence, 0);
    profiles.set(accountId, {
      memberId,
      profile: {
        isin: links.length === 1 ? first.isin : undefined,
        positions: links.length > 1 ? positions : undefined,
        jurisdiction: first.jurisdiction,
        taxYear: ukTaxYearForDate(first.date),
        rules: first.rules,
        incomePence: minorUnits(first.pay),
        retirementIncomePence: minorUnits(first.retirementIncome),
        otherDividendsPence: minorUnits(first.dividends),
        otherGainsPence: minorUnits(first.gains),
        interestPence: minorUnits(first.interest),
        pooledCostPence: positions.reduce((n, p) => n + p.pooledCostPence, 0),
        incomeYield:
          positions.reduce((n, p) => n + p.amountPence * p.incomeYield, 0) /
          total,
      },
    });
  }
  return profiles;
}
