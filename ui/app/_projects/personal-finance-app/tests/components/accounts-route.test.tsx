import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AccountsRoute } from "@/app/_projects/personal-finance-app/components/accounts-route";
import { useAssetTracker } from "@/app/_projects/personal-finance-app/components/asset-tracker-provider";
import type { AccountDetailView } from "@/app/_projects/personal-finance-app/domain";

const mocks = vi.hoisted(() => ({
  accountId: null as string | null,
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => {
    const params = new URLSearchParams();
    if (mocks.accountId !== null) params.set("account", mocks.accountId);
    return params;
  },
}));

vi.mock(
  "@/app/_projects/personal-finance-app/components/asset-tracker-provider",
  () => ({
    useAssetTracker: vi.fn(),
  }),
);

vi.mock(
  "@/app/_projects/personal-finance-app/components/account-detail-sheet",
  () => ({
    AccountDetailSheet: ({
      accountId,
      onClose,
    }: {
      accountId: string | null;
      onClose(): void;
    }) => (
      <div>
        <p>Selected account: {accountId ?? "none"}</p>
        {accountId && (
          <button type="button" onClick={onClose}>
            Close account
          </button>
        )}
      </div>
    ),
  }),
);

vi.mock(
  "@/app/_projects/personal-finance-app/components/account-history-import-drawer",
  () => ({
    AccountHistoryImportDrawer: () => (
      <button type="button">Import history</button>
    ),
  }),
);

vi.mock(
  "@/app/_projects/personal-finance-app/components/add-account-drawer",
  () => ({
    AddAccountDrawer: () => <button type="button">Add account</button>,
  }),
);

vi.mock(
  "@/app/_projects/personal-finance-app/components/log-balance-drawer",
  () => ({
    LogBalanceDrawer: () => <button type="button">Log balance</button>,
  }),
);

vi.mock(
  "@/app/_projects/personal-finance-app/components/record-transfer-drawer",
  () => ({
    RecordTransferDrawer: () => <button type="button">Record transfer</button>,
  }),
);

const account: AccountDetailView = {
  id: "current",
  name: "Current account",
  provider: "Bank",
  currency: "GBP",
  assetType: "cash",
  expectedAnnualReturn: 0.01,
  isOpen: true,
  latestBalance: 2_000,
  latestSnapshotDate: "2026-09-01",
  cagr: null,
  createdAt: "2024-01-01",
  snapshots: [{ date: "2026-09-01", balance: 2_000 }],
  capitalFlows: [],
  netContributed: null,
  gainLoss: null,
};

const mockUseAssetTracker = vi.mocked(useAssetTracker);

function trackerWithAccounts(accountDetails: AccountDetailView[]) {
  return {
    accountDetails,
    positions: [],
    savePosition: vi.fn(),
    baseCurrency: "GBP",
    contributionData: [],
    assetAllocationHistory: [],
    investmentPerformance: () => [],
    household: {
      members: [
        { id: "alex", displayName: "Alex" },
        { id: "sam", displayName: "Sam" },
      ],
      activeScope: { kind: "household" },
    },
    householdAccounts: accountDetails.map(({ id, name, provider }) => ({
      id,
      name,
      provider,
      ownership: {
        kind: "shared",
        shares: [
          { memberId: "alex", share: 0.6 },
          { memberId: "sam", share: 0.4 },
        ],
      },
    })),
  } as unknown as ReturnType<typeof useAssetTracker>;
}

describe("AccountsRoute", () => {
  beforeEach(() => {
    mocks.accountId = null;
    mocks.replace.mockReset();
    mockUseAssetTracker.mockReturnValue(trackerWithAccounts([account]));
  });

  it("opens the account named by the URL and closes it without a stale history entry", async () => {
    const user = userEvent.setup();
    mocks.accountId = "current";

    render(<AccountsRoute />);

    expect(screen.getByText("Selected account: current")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close account" }));
    expect(mocks.replace).toHaveBeenCalledWith("/assettracker/accounts", {
      scroll: false,
    });
  });

  it("shows the registered owners of each account", () => {
    render(<AccountsRoute />);

    expect(screen.getByRole("columnheader", { name: "Owner" })).toBeVisible();
    expect(screen.getByText("Alex 60%, Sam 40%")).toBeVisible();
  });

  it("labels grouped balances as a subtotal when net worth includes a separate loan", () => {
    const tracker = trackerWithAccounts([
      account,
      { ...account, id: "joint", name: "Joint savings", latestBalance: 500 },
    ]);
    const personal = tracker.householdAccounts[0];
    if (!personal) throw new Error("Missing personal account");
    personal.ownership = { kind: "personal", memberId: "alex" };
    tracker.positions = [
      {
        positionId: crypto.randomUUID(),
        kind: "loan",
        name: "Travel",
        creditor: "alex",
        outsideParty: "Pat",
        entries: [{ date: "2026-09-01", kind: "balance", amountPence: 15000 }],
      },
    ];
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<AccountsRoute />);
    expect(screen.getByText("Travel")).toBeVisible();
    expect(screen.queryByText("Household net worth")).toBeNull();
    expect(
      screen.getByText("Open accounts subtotal", { selector: "span" })
        .parentElement,
    ).toHaveTextContent("£2,500.00");
  });

  it("groups household accounts and includes only open balances in subtotals and net worth", async () => {
    const user = userEvent.setup();
    const tracker = trackerWithAccounts([
      account,
      {
        ...account,
        id: "former",
        name: "Old cash",
        latestBalance: 9300,
        isOpen: false,
      },
      { ...account, id: "pension", name: "Pension", latestBalance: 4000 },
      { ...account, id: "joint", name: "Joint savings", latestBalance: 500 },
      {
        ...account,
        id: "former-joint",
        name: "Old savings",
        latestBalance: 800,
        isOpen: false,
      },
    ]);
    for (const row of tracker.householdAccounts) {
      if (!row.id.includes("joint"))
        row.ownership = {
          kind: "personal",
          memberId: row.id === "pension" ? "sam" : "alex",
        };
    }
    mockUseAssetTracker.mockReturnValue(tracker);
    const { rerender } = render(<AccountsRoute />);
    const alex = within(screen.getByRole("region", { name: "Alex" }));
    const shared = within(
      screen.getByRole("region", { name: "Shared accounts" }),
    );
    expect(alex.getByText("Current account")).toBeVisible();
    expect(alex.getByText("Alex", { selector: "td" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Sam" })).toHaveTextContent(
      "Pension",
    );
    expect(shared.getByText("Alex 60%, Sam 40%")).toBeVisible();
    expect(
      screen.getByText("Household net worth").parentElement,
    ).toHaveTextContent("£6,500.00");
    expect(screen.queryByText("Old cash")).toBeNull();
    mocks.accountId = "former";
    rerender(<AccountsRoute />);
    expect(alex.getByText("Old cash")).toBeVisible();
    expect(
      alex.getByRole("row", { name: /Open accounts subtotal/ }),
    ).toHaveTextContent("£2,000.00");
    expect(alex.getByRole("row", { name: /Assets total/ })).toHaveTextContent(
      "£2,000.00",
    );
    expect(shared.queryByText("Old savings")).toBeNull();
    const toggle = shared.getByRole("button", { name: /Show closed/ });
    const controlled = toggle.getAttribute("aria-controls");
    expect(controlled && document.getElementById(controlled)).toContainElement(
      shared.getByRole("table"),
    );
    await user.click(toggle);
    expect(shared.getByText("Old savings")).toBeVisible();
    expect(
      screen.getByText("Household net worth").parentElement,
    ).toHaveTextContent("£6,500.00");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps a single table for a member looking at personal and shared accounts", () => {
    const tracker = trackerWithAccounts([
      account,
      { ...account, id: "joint", name: "Joint savings" },
    ]);
    tracker.household.activeScope = { kind: "member", memberId: "alex" };
    for (const row of tracker.householdAccounts) {
      if (row.id === account.id)
        row.ownership = { kind: "personal", memberId: "alex" };
    }
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<AccountsRoute />);
    expect(screen.getAllByRole("table")).toHaveLength(1);
    expect(screen.getByText("Joint savings")).toBeVisible();
    expect(screen.queryByText("Household net worth")).toBeNull();
  });

  it("loads returns only when requested and offers a way forward without cash flows", async () => {
    const user = userEvent.setup();
    const tracker = trackerWithAccounts([account]);
    const investmentPerformance = vi.fn(() => []);
    mockUseAssetTracker.mockReturnValue({ ...tracker, investmentPerformance });
    render(<AccountsRoute />);
    expect(screen.getByRole("tab", { name: "Contributions" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("Contributed capital over time")).toBeVisible();
    expect(investmentPerformance).not.toHaveBeenCalled();
    await user.click(screen.getByRole("tab", { name: "Investment returns" }));
    expect(investmentPerformance).toHaveBeenCalledOnce();
    expect(screen.getByText(/Record balances and cash flows/)).toBeVisible();
  });

  it("keeps orphaned personal balances separate from shared accounts", () => {
    const tracker = trackerWithAccounts([
      account,
      { ...account, id: "joint", name: "Joint savings" },
    ]);
    for (const row of tracker.householdAccounts) {
      if (row.id === account.id)
        row.ownership = {
          kind: "personal",
          memberId: "former-member",
        };
    }
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<AccountsRoute />);
    expect(
      screen.getByRole("region", { name: "Unknown member" }),
    ).toHaveTextContent("Current account");
    expect(
      screen.getByRole("region", { name: "Shared accounts" }),
    ).toHaveTextContent("Joint savings");
  });

  it("shows a portfolio with too little history for a return chart", async () => {
    const user = userEvent.setup();
    const tracker = trackerWithAccounts([account]);
    tracker.investmentPerformance = () => [
      {
        group: "financial",
        points: [],
        balances: [],
        externalFlows: [],
        accountIds: [account.id],
        accountCount: 1,
        excludedAccountCount: 0,
        includesEstimatedCashInterest: false,
      },
    ];
    mockUseAssetTracker.mockReturnValue(tracker);
    render(<AccountsRoute />);
    await user.click(screen.getByRole("tab", { name: "Investment returns" }));
    expect(
      screen.getByRole("heading", { name: "Investment performance" }),
    ).toBeVisible();
    expect(screen.getByText("Financial portfolio")).toBeVisible();
  });

  it("handles an unknown account URL without opening account controls", async () => {
    const user = userEvent.setup();
    mocks.accountId = "missing";

    render(<AccountsRoute />);

    expect(screen.getByRole("alert")).toHaveTextContent("Account not found");
    expect(screen.getByText("Selected account: none")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Show all accounts" }));
    expect(mocks.replace).toHaveBeenCalledWith("/assettracker/accounts", {
      scroll: false,
    });
  });

  it("offers account creation when the browser has no accounts", () => {
    mockUseAssetTracker.mockReturnValue(trackerWithAccounts([]));

    render(<AccountsRoute />);

    expect(
      screen.getByRole("heading", { name: "No accounts yet" }),
    ).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Add account" })).toHaveLength(
      2,
    );
  });
});
