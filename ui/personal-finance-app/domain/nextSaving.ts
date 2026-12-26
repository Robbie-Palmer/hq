import { Decimal, minorUnits } from "finance-money";
import {
  ruleDataset,
  ukTaxYearForDate,
} from "finance-tax-rules/historical-salary";
import { sellAfter } from "./equityFunds";
import type { MortgageTerms } from "./mortgage";
import { roundMoney } from "./mortgageInvestmentSimulation";
import { datedSalary } from "./projectedPayroll";
import type { SalaryHistoryRecord } from "./salaryHistory";
import { type SacrificeOffer, sacrificeQuote } from "./savingTradeoffs";

function incomeRule(offer: SacrificeOffer) {
  const year = ukTaxYearForDate(offer.date);
  return ruleDataset.incomeTax.find(
    (r) =>
      r.taxYear === year &&
      r.jurisdictions.includes(offer.jurisdiction) &&
      r.legalStatus === "enacted",
  );
}
/** Price dated salary changes once, using the latest rate in force on each day.
 * Annual salary-only estimate at a constant sacrifice rate, never payroll YTD. */
export function taxYearSalary(
  offer: SacrificeOffer,
  history: readonly SalaryHistoryRecord[],
  through?: string,
) {
  const rule = incomeRule(offer);
  if (!rule || offer.gross <= 0) return null;
  const from = rule.effectiveFrom,
    to = through && through < rule.effectiveTo ? through : rule.effectiveTo;
  const dated = datedSalary(history, from, to, offer.employee / offer.gross);
  if (!dated) return null;
  const { gross, employee } = dated;
  return {
    year: rule.taxYear,
    gross: roundMoney(gross),
    employee: roundMoney(employee),
    after: roundMoney(gross - employee),
    threshold: rule.personalAllowanceTaper.adjustedNetIncomeStartsAtPence / 100,
  };
}

export function allowanceRecovery(offer: SacrificeOffer) {
  const rule = incomeRule(offer);
  if (!rule) return null;
  const taper = rule.personalAllowanceTaper;
  const threshold = taper.adjustedNetIncomeStartsAtPence / 100;
  const excess = roundMoney(offer.gross - offer.employee - threshold);
  const width =
    ((rule.standardPersonalAllowancePence / 100) * taper.perExcessIncomePence) /
    taper.allowanceReductionPence;
  return excess > 0 && excess <= width ? { extra: excess, threshold } : null;
}

type Debt = { name: string; rate: number; balance: number; limit?: number };
export type SavingChoice = {
  label: string;
  value: number;
  note: string;
  gift?: boolean;
  accessible?: boolean;
};
type SavingInputs = {
  offer: SacrificeOffer;
  extra: number;
  investmentRate: number;
  pensionExitRate: number;
  incomeYield: number;
  isaConfirmed: boolean;
  accessibleOnly?: boolean;
  partner?: { name: string; room: number };
  debts: Debt[];
};

function invalidTrial({
  offer,
  extra,
  investmentRate,
  pensionExitRate,
  incomeYield,
}: SavingInputs) {
  return (
    ![
      extra,
      offer.gross,
      offer.employee,
      offer.employer,
      offer.isaUsed,
      offer.employerMatch,
      offer.remainingMatchable ?? 0,
      pensionExitRate,
      incomeYield,
    ].every((v) => Number.isSafeInteger(Math.round(v * 100)) && v >= 0) ||
    extra < 0.01 ||
    !Number.isSafeInteger(
      Math.round(
        (offer.employer + offer.gross + extra * offer.employerMatch) * 100,
      ),
    ) ||
    !Number.isFinite(investmentRate) ||
    investmentRate <= -1 ||
    investmentRate > 1 ||
    pensionExitRate > 1 ||
    incomeYield > 1 ||
    offer.employerMatch > 5 ||
    extra + offer.employee >= offer.gross
  );
}

/** Reserve capacity for other overpayments in the mortgage schedule's calendar year. */
export function remainingOverpaymentRoom(
  terms: MortgageTerms | undefined,
  date: string,
) {
  const cap = terms?.overpaymentAllowance;
  if (!terms || !cap || cap.chargeRate === 0) return undefined;
  const year = date.slice(0, 4);
  const committed = terms.overpayments.reduce(
    (sum, item) => (item.date.startsWith(year) ? sum + item.amount : sum),
    0,
  );
  return Math.max(0, roundMoney(cap.amount - committed));
}

function canOverpay(debt: Debt, cost: number) {
  return (
    debt.balance >= cost &&
    cost <= (debt.limit ?? Infinity) &&
    Number.isFinite(debt.rate) &&
    debt.rate >= 0
  );
}

/** One cash budget invested upfront. Annualised illustration, without changes to
 * contributions, account balances, scheduled repayments or household ownership. */
export function nextSaving(inputs: SavingInputs) {
  if (invalidTrial(inputs)) return null;
  const { offer, extra, investmentRate, debts, partner } = inputs;
  const quote = sacrificeQuote(offer, extra);
  if (!quote || quote.cost <= 0) return null;
  const { cost, isaRoom } = quote;
  const { firstSale, atWithdrawal } = compareWithdrawal(quote, inputs);
  const choices: SavingChoice[] = [];
  const add = (
    label: string,
    value: number,
    note: string,
    options: Pick<SavingChoice, "gift" | "accessible"> = {},
  ) => choices.push({ label, value: roundMoney(value), note, ...options });
  const taxFreeValue = cost * (1 + investmentRate);
  const firstYear = atWithdrawal(1);
  if (firstYear)
    add(
      "Workplace pension",
      firstYear.pension.proceeds,
      "Locked until pension access",
    );
  if (inputs.isaConfirmed && isaRoom >= cost)
    add("Your ISA", taxFreeValue, "Accessible · investment risk", {
      accessible: true,
    });
  else if (
    inputs.isaConfirmed &&
    partner &&
    partner.room >= cost &&
    partner.room <= roundMoney(isaRoom + offer.isaUsed)
  )
    add(
      `Gift for ${partner.name}’s ISA`,
      taxFreeValue,
      "Household value only · the gift belongs to them",
      { gift: true },
    );
  if (firstSale)
    add(
      "Taxable investment",
      firstSale.proceeds,
      "Accessible · UK accumulation fund sold after one year",
      {
        accessible: true,
      },
    );
  for (const debt of debts) {
    if (!canOverpay(debt, cost)) continue;
    add(
      `Overpay ${debt.name}`,
      cost * (1 + debt.rate),
      `${(100 * debt.rate).toFixed(2)}% interest avoided · check repayment charges`,
    );
  }
  choices.sort((a, b) => b.value - a.value);
  return {
    quote,
    atWithdrawal,
    choices,
    preferred: choices.find(
      (c) => !c.gift && (!inputs.accessibleOnly || c.accessible),
    ),
    recovery: allowanceRecovery(offer),
  };
}

/** Gross still available to sacrifice must exclude already processed pay.
 * Round upwards to payroll's increment, using pence for the threshold test. */
export function payrollTarget(
  offer: SacrificeOffer,
  taxableToDate = 0,
  remainingGross = offer.gross,
  adjustments = 0,
  stepBasisPoints = 1,
) {
  const rule = incomeRule(offer);
  if (
    !rule ||
    ![taxableToDate, remainingGross, adjustments].every((v) =>
      Number.isSafeInteger(Math.round(v * 100)),
    ) ||
    remainingGross <= 0 ||
    taxableToDate < 0 ||
    stepBasisPoints < 1 ||
    !Number.isSafeInteger(stepBasisPoints)
  )
    return null;
  const target = rule.personalAllowanceTaper.adjustedNetIncomeStartsAtPence;
  const gross = minorUnits(remainingGross);
  if (!gross) return null;
  const before = minorUnits(taxableToDate) + minorUnits(adjustments) + gross;
  const needed = Math.max(0, before - target);
  const bps = new Decimal(needed)
    .times(10000)
    .div(new Decimal(gross).times(stepBasisPoints))
    .ceil()
    .times(stepBasisPoints)
    .toNumber();
  if (bps >= 10000) return null;
  return {
    rate: bps / 100,
    threshold: target / 100,
    estimatedIncome: (before - Math.round((bps * gross) / 10000)) / 100,
  };
}

/** Effective annual growth from a single net cash cost to the spendable
 * proceeds. Employer uplift and withdrawal tax each apply exactly once. */
export function annualisedPensionOutcome(
  quote: Pick<
    NonNullable<ReturnType<typeof sacrificeQuote>>,
    "cost" | "pension"
  >,
  growth: number,
  exitTax: number,
  years: number,
) {
  if (
    ![quote.cost, quote.pension, growth, exitTax, years].every(
      Number.isFinite,
    ) ||
    !Number.isInteger(years) ||
    years <= 0 ||
    years > 60 ||
    quote.cost <= 0 ||
    quote.pension <= 0 ||
    growth <= -1 ||
    exitTax < 0 ||
    exitTax > 1
  )
    return null;
  const proceeds = quote.pension * (1 + growth) ** years * (1 - exitTax);
  if (!Number.isSafeInteger(Math.round(proceeds * 100))) return null;
  return {
    proceeds: roundMoney(proceeds),
    annualRate: (proceeds / quote.cost) ** (1 / years) - 1,
  };
}

function compareWithdrawal(
  quote: NonNullable<ReturnType<typeof sacrificeQuote>>,
  {
    offer,
    investmentRate,
    pensionExitRate,
    incomeYield,
    isaConfirmed,
  }: SavingInputs,
) {
  const { cost, isaRoom, pensionRoom } = quote;
  const taxableAt = (years: number) =>
    sellAfter(
      {
        date: offer.date,
        jurisdiction: offer.jurisdiction,
        pay: roundMoney(offer.gross - offer.employee),
        totalReturn: investmentRate,
        incomeYield,
        fund: "uk-accumulation",
        dividends: 0,
        interest: 0,
        gains: 0,
      },
      cost,
      years,
    );
  const firstSale = taxableAt(1);
  const atWithdrawal = (years: number) => {
    const pension = annualisedPensionOutcome(
      quote,
      investmentRate,
      pensionExitRate,
      years,
    );
    if (
      !pension ||
      pensionRoom < 0 ||
      !Number.isSafeInteger(
        Math.round(cost * (1 + investmentRate) ** years * 100),
      )
    )
      return null;
    const sale = years === 1 ? firstSale : taxableAt(years);
    const alternative = (
      annualRate: number,
      proceeds = roundMoney(cost * (1 + annualRate) ** years),
    ) => {
      return {
        proceeds,
        annualRate,
        pensionDifference: roundMoney(pension.proceeds - proceeds),
        rateDifferencePoints: (pension.annualRate - annualRate) * 100,
      };
    };
    return {
      pension,
      isa: alternative(investmentRate),
      isaAvailable: isaConfirmed && isaRoom >= cost,
      taxable:
        sale?.annualRate == null
          ? null
          : {
              ...sale,
              ...alternative(sale.annualRate, sale.proceeds),
            },
    };
  };
  return { firstSale, atWithdrawal };
}
