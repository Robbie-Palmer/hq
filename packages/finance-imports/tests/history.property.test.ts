import fc from "fast-check";
import { expect, it } from "vitest";
import { parameters } from "../../../scripts/testing/financeProperties";
import { mapHistory, parseDelimitedText, splitBundledAccount, suggestLayout } from "finance-imports";

const pence = fc.integer({ min: -10_000_000, max: 10_000_000 });

it("imports the same dated balances across rows and columns, skipping only blanks", () => {
  fc.assert(fc.property(fc.record({
    delimiter: fc.constantFrom(",", ";", "\t"),
    newline: fc.constantFrom("\n", "\r\n"),
    quoted: fc.boolean(),
    cells: fc.array(fc.option(pence), { maxLength: 10 }),
    initial: pence,
  }), ({ delimiter, newline, quoted, cells, initial }) => {
    const values = [initial, ...cells, 0];
    const dates = values.map((_, i) => `2026-01-${String(i + 1).padStart(2, "0")}`);
    const amounts = values.map(v => v == null ? "" : (v / 100).toFixed(2));
    const expected = values.flatMap((v, i) => v == null ? [] : [{ date: dates[i], value: v / 100 }]);
    const vertical = [["Date", "Cash"], ...dates.map((date, i) => [date, amounts[i]])];
    const horizontal = [["Account", ...dates], ["Cash", ...amounts]];
    for (const table of [vertical, horizontal]) {
      const text = table.map(row => row.map(v => quoted ? `"${v}"` : v).join(delimiter)).join(newline);
      const layout = suggestLayout([{ sheet: "History", data: parseDelimitedText(text) }]);
      const { rows, issues } = mapHistory(layout);
      expect(issues).toEqual([]);
      expect(rows.map(({ date, value }) => ({ date, value }))).toEqual(expected);
    }
  }), parameters);
});

it("separates a joint balance without creating or losing household wealth", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 100 }), fc.integer({ min: -50000, max: 50000 }),
    pence, (percent, pounds, rest) => {
      const date = "2026-01-31";
      const recorded = pounds * percent;
      const bundle = rest + pounds * 100 - recorded;
      const { full, remainder, pending } = splitBundledAccount(
        [{ date, value: bundle / 100 }], [{ date, value: recorded / 100 }], percent / 100,
      );
      expect(pending).toEqual([]);
      expect(full).toMatchObject([{ date, value: pounds }]);
      expect(remainder).toMatchObject([{ date, value: rest / 100, estimated: false }]);
    }), parameters);
});
