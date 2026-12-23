import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAssetTracker } from "../../components/asset-tracker-provider";
import { RetirementMilestones } from "../../components/retirement-milestones";
import { stopInput } from "../fixtures/retirementStop";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));
afterEach(() => vi.unstubAllGlobals());

function show(essential = 360, currency = "GBP") {
  const input = stopInput();
  vi.mocked(useAssetTracker).mockReturnValue({
    spendingBaselines: [
      {
        status: "active",
        currency,
        effectiveDate: "2027-01-01",
        annualEssentialSpending: essential,
      },
      {
        status: "active",
        currency,
        effectiveDate: "2027-02-01",
        annualEssentialSpending: 1,
      },
    ],
  } as unknown as ReturnType<typeof useAssetTracker>);
  const view = render(<RetirementMilestones input={input} currency="GBP" />);
  fireEvent.click(screen.getByText("Compare FIRE milestones"));
  return {
    ...view,
    input,
    lean: screen.getByLabelText(/Lean FI · lower/),
    fat: screen.getByLabelText(/Fat FI · higher/),
  };
}

function start() {
  fireEvent.click(screen.getByRole("button", { name: "Find milestone dates" }));
}

it("uses current essentials, compares editable budgets and clears stale dates", async () => {
  const { input, lean, fat, rerender } = show();
  expect(lean).toHaveValue(360);
  expect(fat).toHaveValue(1440);
  fireEvent.change(fat, { target: { value: "1800" } });
  start();
  expect(await screen.findByText("No mortgage in plan")).toBeVisible();
  expect(screen.getByText("Lean FI").parentElement).toHaveTextContent(
    "31 Jan 2027",
  );
  expect(screen.getByText("Full FI").parentElement).toHaveTextContent(
    "1 Mar 2027",
  );
  expect(screen.getByText("Fat FI").parentElement).toHaveTextContent(
    "1 Apr 2027",
  );
  fireEvent.change(fat, { target: { value: "3800" } });
  expect(screen.queryByText("Full FI")).toBeNull();
  start();
  expect(await screen.findByText("No funded date")).toBeVisible();
  expect(input).toEqual(stopInput());
  rerender(<RetirementMilestones input={stopInput()} currency="GBP" />);
  expect(screen.queryByText("Full FI")).toBeNull();
});

it("uses recorded zero essentials for Lean FI without changing the full budget", async () => {
  const { lean } = show(0);
  expect(lean).toHaveValue(0);
  start();
  expect((await screen.findByText("Lean FI")).parentElement).toHaveTextContent(
    "31 Jan 2027",
  );
  expect(screen.getByText("Full FI").parentElement).toHaveTextContent(
    "1 Mar 2027",
  );
});

it("uses the 80% example for a different currency and enforces the full budget bounds", () => {
  const { lean, fat } = show(400, "EUR");
  expect(lean).toHaveValue(960);
  fireEvent.change(lean, { target: { value: "1200.01" } });
  expect(lean).toBeInvalid();
  fireEvent.change(fat, { target: { value: "1199.99" } });
  expect(fat).toBeInvalid();
  fireEvent.change(lean, { target: { value: "" } });
  expect(lean).toBeInvalid();
});

it("caps the lower example and cancels a search without resubmitting", async () => {
  const terminate = vi.fn();
  const postMessage = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      postMessage = postMessage;
    },
  );
  const { lean } = show(1500);
  expect(lean).toHaveValue(1200);
  start();
  expect(lean).toBeDisabled();
  fireEvent.click(screen.getByText("Cancel"));
  await waitFor(() => expect(terminate).toHaveBeenCalledOnce());
  expect(postMessage).toHaveBeenCalledOnce();
  expect(lean).toBeEnabled();
  expect(
    screen.getByRole("status", { name: "Milestone search" }),
  ).toBeEmptyDOMElement();
});

it("accepts examples from a fractional spending baseline and reports an uncleared mortgage", async () => {
  const { input, lean, rerender } = show(360.1234);
  expect(lean).toBeValid();
  expect(lean).toHaveValue(360.12);
  const loan = {
    id: "loan",
    name: "Home loan",
    provider: "Bank",
    assetType: "mortgage" as const,
    liquidity: "illiquid" as const,
    balance: -100,
    expectedAnnualReturn: 0,
  };
  const plan = {
    ...input,
    facts: {
      ...input.facts,
      annualSpending: 1200.001,
      accounts: [...input.facts.accounts, loan],
    },
  };
  rerender(<RetirementMilestones input={plan} currency="GBP" />);
  expect(screen.getByLabelText(/Fat FI · higher/)).toBeValid();
  start();
  expect(
    (await screen.findByText("Mortgage-free FI")).parentElement,
  ).toHaveTextContent("No funded date");
});

it("compares editable part-time pay only when work can change before retirement", async () => {
  const { input, rerender } = show();
  expect(screen.queryByLabelText(/Barista FI/)).toBeNull();
  const later = {
    ...input,
    facts: { ...input.facts, plannedRetirementDate: input.endDate },
  };
  rerender(<RetirementMilestones input={later} currency="GBP" />);
  const pay = screen.getByLabelText("Barista FI · net pay (GBP/yr)");
  expect(pay).toHaveValue(600);
  fireEvent.change(pay, { target: { value: "-1" } });
  expect(pay).toBeInvalid();
  fireEvent.change(pay, { target: { value: "600" } });
  start();
  expect((await screen.findByText("Coast FI")).parentElement).toHaveTextContent(
    "31 Jan 2027",
  );
  expect(screen.getByText("Barista FI").parentElement).toHaveTextContent(
    "1 Mar 2027",
  );
  fireEvent.change(pay, { target: { value: "1200" } });
  expect(screen.queryByText("Coast FI")).toBeNull();
  start();
  expect(
    (await screen.findByText("Barista FI")).parentElement,
  ).toHaveTextContent("31 Jan 2027");
});
