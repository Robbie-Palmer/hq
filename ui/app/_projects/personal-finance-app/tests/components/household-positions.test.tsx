import { fireEvent, render, screen } from "@testing-library/react";
import type { Position } from "personal-finance-contracts/positions";
import { afterEach, expect, it, vi } from "vitest";
import { createLocalAssetTrackerApi } from "../../api/assettracker";
import {
  AssetTrackerProvider,
  useAssetTracker,
} from "../../components/asset-tracker-provider";
import { HouseholdPositions } from "../../components/household-positions";

const api = createLocalAssetTrackerApi(window.localStorage);
const primary = { id: "primary", displayName: "Alex" };
const second = { id: "second", displayName: "Sam" };
const bank = {
  id: "bank",
  name: "Bank",
  provider: "Example",
  assetType: "cash",
  currency: "GBP",
  createdAt: "2023-01-01",
  expectedAnnualReturn: 0,
};
const home = { ...bank, id: "home", name: "House", assetType: "property" };
const transfer = {
  id: "paid",
  fromAccountId: bank.id,
  date: "2024-05-01",
  amount: 25.05,
};
const loan: Position = {
  positionId: crypto.randomUUID(),
  kind: "loan",
  creditor: "primary",
  debtor: "second",
  name: "Travel",
  entries: [{ date: transfer.date, kind: "balance", amountPence: 0 }],
};
const base = {
  household: { members: [primary, second], activeScope: { kind: "household" } },
  accounts: [bank, home],
  snapshots: [
    { accountId: bank.id, date: transfer.date, balance: 100 },
    { accountId: home.id, date: transfer.date, balance: 1000 },
  ],
  transfers: [transfer],
};

function View() {
  const { localDatasetId, positionSummary, accounts } = useAssetTracker();
  if (!localDatasetId) return null;
  return (
    <>
      <p>
        Worth {positionSummary?.netWorth} across {accounts.length} accounts
      </p>
      <HouseholdPositions />
    </>
  );
}

async function open(data: unknown = base) {
  vi.stubGlobal("navigator", {
    locks: {
      request: (_key: string, commit: () => unknown) =>
        Promise.resolve().then(commit),
    },
  });
  await api.importData(data);
  render(
    <AssetTrackerProvider>
      <View />
    </AssetTrackerProvider>,
  );
  await screen.findByText(/Worth /);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
function fill(label: string, value: string, index = 0) {
  const field = screen.getAllByLabelText(label)[index];
  if (!field) throw new Error(label);
  fireEvent.change(field, { target: { value } });
}

it("links a transfer, edits a repayment and removes the loan without changing bank history", async () => {
  await open();
  click("Add loan");
  fill("Name", "Books");
  fill("Borrower", "");
  fill("Other person", "Pat");
  fill("Lender", "second");
  expect(screen.getByLabelText("Other person")).toHaveValue("Pat");
  click("+ advance");
  fill("Payment reference", "a:bank");
  fill("Payment reference", "t:paid");
  expect(screen.getByLabelText("Entry date")).toBeDisabled();
  expect(screen.getByLabelText("Amount in pounds")).toHaveValue(25.05);
  click("Save loan");
  await screen.findByText("Worth 1125.05 across 2 accounts");
  expect(screen.getByText(/Sam → Pat/)).toHaveTextContent(
    "Included as an asset",
  );
  click("Payments & history");
  click("+ balance");
  fill("Entry type", "repayment", 1);
  fill("Entry date", "2024-06-01", 1);
  fill("Amount in pounds", "5.001", 1);
  expect(screen.getByText("Save loan")).toBeDisabled();
  fill("Amount in pounds", "26", 1);
  expect(screen.getByText(/repayment exceeds/i)).toBeVisible();
  fill("Amount in pounds", "5", 1);
  expect(screen.getByText("£20.05 outstanding")).toBeVisible();
  click("Save loan");
  await screen.findByText("Worth 1120.05 across 2 accounts");
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValue(true);
  click("Remove");
  expect(screen.getByText("Books")).toBeVisible();
  click("Remove");
  await screen.findByText("Worth 1100 across 2 accounts");
  expect(confirm).toHaveBeenCalledTimes(2);
  expect((await api.load()).data).toMatchObject({
    transfers: base.transfers,
    snapshots: base.snapshots,
    positions: [],
  });
});

it("reviews pasted amounts, rejects invalid signs and saves balances in date order", async () => {
  await open({ accounts: [], snapshots: [] });
  expect(screen.queryByText("Allocate home equity")).toBeNull();
  click("Add loan");
  fill("Name", "Rent");
  fill("Other person", "Pat");
  fireEvent.click(screen.getByText("Paste dated outstanding balances"));
  fill("Balance history", "2024-01-01,10000000001");
  expect(screen.getByText(/exceeds the supported/)).toBeVisible();
  fill("Balance history", "2024-02-01,-12\n2024-01-01,-20");
  expect(screen.getByText(/opposite directions/)).toBeVisible();
  expect(screen.getByText("Review 2 balances")).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  click("Review 2 balances");
  click("+ advance");
  fill("Entry type", "balance", 2);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Remove" })[2] as HTMLElement,
  );
  click("Save loan");
  await screen.findByText("Worth 12 across 0 accounts");
  expect(
    (await api.load()).data.positions?.[0]?.entries.map((e) => e.amountPence),
  ).toEqual([2000, 1200]);
});

it("limits allocations to the recorded owner and keeps household wealth unchanged", async () => {
  await open();
  click("Allocate home equity");
  fill("Name", "Share");
  fill("Property", "home");
  fill("Equity belongs to", "primary");
  fill("Recorded owner", "second");
  click("+ balance");
  expect(screen.getByLabelText("Entry type")).toBeDisabled();
  fill("Amount in pounds", "50");
  click("Save allocation");
  expect(await screen.findByRole("alert")).toHaveTextContent("solely");
  fill("Equity belongs to", "second");
  fill("Recorded owner", "primary");
  click("Save allocation");
  expect(await screen.findByText(/Allocated to Sam/)).toHaveTextContent(
    "No change to household total",
  );
  expect(screen.getByText("Worth 1100 across 2 accounts")).toBeVisible();
  click("Edit allocation");
  click("Cancel");
});

it("displays member liabilities read only", async () => {
  await open({
    ...base,
    household: {
      ...base.household,
      activeScope: { kind: "member", memberId: "second" },
    },
    positions: [loan],
  });
  expect(screen.getByText(/Alex → Sam/)).toHaveTextContent(
    "Deducted from net worth",
  );
  expect(screen.getByText("Repaid")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});

it("hides the section in member views without positions", async () => {
  await open({
    ...base,
    household: {
      ...base.household,
      activeScope: { kind: "member", memberId: "second" },
    },
  });
  expect(screen.queryByRole("region")).toBeNull();
});

it("reports a stale removal without deleting the restored copy", async () => {
  await open({ ...base, positions: [loan] });
  await api.importData({ ...base, positions: [loan] });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  click("Remove");
  expect(await screen.findByRole("alert")).toHaveTextContent(/Reload/);
  expect(screen.getByText("Travel")).toBeVisible();
  expect((await api.load()).data.positions).toEqual([loan]);
});

it("does not allocate equity a second time once the recipient owns the property", async () => {
  await open({
    ...base,
    positions: [
      {
        ...loan,
        kind: "equity",
        propertyKey: "home",
        entries: [{ date: transfer.date, kind: "balance", amountPence: 10000 }],
      },
    ],
    household: {
      ...base.household,
      activeScope: { kind: "member", memberId: "primary" },
    },
  });
  expect(
    screen.getByText(/Already included in property ownership/),
  ).toBeVisible();
  expect(screen.getByText("Worth 1100 across 2 accounts")).toBeVisible();
});

it("unlinks an incoming transfer and allows its amount to be edited independently", async () => {
  const received = {
    id: "received",
    date: transfer.date,
    toAccountId: bank.id,
    amount: 75,
  };
  await open({ ...base, transfers: [received] });
  click("Add loan");
  fill("Name", "Advance");
  fill("Lender", "");
  fill("Other person", "Pat");
  click("+ advance");
  fill("Payment reference", "t:received");
  expect(screen.getByLabelText("Amount in pounds")).toHaveValue(75);
  fill("Payment reference", "");
  expect(screen.getByLabelText("Entry date")).toBeEnabled();
  fill("Amount in pounds", "60");
  click("Save loan");
  await screen.findByText("Worth 1040 across 2 accounts");
  const { data } = await api.load();
  expect(data.positions?.[0]?.entries).toEqual([
    { kind: "advance", date: received.date, amountPence: 6000 },
  ]);
  expect(data.transfers).toEqual([received]);
});

it("keeps the draft and saved loan intact when a lock rejects without an Error", async () => {
  await open({ ...base, positions: [loan] });
  vi.stubGlobal("navigator", {
    locks: { request: () => Promise.reject("unavailable") },
  });
  click("Payments & history");
  fill("Name", "Changed");
  click("Save loan");
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not save");
  expect(screen.getByLabelText("Name")).toHaveValue("Changed");
  click("Cancel");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  click("Remove");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not remove",
  );
  expect((await api.load()).data.positions).toEqual([loan]);
});
