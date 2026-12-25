import { describe, expect, it } from "vitest";
import { type EquityFundPlan, investorFundTax, monthlyFundTax, policyIncomeTaxChange, projectEquityFund, withOpeningFundPurchase } from "../src/taxableFund";

const holding: EquityFundPlan = {
  taxYear: "2026-27", jurisdiction: "england-and-northern-ireland",
  incomePence: 6_000_000, otherDividendsPence: 0, interestPence: 0, otherGainsPence: 0,
  fund: "uk-accumulation", totalReturn: 0.08, incomeYield: 0.02,
  marketPence: 10_000_000, pooledCostPence: 10_000_000, isaPence: 0,
  workingYears: 1, retirementYears: 0, retirementIncomePence: 0, annualDrawPence: 0,
  withdrawal: "taxable-first", migration: "none", firstIsaRoomPence: 0, laterIsaRoomPence: 0,
};
const rows = (patch: Partial<EquityFundPlan>) => projectEquityFund({ ...holding, ...patch });

describe("annual equity fund cash and tax", () => {
  it.each([
    [3_000_000, 16_125, 54_000], // £1,500 at 10.75%, £3,000 at 18%
    [6_000_000, 53_625, 72_000],
    [10_000_000, 93_625, 72_000], // £1,000 of Personal Allowance lost
    [13_000_000, 59_025, 72_000],
  ])("taxes a £100k accumulation holding alongside %i pence of pay", (incomePence, tax, cgt) => {
    const [row] = rows({ incomePence });
    expect(row).toMatchObject({
      distribution: 200_000, appreciation: 600_000, incomeTax: tax,
      salePence: tax, capitalTax: 0, liquidationCapitalTax: cgt,
      liquidated: 10_800_000 - tax - cgt,
    });
  });

  it("uses the reportable income once and removes the proportional acquisition cost on a partial sale", () => {
    // £108k market value, £102k adjusted pool. £54k sale realises £3k.
    const [row] = rows({ fund: "offshore-reporting-accumulation", workingYears: 0,
      retirementYears: 1, annualDrawPence: 5_400_000 });
    expect(row).toMatchObject({ incomeTax: 0, paid: 5_400_000, capitalTax: 0,
      gain: 300_000, closing: { market: 5_400_000, cost: 5_100_000 },
      liquidated: 5_346_000 });
  });

  it("applies other dividends, income and gains before taxing a sale across both CGT bands", () => {
    // £50,270 − £46,000 salary − £500 dividends − £770 interest − £2,000 distribution = £1,000.
    expect(rows({ incomePence: 4_600_000, otherDividendsPence: 50_000,
      interestPence: 77_000, otherGainsPence: 300_000 })[0]).toMatchObject({
      incomeTax: 21_500, liquidationCapitalTax: 138_000,
    });
  });

  it("resets annual ISA room, sells within the exemption and preserves the residual cost", () => {
    const [first, second, third] = rows({ totalReturn: 0, incomeYield: 0, pooledCostPence: 5_000_000,
      workingYears: 3, migration: "exempt", firstIsaRoomPence: 0, laterIsaRoomPence: 2_000_000 });
    expect(first?.transfer).toBe(0);
    expect(second).toMatchObject({ transfer: 600_000, capitalTax: 0, gain: 300_000 });
    expect(third?.closing).toMatchObject({ market: 8_800_000, cost: 4_400_000, isa: 1_200_000 });
  });

  it("grosses up a combined withdrawal and ISA purchase without reusing the exemption", () => {
    // £30k sale, £15k gain, £2,880 CGT, £7,120 spent and £20k subscribed.
    const [row] = rows({ totalReturn: 0, incomeYield: 0, pooledCostPence: 5_000_000,
      workingYears: 0, retirementYears: 1, retirementIncomePence: 6_000_000,
      migration: "room", firstIsaRoomPence: 3_000_000, annualDrawPence: 712_000 });
    expect(row).toMatchObject({ salePence: 3_000_000, capitalTax: 288_000,
      transfer: 2_000_000, paid: 712_000, closing: { market: 7_000_000, isa: 2_000_000 } });
  });

  it.each(["isa-first", "taxable-first"] as const)("funds spending until both accounts run out with %s", withdrawal => {
    const [first, last] = rows({ withdrawal, workingYears: 0, retirementYears: 2, isaPence: 2_000_000,
      totalReturn: 0, incomeYield: 0, annualDrawPence: 7_000_000 });
    expect(first?.isaDraw).toBe(withdrawal === "isa-first" ? 2_000_000 : 0);
    expect(last).toMatchObject({ shortfall: 2_000_000, liquidated: 0, closing: { market: 0, isa: 0, cost: 0 } });
  });

  it("offsets current losses against other gains and carries only the excess", () => {
    const [first, second] = rows({ workingYears: 2, totalReturn: -0.1, incomeYield: 0,
      otherGainsPence: 400_000, migration: "room", firstIsaRoomPence: 2_000_000,
      pooledCostPence: 36_000_000 });
    expect(first?.capitalTax).toBe(-24_000);
    expect(first?.closing.losses).toBe(5_528_000);
    expect(second?.closing.losses).toBe(5_428_000);
    expect(second?.capitalTax).toBe(-24_000);
  });

  it.each([{ taxYear: "2032-33" }, { jurisdiction: "scotland" }, { fund: "non-reporting" },
    { pooledCostPence: -1 }, { workingYears: 1.1 }])("rejects unsupported inputs %o", patch => {
    expect(() => rows(patch as Partial<EquityFundPlan>)).toThrow(RangeError);
  });
});

it.each([[199, 0], [200, 40], [201, 40]])("rounds remaining Personal Allowance up with %i pence of dividends", (dividends, extraTax) => {
  const [row] = rows({ marketPence: dividends * 100, pooledCostPence: dividends * 100,
    incomeYield: 0.01, incomePence: 10_000_000 });
  expect(row?.incomeTax).toBe(extraTax);
});

it("advances reviewed years and identifies the last known rules for later years", () => {
  const trial = { taxYear: "2025-26", workingYears: 3 };
  const years = rows(trial);
  expect(years.map(y => [y.taxYear,y.ruleYear])).toEqual([
    ["2025-26","2025-26"], ["2026-27","2026-27"], ["2027-28","2026-27"],
  ]);
  expect(years[0]?.incomeTax).toBe(50_625);
  expect(years[1]?.incomeTax).toBeGreaterThan(rows({...trial, rules:"start-year"})[1]?.incomeTax ?? Infinity);
});

it("applies the enacted 2027 savings rate where dividends reduce the savings allowance", () => {
  // £49k pay plus £1k interest. £2k dividend lowers savings allowance by £500.
  const trial = {taxYear:"2027-28",incomePence:4_900_000,interestPence:100_000,rules:"reviewed" as const};
  const [row] = rows(trial);
  expect(row?.savingsYear).toBe("2027-28");
  expect(row?.incomeTax).toBe((rows({...trial,taxYear:"2026-27"})[0]?.incomeTax ?? 0) + 1000);
});

it("allocates opening cost in the same share-class order as a one-penny purchase", () => {
  const positions = ["B", "A"].map(isin => ({
    isin, amountPence: 100, pooledCostPence: 80, incomeYield: 0,
  }));
  const profile = { ...holding, pooledCostPence: 160 };
  expect(withOpeningFundPurchase(profile, 1).pooledCostPence).toBe(161);
  const mixed = withOpeningFundPurchase({ ...profile, positions }, 1);
  expect(mixed.positions).toEqual([
    { ...positions[1], pooledCostPence: 81 }, positions[0],
  ]);
  expect(positions[1]?.pooledCostPence).toBe(80);
});

it("resets the gain exemption on 6 April and carries only losses left after the year's disposals", () => {
  const assess = monthlyFundTax({...holding, pooledCostPence: 1_200_000, incomeYield:0}, "2050-01-01");
  const period = {opening: 10_000, priceIndex:1, purchases:0, accrueIncome:true};
  // £5k sale with £6k basis leaves a £1k loss. Next year's disposal
  // realises £5k, leaving £1k taxable after the exemption and loss.
  expect(assess({...period,date:"2027-04-05",disposals:5000,closing:5000})).toMatchObject({
    gainPence:-100_000, costPence:600_000, tax:0, taxYear:"2026-27",
  });
  expect(assess({...period,opening:5000,date:"2027-04-06",disposals:11000,closing:0})).toMatchObject({
    gainPence:500_000, costPence:0, tax:240, taxYear:"2027-28",
  });
});

it("taxes nominal gains while settling the bill in today's pounds", () => {
  const assess = monthlyFundTax({...holding, pooledCostPence: 2_000_000, incomeYield:0}, "2050-01-01");
  // Flat in real terms. £4k nominal gain less £3k exemption costs £240 nominal.
  expect(assess({date:"2028-06-01",opening:20000,purchases:0,disposals:20000,closing:0,
    priceIndex:1.2,accrueIncome:true})).toMatchObject({gainPence:400_000,tax:200,costPence:0});
});

describe("future tax policy in today's pounds", () => {
  it.each([
    ["indexed", 0, 648],
    ["frozen", 22_855, 720],
    ["higher", 60_000, 780],
  ] as const)("applies %s to pay and a separate investor's disposal", (kind, payChange, cgt) => {
    const policy = { kind, baseYear: "2026-27", inflation: 0.1 };
    const pay = (year: string) => policyIncomeTaxChange(policy, year, holding.jurisdiction, 3_000_000);
    // £30k grows to £33k. A frozen allowance leaves £20,430 taxable vs £17,430 today.
    expect(pay("2026-27")).toBe(0);
    expect(pay("2027-28")).toBe(payChange);
    // £11k proceeds less £5k cost. Tax £2,700 or £3,000 at 24% or 26%.
    const assess = monthlyFundTax({ ...holding, policy, pooledCostPence: 500_000 }, "2030-01-01");
    const sale = assess({
      date: "2027-05-01",
      opening: 10000,
      purchases: 0,
      disposals: 10000,
      closing: 0,
      priceIndex: 1.1,
      accrueIncome: false,
    });
    expect(sale.tax * 1.1).toBeCloseTo(cgt, 2);
  });
});

it.each(["unknown", "2027-29"])("rejects invalid tax year %s before falling back", (taxYear) => {
  expect(() => rows({ taxYear, rules: "reviewed" })).toThrow(/tax year/);
});

it("retains sub-penny holdings and their basis without realising a loss", () => {
  const [first, next] = rows({ marketPence: 100, pooledCostPence: 100,
    totalReturn: -0.999, incomeYield: 0, workingYears: 2 });
  for (const year of [first, next]) {
    expect(year).toMatchObject({ salePence: 0, gain: 0, closing: { cost: 100, losses: 0 } });
  }
});

it.each([-1, -2, NaN, Infinity, Number.MAX_VALUE])("rejects unusable inflation %s", (inflation) => {
  const policy = { kind: "frozen" as const, baseYear: "2026-27", inflation };
  expect(() => policyIncomeTaxChange(policy, "2028-29", holding.jurisdiction, 0)).toThrow(/inflation/);
});

it.each([0, -1, NaN, Infinity])("rejects price index %s before assessment", (priceIndex) => {
  const assess = monthlyFundTax({ ...holding, pooledCostPence: 0 }, "2050-01-01");
  expect(() => assess({ date: "2027-05-01", opening: 0, disposals: 0, purchases: 0, closing: 0,
    priceIndex, accrueIncome: false })).toThrow(/price index/);
});

it("retries an incomplete month without posting earlier purchases twice", () => {
  const profile = { ...holding, pooledCostPence: 0, incomeYield: 0 };
  const create = () => investorFundTax([{ id: "a", profile }, { id: "b", profile }], "2050-01-01");
  const assess = create();
  const purchase = { opening: 0, purchases: 100, disposals: 0, closing: 100 };
  const month = { date: "2027-05-01", priceIndex: 1, accrueIncome: false,
    movements: new Map([["a", purchase]]) };
  expect(() => assess(month)).toThrow(/Missing linked fund/);
  month.movements.set("b", { ...purchase, purchases: Number.MAX_VALUE });
  expect(() => assess(month)).toThrow(/penny precision/);
  month.movements.set("b", purchase);
  const retried = assess(month);
  expect(retried).toEqual(create()(month));
  expect(retried.map(row => row.costPence)).toEqual([10000, 10000]);
});

it("keeps a monthly holding's cost through a rounded zero and a recovery", () => {
  const assess = monthlyFundTax({ ...holding, pooledCostPence: 100 }, "2050-01-01");
  const month = { opening: 1, priceIndex: 1, accrueIncome: false, disposals: 0, purchases: 0 };
  expect(assess({ ...month, date: "2027-01-01", closing: 0.001 })).toMatchObject({
    costPence: 100, gainPence: 0,
  });
  expect(assess({ ...month, date: "2027-02-01", opening: 0.001, closing: 0, disposals: 2 }))
    .toMatchObject({ costPence: 0, gainPence: 100 });
});

it("carries a property loss into the next tax year and includes rental profit in the fund sale rate", () => {
  const profile = { ...holding, incomePence: 4_000_000, pooledCostPence: 0, incomeYield: 0 };
  const assess = investorFundTax([{ id: "fund", profile }], "2050-01-01");
  const sale = (date: string, sold: number, propertyLoss: number) => assess({
    date, priceIndex: 1, accrueIncome: false,
    movements: new Map([["fund", { opening: 6000, disposals: sold, purchases: 0, closing: 6000 - sold }]]),
    property: { gainPence: -propertyLoss, paidPence: 0, taxableProfitPence: 1_500_000 },
  });
  expect(sale("2026-04-05", 0, 200_000)[0]?.tax).toBe(0);
  // £6,000 gain less the £3,000 exemption and £2,000 prior loss, at the higher rate.
  expect(sale("2026-04-06", 6000, 0)[0]?.tax).toBe(240);
});
