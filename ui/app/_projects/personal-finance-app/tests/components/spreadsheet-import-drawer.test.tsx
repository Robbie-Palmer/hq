import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { suggestLayout } from "finance-imports";
import * as reader from "finance-imports/browser";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { BalanceMapping } from "@/app/_projects/personal-finance-app/components/account-columns";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import { SpreadsheetImportDrawer } from "@/app/_projects/personal-finance-app/components/spreadsheet-import-drawer";
import type { AccountDetailView } from "@/app/_projects/personal-finance-app/domain";
import { balanceImportSource } from "../../domain/balanceImport";
import { type Ownership, snapshotOwnershipKey } from "../../domain/household";
import { getDemoAssetTrackerData } from "../../lib/demoData";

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
  const mergeAccountBalances = vi.fn().mockResolvedValue(undefined);
  const importAccountHistory = vi.fn().mockResolvedValue(undefined);
  const importIncomeHistory = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAssetTracker.mockReturnValue({
      mergeAccountBalances,
      getBalanceImportSource: () => ({
        accounts: [account],
        reviewKey: "review",
      }),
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

  function mockAccountOwnership(
    olderOwner: Ownership,
    ownership: Ownership = {
      kind: "shared",
      shares: household.members.map((m) => ({ memberId: m.id, share: 0.5 })),
    },
  ) {
    const demo = getDemoAssetTrackerData();
    const data = {
      ...demo,
      accounts: [{ ...account }],
      snapshots: [
        { accountId: account.id, date: "2024-06-01", balance: 12000 },
      ],
      ownership: {
        ...demo.ownership,
        accounts: { [account.id]: ownership },
        snapshots: {
          [snapshotOwnershipKey(account.id, "2024-06-01")]: olderOwner,
        },
      },
    };
    const source = balanceImportSource(data);
    mockUseAssetTracker.mockReturnValue({
      getBalanceImportSource: () => source,
      accountDetails: [account],
      household,
      householdAccounts: [{ ...account, ownership }],
      mergeAccountBalances,
    } as unknown as ReturnType<typeof useAssetTracker>);
    return source.reviewKey;
  }

  it.each<Ownership>([
    { kind: "personal", memberId: "sam" },
    {
      kind: "shared",
      shares: [
        { memberId: "alex", share: 0.5 },
        { memberId: "sam", share: 0.5 },
      ],
    },
  ])(
    "blocks personal corrections with a different $kind owner on the saved date",
    async (olderOwner) => {
      mockAccountOwnership(olderOwner, alexOwnership);
      const user = await openMatrix(
        "Date,Stocks ISA\n01/06/2024,50\n01/07/2024,90",
      );
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Stocks ISA.*different ownership.*2024-06-01/i,
      );
      expect(screen.queryByLabelText(/Update 1 existing/)).toBeNull();
      const save = screen.getByRole("button", { name: /Save .*balance/ });
      expect(save).toBeDisabled();
      await user.click(save);
      expect(mergeAccountBalances).not.toHaveBeenCalled();
    },
  );

  it("skips unchanged old balances when the current personal owner differs", async () => {
    const reviewKey = mockAccountOwnership(
      { kind: "personal", memberId: "sam" },
      alexOwnership,
    );
    const user = await openMatrix(
      "Date,Stocks ISA\n01/06/2024,12000\n01/07/2024,90",
    );
    await user.click(screen.getByRole("button", { name: /Save 1 balance/ }));
    await waitFor(() =>
      expect(mergeAccountBalances).toHaveBeenCalledWith({
        reviewKey,
        balances: [{ accountId: account.id, date: "2024-07-01", balance: 90 }],
      }),
    );
  });

  it("uses the saved split for corrections and the current split for new dates", async () => {
    const reviewKey = mockAccountOwnership(alexOwnership);
    const user = await openMatrix("Date,Joint\n01/06/2024,50\n01/07/2024,50");
    await user.selectOptions(
      screen.getByLabelText("Account for Joint"),
      account.id,
    );
    const basis = screen.getByLabelText("Shared values in this sheet");
    await user.selectOptions(basis, "member:sam");
    expect(screen.getByRole("alert")).toHaveTextContent(
      /no share.*2024-06-01/i,
    );
    expect(
      screen.getByRole("button", { name: /Save .*balance/ }),
    ).toBeDisabled();
    await user.selectOptions(basis, "member:alex");
    expect(screen.getByText(/Whole balance 100.00/)).toBeVisible();
    await user.click(screen.getByLabelText(/Update 1 existing/));
    await user.click(screen.getByRole("button", { name: /Save 2 balances/ }));
    await waitFor(() =>
      expect(mergeAccountBalances).toHaveBeenCalledWith({
        reviewKey,
        balances: [
          { accountId: account.id, date: "2024-06-01", balance: 50 },
          { accountId: account.id, date: "2024-07-01", balance: 100 },
        ],
      }),
    );
  });

  it("previews the saved share on the latest imported date before comparing amounts", async () => {
    mockAccountOwnership({
      kind: "shared",
      shares: [
        { memberId: "alex", share: 0.25 },
        { memberId: "sam", share: 0.75 },
      ],
    });
    const user = await openMatrix("Date,Joint\n01/06/2024,3000");
    await user.selectOptions(
      screen.getByLabelText("Account for Joint"),
      account.id,
    );
    await user.selectOptions(
      screen.getByLabelText("Shared values in this sheet"),
      "member:alex",
    );
    expect(
      screen.getByText("25.00% share · Whole balance 12,000.00"),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: /Save 0 balances/ }),
    ).toBeDisabled();
    expect(screen.queryByText(/Update 1 existing/)).toBeNull();
  });

  it("requires an explicit balance basis before saving a member's share", async () => {
    const reviewKey = mockAccountOwnership(alexOwnership);
    const user = await openMatrix("Date,Joint\n01/07/2024,125");
    await user.selectOptions(
      await screen.findByLabelText("Account for Joint"),
      account.id,
    );
    expect(
      screen.getByRole("button", { name: /Save 0 balances/ }),
    ).toBeDisabled();
    await user.selectOptions(
      screen.getByLabelText("Shared values in this sheet"),
      "full",
    );
    expect(
      screen.getByRole("button", { name: /Save 1 balance/ }),
    ).toBeEnabled();
    await user.selectOptions(
      screen.getByLabelText("Shared values in this sheet"),
      "member:sam",
    );
    expect(screen.getByText(/Whole balance 250/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Save 1 balance/ }));
    await waitFor(() =>
      expect(mergeAccountBalances).toHaveBeenCalledWith({
        reviewKey,
        balances: [{ accountId: account.id, date: "2024-07-01", balance: 250 }],
      }),
    );
  });

  it("reviews a wide file, skips totals and asks before correcting existing dates", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(screen.getByLabelText("Import as"), "matrix");
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile(
        "wide.csv",
        "Date,Stocks ISA,Joint,Total Cash,Total\n01/06/2024,500,10,510,510\n01/07/2024,0,100,100,100",
      ),
    );
    const submit = await screen.findByRole("button", {
      name: /Save 2 balances/,
    });
    expect(submit).toBeDisabled();
    expect(screen.queryByLabelText("Account for Total")).toBeNull();
    await user.click(
      screen.getByRole("checkbox", { name: /Update 1 existing/ }),
    );
    await user.click(submit);
    await waitFor(() =>
      expect(mergeAccountBalances).toHaveBeenCalledWith({
        reviewKey: "review",
        balances: [
          { accountId: account.id, date: "2024-06-01", balance: 500 },
          { accountId: account.id, date: "2024-07-01", balance: 0 },
        ],
      }),
    );
  });

  async function openMatrix(text: string) {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(screen.getByLabelText("Import as"), "matrix");
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile("accounts.csv", text),
    );
    await screen.findByText("Reviewing accounts.csv");
    return user;
  }

  it("ignores form submission until the user presses the multi-account save button", async () => {
    const user = await openMatrix("Date,Stocks ISA\n2024-07-01,125");
    fireEvent.submit(screen.getByRole("form"));
    expect(importAccountHistory).not.toHaveBeenCalled();
    expect(mergeAccountBalances).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /Save 1 balance/ }));
    await waitFor(() => expect(mergeAccountBalances).toHaveBeenCalledOnce());
  });

  it("saves a reviewed series without offering reuse when the reader has no layout", async () => {
    const read = vi.spyOn(reader, "readHistoryFile").mockResolvedValueOnce({
      fileName: "series.csv",
      result: { rows: [{ date: "2024-07-01", value: 55 }], issues: [] },
    });
    try {
      const user = userEvent.setup();
      render(<SpreadsheetImportDrawer />);
      const open = () =>
        user.click(screen.getByRole("button", { name: "Import spreadsheet" }));
      await open();
      const form = screen.getByRole("form");
      fireEvent.submit(form);
      expect(importAccountHistory).not.toHaveBeenCalled();
      await user.upload(
        screen.getByLabelText("CSV, TSV or Excel file"),
        spreadsheetFile("series.csv", "2024-07-01,55"),
      );
      await user.click(
        await screen.findByRole("button", { name: "Import 1 row" }),
      );
      await waitFor(() => expect(form).not.toBeInTheDocument());
      expect(importAccountHistory).toHaveBeenCalledOnce();
      await open();
      expect(screen.queryByRole("button", { name: /Reuse/ })).toBeNull();
    } finally {
      read.mockRestore();
    }
  });

  it("blocks repeated mappings, clears consent on remap and reuses the sheet without the old selection", async () => {
    const user = await openMatrix("Date,Stocks ISA,Cash\n01/06/2024,120,54");
    const consent = screen.getByLabelText(/Update 1 existing/);
    await user.click(consent);
    const cash = screen.getByLabelText("Account for Cash");
    await user.selectOptions(cash, account.id);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Map Stocks ISA only once",
    );
    expect(consent).not.toBeChecked();
    await user.selectOptions(cash, "");
    await user.click(consent);
    await user.click(screen.getByRole("button", { name: /Save 1 balance/ }));
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(screen.getByLabelText("Import as"), "balances");
    await user.click(
      screen.getByRole("button", { name: "Reuse accounts.csv" }),
    );
    expect(screen.getByLabelText("Values")).toHaveValue("-1");
    expect(
      screen.getByRole("button", { name: "Import reviewed rows" }),
    ).toBeDisabled();
  });

  it("propagates invalid cell errors instead of treating them as numeric overflow", () => {
    const layout = suggestLayout([
      {
        sheet: "Balances",
        data: [
          ["Date", "Stocks ISA", "Total"],
          ["2024-07-01", 42, { unexpected: true }],
        ],
      },
    ]);
    expect(() =>
      render(
        <BalanceMapping
          layout={layout}
          owner="member:alex"
          disabled={false}
          submit={vi.fn()}
        />,
      ),
    ).toThrow("Expected a plain spreadsheet cell");
  });

  it("reviews and undoes a single malformed amount using the total", async () => {
    const user = await openMatrix(
      "Date,Stocks ISA,Cash,Total\n01/06/2024,bad,20,60",
    );
    const column = screen.getByLabelText("Account for Stocks ISA");
    expect(column).toBeDisabled();
    await user.click(
      screen.getByRole("button", { name: "Use 40.00 from total" }),
    );
    await user.selectOptions(column, account.id);
    expect(screen.getByText(/Latest 40.00/)).toBeVisible();
    await user.click(screen.getByLabelText(/Update 1 existing/));
    await user.click(screen.getByRole("button", { name: /Undo suggested/ }));
    expect(column).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /Save 0 balances/ }),
    ).toBeDisabled();
  });

  it("compares payday spending without adding it to the imported balances", async () => {
    const user = await openMatrix(
      "Date,Stocks ISA,Total Cash\n01/07/2024,110,100\n02/07/2024,120,80",
    );
    await user.click(screen.getByText("Check spending between paydays"));
    await user.click(screen.getByLabelText("Pay history for comparison"));
    await user.paste(
      "Date,Net pay,Expenditure\n01/07/2024,300,10\n03/07/2024,400,20",
    );
    expect(screen.getByText(/Missing observations/)).toBeVisible();
    expect(screen.getByText(/Matches/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Save 2 balances/ }));
    expect(mergeAccountBalances).toHaveBeenCalledWith({
      reviewKey: "review",
      balances: [
        { accountId: account.id, date: "2024-07-01", balance: 110 },
        { accountId: account.id, date: "2024-07-02", balance: 120 },
      ],
    });
    expect(importIncomeHistory).not.toHaveBeenCalled();
  });

  it("maps ambiguous commas only as separate columns and restricts accounts to the owner", async () => {
    const user = await openMatrix("2024-07-01,1,234");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Choose separate columns",
    );
    await user.selectOptions(screen.getByLabelText("CSV layout"), "1");
    expect(screen.getByLabelText("Account for Column 2")).toBeEnabled();
    await user.selectOptions(screen.getByLabelText("Owned by"), "member:sam");
    expect(screen.getByRole("alert")).toHaveTextContent("No accounts");
  });

  it("blocks shared imports from a member view", async () => {
    mockUseAssetTracker.mockReturnValue({
      household: {
        ...household,
        activeScope: { kind: "member", memberId: "alex" },
      },
      householdAccounts: [{ ...account, ownership: alexOwnership }],
      getBalanceImportSource: () => ({
        accounts: [account],
        reviewKey: "review",
      }),
    } as unknown as ReturnType<typeof useAssetTracker>);
    const user = await openMatrix("Date,Stocks ISA\n01/07/2024,100");
    await user.selectOptions(screen.getByLabelText("Owned by"), "shared");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Switch to the household view",
    );
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
  });

  it("compares the pay worksheet and reports unmatched or invalid inputs", async () => {
    readWorkbook.mockResolvedValueOnce([
      {
        sheet: "Cash",
        data: [
          ["Date", "Stocks ISA", "Total Cash", "Total"],
          ["01/07/2024", 12, 100, 13],
          ["02/07/2024", 30, 90, 30],
        ],
      },
      {
        sheet: "Pay",
        data: [
          ["Date", "Net pay", "Spending"],
          ["03/07/2024", 50, 5],
          ["04/07/2024", 50, ""],
        ],
      },
    ]);
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(screen.getByLabelText("Import as"), "matrix");
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      new File([], "cash.xlsx"),
    );
    expect(await screen.findByText(/Difference 1.00/)).toBeVisible();
    await user.click(screen.getByText("Check spending between paydays"));
    await user.click(screen.getByLabelText("Pay history for comparison"));
    await user.paste('"invalid');
    expect(screen.getByRole("alert")).toHaveTextContent("Check the dates");
    await user.selectOptions(screen.getByLabelText("Pay worksheet"), "1");
    expect(screen.getByText(/Check .*Cash drop 10.00/)).toBeVisible();
    expect(screen.getByText(/Missing observations/)).toBeVisible();
    expect(mergeAccountBalances).not.toHaveBeenCalled();
  });

  it("requires fresh confirmation after pasting a replacement range with the same headings", async () => {
    const user = await openMatrix("Date,Stocks ISA\n01/06/2024,100");
    await user.click(screen.getByLabelText(/Update 1 existing/));
    const paste = screen.getByLabelText("Or paste cells");
    await user.click(paste);
    await user.paste("Date\tStocks ISA\n01/06/2024\t200");
    expect(await screen.findByText(/Latest 200.00/)).toBeVisible();
    expect(screen.getByLabelText(/Update 1 existing/)).not.toBeChecked();
    expect(
      screen.getByRole("button", { name: /Save 1 balance/ }),
    ).toBeDisabled();
  });

  it("blocks amounts outside the safe range for source totals", async () => {
    await openMatrix("Date,Stocks ISA,Total\n01/07/2024,1e20,1e20");
    expect(screen.getByRole("alert")).toHaveTextContent("too large");
    expect(
      screen.getByRole("button", { name: /Save 1 balance/ }),
    ).toBeDisabled();
  });

  it("leaves totals across adjacent tables unchecked", async () => {
    const user = await openMatrix(
      "Date,A,Date,B,Total\n2024-01-01,10,2024-01-02,broken,12",
    );
    await user.selectOptions(
      screen.getByLabelText("Table or whole sheet"),
      "1",
    );
    expect(screen.getByText(/Total unchecked/)).toBeVisible();
    expect(screen.queryByText(/from total/)).toBeNull();
  });

  it("keeps calculated columns out of an empty mapping", async () => {
    await openMatrix("Date,Total Cash,Total\n01/07/2024,20,20");
    expect(screen.getByText(/No account columns to map/)).toBeVisible();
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

  it("requires a personal income owner and prevents negative pay imports", async () => {
    const user = userEvent.setup();
    render(<SpreadsheetImportDrawer />);
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.selectOptions(screen.getByLabelText("Owned by"), "shared");
    await user.selectOptions(screen.getByLabelText("Import as"), "income");
    await user.upload(
      screen.getByLabelText("CSV, TSV or Excel file"),
      spreadsheetFile("income.csv", "date,income\n2025-01-31,-15"),
    );
    const submit = await screen.findByRole("button", { name: "Import 1 row" });
    expect(screen.getByText("Select one person for income.")).toBeVisible();
    expect(submit).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Owned by"), "member:sam");
    expect(screen.getByText("Income cannot be negative.")).toBeVisible();
    expect(submit).toBeDisabled();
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
    expect(
      screen.getByText(/only matching dates for this person/i),
    ).toBeVisible();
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
