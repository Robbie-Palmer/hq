import {
  afterTaxAndFeesReturn,
  prepareOutcomes,
  roundMoney,
} from "./mortgageInvestmentSimulation";
import type {
  MortgageInvestmentComparison,
  MortgageInvestmentComparisonInput,
  MortgageInvestmentSensitivity,
} from "./mortgageInvestmentTypes";

export type {
  MortgageInvestmentComparison,
  MortgageInvestmentComparisonInput,
  MortgageInvestmentOutcome,
  MortgageInvestmentPoint,
  MortgageInvestmentSensitivity,
  MortgageInvestmentStrategy,
} from "./mortgageInvestmentTypes";

function findBreakEvenReturn(
  compareAtReturn: (rate: number) => number,
): number | null {
  let low = -0.5;
  let high = 0.5;
  let lowDelta = compareAtReturn(low);
  const highDelta = compareAtReturn(high);
  if (lowDelta === 0) return low;
  if (highDelta === 0) return high;
  if (Math.sign(lowDelta) === Math.sign(highDelta)) return null;
  for (let iteration = 0; iteration < 24; iteration++) {
    const middle = (low + high) / 2;
    const delta = compareAtReturn(middle);
    if (Math.abs(delta) < 0.01) return middle;
    if (Math.sign(delta) === Math.sign(lowDelta)) {
      low = middle;
      lowDelta = delta;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

export function compareMortgageOverpaymentWithInvestment(
  input: MortgageInvestmentComparisonInput,
): MortgageInvestmentComparison {
  const outcomeFor = prepareOutcomes(input);
  const netInvestmentReturn = afterTaxAndFeesReturn(
    input.investmentAnnualReturn,
    input.investmentAnnualFeeRate,
    input.investmentTaxRate,
  );
  const stressedInvestmentReturn = afterTaxAndFeesReturn(
    input.investmentAnnualReturn -
      input.investmentVolatility * input.investmentStressMultiple,
    input.investmentAnnualFeeRate,
    input.investmentTaxRate,
  );
  return {
    input,
    netInvestmentReturn,
    stressedInvestmentReturn,
    overpay: outcomeFor(
      "overpay",
      netInvestmentReturn,
      stressedInvestmentReturn,
    ),
    invest: outcomeFor("invest", netInvestmentReturn, stressedInvestmentReturn),
    breakEvenInvestmentReturn: findBreakEvenReturn((rate) => {
      const net = afterTaxAndFeesReturn(
        rate,
        input.investmentAnnualFeeRate,
        input.investmentTaxRate,
      );
      return (
        outcomeFor("invest", net).netWorth - outcomeFor("overpay", net).netWorth
      );
    }),
  };
}

export function buildMortgageInvestmentSensitivity(
  input: MortgageInvestmentComparisonInput,
  mortgageRates: readonly number[],
  investmentReturns: readonly number[],
): MortgageInvestmentSensitivity[] {
  return mortgageRates.flatMap((mortgageRate) => {
    const outcomeFor = prepareOutcomes({
      ...input,
      initialMortgageRate: mortgageRate,
      rateChanges: [],
    });
    return investmentReturns.map((investmentReturn) => {
      const net = afterTaxAndFeesReturn(
        investmentReturn,
        input.investmentAnnualFeeRate,
        input.investmentTaxRate,
      );
      return {
        mortgageRate,
        investmentReturn,
        investNetWorthAdvantage: roundMoney(
          outcomeFor("invest", net).netWorth -
            outcomeFor("overpay", net).netWorth,
        ),
      };
    });
  });
}
