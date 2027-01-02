import { expect, it } from "vitest";
import { matchedPrices, performancePath, positionHistory } from "../src/marketHistory";

const dates = Array.from({length: 8}, (_, i) => `2026-01-0${i+1}`);
const quotes = dates.map((date,i) => ({date,price:100 + i}));

it("compares the same trading days, rebases on zoom, and compounds cash over weekends and rate changes", () => {
  const matching = matchedPrices(quotes, [
    {date:"2026-01-07",price:55}, {date:"2026-01-01",price:90}, {date:"2026-01-03",price:50},
  ]);
  const path = performancePath(matching.slice(1), [
    {date:"2025-12-01",percent:3.65}, {date:"2026-01-04",percent:7.3},
  ]);
  expect(path).toEqual([
    {date:"2026-01-03",fund:0,tracker:0,cash:0},
    {date:"2026-01-07",fund:3.92,tracker:10,cash:0.07},
  ]);
});

it("keeps statements distinct from combined balances and never projects through an unknown trade", () => {
  const rows = positionHistory(quotes, [
    {date:"2026-01-02",units:1,cashMinor:12,closingMinor:10114},
    {date:"2026-01-04",units:2.125,cashMinor:52,closingMinor:21942},
  ], [{date:"2026-01-02", balance:500}], [{date:"2026-01-06",amount:200}]);
  expect(rows[1]).toMatchObject({statement:101.14,balance:500});
  expect(rows.map(r => r.estimate)).toEqual([undefined,undefined,undefined,undefined,221.52,undefined,undefined,undefined]);
});

it("stops estimates before a cash-only position change", () => {
  const changed = positionHistory(quotes, [
    {date:"2026-01-02",units:1,cashMinor:0,closingMinor:null},
    {date:"2026-01-04",units:1,cashMinor:100,closingMinor:null},
  ], [], []);
  expect(changed.slice(1, 4).map(row => row.estimate)).toEqual([undefined, undefined, 104]);
  const unchanged = positionHistory(quotes, [
    {date:"2026-01-02",units:1,cashMinor:0,closingMinor:null},
    {date:"2026-01-04",units:1,cashMinor:0,closingMinor:null},
  ], [], []);
  expect(unchanged.slice(1, 4).map(row => row.estimate)).toEqual([101, 102, 103]);
});

it("starts cash at the first available rate even when it falls between quotes", () => {
  const path = performancePath(quotes.filter((_, i) => [0, 3, 5].includes(i)), [
    {date:"2026-01-02",percent:3.65}, {date:"2026-01-05",percent:7.3},
  ]);
  expect(path.map(row => row.cash)).toEqual([undefined, 0.02, 0.05]);
});
