import { fireEvent, render, screen } from "@testing-library/react";
import { projectHousehold } from "finance-portfolio";
import { afterEach, expect, it, vi } from "vitest";
import { MonthlyOptimiser } from "../../components/monthly-optimiser";
import { RetirementRanking } from "../../components/retirement-ranking";
import { plan } from "../fixtures/retirementRisk";

vi.mock("../../components/asset-tracker-provider", () => {
  const tracker = {
    household: {
      members: [{ id: "one", displayName: "Alex" }],
      activeScope: { kind: "household" },
    },
    employmentPayReferences: [],
    householdAccounts: [],
    accountDetails: [],
    emergencyFundAnalysis: {
      monthlyEssentialNeed: 100,
      policyTargets: [{ months: 3 }],
      sources: [{ accountId: "bank", included: true, policy: {} }],
    },
  };
  return { useAssetTracker: () => tracker };
});
afterEach(() => vi.useRealTimers());
it("shows when a cash-only household can fill its reserve and clears stale comparisons after edits", async () => {
  vi.setSystemTime(new Date("2026-12-17T12:00Z"));
  const trial = {
    ...plan,
    accounts: [
      {
        id: "bank",
        name: "Bank",
        kind: "cash" as const,
        accessibleFrom: plan.startDate,
        balance: 0,
        feeRate: 0,
        taxRate: 0,
        annualRealReturn: 0,
      },
    ],
    withdrawalOrder: ["bank"],
    work: [{ startDate: plan.startDate, annualNetPay: 2400, annualPension: 0 }],
  };
  const scenario = {
    id: "joint",
    currency: "GBP" as const,
    name: "Test",
    annualSpending: 1200,
    endDate: plan.endDate,
    members: [
      {
        memberId: "one",
        monthlyTakeHome: 200,
        monthlyPension: 0,
        monthlyLaterIncome: 0,
        stopDate: plan.retirementDate,
      },
    ],
  };
  const props = {
    plan: trial,
    jointPlan: trial,
    applyWork: vi.fn(),
    rows: projectHousehold(trial),
    scenario,
    apply: vi.fn(),
    change: vi.fn(),
  };
  const { rerender } = render(<MonthlyOptimiser {...props} />);
  expect(screen.getByText(/£300 short/)).toBeTruthy();
  fireEvent.click(screen.getByText("Compare monthly allocations"));
  expect(
    await screen.findByText(
      /Projected to fill by Mar 2027/,
      {},
      { timeout: 5000 },
    ),
  ).toBeTruthy();
  expect(screen.getByText(/Independent check/)).toBeTruthy();
  expect(screen.getByText(/1,000 fresh paths/)).toBeTruthy();
  expect(
    screen.getByRole("complementary", { name: "Saving decision" }).textContent,
  ).toMatch(/Cash covered/);
  fireEvent.click(screen.getByText("Keep surplus in reserve cash"));
  expect(props.apply).toHaveBeenCalledWith(
    expect.objectContaining({ reserveMonths: 3 }),
    { reserve: 300, transfers: false, targets: [] },
  );
  fireEvent.change(screen.getByLabelText("Independent paths"), {
    target: { value: "5000" },
  });
  expect(props.change).toHaveBeenCalledWith(
    expect.objectContaining({ validationTrials: 5000 }),
  );
  props.change.mockClear();
  fireEvent.change(screen.getByLabelText("Reserve (months)"), {
    target: { value: 6 },
  });
  const optimiser = props.change.mock.calls[0]?.[0];
  expect(optimiser).toMatchObject({
    reserveMonths: 6,
    essentialMonthly: 100,
    monthlyBudget: 100,
  });
  rerender(
    <MonthlyOptimiser {...props} scenario={{ ...scenario, optimiser }} />,
  );
  expect(screen.queryByText(/Projected to fill/)).toBeNull();
  expect(screen.getByText(/£600 short/)).toBeTruthy();
});

it("applies one reviewed work pattern to the draft and drops the result when hours change", async () => {
  vi.setSystemTime(new Date("2026-12-17T12:00Z"));
  const member = {
    memberId: "one",
    monthlyTakeHome: 1200,
    monthlyLaterIncome: 0,
    monthlyPension: 0,
    stopDate: plan.retirementDate,
  };
  const trial = {
    ...plan,
    work: [
      {
        memberId: "one",
        startDate: plan.startDate,
        endDate: member.stopDate,
        annualNetPay: 14400,
        annualPension: 0,
      },
    ],
  };
  const scenario = {
    id: "solo",
    name: "Solo",
    currency: "GBP" as const,
    annualSpending: trial.annualSpending,
    endDate: trial.endDate,
    members: [member],
    optimiser: {
      monthlyBudget: 0,
      essentialMonthly: 100,
      reserveMonths: 0,
      minimumSuccess: 90,
    },
  };
  const applyWork = vi.fn();
  render(
    <MonthlyOptimiser
      plan={trial}
      jointPlan={trial}
      scenario={scenario}
      rows={projectHousehold(trial)}
      apply={vi.fn()}
      applyWork={applyWork}
      change={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText("Working hours, pension and retirement"));
  const edit = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  edit("Current gross (£/yr)", "20000");
  edit("Pension method", "net-pay");
  edit("Tax region", "wales");
  edit("Hours (% of current)", "80");
  fireEvent.click(screen.getByText("Compare work patterns"));
  const apply = await screen.findByText(
    "Apply to draft",
    {},
    { timeout: 5000 },
  );
  expect(applyWork).not.toHaveBeenCalled();
  fireEvent.click(apply);
  expect(applyWork.mock.calls[0]?.[0]).toMatchObject({
    members: [{ stopDate: "2027-02-01" }],
    events: [
      {
        kind: "work",
        memberId: "one",
        date: "2027-01-01",
        label: "80% hours · 0% employee pension",
      },
    ],
  });
  edit("Hours (% of current)", "60");
  expect(screen.queryByText("Apply to draft")).toBeNull();
});
it("shows a tie and a reversal on the same retirement scale", () => {
  render(
    <RetirementRanking
      options={[
        {
          key: "cash",
          label: "Cash",
          now: "2031-01-01",
          higherSpending: "2032-01-01",
          shock: "2031-01-01",
        },
        {
          key: "other",
          label: "Pension",
          now: "2030-11-01",
          higherSpending: "2032-01-01",
          shock: null,
        },
      ]}
      reference="cash"
      referenceLabel="cash"
      start="2026-01-01"
      through="2035-01-01"
    />,
  );
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Pension");
  expect(screen.getByText("2 months earlier vs cash")).toBeVisible();
  expect(screen.getByText(/Cash comes first/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Spend 10% more" }));
  expect(screen.getByText("same month vs cash")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "25% market fall" }));
  expect(screen.getAllByRole("listitem")[0]).toHaveTextContent("Cash");
  expect(screen.getByText("No qualifying date")).toBeVisible();
});

it("compares the draft at the chosen month and clears the old outcomes when switching stress tests", async () => {
  const cash = {
    ...plan,
    endDate: "2027-02-01",
    accounts: plan.accounts.map((a) => ({
      ...a,
      kind: "cash" as const,
      assetClass: "cash" as const,
      balance: 200,
    })),
  };
  const common = {
    now: "2027-01-01",
    shock: "2027-01-01",
    higherSpending: null,
  };
  render(
    <RetirementRanking
      options={[
        { key: "baseline", label: "Current", ...common },
        { key: "active", label: "Draft", ...common },
      ]}
      study={{
        today: plan.startDate,
        mix: { stocks: 100, cash: 0, cashRate: 0 },
        candidates: [
          { key: "baseline", plan: cash },
          { key: "active", plan: { ...cash, annualSpending: 2400 } },
        ],
      }}
      reference="baseline"
      referenceLabel="current"
      start={plan.startDate}
      through={cash.endDate}
    />,
  );
  const field = screen.getByLabelText("Retirement month");
  expect(field).toHaveValue("2027-01");
  fireEvent.change(field, { target: { value: "2027-02" } });
  const run = () =>
    fireEvent.click(screen.getByRole("button", { name: "Check 1,000 paths" }));
  run();
  expect(
    await screen.findByText(/Current covered the most paths in Feb 2027/),
  ).toBeVisible();
  fireEvent.click(screen.getByText(/0 funded · 1000 with a shortfall/));
  expect(screen.getByText(/introduced one in 1000/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Spend 10% more" }));
  expect(field).toHaveValue("2027-02");
  expect(screen.queryByText(/Current covered the most/)).toBeNull();
  run();
  expect(
    await screen.findByText(/All options fell short on every path/),
  ).toBeVisible();
});
