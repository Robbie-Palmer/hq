import { fireEvent, render, screen } from "@testing-library/react";
import type { PropertyProfile } from "personal-finance-contracts/property";
import { afterEach, expect, it, vi } from "vitest";
import { useAssetTracker } from "../../components/asset-tracker-provider";
import { FlowSankeyChart } from "../../components/flow-sankey-chart";
import { PropertyEditor } from "../../components/property-profile";
import {
  balanceReviewKey,
  buildRepository,
  getAllAccountDetails,
} from "../../domain";
import { scopeAssetTrackerData } from "../../domain/household";
import { savePropertyProfile } from "../../domain/recordedProperties";
import {
  buildBaseCurrencyFlowSankeyData,
  getDemoAssetTrackerData,
} from "../../lib";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));
afterEach(() => vi.useRealTimers());

const profile: PropertyProfile = {
  country: "United Kingdom",
  region: "Cardiff",
  purchasePrice: 300000,
  allowableCosts: 5000,
  receiptId: "nationwide-current",
  expenseId: "nationwide-current",
  history: [
    {
      date: "2024-06-01",
      use: "rental",
      rent: 1650,
      vacancy: 4,
      management: 10,
      repairs: 1200,
      insurance: 360,
    },
  ],
};
const id = "cardiff-property";
const date = "2026-12-18";
function setup(saved?: PropertyProfile, member = false) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${date}T12:00:00Z`));
  const data = getDemoAssetTrackerData();
  const reviewedAccountKey = balanceReviewKey(data, id);
  if (!reviewedAccountKey) throw new Error("Missing property");
  const edit = { accountId: id, reviewedAccountKey, profile: saved ?? null };
  const updated = savePropertyProfile(data, edit, date);
  if (member)
    updated.household.activeScope = { kind: "member", memberId: "alex" };
  const repository = buildRepository(scopeAssetTrackerData(updated));
  const accountDetails = getAllAccountDetails(repository);
  const account = accountDetails.find((a) => a.id === id);
  if (!account) throw new Error("Expected property");
  const save = vi.fn().mockResolvedValue(undefined);
  vi.mocked(useAssetTracker, { partial: true }).mockReturnValue({
    accountDetails,
    household: updated.household,
    householdAccounts: updated.accounts.map((a) => ({
      ...a,
      ownership: updated.ownership.accounts[a.id] ?? {
        kind: "personal",
        memberId: "alex",
      },
    })),
    balanceReviewKey: () => reviewedAccountKey,
    setPropertyProfile: save,
  });
  return {
    account,
    save,
    updated,
    edit,
    flows: buildBaseCurrencyFlowSankeyData(repository, accountDetails, date),
  };
}
function open(saved?: PropertyProfile, member = false) {
  const fixture = setup(saved, member);
  render(<PropertyEditor account={fixture.account} />);
  fireEvent.click(screen.getByText(/Property details and use/));
  return fixture;
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
it("saves a dated change of use and routes rental income and costs", async () => {
  const { save, edit } = open();
  const button = screen.getByRole("button", { name: "Save property" });
  expect(button).toBeDisabled();
  change("Region", "Cardiff");
  change("Purchase price (GBP)", "300000");
  change("Allowable costs (GBP)", "5000");
  change("Acquired on", "2023-01-01");
  fireEvent.click(screen.getByText("Add change of use"));
  change("From", "2099-01-01");
  expect(screen.getByRole("status")).toHaveTextContent(/earlier date/);
  expect(button).toBeDisabled();
  change("From", "2024-06-01");
  const [, second] = screen.getAllByLabelText("Property use");
  if (!second) throw new Error("Missing second period");
  fireEvent.change(second, {
    target: { value: "rental" },
  });
  change("Monthly rent (GBP)", "1650");
  change("Management (%)", "10");
  change("Insurance (GBP/yr)", "360");
  change("Repairs (GBP/yr)", "1200");
  change("Rent lost to voids (%)", "4");
  change("Rent paid to", "nationwide-current");
  change("Pay costs from", "nationwide-current");
  fireEvent.click(button);
  expect(await screen.findByText("Property saved")).toBeVisible();
  expect(save).toHaveBeenCalledWith({
    ...edit,
    previous: undefined,
    profile: {
      ...profile,
      history: [
        expect.objectContaining({ use: "home", date: "2023-01-01" }),
        ...profile.history,
      ],
    },
  });
  fireEvent.click(screen.getByText("Remove change"));
  expect(screen.queryByLabelText("From")).toBeNull();
  fireEvent.click(screen.getByText("Remove property details"));
  expect(await screen.findByText("Details removed")).toBeVisible();
  expect(save).toHaveBeenLastCalledWith({
    ...edit,
    previous: save.mock.calls[0]?.[0].profile,
  });
  expect(screen.getByLabelText("Purchase price (GBP)")).toHaveValue(0);
});
it("keeps the same date input when editing a period and removing the preceding change", () => {
  open(profile);
  const add = screen.getByText("Add change of use");
  fireEvent.click(add);
  change("From", "2025-01-01");
  fireEvent.click(add);
  const [, last] = screen.getAllByLabelText("From");
  const [removeMiddle] = screen.getAllByText("Remove change");
  if (!last || !removeMiddle) throw new Error("Missing change of use");
  fireEvent.change(last, { target: { value: "2026-05-01" } });
  expect(screen.getAllByLabelText("From")[1]).toBe(last);
  fireEvent.click(removeMiddle);
  expect(screen.getByLabelText("From")).toBe(last);
  expect(last).toHaveValue("2026-05-01");
});

it("uses the selected valuation for rental performance even when snapshots predate letting", () => {
  const { account } = setup(profile);
  const selected = {
    ...account,
    snapshots: [
      { date: "2024-01-01", balance: 300000 },
      { date: "2024-05-01", balance: 325000 },
    ],
    latestBalance: 400000,
    latestSnapshotDate: "2026-06-30",
  };
  const { rerender } = render(<PropertyEditor account={selected} />);
  fireEvent.click(screen.getByText(/Property details and use/));
  expect(screen.getByText(/Based on 2026-06-30 valuation/)).toBeVisible();
  expect(screen.getByText(/Value change since purchase/)).toHaveTextContent(
    "£100,000",
  );
  const yields = screen.getByText(/Gross yield/);
  expect(yields).toHaveTextContent("4.95%");
  expect(yields).toHaveTextContent("3.89%");
  fireEvent.click(screen.getByText("Total return since purchase"));
  change("Cumulative rent after expenses, interest and tax (GBP)", "5000");
  expect(screen.getByText(/Gain including rent/)).toHaveTextContent(
    "£100,000 (32.8%)",
  );
  rerender(<PropertyEditor account={{ ...selected, latestBalance: null }} />);
  expect(screen.queryByText(/Gross yield/)).toBeNull();
  rerender(
    <PropertyEditor account={{ ...selected, latestSnapshotDate: null }} />,
  );
  expect(screen.queryByText(/Value change since purchase/)).toBeNull();
});

it("shows yields and calculates a return without saving the rent total", async () => {
  const { save } = open(profile);
  expect(screen.getByText(/Gross yield/)).toBeVisible();
  fireEvent.click(screen.getByText("Total return since purchase"));
  change("Cumulative rent after expenses, interest and tax (GBP)", "5000");
  expect(screen.getByText(/Gain including rent/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  save.mockRejectedValueOnce(new Error("Property changed"));
  fireEvent.click(screen.getByRole("button", { name: "Save property" }));
  expect(await screen.findByText("Property changed")).toBeVisible();
});
it("shows rent after vacancy and costs even when another flow has no exchange rate", () => {
  const { flows } = setup(profile);
  expect(flows.omittedConversions).toContain("US brokerage contribution");
  expect(flows.links).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        label: "Rent after vacancy",
        value: 1584,
        targetName: "Nationwide Current",
      }),
      expect.objectContaining({
        label: "Management, insurance and repairs",
        value: 288.4,
        sourceName: "Nationwide Current",
      }),
      expect.objectContaining({
        label: "Estimated property growth (non-cash)",
      }),
    ]),
  );
  render(
    <FlowSankeyChart
      data={{
        nodes: [],
        links: [],
        omittedConversions: flows.omittedConversions,
      }}
      currency="GBP"
    />,
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    /US brokerage contribution/,
  );
});
it("applies a member's share once and restricts shared property edits to the household", () => {
  const { flows, updated, edit } = open(profile, true);
  expect(flows.links).toContainEqual(
    expect.objectContaining({ label: "Rent after vacancy", value: 792 }),
  );
  expect(screen.getByText(/Switch to Household/)).toBeVisible();
  expect(screen.queryByText("Save property")).toBeNull();
  expect(() =>
    savePropertyProfile(updated, { ...edit, previous: profile }, date),
  ).toThrow(/changed/);
});
it("keeps missing cash routes explicit and stops rent when the letting ends", () => {
  const { flows } = setup({
    ...profile,
    receiptId: undefined,
    expenseId: undefined,
  });
  expect(flows.links).toContainEqual(
    expect.objectContaining({
      label: "Rent after vacancy",
      targetName: "Rental cash",
    }),
  );
  const [first] = profile.history;
  if (!first) throw new Error("Missing letting");
  const vacant = setup({
    ...profile,
    history: [...profile.history, { ...first, date, use: "vacant" }],
  });
  expect(vacant.flows.links.some((l) => l.label === "Rent after vacancy")).toBe(
    false,
  );
  const foreign = { ...profile, country: "France" };
  const overseas = open(foreign);
  expect(
    overseas.flows.links.some((l) => l.label === "Rent after vacancy"),
  ).toBe(false);
  expect(screen.queryByLabelText("Rent paid to")).toBeNull();
  change("Country", "Wales");
  expect(screen.getByLabelText("Rent paid to")).toHaveValue(
    "nationwide-current",
  );
});
