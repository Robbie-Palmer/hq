// @vitest-environment node

import { reconstructHolding } from "finance-tax-rules/share-ledger";
import { describe, expect, it } from "vitest";
import {
  brokerFile,
  brokerPerformance,
  brokerRows,
  mergeEntries,
  parseBrokerText,
} from "../../domain/brokerImport";

const isin = "GB00BD3RZ582";
function rows(...lines: string[]) {
  return parseBrokerText(
    [
      "Date,Type,Reference,ISIN,Units,Amount,Fees",
      ...lines.map((l, i) => l.replace(":", `,${i},${isin},`)),
    ].join("\n"),
    isin,
  );
}
describe("broker statements", () => {
  it("ties purchases, fees, taxable accumulation, equalisation and repeated files to the closing units", () => {
    const entries = rows(
      "01/01/2025,buy:100,10000,5",
      "2025-02-02,buy:50,6000,0",
      "2025-03-02,accumulation:,300,",
      "2025-03-03,equalisation:,5,",
      "2025-06-01,statement:150,24000,",
    );
    expect(
      reconstructHolding([
        { id: "a", entries: mergeEntries(entries, entries) },
      ]),
    ).toMatchObject({ cost: 1630000, units: "150" });
    expect(() =>
      mergeEntries(
        entries,
        entries.slice(0, 1).map((e) => ({ ...e, amount: 5 })),
      ),
    ).toThrow(/Conflicting/);
  });
  it("reserves same-day purchases before matching earlier sales across brokers, then allocates the pool", () => {
    const first = rows(
      "2025-01-01,opening:100,1000,",
      "2025-02-01,sell:20,500,1",
      "2025-04-30,statement:80,,",
    );
    const second = rows(
      "2025-02-02,buy:15,300,",
      "2025-02-02,sell:5,125,",
      "2025-04-30,statement:10,,",
    );
    const report = reconstructHolding([
      { id: "a", entries: first },
      { id: "b", entries: second },
    ]);
    expect(report.disposals.map((d) => d.gain)).toEqual([19900, 2500]);
    expect([...report.costs.values()]).toEqual([80000, 10000]);
  });
  it("excludes reinvested dividends from deposits and weights cash invested for half the period", () => {
    const history = rows(
      "2025-01-01,statement:10,100,",
      "2025-01-06,buy:10,99,1",
      "2025-01-08,accumulation:,10,",
      "2025-01-11,statement:20,215,",
    );
    expect(brokerPerformance(history)).toMatchObject({ percent: "10.00" });
  });
  it.each([
    [30, 1000],
    [31, 1500],
  ])("matches fractional units %i days after sale", (days, gain) => {
    const entries = rows(
      "2025-01-01,opening:1,10,",
      "2025-02-01,sell:0.5,20,",
      `2025-03-0${days - 27},buy:0.5,10,`,
      "2025-04-01,statement:1,,",
    );
    expect(reconstructHolding([{ id: "x", entries }]).disposals[0]?.gain).toBe(
      gain,
    );
  });
  it("requires evidence for disputed or provisional balances", () => {
    const check = (last: string) =>
      reconstructHolding([
        {
          id: "a",
          entries: rows("2025-01-01,buy:10,10,", "2025-02-01,sell:1,3,", last),
        },
      ]);
    expect(() => check("2025-02-05,statement:9,,")).toThrow(/provisional/);
    expect(() => check("2025-04-05,statement:11,,")).toThrow(/mismatch/);
    expect(() =>
      brokerRows(
        [
          ["Date", "Type", "Reference", "ISIN"],
          ["2025-01-01", "buy", "1", "wrong"],
        ],
        isin,
      ),
    ).toThrow(/ISIN/);
  });
  it("validates broker layouts, currencies, dates and numeric precision", () => {
    expect(
      brokerRows(
        [
          ["Date", "Type", "Reference", "ISIN", "Units", "Amount"],
          [new Date(2025, 0, 2), "purchase", "one", isin, "1", "£ 10.00"],
        ],
        isin,
      ),
    ).toEqual([
      expect.objectContaining({
        date: "2025-01-02",
        kind: "buy",
        amount: 1000,
      }),
    ]);
    expect(() => brokerRows([["wrong"]], isin, "Sheet 2")).toThrow(
      /Sheet 2 needs/,
    );
    const invalid = (
      kind: string,
      units: string,
      amount: string,
      currency = "GBP",
    ) =>
      brokerRows(
        [
          ["Date", "Type", "Reference", "ISIN", "Units", "Amount", "Currency"],
          ["2025-01-01", kind, "one", isin, units, amount, currency],
        ],
        isin,
      );
    expect(() => invalid("statement", "", "10")).toThrow(/closing number/);
    expect(() => invalid("opening", "1", "")).toThrow(/opening acquisition/);
    expect(() => invalid("buy", "1", "10", "USD")).toThrow(/GBP settlement/);
    expect(() => invalid("buy", "1.0000000000001", "10")).toThrow(
      /decimal places/,
    );
    expect(() => invalid("buy", "-1", "10")).toThrow(/positive numbers/);
  });
  it("reads text files, rejects oversized files and omits unbounded performance", async () => {
    const file = new File(
      [
        [
          "Date,Type,Reference,ISIN,Units,Amount,Fees",
          `2025-01-01,buy,one,${isin},1,10,0`,
        ].join("\n"),
      ],
      "history.csv",
    );
    await expect(brokerFile(file, isin)).resolves.toEqual([
      expect.objectContaining({ ref: "one", kind: "buy" }),
    ]);
    const oversized = { ...file, size: 5_000_001 } as File;
    await expect(brokerFile(oversized, isin)).rejects.toThrow(
      /smaller than 5 MB/,
    );
    expect(brokerPerformance(rows("2025-01-01,buy:1,10,"))).toBeUndefined();
  });
});
