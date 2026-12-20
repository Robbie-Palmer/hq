import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import { SpreadsheetImportDrawer } from "@/app/_projects/personal-finance-app/components/spreadsheet-import-drawer";
import type { AccountDetailView } from "@/app/_projects/personal-finance-app/domain";

vi.mock(
  "@/app/_projects/personal-finance-app/components/asset-tracker-provider",
  () => ({
    useAssetTracker: vi.fn(),
  }),
);

const readWorkbook = vi.hoisted(() => vi.fn());
vi.mock("read-excel-file/browser", () => ({ default: readWorkbook }));

const mockUseAssetTracker = vi.mocked(useAssetTracker);
const account: AccountDetailView = {
  id: "stocks-isa",
  name: "Stocks ISA",
  provider: "Vanguard",
  currency: "GBP",
  assetType: "stocks",
  expectedAnnualReturn: 0.07,
  isOpen: true,
  latestBalance: 12_000,
  latestSnapshotDate: "2024-06-01",
  cagr: null,
  createdAt: "2023-01-01",
  snapshots: [{ date: "2024-06-01", balance: 12_000 }],
  capitalFlows: [],
  netContributed: null,
  gainLoss: null,
};
const household = {
  members: [
    { id: "alex", displayName: "Alex" },
    { id: "sam", displayName: "Sam" },
  ],
  activeScope: { kind: "household" as const },
};
const alexOwnership = { kind: "personal" as const, memberId: "alex" };

function spreadsheetFile(name: string, contents: string): File {
  const file = new File([contents], name, { type: "text/csv" });
  Object.defineProperty(file, "text", {
    configurable: true,
    value: vi.fn().mockResolvedValue(contents),
  });
  return file;
}

beforeAll(() => {
  for (const method of [
    "setPointerCapture",
    "releasePointerCapture",
    "hasPointerCapture",
  ]) {
    Object.defineProperty(HTMLElement.prototype, method, {
      configurable: true,
      value: vi.fn(),
    });
  }
});

afterAll(() => {
  for (const method of [
    "setPointerCapture",
    "releasePointerCapture",
    "hasPointerCapture",
  ]) {
    Reflect.deleteProperty(HTMLElement.prototype, method);
  }
});

describe("SpreadsheetImportDrawer", () => {
  const importAccountHistory = vi.fn().mockResolvedValue(undefined);
  const importIncomeHistory = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAssetTracker.mockReturnValue({
      accountDetails: [account],
      household,
      householdAccounts: [
        {
          id: account.id,
          name: account.name,
          provider: account.provider,
          ownership: alexOwnership,
        },
      ],
      importAccountHistory,
      importIncomeHistory,
    } as unknown as ReturnType<typeof useAssetTracker>);
  });

  it("maps pasted columns and saves only the chosen person's nonblank amounts", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    const clipboard = screen.getByRole("textbox", { name: "Or paste cells" });
    await user.click(clipboard);
    await user.paste(
      "Owner\tDate\tSavings\tCash\nAlex\t31/1/2024\t12\t999\nSam\t31/1/2024\t33\t1,200\nSam\t29/2/2024\t55\t\nSam\t31/3/2024\t88\t0",
    );
    expect(await screen.findByText("Reviewing Clipboard.tsv")).toBeVisible();
    expect(clipboard).toHaveValue("");
    const values = screen.getByRole("combobox", { name: "Values" });
    await user.selectOptions(values, "3");
    expect(
      screen.getByRole("button", { name: "Import reviewed rows" }),
    ).toBeDisabled();
    const filter = screen.getByRole("combobox", { name: "Include only" });
    await user.selectOptions(filter, "1");
    expect(screen.getByText("Review 2 rows")).toBeVisible();
    expect(importAccountHistory).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Import 2 rows" }));
    await waitFor(() =>
      expect(importAccountHistory).toHaveBeenCalledWith(
        expect.objectContaining({
          balances: [
            { date: "2024-01-31", value: 1200 },
            { date: "2024-03-31", value: 0 },
          ],
        }),
      ),
    );
  });

  it("blocks conflicting columns and duplicate dates after remapping", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.click(screen.getByLabelText("Or paste cells"));
    await user.paste(
      "Owner\tDate\tBalance\nAlex\t31/1/2024\t12\nSam\t31/1/2024\t33",
    );
    const filter = await screen.findByRole("combobox", {
      name: "Include only",
    });
    await user.selectOptions(filter, "1");
    expect(screen.getByText("Review 1 row")).toBeVisible();
    await user.selectOptions(filter, "-1");
    expect(screen.getByRole("status")).toHaveTextContent(/No rows selected/);
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Filter by" }),
      "-1",
    );
    expect(screen.getByText(/Duplicate date/)).toBeVisible();
    const dates = screen.getByRole("combobox", { name: "Dates" });
    await user.selectOptions(dates, "2");
    expect(
      screen.getByRole("button", { name: "Import reviewed rows" }),
    ).toBeDisabled();
    expect(dates).toHaveFocus();
    expect(importAccountHistory).not.toHaveBeenCalled();
  });

  it("switches direction and skips notes before a horizontal series", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile(
        "history.csv",
        "Notes,Date,2024-01-31,2024-02-29\nSource,Cash,40,50",
      ),
    );
    const direction = await screen.findByRole("combobox", {
      name: "Dates run",
    });
    await user.selectOptions(direction, "0");
    expect(screen.getByLabelText("First row to read")).toBeVisible();
    await user.selectOptions(direction, "1");
    const start = screen.getByLabelText("First column to read");
    await user.clear(start);
    expect(screen.getByText(/No rows selected/)).toBeVisible();
    await user.type(start, "2");
    expect(screen.getByText("Review 2 rows")).toBeVisible();
    await user.click(screen.getByLabelText("First column contains headings"));
    expect(screen.getByText(/fix 1 invalid row/i)).toBeVisible();
    await user.click(screen.getByLabelText("First column contains headings"));
    expect(screen.getByText("50")).toBeVisible();
    await user.clear(start);
    await user.type(start, "5");
    expect(
      screen.getByRole("button", { name: "Import reviewed rows" }),
    ).toBeDisabled();
  });

  it("switches worksheets and discards the preview for a workbook with no sheets", async () => {
    const user = userEvent.setup();
    readWorkbook
      .mockResolvedValueOnce([
        { sheet: "Cover", data: [] },
        {
          sheet: "Savings",
          data: [
            ["Date", "Balance"],
            [new Date("2024-02-29"), 53],
          ],
        },
      ])
      .mockResolvedValueOnce([]);
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    const picker = screen.getByLabelText("CSV, TSV or Excel file");
    await user.upload(picker, new File([], "history.xlsx"));
    const worksheet = await screen.findByRole("combobox", {
      name: "Worksheet",
    });
    expect(screen.getByText(/No rows selected/)).toBeVisible();
    await user.selectOptions(worksheet, "1");
    expect(screen.getByText("2024-02-29")).toBeVisible();
    expect(screen.getByRole("button", { name: "Import 1 row" })).toBeEnabled();
    await user.upload(picker, new File([], "empty.xlsx"));
    expect(await screen.findByText("Reviewing empty.xlsx")).toBeVisible();
    expect(screen.queryByText("2024-02-29")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Import reviewed rows" }),
    ).toBeDisabled();
    expect(importAccountHistory).not.toHaveBeenCalled();
  });

  it("switches between detected tables and drops the review on an empty paste", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile(
        "tables.csv",
        "Date,Cash,,Date,Bank\n2024-01-31,42,,2024-02-29,53",
      ),
    );
    expect(await screen.findByText("42")).toBeVisible();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Table or whole sheet" }),
      "1",
    );
    expect(screen.getByText("53")).toBeVisible();
    expect(screen.queryByText("42")).toBeNull();
    await user.click(screen.getByLabelText("Or paste cells"));
    await user.paste("  ");
    expect(await screen.findByText(/No rows selected/)).toBeVisible();
    expect(screen.queryByText("53")).toBeNull();
  });

  it("clears a valid preview for malformed or oversized pasted data", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    const clipboard = screen.getByLabelText("Or paste cells");
    await user.type(clipboard, "invalid");
    expect(clipboard).toHaveValue("");
    await user.paste("2024-01-31\t42");
    expect(await screen.findByText("Review 1 row")).toBeVisible();
    await user.paste("bad\t42\nalso bad\t53");
    expect(await screen.findByText(/Fix 2 invalid rows/)).toBeVisible();
    await user.paste("£".repeat(500001));
    expect(await screen.findByText(/smaller than 1 MB/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Import reviewed rows" }),
    ).toBeDisabled();
    expect(importAccountHistory).not.toHaveBeenCalled();
  });

  it("reviews a local CSV before importing account balances", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);

    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    expect(screen.getByText(/not uploaded or sent to a server/i)).toBeVisible();
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile(
        "balances.csv",
        "date,market value\n2024-02-29,13120\n2024-01-31,12500",
      ),
    );

    expect(await screen.findByText("Review 2 rows")).toBeVisible();
    expect(screen.getByText("Reviewing balances.csv")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Import 2 rows" }));

    await waitFor(() =>
      expect(importAccountHistory).toHaveBeenCalledWith({
        accountId: "stocks-isa",
        balances: [
          { date: "2024-01-31", value: 12_500 },
          { date: "2024-02-29", value: 13_120 },
        ],
        capitalFlows: [],
        capitalFlowKind: "personalSaving",
        replaceCapitalFlows: false,
        ownership: alexOwnership,
      }),
    );
  });

  it("converts reviewed cumulative contributions into capital movements", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);

    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(
      screen.getByLabelText("Import as"),
      "capitalFlows",
    );
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile(
        "contributions.tsv",
        "date\tvalue\n2024-01-31\t8000\n2024-02-29\t8500\n2024-03-31\t8300",
      ),
    );
    const submit = screen.getByRole("button", { name: "Import 3 rows" });
    expect(submit).toBeDisabled();
    const consent = screen.getByRole("checkbox", {
      name: /replace all contributions/i,
    });
    await user.click(consent);
    expect(submit).toBeEnabled();
    await user.selectOptions(
      screen.getByLabelText("Capital source"),
      "external",
    );
    expect(consent).not.toBeChecked();
    await user.selectOptions(
      screen.getByLabelText("Capital source"),
      "personalSaving",
    );
    await user.click(consent);
    await user.click(submit);

    await waitFor(() =>
      expect(importAccountHistory).toHaveBeenCalledWith({
        accountId: "stocks-isa",
        balances: [],
        capitalFlows: [
          { date: "2024-01-31", value: 8000 },
          { date: "2024-02-29", value: 500 },
          { date: "2024-03-31", value: -200 },
        ],
        capitalFlowKind: "personalSaving",
        replaceCapitalFlows: true,
        ownership: alexOwnership,
      }),
    );
  });

  it("requires fresh consent for a contribution slice but allows individual movements", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(
      screen.getByLabelText("Import as"),
      "capitalFlows",
    );
    await user.click(screen.getByLabelText("Or paste cells"));
    await user.paste("Date\tAmount\n2024-01-31\t10\n2024-02-29\t20");
    const replace = /replace all contributions/i;
    await user.click(await screen.findByRole("checkbox", { name: replace }));
    const start = screen.getByLabelText("First row to read");
    await user.clear(start);
    await user.type(start, "3");
    expect(screen.getByRole("checkbox", { name: replace })).not.toBeChecked();
    expect(
      screen.getByText(/including dates outside this review/i),
    ).toBeVisible();
    const submit = screen.getByRole("button", { name: "Import 1 row" });
    expect(submit).toBeDisabled();
    await user.selectOptions(
      screen.getByLabelText("Spreadsheet values"),
      "changes",
    );
    expect(screen.queryByRole("checkbox", { name: replace })).toBeNull();
    await user.click(submit);
    expect(importAccountHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        replaceCapitalFlows: false,
        capitalFlows: [{ date: "2024-02-29", value: 20 }],
      }),
    );
  });

  it("offers the original columns when a CSV amount could be two series", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile("balances.csv", "2024-01-31,1,234.56"),
    );
    expect(await screen.findByText("1,234.56")).toBeVisible();
    const submit = screen.getByRole("button", { name: "Import 1 row" });
    expect(submit).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", {
        name: /Treat commas as thousands separators/,
      }),
    );
    expect(submit).toBeEnabled();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "CSV layout" }),
      "1",
    );
    expect(screen.getByText(/No rows selected/)).toBeVisible();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Values" }),
      "2",
    );
    expect(screen.getByText("234.56")).toBeVisible();
    expect(submit).toBeEnabled();
    await user.selectOptions(
      screen.getByRole("combobox", { name: "CSV layout" }),
      "0",
    );
    expect(submit).toBeDisabled();
  });

  it("blocks invalid income rows before they can replace saved history", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);

    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(screen.getByLabelText("Import as"), "income");
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile("income.csv", "date,income\nnot-a-date,4100"),
    );

    expect(await screen.findByText(/fix 1 invalid row/i)).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Import reviewed rows" }),
    ).toBeDisabled();
    expect(importIncomeHistory).not.toHaveBeenCalled();
  });

  it("previews and commits an import for a second household member", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);

    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(screen.getByLabelText("Owned by"), "member:sam");
    await user.selectOptions(screen.getByLabelText("Import as"), "income");
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile("sam-income.csv", "date,income\n2025-01-31,4200"),
    );

    expect(screen.getByText(/will use Sam/i)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Import 1 row" }));

    await waitFor(() =>
      expect(importIncomeHistory).toHaveBeenCalledWith({
        income: [{ date: "2025-01-31", amount: 4200 }],
        ownership: { kind: "personal", memberId: "sam" },
      }),
    );
  });

  it("reports a local file read failure", async () => {
    const user = userEvent.setup();
    const file = spreadsheetFile("balances.csv", "2024-01-31,12500");
    vi.mocked(file.text).mockRejectedValueOnce(new Error("Read failed"));
    render(<SpreadsheetImportDrawer />);

    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.upload(screen.getByLabelText("CSV, TSV or Excel file"), file);

    expect(
      await screen.findByText("Asset Tracker could not read that file."),
    ).toBeVisible();
    expect(importAccountHistory).not.toHaveBeenCalled();
  });

  it("retains a reviewed file for retry after submission fails", async () => {
    importAccountHistory.mockRejectedValueOnce(new Error("Storage failed"));
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);

    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile("balances.csv", "2024-01-31,12500"),
    );
    await user.click(screen.getByRole("button", { name: "Import 1 row" }));

    expect(await screen.findByText("Something went wrong")).toBeVisible();
    expect(screen.getByText("Reviewing balances.csv")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Import 1 row" }));

    await waitFor(() => expect(importAccountHistory).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole("form", { name: "Import spreadsheet history" }),
    ).not.toBeInTheDocument();
  });

  it("stays open while an unabortable provider submission is in flight", async () => {
    let finishImport: (() => void) | undefined;
    importAccountHistory.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishImport = resolve;
        }),
    );
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);

    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile("balances.csv", "2024-01-31,12500"),
    );
    await user.click(screen.getByRole("button", { name: "Import 1 row" }));
    await waitFor(() => expect(importAccountHistory).toHaveBeenCalledOnce());

    expect(screen.getByLabelText("CSV, TSV or Excel file")).toBeDisabled();
    expect(screen.getByLabelText("Or paste cells")).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Values" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("form", { name: "Import spreadsheet history" }),
    ).toBeInTheDocument();

    finishImport?.();
    await waitFor(() =>
      expect(
        screen.queryByRole("form", { name: "Import spreadsheet history" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("clears the local review when the drawer closes", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);

    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile("balances.csv", "2024-01-31,12500"),
    );
    expect(await screen.findByText("Reviewing balances.csv")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );

    expect(
      screen.queryByText("Reviewing balances.csv"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Import reviewed rows" }),
    ).toBeDisabled();
  });
});
