import { describe, expect, it } from "vitest";
import { type HistoryLayout, mapHistory, reviewSheets, suggestLayout } from "finance-imports";
import { readHistoryFile } from "finance-imports/browser";

async function review(source: string, changes: Partial<HistoryLayout> = {}) {
  const { layout } = await readHistoryFile(
    { name: "data.csv", text: async () => source },
    new AbortController().signal,
  );
  if (!layout) throw Error();
  return mapHistory({ ...layout, ...changes });
}

describe("household spreadsheet layouts", () => {
  it("rejects a structured cell instead of importing its object label", () => {
    const data = [["Date", "Value"], ["2026-01-01", { amount: 130 }]];
    const layout = suggestLayout([{ sheet: "Savings", data }]);
    expect(() => mapHistory(layout)).toThrow("plain spreadsheet cell");
  });

  it.each([
    ["tab separated values", "Date\tISA\tCash\n31/1/2026\t99\t1,200\n28/2/2026\t80\t0", { value: 2 }],
    ["dates along the top", "Account,2026-01-31,2026-02-28\nISA,99,80\nCash,1200,0", { value: 2 }],
    [
      "stacked accounts",
      'Account,Date,Amount\nISA,2026-01-31,99\nCash,2026-01-31,"1,200"\nCash,2026-02-28,0',
      { match: "Cash" },
    ],
    ["headerless", "2026-01-31,1200\n2026-02-28,0", {}],
    [
      "metadata and gaps",
      "Notes\nDate,Amount\n2025-12-31,\n2026-01-31,1200\n2026-02-28,0",
      { start: 1, header: true },
    ],
  ] as const)("extracts %s without treating blanks as zero", async (_, source, changes) => {
    expect(await review(source, changes)).toMatchObject({
      rows: [
        { date: "2026-01-31", value: 1200 },
        { date: "2026-02-28", value: 0 },
      ],
      issues: [],
    });
  });
  it.each([
    "31/2/2026,90\n2026-01-31,70",
    "Date,Amount\n2026-01-31,1,20",
    "Date,Amount\n2026-01-31,100\n2026-01-31,150",
  ])("flags invalid rows in %s", async (source) => {
    expect((await review(source)).issues.length).toBeGreaterThan(0);
  });
  it("uses the selected worksheet and Excel date cells", () => {
    const layout = suggestLayout(
      [
        { sheet: "Cover", data: [] },
        {
          sheet: "History",
          data: [
            ["Date", "Balance"],
            [new Date("2026-01-31"), 42],
          ],
        },
      ],
      1,
    );
    expect(mapHistory(layout).rows).toMatchObject([{ date: "2026-01-31", value: 42 }]);
  });
});

it.each([
  [
    "Date,Cash,Total,,Date,Salary After Tax & Pension,Expenditure\n01/01/2025,0,0,,23/01/2025,90,10\n02/01/2025,5,5,,24/02/2025,115,-20\n03/01/2025,7,7,,,,",
    false,
  ],
  [
    "Date,01/01/2025,02/01/2025\nCash,0,5\n,,\nDate,23/01/2025,24/02/2025\nSalary After Tax & Pension,90,115\nExpenditure,10,-20",
    true,
  ],
] as const)("maps independent date axes and keeps the original sheet (%#)", async (source, across) => {
  const { layout } = await readHistoryFile(
    { name: "tables.csv", text: async () => source },
    new AbortController().signal,
  );
  if (!layout) throw Error();
  expect(layout.sheets).toHaveLength(3);
  const pay = suggestLayout(layout.sheets, 1);
  expect(pay.across).toBe(across);
  expect(mapHistory(pay).rows).toEqual([
    { date: "2025-01-23", value: 90 },
    { date: "2025-02-24", value: 115 },
  ]);
  expect(layout.sheets[2]?.origin).toBeUndefined();
});

it.each([
  "Date,Cash,,Date,Bank\n01/01/2025,10,,01/01/2025,5\n,12,,,\n03/01/2025,15,,,",
  "Date,01/01/2025,,03/01/2025\nCash,10,12,15\n,,,\nDate,01/01/2025,,\nBank,5,,",
])("keeps a missing date for review and retains later observations (%#)", async (source) => {
  const { layout } = await readHistoryFile(
    { name: "tables.csv", text: async () => source },
    new AbortController().signal,
  );
  if (!layout) throw Error();
  expect(layout.sheets).toHaveLength(3);
  expect(mapHistory(layout)).toMatchObject({
    issues: [{ line: 3 }],
    rows: [{ date: "2025-01-01", value: 10 }, { date: "2025-01-03", value: 15 }],
  });
});

it("returns an empty review when a workbook has no worksheets", () => {
  const { layout, result } = reviewSheets("empty.xlsx", []);
  expect(layout.sheets).toEqual([]);
  expect(result).toEqual({ rows: [], issues: [] });
});

it("keeps an oversized secondary sheet out of the initial Node review", () => {
  const largeRow = Array.from({ length: 1001 }, () => 1);
  const sheets = [
    { sheet: "First", data: [["2026-01-31", 42]] },
    { sheet: "Second", data: Array.from({ length: 500 }, () => largeRow) },
  ];
  const { result } = reviewSheets("data.xlsx", sheets);
  expect(result.rows).toEqual([{ date: "2026-01-31", value: 42 }]);
  expect(() => suggestLayout(sheets, 1)).toThrow("Sheet too large");
  expect(() => reviewSheets("data.xlsx", sheets, { checkAllSheets: true })).toThrow("Sheet too large");
});

it("rejects excess fields in a raw sheet without the CSV grouping choice", () => {
  const { result } = reviewSheets("data.xlsx", [
    { sheet: "Data", data: [["Date", "Amount"], ["2026-01-31", "1", "200"]] },
  ]);
  expect(result.issues).toMatchObject([{ line: 2 }]);
});

it.each(["2024-02-30", "30/02/2024"])("validates the first horizontal date %s", async (date) => {
  const result = await review(`${date},2024-02-29,2024-03-31\n10,20,30`);
  expect(result.issues).toMatchObject([{ line: 1 }]);
  expect(result.rows.map((row) => row.value)).toEqual([20, 30]);
});

it.each([
  '2024-01-31,"1,234.56"',
  "2024-01-31,1,234.56",
  "Date,Amount\n2024-01-31,1,234.56",
])("preserves legacy CSV amounts in %s", async (source) => {
  expect(await review(source)).toEqual({ rows: [{ date: "2024-01-31", value: 1234.56 }], issues: [] });
});

it.each([
  "Date,Amount,Bonus\n2024-01-31,1,234",
  "2024-01-31\t1\t234",
  "2024-01-31,1,234\n2024-02-29,3,45",
  '2024-01-31,"1","234"',
])("keeps separate series in %s", async (source) => {
  const { layout } = await readHistoryFile(
    { name: "data.csv", text: async () => source }, new AbortController().signal,
  );
  expect(layout?.sheets).toHaveLength(1);
  expect(layout?.sheets[0]?.data[0]).toHaveLength(3);
});

it("recognises tab-separated cells after a standalone title", async () => {
  const { layout } = await readHistoryFile(
    { name: "Clipboard.tsv", text: async () => "Balances\nDate\tAmount\n2026-01-31\t1,250" },
    new AbortController().signal,
  );
  expect(layout?.sheets[0]?.data[2]).toEqual(["2026-01-31", "1,250"]);
});
