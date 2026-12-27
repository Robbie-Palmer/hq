import { expect, it } from "vitest";
import { exposureTemplate, portfolioExposure } from "../../domain/exposure";

const sources = [
  { id: "a", name: "ISA", amount: 200 },
  { id: "b", name: "Pension", amount: 100 },
  { id: "c", name: "Bank", cashCurrency: "GBP", amount: 100 },
];
const header = exposureTemplate(sources).split("\r\n")[0];
const csv =
  header +
  '\na,ISA,"Company, Inc",USA,usd,50\nb,Pension,"company, Inc",USA,USD,100';
it.each([
  ["holding", 100],
  ["country", 200],
  ["currency", 100],
] as const)(
  "aggregates %s without double counting funds",
  (dimension, unknown) => {
    const result = portfolioExposure(sources, csv, dimension);
    expect(result.groups[0]?.amount).toBe(200);
    expect(result.unknown).toBe(unknown);
    expect(result.groups.reduce<number>((n, g) => n + g.amount, unknown)).toBe(
      400,
    );
  },
);
it.each([
  "a,ISA,X,UK,GBP,60",
  "z,Other,X,UK,GBP,20",
  "a,ISA,X,UK,GBP,-1",
  "a,ISA,X,UK,GBP,NaN",
])("rejects invalid weights %s", (row) => {
  expect(() =>
    portfolioExposure(sources, `${csv}\n${row}`, "holding"),
  ).toThrow();
});

it.each([
  ["holding", "Company", 15],
  ["country", "UK", 60],
  ["sector", "Technology", 90],
  ["currency", "GBP", 100],
] as const)(
  "applies partial feed weights for %s without assuming full coverage",
  (dimension, name, value) => {
    const automatic = {
      ids: new Set(["a", "b"]),
      weights: [
        { dimension: "holding" as const, label: "Company", weight: 0.05 },
        { dimension: "country" as const, label: "UK", weight: 0.2 },
        { dimension: "sector" as const, label: "Technology", weight: 0.3 },
      ],
    };
    const result = portfolioExposure(sources, "", dimension, automatic);
    expect(result.groups.find((g) => g.name === name)?.amount).toBe(value);
    expect(result.groups.reduce((n, g) => n + g.amount, result.unknown)).toBe(
      400,
    );
    const manual = portfolioExposure(sources, csv, "holding", automatic);
    expect(manual.groups[0]?.amount).toBe(200);
    expect(manual.unknown).toBe(100);
  },
);

it("applies the issuer breakdown only to the linked fund's share of a mixed account", () => {
  const result = portfolioExposure(sources, "", "holding", {
    ids: new Set(["a"]),
    fractions: new Map([["a", 0.6]]),
    weights: [{ dimension: "holding", label: "Company", weight: 0.5 }],
  });
  expect(result.groups.find((g) => g.name === "Company")?.amount).toBeCloseTo(
    60,
  );
  expect(result.unknown).toBeCloseTo(240);
});

it("keeps undisclosed constituents unknown and combines repeated instruments across brokers once", () => {
  const shares = [
    {
      id: "fund",
      name: "Index fund",
      instrument: true,
      accountName: "ISA",
      amount: 200,
    },
    {
      id: "fund",
      name: "Index fund",
      instrument: true,
      accountName: "Pension",
      amount: 300,
    },
  ];
  expect(exposureTemplate(shares).match(/Index fund/g)).toHaveLength(1);
  const ids = new Set(["fund"]);
  expect(
    portfolioExposure(shares, "", "holding", { ids, weights: [] }),
  ).toMatchObject({ total: 500, unknown: 500, groups: [] });
  const result = portfolioExposure(shares, "", "holding", {
    ids,
    weights: [{ dimension: "holding", label: "Company", weight: 0.2 }],
  });
  expect(result.unknown).toBe(400);
  expect(result.groups[0]?.from).toEqual(
    new Map([
      ["ISA · Index fund", 40],
      ["Pension · Index fund", 60],
    ]),
  );
});
it("attributes property equity by location separately from valuation currency", () => {
  const properties = [
    ...sources,
    {
      id: "home",
      name: "Home",
      assetType: "property" as const,
      amount: 60000,
      propertyCountry: "United Kingdom",
      propertyRegion: "Antrim",
      propertyCurrency: "GBP",
    },
    {
      id: "flat",
      name: "Flat",
      assetType: "property" as const,
      amount: 40000,
      propertyCurrency: "GBP",
    },
  ];
  expect(portfolioExposure(properties, "", "country")).toMatchObject({
    total: 100400,
    unknown: 40400,
    groups: [{ name: "United Kingdom", amount: 60000 }],
  });
  expect(portfolioExposure(properties, "", "region")).toMatchObject({
    total: 100000,
    unknown: 40000,
    groups: [{ name: "Antrim", amount: 60000 }],
  });
});
