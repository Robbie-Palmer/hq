import fc from "fast-check";
import { expect, it } from "vitest";
import { parameters } from "../../../scripts/testing/financeProperties";
import { projectEquityFund } from "../src/taxableFund";

const pence = fc.integer({ min: 0, max: 20_000_000 });
const holding = fc.record({
  marketPence: fc.integer({ min: 1, max: 20_000_000 }),
  pooledCostPence: pence, isaPence: pence, otherGainsPence: pence, incomePence: pence,
  retirementIncomePence: pence, annualDrawPence: fc.integer({min: 0, max: 3_000_000}),
  totalReturn: fc.integer({ min: -90, max: 30 }).map(v => v / 100),
  incomeYield: fc.integer({ min: 0, max: 10 }).map(v => v / 100),
  withdrawal: fc.constantFrom("isa-first", "taxable-first"),
  migration: fc.constantFrom("none", "room", "exempt"),
});

// Full sign-off also runs the regular suite with the larger fuzz sample.
const fundOptions = parameters.numRuns > 100 ? { timeout: 180_000 } : {};

it("conserves cash and acquisition costs across changing prices, retirement and Bed and ISA", fundOptions, () => {
  fc.assert(fc.property(holding, sample => {
    const years = projectEquityFund({
      ...sample, taxYear:"2026-27", jurisdiction:"england-and-northern-ireland",
      fund:"uk-accumulation", workingYears:1, retirementYears:3,
      otherDividendsPence:0, interestPence:0, firstIsaRoomPence:0, laterIsaRoomPence:2_000_000,
    });
    let market = sample.marketPence, cost = sample.pooledCostPence, cash = 0;
    for (const row of years) {
      expect(row.closing.market).toBe(market + row.appreciation + row.distribution - row.salePence);
      expect(row.closing.cost).toBe(cost + row.distribution - (row.salePence - row.gain));
      expect(row.closing.cash + row.transfer + row.paid + row.incomeTax + row.capitalTax)
        .toBe(cash + row.salePence + row.isaDraw);
      expect(row.liquidated).toBe(row.closing.isa + row.closing.market + row.closing.cash +
        row.capitalTax - row.liquidationCapitalTax);
      expect(row.paid + row.shortfall).toBe(row.retired ? sample.annualDrawPence : 0);
      expect(row.transfer).toBeLessThanOrEqual(row.year === 1 || sample.migration === "none" ? 0 : 2_000_000);
      expect(Math.min(row.closing.market, row.closing.cost, row.closing.isa, row.closing.losses)).toBeGreaterThanOrEqual(0);
      // A sub-penny holding can round to zero without being sold.
      if (!row.salePence) expect(row.gain).toBe(0);
      else if (!row.closing.market) expect(row.closing.cost).toBe(0);
      ({ market, cost, cash } = row.closing);
    }
  }), parameters);
});
