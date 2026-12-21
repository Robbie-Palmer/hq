import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const useTracker = vi.hoisted(() => vi.fn());

import { CashCalendar } from "../../components/cash-calendar";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: useTracker,
}));
vi.mock("../../lib", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib")>()),
  todayIsoDate: () => "2026-01-01",
}));
vi.mock("recharts", () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) =>
    children,
  LineChart: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Line: ({ type }: { type: string }) => <span>{type}</span>,
  XAxis: ({ tickFormatter }: { tickFormatter: (n: number) => string }) => (
    <span>{tickFormatter(new Date(2026, 0, 1).getTime())}</span>
  ),
  YAxis: ({ tickFormatter }: { tickFormatter: (n: number) => string }) => (
    <span>{tickFormatter(4000)}</span>
  ),
  Legend: () => null,
  ReferenceLine: () => null,
  CartesianGrid: () => null,
  Tooltip: () => null,
}));
const start = "2026-01-01";
const end = "2026-02-01";
const schedule = {
  start,
  end,
  accounts: [{ id: "a", name: "Current" }],
  ids: new Set(["a"]),
  timeline: [
    { date: start, accountBalances: { a: 500 } },
    { date: end, accountBalances: { a: 500 } },
  ],
  paid: ["Settled deposit"],
  pending: ["Price needed"],
  events: [
    {
      date: "2025-12-01",
      amount: -50,
      accountId: "a",
      name: "Car",
      kind: "Committed",
    },
    { date: "2026-01-10", amount: -200, name: "Extras", kind: "Optional" },
  ],
};
function setup(value: unknown, policy?: unknown, annual: number | null = 1200) {
  const cashSchedule = vi.fn(() => value);
  useTracker.mockReturnValue({
    cashSchedule,
    baseCurrency: "GBP",
    financialIndependence: { representativeAnnualCurrentExpenditure: annual },
    emergencyFundAnalysis: policy,
  });
  render(<CashCalendar />);
  return cashSchedule;
}
describe("cash calendar", () => {
  it("leaves the schedule clear without cash accounts", () => {
    setup(null);
    expect(screen.queryByLabelText("Cash calendar")).toBeNull();
  });
  it("explains how to get a missing forecast", () => {
    setup({ ...schedule, timeline: [] }, undefined, null);
    expect(screen.getByText(/Check balances/)).toBeVisible();
  });
  it("updates cash limits, the first gap and the forecast window", () => {
    const build = setup(schedule);
    expect(screen.getByText("£150.00 available")).toBeVisible();
    expect(screen.getByText("stepAfter")).toBeVisible();
    expect(screen.getByText("1 Jan 26")).toBeVisible();
    expect(
      screen.getByText(/Optional costs change available cash by -£150.00/),
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Include optional costs" }),
    );
    expect(screen.getByText("£0.00 available")).toBeVisible();
    expect(
      screen.getByText(/First funding gap · 10 Jan 2026 · Extras/),
    ).toBeVisible();
    fireEvent.click(screen.getByText(/Daily changes/));
    fireEvent.click(screen.getByText(/1 Jan 2026 · 1 change/));
    expect(screen.getByText(/Car · Current · due 1 Dec 2025/)).toBeVisible();
    expect(screen.getByText(/Extras · Unassigned/)).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Outside calendar/));
    fireEvent.click(screen.getByText(/Already settled/));
    expect(screen.getByText("Price needed")).toBeVisible();
    expect(screen.getByText("Settled deposit")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Reserve · 3 months"), {
      target: { value: "1" },
    });
    expect(screen.getByText("£150.00 available")).toBeVisible();
    expect(build).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Next 6 months"), {
      target: { value: "12" },
    });
    expect(build).toHaveBeenCalledWith(start, 12);
  });
  it("shows when an opening adjustment was recorded without charging it again", () => {
    setup({
      ...schedule,
      events: [
        {
          kind: "Actual",
          accountId: "a",
          name: "Repairs",
          amount: -200,
          date: "2025-12-15",
          inBaseline: true,
        },
      ],
    });
    fireEvent.click(screen.getByText(/Daily changes/));
    fireEvent.click(screen.getByText(/1 Jan 2026 · 1 change/));
    expect(
      screen.getByText(/Actual · Repairs · Current · recorded 15 Dec 2025/),
    ).toBeVisible();
    expect(screen.getByText("£200.00 available")).toBeVisible();
  });

  it("uses the active policy’s risk and fee deductions before testing reserve cover", () => {
    setup(
      { ...schedule, events: [], pending: [], paid: [] },
      {
        policyTargets: [{ months: 4 }],
        monthlyEssentialNeed: 100,
        sources: [
          {
            accountId: "a",
            included: true,
            policy: { capitalRiskRate: 0.2, withdrawalFee: 10 },
          },
        ],
      },
    );
    expect(
      screen.getByText(
        /First funding gap · 1 Jan 2026 · Cash or reserve shortfall/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.change(screen.getByLabelText("Reserve · 4 months"), {
      target: { value: "3" },
    });
    expect(screen.getByText("£90.00 available")).toBeVisible();
  });
  it("counts deficits on excluded accounts while ignoring their positive balances for reserve cover", () => {
    setup(
      {
        ...schedule,
        events: [],
        timeline: [
          { date: start, accountBalances: { a: 120 } },
          { date: end, accountBalances: { a: -20 } },
        ],
      },
      { policyTargets: [], monthlyEssentialNeed: 0, sources: [] },
    );
    expect(screen.getByText(/First funding gap · 1 Feb 2026/)).toBeVisible();
    expect(screen.getAllByText("-£20.00")[0]).toBeVisible();
  });
});
