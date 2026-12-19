import { expect, it } from "vitest";
import { type BrokerEntry, brokerEntry, reconstructHolding } from "../src/shareLedger";

function entry(date: string, kind: BrokerEntry["kind"], units: string, amount = 0, fees = 0) {
  return brokerEntry.parse({ ref: date + kind, date, kind, units, amount, fees });
}
const end = "2026-05-01";
const opening = entry("2026-01-01", "opening", "100", 100000);
const sale = entry("2026-02-01", "sell", "20", 50000, 100);
const closing = entry(end, "statement", "80");

it("allocates one adjusted pool across brokers after same-day and subsequent matches", () => {
  const report = reconstructHolding([
    { id: "first", entries: [closing, opening, sale] },
    {
      id: "second",
      entries: [
        entry("2026-02-02", "buy", "15", 30000),
        entry("2026-02-02", "sell", "5", 12500),
        entry("2026-03-01", "accumulation", "0", 1000),
        entry("2026-03-02", "equalisation", "0", 100),
        entry(end, "statement", "10"),
      ],
    },
  ]);
  // Five units match the same day, ten match the earlier sale and ten come out of the pool.
  expect(report.disposals.map((d) => d.gain)).toEqual([19900, 2500]);
  expect(report.units).toBe("90");
  expect([...report.costs]).toEqual([
    ["first", 80800],
    ["second", 10100],
  ]);
});

it.each([
  [[opening, sale, entry("2026-02-27", "statement", "80")], /provisional/],
  [[opening, closing], /mismatch/],
  [[opening, sale, sale, closing], /Duplicate/],
  [[opening, sale], /closing statement/],
  [[sale, entry("2026-02-02", "buy", "100", 10000), closing], /Missing purchase/],
  [[opening, entry("2026-01-02", "equalisation", "0", 110000), sale, closing], /tax adjustments/],
] as const)("rejects an incomplete or inconsistent pool %#", (entries, reason) => {
  expect(() => reconstructHolding([{ id: "first", entries: [...entries] }])).toThrow(reason);
});

it("exhausts the exact residual cost when liquidating a fractional pool", () => {
  const report = reconstructHolding([{ id: "broker", entries: [
    entry("2026-01-01", "opening", "3", 100000),
    entry("2026-02-01", "sell", "1", 40000),
    entry("2026-03-15", "sell", "2", 80000),
    entry(end, "statement", "0"),
  ] }]);
  expect(report.cost).toBe(0);
  expect(report.disposals.map(d => d.gain)).toEqual([6667, 13333]);
});

it("rejects duplicate account IDs before allocating cost", () => {
  const broker = { id: "same", entries: [opening, sale, closing] };
  expect(() => reconstructHolding([broker, broker])).toThrow(/Duplicate account/);
});
