import { fireEvent, render, screen } from "@testing-library/react";
import { projectHousehold } from "finance-portfolio";
import type {
  HouseholdScenario,
  TimelineEvent,
} from "personal-finance-contracts/planner-drafts";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { DecisionReport } from "../../components/decision-report";
import { householdWorkPlan } from "../../domain/householdScenario";
import { statementPayroll } from "../../domain/scenarioComparison";
import { plan } from "../fixtures/retirementRisk";

afterEach(() => vi.unstubAllGlobals());

it("replays suggested income on dated statements and opens protection", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
  vi.stubGlobal("Worker", undefined);
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const endDate = "2027-04-30";
  const stopDate = "2027-03-01";
  const base = {
    ...plan,
    endDate,
    accounts: [
      {
        id: "bank",
        name: "Cash",
        balance: 0,
        kind: "cash" as const,
        assetClass: "cash" as const,
        accessibleFrom: plan.startDate,
        annualRealReturn: 0,
        taxRate: 0,
        feeRate: 0,
      },
    ],
    withdrawalOrder: ["bank"],
    work: [
      {
        memberId: "a",
        startDate: plan.startDate,
        annualNetPay: 1200,
        annualPension: 0,
      },
    ],
    periods: [
      { date: plan.startDate, flows: [], spending: 100 },
      { date: "2027-01-31", flows: [], spending: 100 },
      { date: "2027-02-28", flows: [], spending: 100 },
      { date: "2027-03-31", flows: [], spending: 100 },
      { date: endDate, flows: [], spending: 100 },
    ],
  };
  const scenario: HouseholdScenario = {
    id: "scenario",
    name: "Break",
    currency: "GBP",
    endDate,
    annualSpending: 1200,
    members: [
      {
        memberId: "a",
        monthlyTakeHome: 100,
        monthlyPension: 0,
        monthlyLaterIncome: 0,
        stopDate,
      },
    ],
  };
  const addReceipt = vi.fn<(event: TimelineEvent) => void>();
  const openProtection = vi.fn();
  const view = render(
    <DecisionReport
      plan={statementPayroll(householdWorkPlan(base, scenario))}
      currency="GBP"
      addReceipt={addReceipt}
      protection={{ open: openProtection }}
    />,
  );
  const button = await screen.findByText("Try in draft");
  expect(screen.getByText("£100/mo")).toBeVisible();
  expect(screen.getByText("£50/mo")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Compare protection" }));
  expect(openProtection).toHaveBeenCalledOnce();
  fireEvent.click(button);
  const event = addReceipt.mock.calls[0]?.[0];
  if (!event) throw new Error("Missing receipt");
  expect(event).toMatchObject({
    kind: "receipt",
    date: "2027-01-31",
    through: "2027-02-28",
    amount: 100,
  });
  const next = householdWorkPlan(base, { ...scenario, events: [event] });
  expect(
    projectHousehold(statementPayroll(next)).map((row) => row.shortfall),
  ).toEqual([0, 0, 0, 0, 0]);
  view.rerender(
    <DecisionReport
      plan={statementPayroll(next)}
      currency="GBP"
      addReceipt={addReceipt}
      protection={{ open: openProtection }}
    />,
  );
  expect(screen.queryByText("Try in draft")).toBeNull();
  expect(await screen.findByText(/Spending stays covered/)).toBeVisible();
});
