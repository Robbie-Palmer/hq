// @vitest-environment node
import { PersonalCatalogue } from "personal-finance-contracts/fund-market";
import { expect, it } from "vitest";
import { portfolioExposure } from "../../domain/exposure";
import {
  catalogueHeader,
  fundLinks,
  importCatalogue,
} from "../../domain/fundCatalogue";
import {
  disclosureWeights,
  holdingsHeader,
  parseFundHoldings,
  parseVanguardHoldings,
} from "../../domain/vanguardHoldings";

const csv =
  catalogueHeader +
  "\nGB00BD3RZ582,FTSE Global All Cap Index - A GBP Acc,Equity,accumulation,unspecified,0.23%,2026-06-30,2026-08-20,9\nIE00BK5BQT80,FTSE All-World ETF - (USD) Acc,Equity,accumulation,unspecified,0.19%,2026-07-28,2026-08-20,4";
const { entries } = importCatalogue(csv, []);
const householdId = "11111111-1111-4111-8111-111111111111";
const sources = [
  { id: "work", name: "Work", amount: 1000 },
  { id: "sipp", name: "SIPP", amount: 2000 },
  { id: "home", name: "House", amount: 5000, assetType: "property" as const },
  { id: "bank", name: "Cash", cashCurrency: "GBP", amount: 500 },
];

it("reconciles a two-fund workplace pension against a SIPP, preserving missing weights and household scope", () => {
  const allocations = [
    { householdId, sourceId: "work", isin: "GB00BD3RZ582", basisPoints: 6000 },
    { householdId, sourceId: "work", isin: "IE00BK5BQT80", basisPoints: 4000 },
    { householdId, sourceId: "sipp", isin: "GB00BD3RZ582", basisPoints: 10000 },
  ];
  const catalogue = PersonalCatalogue.parse({
    revision: 1,
    entries,
    allocations,
  });
  expect(
    PersonalCatalogue.safeParse({
      ...catalogue,
      allocations: allocations.map((a, i) =>
        i ? a : { ...a, basisPoints: 6001 },
      ),
    }).success,
  ).toBe(false);
  expect(fundLinks(sources, "other", catalogue).links.size).toBe(0);
  const { links } = fundLinks(sources, householdId, catalogue);
  const sets = [...links].map(([isin, fractions]) => {
    const { snapshot } = parseFundHoldings(
      `${holdingsHeader}\n${isin},2026-01-01,Same company,${isin === "GB00BD3RZ582" ? 50 : 25},Tech,US`,
      "2026-01-01",
      isin,
    );
    return {
      ids: new Set(fractions.keys()),
      fractions,
      weights: disclosureWeights(snapshot),
    };
  });
  const portfolio = portfolioExposure(
    sources,
    "",
    "holding",
    sets,
    "investments",
  );
  expect(portfolio).toMatchObject({
    total: 3000,
    unknown: 1600,
    groups: [{ name: "Same company", amount: 1400 }],
  });
  expect(
    portfolioExposure(sources, "", "country", sets, "investments", "work"),
  ).toMatchObject({ total: 1000, unknown: 600 });
  expect(
    portfolioExposure(sources, "", "sector", sets[0], "fund", "work"),
  ).toMatchObject({ total: 600, unknown: 300 });
  expect(portfolioExposure(sources, "", "currency", sets, "all")).toMatchObject(
    { total: 8500, unknown: 8000 },
  );
});

it("keeps the newest costs and matches the ETF share class, not the similarly named index fund", () => {
  expect(
    importCatalogue(csv.replaceAll("2026-08-20", "2025-01-01"), entries),
  ).toMatchObject({ accepted: 0, skipped: 2 });
  expect(() =>
    importCatalogue(csv.replace("GB00BD3RZ582", "GB00BD3RZ581"), []),
  ).toThrow("row 2");
  const matrix = [
    ["Vanguard FTSE All-World UCITS ETF (USD) Accumulating"],
    ["As at 31 Mar 2025"],
    ["Holding name", "% of market value", "Region", "Sector"],
    ["A", "50%", "US", "Tech"],
  ];
  expect(
    parseVanguardHoldings(matrix, "2025-04-01", entries[1]).snapshot.date,
  ).toBe("2025-03-31");
  expect(() => parseVanguardHoldings(matrix, "2025-04-01", entries[0])).toThrow(
    "Expected",
  );
  expect(() =>
    parseFundHoldings(
      `${holdingsHeader}\nIE00BK5BQT80,2026-01-01,One,90,,`,
      "2026-01-01",
      "GB00BD3RZ582",
    ),
  ).toThrow("row 2");
});
