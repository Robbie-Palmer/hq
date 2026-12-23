import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { HouseholdPlan } from "finance-portfolio";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAssetTracker } from "../../components/asset-tracker-provider";
import { WithdrawalPanel } from "../../components/withdrawal-options";
import { projectRetirementCapital } from "../../domain/retirementCapital";
import { retirementStopScenarios } from "../../domain/retirementProjectionRange";
import { stopInput } from "../fixtures/retirementStop";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));
vi.mock("../../components/planning-series-chart", () => ({
  planningSeriesColor: () => "",
  PlanningSeriesChart: ({
    label,
    timeLabel,
  }: {
    label: string;
    timeLabel: (n: number) => string;
  }) => (
    <p>
      {label} {timeLabel(1)}
    </p>
  ),
}));
const startDate = "2026-01-01";
const savings = {
  id: "bank",
  name: "Savings",
  kind: "cash" as const,
  balance: 60000,
  taxRate: 0,
  feeRate: 0,
  annualRealReturn: 0,
  accessibleFrom: startDate,
};
const trial: HouseholdPlan = {
  startDate,
  endDate: "2027-07-01",
  retirementDate: "2026-02-01",
  annualSpending: 12000,
  accounts: [
    savings,
    {
      ...savings,
      id: "pot",
      name: "Workplace",
      kind: "pension",
      taxRate: 0.2,
      feeRate: 0.01,
    },
  ],
  work: [],
  flows: [],
  withdrawalOrder: ["bank", "pot"],
  annualInflation: 0,
  withdrawalRate: 0.04,
};
function tracker(member = false) {
  const members = [
    { id: "a", displayName: "Jo", jurisdiction: "wales" },
    { id: "b", displayName: "Sam" },
  ];
  const data = {
    employmentPayReferences: member ? members.slice(0, 1) : members,
    household: {
      members,
      activeScope: member
        ? { kind: "member", memberId: "a" }
        : { kind: "household" },
    },
    householdAccounts: [
      { id: "bank", ownership: { kind: "personal", memberId: "a" } },
      {
        id: "pot",
        ownership: {
          kind: "shared",
          shares: [
            { memberId: "a", share: 0.6 },
            { memberId: "b", share: 0.4 },
          ],
        },
      },
    ],
  };
  vi.mocked(useAssetTracker).mockReturnValue(
    data as ReturnType<typeof useAssetTracker>,
  );
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-01T10:00:00Z"));
  vi.stubGlobal("Worker", undefined);
  tracker();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function openPanel() {
  fireEvent.click(screen.getByText(/Compare withdrawal orders/));
  return screen.findByLabelText("Trial withdrawal order from retirement");
}
function change(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function compare() {
  fireEvent.click(screen.getByRole("button", { name: "Compare withdrawals" }));
}

it("opens on demand, splits shared draws, and clears the ledger after a new rate or order", async () => {
  render(<WithdrawalPanel trial={trial} />);
  expect(screen.queryByText("Compare withdrawals")).toBeNull();
  expect(await openPanel()).toHaveValue("");
  compare();
  expect(
    await screen.findByText(/Current order · £0 withdrawal tax/),
  ).toBeVisible();
  expect(screen.getByText(/Trial order · £/)).not.toHaveTextContent(
    "£0 withdrawal tax",
  );
  expect(screen.getByText(/Total tax on withdrawals/)).toHaveTextContent(
    "2026-27",
  );
  change(/Withdrawal tax year/, "2026-27");
  expect(screen.getByText("Workplace · Jo")).toBeVisible();
  expect(screen.getByText("Workplace · Sam")).toBeVisible();
  expect(screen.getByText("£7,200.00")).toBeVisible();
  change(/Show withdrawal ledger/, "0");
  expect(screen.getByText("Savings · Jo")).toBeVisible();
  expect(screen.getAllByText("£12,000.00")).toHaveLength(2);
  fireEvent.click(screen.getByText(/Flat tax rates and other/));
  change(/Workplace · tax/, "0");
  expect(screen.queryByLabelText("Withdrawal tax year")).toBeNull();
  compare();
  expect(
    await screen.findByText(/Trial order · £0 withdrawal tax/),
  ).toBeVisible();
  change(/Trial withdrawal order/, "bank");
  expect(screen.queryByText(/Trial order · £/)).toBeNull();
  compare();
  expect(await screen.findByText("Savings · Jo")).toBeVisible();
  expect(screen.queryByText("Workplace · Sam")).toBeNull();
});

it("uses recorded regions where possible and reports the flat-rate fallback", async () => {
  render(<WithdrawalPanel trial={trial} />);
  await openPanel();
  change(/Pension withdrawal tax/, "bands");
  fireEvent.click(screen.getByText(/Flat tax rates and other/));
  change(/Other taxable income year/, "2026-27");
  change(/Jo \(£/, "45000");
  change(/Other taxable income year/, "2025-26");
  expect(screen.getByLabelText(/Jo \(£/)).toHaveValue(0);
  change(/Other taxable income year/, "2026-27");
  expect(screen.getByLabelText(/Jo \(£/)).toHaveValue(45000);
  compare();
  expect(
    await screen.findByText(/Affected pensions use their flat/),
  ).toBeVisible();
  change(/Withdrawal tax year/, "2026-27");
  expect(screen.getByText("Workplace · Sam")).toBeVisible();
});

it("assigns all of a scoped balance to the selected member and drops stale selections", async () => {
  tracker(true);
  const view = render(<WithdrawalPanel trial={trial} />);
  const order = await openPanel();
  change(/Trial withdrawal order/, "pot");
  change(/Pension withdrawal tax/, "bands");
  compare();
  expect(await screen.findByText("Workplace · Jo")).toBeVisible();
  expect(screen.queryByText(/Affected pensions/)).toBeNull();
  expect(screen.queryByText("Workplace · Sam")).toBeNull();
  change(/Withdrawal tax year/, "2026-27");
  expect(screen.getByText("£12,000.00")).toBeVisible();
  view.rerender(
    <WithdrawalPanel
      trial={{ ...trial, accounts: [savings], annualSpending: 0 }}
    />,
  );
  expect(order).toHaveValue("");
  expect(screen.queryByText("Workplace · Jo")).toBeNull();
  compare();
  expect(
    await screen.findByText("No withdrawals during this plan."),
  ).toBeVisible();
});

it("compares the central statement plan including the first shortfall", async () => {
  const input = stopInput();
  const scenario = retirementStopScenarios(input).retired;
  const comparison = {
    centralForecast: {
      scenario,
      assumption: input.assumption,
      forecast: projectRetirementCapital(scenario),
    },
    workChangeDate: input.facts.plannedRetirementDate,
  };
  render(<WithdrawalPanel comparison={comparison} />);
  await openPanel();
  compare();
  expect(await screen.findAllByText(/First gap £100 in Mar 2027/)).toHaveLength(
    2,
  );
  expect(screen.queryByText("Cumulative withdrawal tax")).toBeNull();
});

it("cancels a worker without resubmitting the form", async () => {
  const terminate = vi.fn();
  const postMessage = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      postMessage = postMessage;
    },
  );
  render(<WithdrawalPanel trial={trial} />);
  await openPanel();
  compare();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(terminate).toHaveBeenCalledOnce());
  expect(postMessage).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Withdrawal comparison")).toBeEmptyDOMElement();
});

it("does not promise cancellation during a synchronous comparison without workers", async () => {
  render(<WithdrawalPanel trial={trial} />);
  await openPanel();
  compare();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "Compare withdrawals" }),
  ).toBeDisabled();
  expect(
    await screen.findByText(/Current order · £0 withdrawal tax/),
  ).toBeVisible();
});
