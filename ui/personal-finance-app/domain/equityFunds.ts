import { minorUnits } from "finance-money";

import {
  type Jurisdiction,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import {
  type EquityFundPlan,
  projectEquityFund,
} from "finance-tax-rules/taxable-fund";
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
