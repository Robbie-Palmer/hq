import { fireEvent, render, screen } from "@testing-library/react";
import type { FundScenario } from "personal-finance-contracts/planner-drafts";
import { afterEach, expect, it, vi } from "vitest";
import { BrokerImport } from "../../components/broker-import";

const save = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ dataset: "local" }));
const fund: FundScenario = {
  id: "fund",
  memberId: "primary",
  accountId: "account",
  name: "Global All Cap",
  date: "2026-12-27",
  isin: "GB00BD3RZ582",
  jurisdiction: "england-and-northern-ireland",
  fund: "uk-accumulation",
  rules: "reviewed",
  amount: 1_000,
  pooledCost: 0,
  isa: 0,
  pay: 50_000,
  totalReturn: 0.05,
  incomeYield: 0.02,
  dividends: 0,
  interest: 0,
  gains: 0,
  workingYears: 10,
  retirementYears: 30,
  retirementIncome: 0,
  draw: 0,
  firstRoom: 0,
  laterRoom: 0,
  exemptOnly: true,
};

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: (select: (value: unknown) => unknown) =>
    select({
      localDatasetId: state.dataset,
      fundScenarios: [fund],
      saveFundScenarios: save,
      household: {
        activeScope: { kind: "household" },
        members: [{ id: "primary", displayName: "Pat" }],
      },
      accountDetails: [{ id: "account", name: "Broker GIA" }],
    }),
}));

afterEach(() => {
  save.mockReset();
  state.dataset = "local";
});

it("reviews pasted broker rows before saving pooled acquisition cost", async () => {
  render(<BrokerImport />);
  const rows = screen.getByLabelText("Paste broker records");
  fireEvent.change(rows, {
    target: {
      value: [
        "Date,Type,Reference,ISIN,Units,Amount,Fees",
        "2026-01-01,buy,trade-1,GB00BD3RZ582,10,100,1",
        "2026-02-01,statement,close-1,GB00BD3RZ582,10,120,0",
      ].join("\n"),
    },
  });
  fireEvent.click(screen.getByText("Preview pasted rows"));
  fireEvent.click(
    await screen.findByLabelText(/I checked the investor, accounts/),
  );
  fireEvent.click(screen.getByText("Save 2 new entries"));
  await screen.findByText("History and pooled costs saved.");
  expect(save).toHaveBeenCalledWith({
    localDatasetId: "local",
    memberId: "primary",
    previous: [fund],
    scenarios: [
      expect.objectContaining({
        id: "fund",
        pooledCost: 101,
        entries: expect.arrayContaining([
          expect.objectContaining({ ref: "trade-1", kind: "buy" }),
          expect.objectContaining({ ref: "close-1", kind: "statement" }),
        ]),
      }),
    ],
  });
});

it("discards staged imports when a restore changes the dataset", async () => {
  const view = render(<BrokerImport />);
  fireEvent.change(screen.getByLabelText("Paste broker records"), {
    target: {
      value: [
        "Date,Type,Reference,ISIN,Units,Amount,Fees",
        "2026-01-01,buy,trade-1,GB00BD3RZ582,10,100,1",
        "2026-02-01,statement,close-1,GB00BD3RZ582,10,120,0",
      ].join("\n"),
    },
  });
  fireEvent.click(screen.getByText("Preview pasted rows"));
  expect(await screen.findByText("Save 2 new entries")).toBeInTheDocument();
  state.dataset = "restored";
  view.rerender(<BrokerImport />);
  expect(screen.queryByText("Save 2 new entries")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Paste broker records")).toHaveValue(
    "Date,Type,Reference,ISIN,Units,Amount,Fees\n",
  );
});
