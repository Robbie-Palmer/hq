import { expect, it } from "vitest";
import {
  asOf,
  splitBundledAccount,
  amendCell,
  checkSheetTotals,
  balanceColumns,
  parseDelimitedText,
  reviewSheets,
  suggestLayout,
  mapHistory,
} from "finance-imports";
import { balanceFrame, op } from "finance-imports/frame";

const first = { date: "2024-02-28", value: 100 };
const second = { date: "2024-03-01", value: 60.5 };
const find = asOf([second, first]);
it.each([
  ["2024-02-27", {}, undefined],
  ["2024-02-29", { maxAgeDays: 1 }, first],
  ["2024-03-01", { exact: false }, first],
  ["2024-03-01", { exact: false, maxAgeDays: 1 }, undefined],
  ["2024-03-01", { maxAgeDays: 0 }, second],
] as const)("matches an observation without looking ahead (%#)", (date, options, expected) => {
  expect(find(date, options)).toBe(expected);
});
it("rejects ambiguous and invalid series", () => {
  expect(() => asOf([first, first])).toThrow(/Duplicate/);
  expect(() => find("2023-02-29")).toThrow();
  expect(() => find(first.date, { maxAgeDays: -1 })).toThrow();
});
it("flags the dates estimated from staggered snapshots", () => {
  const fraction = 0.5;
  const bundle = [
    { date: first.date, value: 700.21 },
    { date: "2024-02-29", value: 550.35 },
  ];
  const { full, remainder, pending } = splitBundledAccount(bundle, [first, second], fraction);
  expect(full).toHaveLength(2);
  expect(pending).toEqual([]);
  expect(remainder.map((r) => r.estimated)).toEqual([false, true, true]);
  expect(remainder.at(-1)).toMatchObject({ bundleDate: "2024-02-29", shareDate: second.date });
  for (const row of remainder) {
    const total = (asOf(full)(row.date)?.value ?? NaN) + row.value;
    expect(total).toBeCloseTo((asOf(bundle)(row.date)?.value ?? NaN) + (find(row.date)?.value ?? NaN), 8);
  }
});
it("keeps stale and missing dates pending and refuses fractional pennies", () => {
  const { pending, remainder } = splitBundledAccount([first], [second], 0.5, 1);
  expect(pending).toEqual([first.date, second.date]);
  expect(remainder).toEqual([]);
  expect(() => splitBundledAccount([{ ...first, value: 1.231 }], [first], 0.5)).toThrow();
});
function read(source: string) {
  return reviewSheets("test.csv", [{ sheet: "Data", data: parseDelimitedText(source) }]).layout;
}
it("keeps dates and cell addresses through an explicit repair, including blank source lines", () => {
  const layout = read("Date,Cash,Other,Total\n2024-01-01,45,bad,50\n\nDate,2024-01-02,2024-01-03\nCash,9,0");
  const cols = balanceColumns(layout);
  expect(() => balanceFrame(layout)).toThrow();
  expect(checkSheetTotals(layout, cols)?.differences[0]?.difference).toBe(5);
  const corrected = amendCell(layout, 0, 2, 5);
  expect(layout.sheets[0]?.data[1]?.[2]).toBe("bad");
  expect(
    balanceFrame(corrected)
      .groupby("date")
      .rollup({ sum: op.sum("value") })
      .objects(),
  ).toEqual([{ date: "2024-01-01", sum: 50 }]);
  expect(balanceFrame(suggestLayout(layout.sheets, 1)).objects()).toMatchObject([
    { cell: "B5", value: 9 },
    { cell: "C5", value: 0 },
  ]);
});
it("does not infer a repair across adjacent date axes", () => {
  const layout = suggestLayout(read("Date,A,Date,B,Total\n2024-01-01,10,2024-01-02,broken,12").sheets, 1);
  expect(checkSheetTotals(layout, balanceColumns(layout))).toMatchObject({
    ambiguous: true,
    skipped: 1,
    differences: [],
  });
});
it("preserves duplicate and untrusted headers as data", () => {
  const layout = read("Date,Cash,Cash,__proto__\n2024-01-01,1,-2,3");
  expect(balanceFrame(layout).objects()).toMatchObject([
    { cell: "B2", label: "Cash" },
    { cell: "C2", label: "Cash" },
    { cell: "D2", label: "__proto__" },
  ]);
});
it("handles BOM, escaped quotes, multiline fields and quoted amounts", () => {
  expect(parseDelimitedText('\uFEFFDate,Name\r\n1,"quoted ""text""\nline"')).toEqual([
    ["Date", "Name"],
    ["1", 'quoted "text"\nline'],
  ]);
  expect(() => parseDelimitedText('Date,Amount\n2024-01-01,"123')).toThrow();
  expect(mapHistory(read("Date;Amount\n2024-01-01;1,25")).issues).toHaveLength(1);
});
