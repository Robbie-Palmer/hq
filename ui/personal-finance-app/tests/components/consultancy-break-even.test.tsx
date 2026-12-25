import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { ConsultancyBreakEven } from "../../components/consultancy-break-even";
import type { employmentPayReferences } from "../../domain/employmentPayReferences";

vi.mock("recharts", async (importOriginal) => {
  const charts = await importOriginal<typeof import("recharts")>();
  return {
    ...charts,
    ResponsiveContainer: ({ children }: { children: ReactElement }) => (
      <charts.ResponsiveContainer width={640} height={400}>
        {children}
      </charts.ResponsiveContainer>
    ),
  };
});

const manual: ReturnType<typeof employmentPayReferences>[number] = {
  id: "sam",
  displayName: "Sam",
  annualTakeHome: null,
  annualGrossSalary: null,
  annualOtherDeductions: undefined,
  unsupportedPayroll: undefined,
  annualRecordedGrossPay: null,
  salaryNewerThanTakeHome: false,
  annualEmployerPension: 0,
  annualEmployeePension: 0,
  pensionMethod: null,
  jurisdiction: null,
  savedDaysOff: null,
  savedWorkingDaysPerWeek: undefined,
};

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

it("allows manual comparison for a member without recorded pay and detects incomplete and invalid terms", () => {
  const { container } = render(
    <ConsultancyBreakEven
      showChart
      references={[
        manual,
        {
          ...manual,
          id: "alex",
          displayName: "Alex",
          annualTakeHome: 46000,
          jurisdiction: "wales",
          savedDaysOff: 20,
        },
      ]}
    />,
  );
  expect(screen.getByLabelText("Current pay for")).toHaveValue("alex");
  expect(screen.getByText(/240 billable days/)).toBeVisible();
  enter("Current pay for", "sam");
  expect(screen.getByText(/Enter your annual take-home/)).toBeVisible();
  enter("Annual take-home pay (£)", "35000");
  expect(screen.getByText(/Enter your total days off/)).toBeVisible();
  enter("Current days off per year", "25");
  expect(screen.getByText(/Choose your UK tax/)).toBeVisible();
  enter("UK tax jurisdiction", "scotland");
  expect(screen.getByText(/outside the supported company/)).toBeVisible();
  enter("UK tax jurisdiction", "england-and-northern-ireland");
  enter("Annual take-home pay (£)", "100000000000000");
  expect(screen.getByText(/Check the time off/)).toBeVisible();
  enter("Annual take-home pay (£)", "35000");
  expect(screen.getByText(/235 billable days/)).toBeVisible();
  expect(container.querySelector(".recharts-line-curve")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Company costs and tax assumptions"));
  enter("Annual employer pension (£)", "");
  expect(screen.getByText(/Complete the working days/)).toBeVisible();
  enter("Annual employer pension (£)", "5000");
  expect(screen.getByText(/£5,000 annual pension/)).toBeVisible();
  enter("Annual company costs (£)", "");
  expect(screen.getByText(/Complete the working days/)).toBeVisible();
  enter("Annual company costs (£)", "500");
  enter("Working days per week", "");
  expect(screen.getByLabelText("Working days per week")).toHaveValue(null);
  enter("Working days per week", "4");
  expect(screen.getByText(/183 billable days/)).toBeVisible();
  enter("Current days off per year", "208");
  expect(screen.getByText(/Leave at least one billable/)).toBeVisible();
  enter("Current days off per year", "209");
  expect(screen.getByText(/Check the time off/)).toBeVisible();
  expect(screen.queryByText("Compare rates in a table")).toBeNull();
});

it("lets the pension method and the selected take-home basis drive the chart", async () => {
  const { container } = render(
    <ConsultancyBreakEven
      showChart
      references={[
        {
          ...manual,
          annualTakeHome: 45000,
          annualEmployerPension: 3000,
          annualEmployeePension: 5000,
          annualRecordedGrossPay: 65000,
          annualGrossSalary: 80000,
          pensionMethod: "netPay",
          jurisdiction: "wales",
          savedDaysOff: 28,
        },
      ]}
    />,
  );
  expect(screen.getByLabelText("Employee pension tax treatment")).toHaveValue(
    "net-pay",
  );
  expect(screen.getByText(/recorded gross salary of £65,000/)).toBeVisible();
  enter("Take-home pay to match", "latest");
  expect(screen.getByText(/recorded gross salary of £80,000/)).toBeVisible();
  expect(
    container.querySelector(".recharts-reference-dot"),
  ).toBeInTheDocument();
  fireEvent.focus(screen.getByRole("application"));
  await waitFor(() =>
    expect(
      container.querySelector(".recharts-tooltip-wrapper"),
    ).toHaveTextContent(/£.*\/dayEquivalent gross salary£/),
  );
  const initial = screen.getByRole("status").textContent;
  enter("Employee pension tax treatment", "salary-sacrifice");
  expect(screen.getByRole("status").textContent).not.toBe(initial);
});

it("shows no calculator without members and handles a salary-only member", () => {
  const { container, rerender } = render(
    <ConsultancyBreakEven showChart references={[]} />,
  );
  expect(container).toBeEmptyDOMElement();
  rerender(
    <ConsultancyBreakEven
      showChart
      references={[
        {
          ...manual,
          annualGrossSalary: 60000,
          jurisdiction: "wales",
          savedDaysOff: 25,
        },
      ]}
    />,
  );
  expect(
    screen.getByText(/annual pension · latest salary estimate/),
  ).toBeVisible();
  expect(screen.queryByLabelText("Annual take-home pay (£)")).toBeNull();
  expect(screen.queryByLabelText("Take-home pay to match")).toBeNull();
  fireEvent.click(screen.getByText("Company costs and tax assumptions"));
  enter("Annual employer pension (£)", "5000");
  const employerOnly = screen.getByRole("status").textContent;
  enter("Annual employee pension, gross (£)", "100000000000000");
  expect(screen.getByText(/Check the time off/)).toBeVisible();
  expect(screen.queryByText("Compare rates in a table")).toBeNull();
  enter("Annual employee pension, gross (£)", "10000000");
  expect(screen.getByText(/Check the time off/)).toBeVisible();
  enter("Annual employee pension, gross (£)", "");
  expect(screen.getByText(/Complete the working days/)).toBeVisible();
  enter("Annual employee pension, gross (£)", "3000");
  enter("Annual employer pension (£)", "2000");
  expect(
    screen.getByText(/£3,000 employee pension · £2,000 employer pension/),
  ).toBeVisible();
  expect(screen.getByText(/£5,000 annual pension/)).toBeVisible();
  expect(screen.getByRole("status").textContent).not.toBe(employerOnly);
});

it("prefers newer salary history when a take-home flow has no gross value", () => {
  render(
    <ConsultancyBreakEven
      showChart={false}
      references={[
        {
          ...manual,
          annualTakeHome: 43000,
          recordedTakeHome: 32000,
          annualGrossSalary: 60000,
          salaryNewerThanTakeHome: true,
          jurisdiction: "wales",
          savedDaysOff: 25,
        },
      ]}
    />,
  );
  expect(screen.getByLabelText("Take-home pay to match")).toHaveValue("latest");
  expect(screen.getByText(/£32,000 recorded take-home/)).toBeVisible();
});
