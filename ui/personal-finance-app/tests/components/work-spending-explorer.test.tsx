import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAssetTracker } from "../../components/asset-tracker-provider";
import { WorkSpendingExplorer } from "../../components/work-spending-explorer";
import { stopInput } from "../fixtures/retirementStop";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));
vi.mock("../../components/planning-series-chart", () => ({
  planningSeriesColor: () => "",
  PlanningSeriesChart: ({
    label,
    timeLabel,
    formatValue,
    formatTooltipValue,
  }: {
    label: string;
    timeLabel: (n: number) => string;
    formatValue: (n: number) => string;
    formatTooltipValue: (n: number) => string;
  }) => (
    <p>
      {label} {timeLabel(1)} {formatValue(2)} {formatTooltipValue(3)}
    </p>
  ),
}));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function change(label: RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function compare() {
  fireEvent.click(
    screen.getByRole("button", { name: "Compare retirement dates" }),
  );
}
async function show(tracker: object = {}, plan = stopInput()) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-01T10:00:00Z"));
  vi.stubGlobal("Worker", undefined);
  vi.mocked(useAssetTracker).mockReturnValue(
    tracker as ReturnType<typeof useAssetTracker>,
  );
  const view = render(<WorkSpendingExplorer plan={plan} />);
  fireEvent.click(screen.getByText(/Compare work/));
  await screen.findByLabelText(/Full-time gross/);
  return view;
}
it("compares a recorded salary, inspects withdrawals, then drops stale results", async () => {
  const plan = stopInput();
  plan.facts.plannedRetirementDate = "2027-03-15";
  await show(
    {
      employmentPayReferences: [
        {
          id: "one",
          annualGrossSalary: 2400,
          annualTakeHome: 2400,
          jurisdiction: "wales",
          pensionMethod: "netPay",
        },
      ],
      spendingBaselines: [
        {
          effectiveDate: "2027-01-01",
          status: "active",
          annualEssentialSpending: 0,
          currency: "GBP",
        },
      ],
    },
    plan,
  );
  expect(screen.getByLabelText(/Essential spending/)).toHaveValue(0);
  expect(screen.getByLabelText(/Employee pension method/)).toHaveValue(
    "net-pay",
  );
  compare();
  expect(await screen.findByText(/Earliest retirement ·/)).toHaveTextContent(
    "unchanged",
  );
  expect(screen.getByText(/required annual take-home/)).toHaveTextContent(
    "£2,400",
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: /Try £2,400 gross and £1,200 spending/,
    }),
  );
  expect(screen.getByText(/Statement ·/)).toHaveTextContent("Feb 2027");
  fireEvent.change(screen.getByRole("slider"), { target: { value: "2" } });
  expect(screen.getByText(/Statement ·/)).toHaveTextContent("Apr 2027");
  fireEvent.click(screen.getByRole("button", { name: /1 mo off/ }));
  expect(screen.getByText(/Retire Apr 2027/)).toBeVisible();
  change(/Trial days/, "3");
  expect(screen.queryByText(/Earliest retirement ·/)).toBeNull();
  expect(screen.queryByRole("slider")).toBeNull();
  compare();
  expect(await screen.findByText(/Earliest retirement ·/)).toHaveTextContent(
    "later",
  );
  expect(screen.getByText(/First gap/)).toBeVisible();
});
it("scopes payroll and saved job moves by worker", async () => {
  await show({
    employmentPayReferences: [
      { id: "a", displayName: "A", annualGrossSalary: 30000 },
      {
        id: "b",
        displayName: "B",
        pensionMethod: "reliefAtSource",
        annualRecordedGrossPay: 28000,
      },
    ],
    jobMoveScenarios: [
      {
        id: "move",
        name: "New job",
        employmentStatus: "employed",
        currency: "GBP",
        householdMemberId: "b",
        baseGrossPay: 38000,
        variableGrossPay: 2000,
        employeePensionRate: 0.05,
        employerPensionRate: 0.1,
        transitionDate: "2027-03-01",
        roleStartDate: "2027-04-01",
        jurisdiction: "Scotland",
        employeePensionMethod: "netPay",
      },
    ],
  });
  expect(screen.queryByLabelText(/Use pay/)).toBeNull();
  change(/Whose job/, "b");
  expect(screen.getByLabelText(/Full-time gross/)).toHaveValue(28000);
  expect(screen.getByLabelText(/Employee pension method/)).toHaveValue(
    "relief-at-source",
  );
  change(/Use pay/, "move");
  expect(screen.getByLabelText(/Full-time gross/)).toHaveValue(40000);
  expect(screen.getByLabelText(/Months in current/)).toHaveValue(1);
  expect(screen.getByLabelText(/Months off/)).toHaveValue(1);
  expect(screen.getByLabelText(/Employee pension \(/)).toHaveValue(2000);
  expect(screen.getByLabelText(/Payroll tax region/)).toHaveValue("scotland");
  change(/Payroll tax region/, "wales");
  change(/Employee pension method/, "salary-sacrifice");
  compare();
  expect(await screen.findByText(/Choose a tracked pension/)).toBeVisible();
});
it("shows invalid payroll, budget and funding feedback", async () => {
  const plan = stopInput();
  plan.facts.plannedFlows = [
    { label: "Bill", amount: -110, accountId: "cash", date: "2027-02-01" },
  ];
  await show({}, plan);
  expect(screen.getByText(/No recorded salary/)).toBeVisible();
  change(/Full-time gross/, "2400");
  change(/Higher spending/, "500");
  expect(screen.getByText(/Keep current spending/)).toBeVisible();
  change(/Higher spending/, "1500");
  change(/Employee pension \(/, "5000");
  compare();
  const status = screen.getByRole("status", { name: "Work comparison status" });
  expect(await screen.findByText(/Check pension contributions/)).toBe(status);
  expect(status.tagName).toBe("OUTPUT");
  change(/Employee pension \(/, "0");
  compare();
  expect(await screen.findByText(/No funded retirement after/)).toBeVisible();
  expect(screen.getByText(/Choose a target after/)).toBeVisible();
  expect(status).toBeEmptyDOMElement();
});

function pensionPlan() {
  const plan = stopInput();
  plan.endDate = "2029-04-30";
  plan.facts.plannedRetirementDate = "2028-03-15";
  for (const id of ["One", "Two"]) {
    plan.facts.accounts.push({
      id,
      name: id,
      provider: "Provider",
      assetType: "stocks",
      taxWrapper: "pension",
      liquidity: "illiquid",
      expectedAnnualReturn: 0,
      balance: 0,
      accessPolicy: {
        accessibleFromDate: "2028-01-01",
        accessDelayMonths: 0,
        withdrawalFeeRate: 0,
        taxTreatment: { kind: "tax-free" },
        canFundOrdinarySpending: true,
      },
    });
    plan.facts.withdrawalOrder.push(id);
  }
  plan.facts.contributionPlans = [
    { accountId: "One", annualEmployeeGross: 120, annualEmployer: 0 },
  ];
  return plan;
}

it("lets the user choose a pension destination, honours fractional work weeks and plots longer plans", async () => {
  await show({}, pensionPlan());
  change(/Full-time gross/, "4800");
  change(/Full-time days/, "0.5");
  change(/Trial days/, "0.25");
  change(/Employee pension \(/, "120");
  change(/Other household pension/, "0");
  change(/Trial pension account/, "Two");
  expect(screen.getByText(/Trial payroll/)).toHaveTextContent("£2,400");
  compare();
  expect(await screen.findByText(/Maximum annual spending/)).toBeVisible();
});

function captureWorker() {
  const terminate = vi.fn();
  const postMessage = vi.fn();
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      postMessage = postMessage;
    },
  );
  return { terminate, postMessage };
}

it("cancels the active comparison without submitting a replacement", async () => {
  await show();
  const { terminate, postMessage } = captureWorker();
  change(/Full-time gross/, "32000");
  compare();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  fireEvent.click(cancel);
  // The clicked element must not become a submit button during native activation.
  expect(cancel).toHaveAttribute("type", "button");
  await waitFor(() => expect(terminate).toHaveBeenCalledOnce());
  expect(postMessage).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("button", { name: "Compare retirement dates" }),
  ).toBeEnabled();
  expect(
    screen.getByRole("status", { name: "Work comparison status" }),
  ).toBeEmptyDOMElement();
});

it("routes contributions to the sole remaining pension without losing the trial inputs", async () => {
  const plan = pensionPlan();
  const { rerender } = await show({}, plan);
  const { postMessage } = captureWorker();
  change(/Full-time gross/, "32000");
  change(/Employee pension \(/, "120");
  change(/Trial pension account/, "Two");
  const updated = structuredClone(plan);
  updated.facts.accounts = updated.facts.accounts.filter((a) => a.id !== "Two");
  updated.facts.withdrawalOrder = updated.facts.withdrawalOrder.filter(
    (id) => id !== "Two",
  );
  rerender(<WorkSpendingExplorer plan={updated} />);
  expect(screen.queryByLabelText(/Trial pension account/)).toBeNull();
  compare();
  expect(postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        role: expect.objectContaining({
          pensionAccountId: "One",
          annualEmployeePension: 120,
          gross: 32000,
        }),
      }),
    }),
  );
});
