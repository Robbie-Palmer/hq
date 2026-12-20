import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { applyImportSalaryHistory } from "@/app/_projects/personal-finance-app/domain/salaryHistory";
import {
  parseSalaryImport,
  parseSalaryRates,
  readSalaryImportFile,
  suggestSalaryColumnMapping,
} from "@/app/_projects/personal-finance-app/domain/salaryHistoryImport";

const { readSheetMock } = vi.hoisted(() => ({ readSheetMock: vi.fn() }));

vi.mock("read-excel-file/browser", () => ({ readSheet: readSheetMock }));

async function fixtureFile(): Promise<File> {
  const source = await readFile(
    join(
      process.cwd(),
      "app/_projects/personal-finance-app/tests/fixtures/salary-history.csv",
    ),
  );
  return new File([source], "salary-history.csv", { type: "text/csv" });
}

describe("salary history import", () => {
  it.each([
    ["csv", ","],
    ["tsv", "\t"],
  ])(
    "skips leading blank lines before detecting the %s header and retains row numbers",
    async (ext, delimiter) => {
      const text = [
        "",
        "  ",
        "Date,Salary",
        "2024-02-01,12000",
        "",
        "2024-03-01,invalid",
      ]
        .join("\r\n")
        .replaceAll(",", delimiter);
      const sheet = await readSalaryImportFile(
        new File([text], `salary.${ext}`),
      );
      expect(sheet.headers).toEqual(["Date", "Salary"]);
      const result = parseSalaryRates(
        sheet,
        suggestSalaryColumnMapping(sheet.headers),
        { person: "Alex", employer: "Test", jurisdiction: "Wales" },
        "2026-03-01T00:00:00Z",
      );
      expect(result.records[0]?.source).toMatchObject({ row: 4 });
      expect(result.diagnostics).toMatchObject([{ row: 6, severity: "error" }]);
    },
  );

  it("rejects a file containing only blank lines", async () => {
    await expect(
      readSalaryImportFile(new File(["\n  \r\n"], "rates.csv")),
    ).rejects.toThrow(/header row/);
  });

  it("reads an Excel worksheet through the browser API", async () => {
    readSheetMock.mockResolvedValue([
      ["employer", "gross pay before pension"],
      ["Northstar Ltd", 55_000],
    ]);
    const file = new File(["workbook"], "salary-history.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    await expect(readSalaryImportFile(file)).resolves.toMatchObject({
      fileName: "salary-history.xlsx",
      headers: ["employer", "gross pay before pension"],
      rows: [["Northstar Ltd", 55_000]],
    });
    expect(readSheetMock).toHaveBeenCalledWith(file);
  });

  it("maps a synthetic history with raises, bonuses, pension changes, partial years, and multiple employments", async () => {
    const sheet = await readSalaryImportFile(await fixtureFile());
    const mapping = suggestSalaryColumnMapping(sheet.headers);
    const result = parseSalaryImport(
      sheet,
      mapping,
      "2026-10-04T10:00:00.000Z",
    );

    expect(result.diagnostics).toEqual([]);
    expect(result.records).toHaveLength(4);
    expect(result.records[1]).toMatchObject({
      employer: "Northstar Ltd",
      grossPay: 55_000,
      baseSalary: 52_000,
      variablePay: 3_000,
      employeePension: {
        arrangement: "salarySacrifice",
        rate: 0.06,
        basis: "grossPay",
        effectiveStart: "2021-10-01",
        effectiveEnd: "2022-03-31",
      },
    });
    expect(result.records[2]).toMatchObject({
      employmentId: "harbour-consultant",
      workFraction: 0.5,
      grossPay: 28_000,
    });
    expect(result.records[3]).toMatchObject({
      amountKind: "periodPay",
      payFrequency: "monthly",
      grossPay: 6_000,
      currency: "USD",
    });
  });

  it("reports duplicate, overlap, gap, and ambiguous gross-pay diagnostics", () => {
    const baseSheet = {
      fileName: "history.csv",
      fingerprint: "fixture",
      headers: [
        "person",
        "employer",
        "employment id",
        "currency",
        "jurisdiction",
        "effective start",
        "effective end",
        "pay frequency",
        "amount type",
        "gross pay before pension",
      ],
      rows: [
        [
          "Alex",
          "Acme",
          "job",
          "GBP",
          "UK",
          "2020-01-01",
          "2020-03-31",
          "monthly",
          "annual salary",
          40_000,
        ],
        [
          "Alex",
          "Acme",
          "job",
          "GBP",
          "UK",
          "2020-01-01",
          "2020-03-31",
          "monthly",
          "annual salary",
          40_000,
        ],
        [
          "Alex",
          "Acme",
          "job",
          "GBP",
          "UK",
          "2020-03-01",
          "2020-04-30",
          "monthly",
          "annual salary",
          42_000,
        ],
        [
          "Alex",
          "Acme",
          "job",
          "GBP",
          "UK",
          "2020-08-01",
          "2020-12-31",
          "monthly",
          "annual salary",
          45_000,
        ],
      ],
    };
    const mapping = suggestSalaryColumnMapping(baseSheet.headers);
    const result = parseSalaryImport(baseSheet, mapping);

    expect(result.diagnostics.map(({ message }) => message).join("\n")).toMatch(
      /Duplicate salary fact/,
    );
    expect(result.diagnostics.map(({ message }) => message).join("\n")).toMatch(
      /overlap/,
    );
    expect(result.diagnostics.map(({ message }) => message).join("\n")).toMatch(
      /uncovered days/,
    );

    const ambiguous = parseSalaryImport(
      { ...baseSheet, headers: baseSheet.headers.with(9, "net pay") },
      mapping,
    );
    expect(ambiguous.records).toEqual([]);
    expect(ambiguous.diagnostics[0]?.message).toMatch(/net or taxable pay/);
  });

  it("warns when an unsuffixed pension rate of one is ambiguous", () => {
    const sheet = {
      fileName: "history.csv",
      fingerprint: "fixture",
      headers: [
        "person",
        "employer",
        "employment id",
        "currency",
        "jurisdiction",
        "effective start",
        "pay frequency",
        "amount type",
        "gross pay before pension",
        "employee pension rate",
      ],
      rows: [
        [
          "Alex",
          "Acme",
          "job",
          "GBP",
          "UK",
          "2025-01-01",
          "monthly",
          "annual salary",
          40_000,
          1,
        ],
      ],
    };
    const result = parseSalaryImport(
      sheet,
      suggestSalaryColumnMapping(sheet.headers),
    );

    expect(result.records[0]?.employeePension?.rate).toBe(1);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ message: expect.stringMatching(/Use 1%/) }),
    ]);
  });
});

it("maps dated gross salaries to one job and closes prior rates even when newest is first", () => {
  const sheet = {
    fingerprint: "file",
    fileName: "test.csv",
    headers: ["Date", "Salary"],
    rows: [["01/03/2026", "£39,000"], [], ["2025-10-01", "36000"]],
  };
  const read = (person: string) =>
    parseSalaryRates(
      sheet,
      suggestSalaryColumnMapping(sheet.headers),
      { person, employer: "Example", jurisdiction: "England" },
      "2026-03-01T00:00:00Z",
    );
  const result = read("Sam");
  expect(result.diagnostics).toEqual([]);
  expect(result.records).toMatchObject([
    {
      person: "Sam",
      employmentId: JSON.stringify(["Sam", "Example", "England"]),
      amountKind: "annualSalary",
      payFrequency: "monthly",
      grossPay: 39000,
    },
    {
      effectiveStart: "2025-10-01",
      effectiveEnd: "2026-02-28",
      grossPay: 36000,
    },
  ]);
  expect(read("Alex").records[0]?.id).not.toEqual(result.records[0]?.id);
  expect(read("").diagnostics.some((d) => d.severity === "error")).toBe(true);
});

describe("one-job salary rates", () => {
  function preview(
    rows: unknown[][],
    headers = ["Date", "Salary", "End date"],
  ) {
    return parseSalaryRates(
      { headers, rows, fileName: "rates.csv", fingerprint: "test" },
      suggestSalaryColumnMapping(headers),
      { person: "Alex", employer: "Example", jurisdiction: "Scotland" },
      "2026-03-01T00:00:00Z",
    );
  }

  it("treats month as monthly but rejects genuinely different pay frequencies", () => {
    const headers = ["Date", "Salary", "Frequency"];
    const monthly = preview([["2024-01-01", 30000, "Month"]], headers);
    expect(monthly.diagnostics).toEqual([]);
    expect(monthly.records[0]?.payFrequency).toBe("monthly");
    expect(
      preview([["2024-01-01", 30000, "weekly"]], headers).diagnostics[0]
        ?.message,
    ).toMatch(/frequency column conflicts/i);
  });

  it("validates spreadsheet numbers and text against the same whole-penny rule", () => {
    const result = preview([
      ["2024-01-01", 0.29],
      ["2024-02-01", 30000.005],
      ["2024-03-01", "30000.005"],
    ]);
    expect(result.records.map((r) => r.grossPay)).toEqual([0.29]);
    expect(result.diagnostics.map((d) => d.row)).toEqual([3, 4]);
  });

  it("distinguishes jobs even when the employer names have identical slugs", () => {
    const read = (employer: string) =>
      parseSalaryRates(
        {
          fileName: "pay.csv",
          fingerprint: "one",
          headers: ["Date", "Salary"],
          rows: [["2024-01-01", 30000]],
        },
        { effectiveStart: 0, grossPay: 1 },
        { person: "Alex", employer, jurisdiction: "England" },
        "2026-03-01T00:00:00Z",
      ).records[0]?.employmentId;
    expect(read("A&B")).toBeTruthy();
    expect(read("A&B")).toEqual(read("A&B"));
    expect(read("A&B")).not.toEqual(read("A B"));
  });

  it("rejects changed pension mappings for the same row and keeps identical replays safe", () => {
    const sheet = {
      fileName: "pay.csv",
      fingerprint: "one",
      headers: ["Date", "Salary", "Pension"],
      rows: [["2024-01-01", 30000, "5%"]],
    };
    const job = { person: "Alex", employer: "Test", jurisdiction: "Wales" };
    const mapping = suggestSalaryColumnMapping(sheet.headers);
    const first = parseSalaryRates(sheet, mapping, job, "2026-03-01T00:00:00Z");
    const saved = applyImportSalaryHistory([], first);
    const replay = parseSalaryRates(
      sheet,
      mapping,
      job,
      "2026-03-02T00:00:00Z",
    );
    expect(applyImportSalaryHistory(saved, replay)).toEqual(saved);
    const changed = parseSalaryRates(
      sheet,
      { ...mapping, employeePensionRate: 2 },
      job,
      "2026-03-02T00:00:00Z",
    );
    expect(changed.records[0]?.employeePension?.rate).toBe(0.05);
    expect(() => applyImportSalaryHistory(saved, changed)).toThrow(
      /row 2.*correct/i,
    );
    expect(saved[0]?.employeePension).toBeUndefined();
    const other = parseSalaryRates(
      sheet,
      mapping,
      { ...job, person: "Sam" },
      "2026-03-02T00:00:00Z",
    );
    expect(applyImportSalaryHistory(saved, other)).toHaveLength(2);
  });

  it("rejects reinterpretation of a saved open rate across import modes", () => {
    const sheet = {
      fileName: "pay.csv",
      fingerprint: "one",
      headers: [
        "Date",
        "Salary",
        "Person",
        "Employer",
        "Jurisdiction",
        "Currency",
        "Frequency",
        "Amount type",
        "Employment ID",
      ],
      rows: ["2024-01-01", "2024-02-01"].map((date) => [
        date,
        30000,
        "Alex",
        "Test",
        "Wales",
        "GBP",
        "monthly",
        "annual",
        "role",
      ]),
    };
    const mapping = suggestSalaryColumnMapping(sheet.headers);
    const accepted = "2026-03-01T00:00:00Z";
    const full = parseSalaryImport(sheet, mapping, accepted);
    const simple = parseSalaryRates(
      sheet,
      { effectiveStart: 0, grossPay: 1 },
      { person: "Alex", employer: "Test", jurisdiction: "Wales" },
      accepted,
    );
    expect(full.records).toHaveLength(2);
    expect(full.records[0]?.effectiveEnd).toBeUndefined();
    expect(simple.records[0]?.effectiveEnd).toBe("2024-01-31");
    expect(() => applyImportSalaryHistory(full.records, simple)).toThrow(
      /row 2.*correct/i,
    );
    expect(() => applyImportSalaryHistory(simple.records, full)).toThrow(
      /row 2.*correct/i,
    );
  });

  it("preserves explicit end dates and closes pension periods with their rates", () => {
    const result = preview(
      [
        ["2024-01-01", 30000, "2024-01-29"],
        ["2024-02-01", 32000, "", "3%", "5%"],
        ["2024-03-01", 33000],
      ],
      [
        "Date",
        "Annual salary",
        "End date",
        "Employee pension rate",
        "Employer pension rate",
      ],
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.records[0]?.effectiveEnd).toBe("2024-01-29");
    expect(result.records[1]).toMatchObject({
      effectiveEnd: "2024-02-29",
      employeePension: { rate: 0.03, effectiveEnd: "2024-02-29" },
      employerPension: { rate: 0.05, effectiveEnd: "2024-02-29" },
    });
    expect(result.records[2]?.effectiveEnd).toBeUndefined();
  });

  it.each(["2024-01-01", "2024-02-01"])(
    "blocks a second rate on %s inside an explicit period",
    (start) => {
      const result = preview([
        ["2024-01-01", 30000, "2024-02-01"],
        [start, 32000],
      ]);
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          severity: "error",
          message: expect.stringMatching(/overlap/),
        }),
      );
    },
  );

  it.each(["2025-02-29", "2025-13-01", "unknown"])(
    "does not turn an invalid end date %s into an ongoing salary",
    (end) => {
      expect(preview([["2024-01-01", 30000, end]]).diagnostics).toContainEqual(
        expect.objectContaining({ severity: "error", row: 2 }),
      );
    },
  );

  it("allows annual salary aliases but blocks period pay in a rates file", () => {
    const headers = ["Date", "Salary", "Amount type"];
    const annual = preview([["2024-01-01", 30000, "annual rate"]], headers);
    expect(annual.diagnostics).toEqual([]);
    expect(annual.records[0]?.amountKind).toBe("annualSalary");
    const period = preview([["2024-01-01", 2500, "period pay"]], headers);
    expect(period.records).toEqual([]);
    expect(period.diagnostics[0]?.message).toMatch(
      /Amount type column conflicts/,
    );
  });

  it("rejects conflicting file values instead of relabelling another currency", () => {
    const result = preview(
      [["2024-01-01", 30000, "USD"]],
      ["Date", "Salary", "Currency"],
    );
    expect(result.records).toEqual([]);
    expect(result.diagnostics[0]?.message).toMatch(/Currency column conflicts/);
  });

  it("prefers specific headers and requires a gross rate even when net pay is present", () => {
    const headers = [
      "Date",
      "Salary",
      "Effective start",
      "Gross salary",
      "Net pay",
    ];
    expect(suggestSalaryColumnMapping(headers)).toMatchObject({
      effectiveStart: 2,
      grossPay: 3,
    });
    expect(
      preview([["2024-01-01", 20000, "2024-03-01", "", 25000]], headers)
        .diagnostics,
    ).toContainEqual(expect.objectContaining({ severity: "error", row: 2 }));
  });
});

it("reads quoted GBP values and rejects split or foreign amounts in simple mode", async () => {
  const file = new File(
    [
      'Date,Salary\n2024-01-01,"£39,000.05"\n2025-01-01,£40,000\n2026-01-01,$42000',
    ],
    "rates.csv",
  );
  const sheet = await readSalaryImportFile(file);
  const result = parseSalaryRates(
    sheet,
    suggestSalaryColumnMapping(sheet.headers),
    { person: "Alex", employer: "Co-op", jurisdiction: "Wales" },
    "2026-01-01T00:00:00Z",
  );
  expect(result.records.map((r) => r.grossPay)).toEqual([39000.05]);
  expect(result.diagnostics.map((d) => d.row)).toEqual([3, 4]);
  expect(result.diagnostics.every((d) => d.severity === "error")).toBe(true);
});
