import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { VanguardStatement } from "../../components/vanguard-statement";
import { AssetTrackerCommandError } from "../../domain/assetTrackerCommands";
import { benefit, combined, confirmation, note } from "../fixtures/vanguard";

const balanceReviewKey = vi.fn((id: string) => `reviewed-${id}`);
const recordBalance = vi.fn().mockResolvedValue(undefined);
vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: () => ({
    recordBalance,
    balanceReviewKey,
    accountDetails: ["one", "two", "three", "savings"].map((id) => ({
      id,
      name: id,
      provider: "Example",
      currency: "GBP",
      isOpen: true,
      taxWrapper: id === "savings" ? "isa" : "pension",
      snapshots: id === "three" ? [{ date: "2026-04-05", balance: 777 }] : [],
    })),
  }),
}));
beforeEach(() => {
  recordBalance.mockClear();
  balanceReviewKey.mockReset();
});
it("requires a fresh review for each destination and saves only the dated balance", async () => {
  render(<VanguardStatement />);
  fireEvent.click(screen.getByText(/Vanguard statements/));
  const paste = screen.getByLabelText("Vanguard document");
  const check = () =>
    fireEvent.click(screen.getByText("Check Vanguard records"));
  const choose = (value: string) =>
    fireEvent.change(screen.getByLabelText(/Destination for/), {
      target: { value },
    });
  fireEvent.change(paste, { target: { value: benefit } });
  check();
  await screen.findByLabelText(/Destination for/);
  choose("one");
  const save = () => screen.getByText("Save personal pension balance");
  expect(save()).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  choose("two");
  expect(save()).toBeDisabled();
  choose("three");
  expect(screen.getByText(/Already recorded/)).toHaveTextContent("777.00");
  expect(recordBalance).not.toHaveBeenCalled();
  choose("two");
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(save());
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent("Balance saved"),
  );
  expect(recordBalance).toHaveBeenCalledExactlyOnceWith({
    date: "2026-04-05",
    balance: 11000,
    reviewedAccountKey: "reviewed-two",
    accountId: "two",
  });
  fireEvent.change(paste, { target: { value: "Unknown layout" } });
  expect(screen.queryByText(/Destination for/)).toBeNull();
  check();
  expect(await screen.findByRole("alert")).toBeVisible();
});

it("reconciles purchases, charges and transfers without saving either account", async () => {
  render(<VanguardStatement />);
  fireEvent.click(screen.getByText(/Vanguard statements/));
  const supporting = screen.getByLabelText(
    /Matching buy note or transfer confirmation \(optional\)$/,
  );
  fireEvent.change(screen.getByLabelText("Vanguard document"), {
    target: { value: combined },
  });
  fireEvent.change(supporting, { target: { value: note } });
  fireEvent.click(screen.getByText("Check Vanguard records"));
  expect(
    await screen.findByText(/matched cash entry 2026-01-12/),
  ).toBeVisible();
  expect(screen.getByText(/printed account total differs by 1p/)).toBeVisible();
  expect(screen.getByText(/Annual charges · £6.00/)).toBeVisible();
  expect(screen.getByText("ISA · £50.51")).toBeVisible();
  expect(screen.getByText("Vanguard Personal Pension · £100.00")).toBeVisible();
  const isa = screen.getByLabelText("Destination for ISA");
  expect(isa.querySelectorAll("option")).toHaveLength(2);
  fireEvent.change(isa, { target: { value: "savings" } });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.change(supporting, { target: { value: confirmation } });
  expect(screen.queryByText(/Save ISA balance/)).toBeNull();
  fireEvent.click(screen.getByText("Check Vanguard records"));
  expect(
    await screen.findByText(/One matching credit on 2026-01-01/),
  ).toBeVisible();
  expect(screen.queryByText(/matched cash entry/)).toBeNull();
  expect(screen.getByLabelText("Destination for ISA")).toHaveValue("");
  fireEvent.click(screen.getByText("Clear documents"));
  expect(screen.queryByText(/One matching credit/)).toBeNull();
  expect(recordBalance).not.toHaveBeenCalled();
});

it("invalidates the confirmation if the selected account changes under the same ID", async () => {
  const { rerender } = render(<VanguardStatement />);
  fireEvent.click(screen.getByText(/Vanguard statements/));
  fireEvent.change(screen.getByLabelText("Vanguard document"), {
    target: { value: benefit },
  });
  fireEvent.click(screen.getByText("Check Vanguard records"));
  fireEvent.change(await screen.findByLabelText(/Destination for/), {
    target: { value: "one" },
  });
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.getByRole("checkbox")).toBeChecked();
  balanceReviewKey.mockReturnValue("restored");
  rerender(<VanguardStatement />);
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(screen.getByText("Save personal pension balance")).toBeDisabled();
});
it.each([
  {
    reason: "an account replaced since review",
    error: new AssetTrackerCommandError(
      "SNAPSHOT_TARGET_CHANGED",
      "private error details",
    ),
    message: /destination changed/,
    requiresReview: true,
  },
  {
    reason: "missing Web Locks",
    error: new AssetTrackerCommandError(
      "SNAPSHOT_LOCK_UNAVAILABLE",
      "private error details",
    ),
    message: /Web Locks/,
    requiresReview: true,
  },
  {
    reason: "storage failure",
    error: new Error("private error details"),
    message: /Could not save the valuation/,
    requiresReview: false,
  },
  {
    reason: "a balance recorded since review",
    error: new AssetTrackerCommandError(
      "SNAPSHOT_ALREADY_EXISTS",
      "private error details",
    ),
    message: /already recorded for this date/,
    requiresReview: true,
  },
])(
  "reports $reason without displaying private details",
  async ({ error, message, requiresReview }) => {
    recordBalance.mockRejectedValueOnce(error);
    render(<VanguardStatement />);
    fireEvent.click(screen.getByText(/Vanguard statements/));
    fireEvent.change(screen.getByLabelText("Vanguard document"), {
      target: { value: benefit },
    });
    fireEvent.click(screen.getByText("Check Vanguard records"));
    fireEvent.change(await screen.findByLabelText(/Destination for/), {
      target: { value: "one" },
    });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("Save personal pension balance"));
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.queryByText(/private error details/)).toBeNull();
    expect(screen.getByText("Save personal pension balance")).toHaveProperty(
      "disabled",
      requiresReview,
    );
  },
);

it("shows an undated transfer as unpaired and offers no balance to save", async () => {
  render(<VanguardStatement />);
  fireEvent.click(screen.getByText(/Vanguard statements/));
  fireEvent.change(screen.getByLabelText("Vanguard document"), {
    target: { value: confirmation },
  });
  fireEvent.click(screen.getByText("Check Vanguard records"));
  expect(
    await screen.findByText(/Pair with a regular statement/),
  ).toBeVisible();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(recordBalance).not.toHaveBeenCalled();
});
