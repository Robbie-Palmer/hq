import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createSalaryBreakdownCalculator } from "finance-tax-rules/historical-salary";
import { JobMoveScenarioSchema } from "personal-finance-contracts/job-move-scenarios";
import { afterEach, expect, it, vi } from "vitest";
import { useAssetTracker } from "../../components/asset-tracker-provider";
import { HouseholdScenarios } from "../../components/household-scenarios";
import {
  compareHousehold,
  fresh,
  type ScenarioTracker,
} from "../../components/scenario-plan";
import { AssetTrackerDataError } from "../../domain/assetTrackerError";
import type { Comparison } from "../../domain/comparisonTasks";
import * as comparisons from "../../workers/runComparison";
import { stopInput } from "../fixtures/retirementStop";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  const input = stopInput();
  input.endDate = "2027-07-31";
  input.facts.plannedRetirementDate = "2027-05-31";
  const cash = input.facts.accounts[0];
  if (!cash) throw new Error("Missing fixture");
  input.facts.accounts.push({
    ...cash,
    id: "pot",
    name: "Alex pension",
    taxWrapper: "pension",
    balance: 0,
  });
  const members = [
    { id: "a", displayName: "Alex" },
    { id: "b", displayName: "Sam" },
  ];
  const tracker = {
    baseCurrency: "GBP",
    accountDetails: [],
    household: { members, activeScope: { kind: "household" } },
    householdAccounts: [
      { id: "pot", ownership: { kind: "personal", memberId: "a" } },
    ],
    employmentPayReferences: [
      {
        id: "a",
        annualEmployeePension: 0,
        annualEmployerPension: 1200,
        annualGrossSalary: 12000,
        annualTakeHome: 12000,
        pensionMethod: "none",
        jurisdiction: "wales",
      },
    ],
    householdScenarios: [],
    saveHouseholdScenario: vi.fn(),
    pensionEvidence: () => [],
    futureCashFlows: [],
    jobMoveScenarios: [],
  } as unknown as ScenarioTracker;
  return { input, tracker };
}
async function show({ input, tracker } = setup(), today = "2026-12-10") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${today}T12:00:00Z`));
  vi.mocked(useAssetTracker).mockReturnValue(
    tracker as ReturnType<typeof useAssetTracker>,
  );
  const view = render(<HouseholdScenarios input={input} />);
  expect(screen.queryByText("Add event")).toBeNull();
  fireEvent.click(screen.getByText("Compare household timelines"));
  await screen.findByText("Add event");
  return view;
}
function change(
  label: string,
  value: string,
  scope = screen as ReturnType<typeof within>,
) {
  fireEvent.change(scope.getByLabelText(label), { target: { value } });
}
function click(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
}
function add(kind: string) {
  change("Add to timeline", kind);
  click("Add event");
}
function comparison() {
  return screen.getByText(/Change in final net worth/).textContent;
}

it("keeps recorded pay but flags missing tax when the salary implies different take-home", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  const { input, tracker } = setup();
  tracker.employmentPayReferences = tracker.employmentPayReferences.map(
    (pay) => ({
      ...pay,
      annualGrossSalary: 25000,
    }),
  );
  const { result, tax } = compareHousehold(
    input,
    tracker,
    fresh(input, tracker),
  );
  expect(result?.rows[1]?.balances.cash).toBe(1000);
  expect(tax).toMatchObject({ known: 0, missing: 3, personal: 0, ni: 0 });
});

it("keeps an early bill unfunded even when pay arrives later that month", () => {
  const { tracker, input } = setup();
  input.facts.plannedFlows = [
    { date: "2027-02-10", label: "Bill", amount: -300, accountId: "cash" },
  ];
  const draft = fresh(input, tracker);
  const { result } = compareHousehold(input, tracker, draft);
  expect(result?.rows[1]).toMatchObject({
    date: "2027-02-28",
    shortfall: 200,
    balances: { pot: 100, cash: 900 },
  });
  expect(result?.summary.shortfall).toBe("2027-02-28");
  expect(result?.rows[4]?.balances.pot).toBe(300);
  tracker.householdAccounts = [];
  expect(compareHousehold(input, tracker, draft).error).toMatch(
    /owned by this person/,
  );
});
it("shows the pay and pension lost in a break, allows staggered retirement and restores defaults", async () => {
  await show();
  const alex = within(screen.getByRole("group", { name: "Alex" }));
  const sam = within(screen.getByRole("group", { name: "Sam" }));
  expect(alex.getByLabelText("Pension account")).toHaveValue("pot");
  expect(sam.queryByText("Alex pension")).toBeNull();
  expect(screen.getByText(/Estimated tax on pay/)).toBeVisible();
  change("Monthly take-home", "500", sam);
  change("First month off work", "2027-06-01", sam);
  change("Extra monthly income", "20", sam);
  expect(screen.getByRole("alert")).toHaveTextContent(/first payment/);
  change("Extra income from", "2027-06-01", sam);
  change("Annual spending excluding scheduled mortgage payments", "2400");
  expect(screen.getByText(/Tax breakdown unavailable for 4/)).toBeVisible();
  add("break");
  expect(comparison()).toContain("1,100");
  change("Starts", "2027-03-01");
  expect(screen.getByLabelText("Last month off")).toHaveValue("2027-03-01");
  change("Last month off", "2027-04-01");
  expect(comparison()).toContain("2,200");
  change("Person", "b");
  expect(comparison()).toContain("1,000");
  change("Pension account", "", alex);
  expect(screen.getByRole("alert")).toHaveTextContent(/Choose a pension/);
  change("Monthly pension in", "0", alex);
  expect(screen.queryByRole("alert")).toBeNull();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  click("Reset household timeline");
  expect(sam.getByLabelText("Monthly take-home")).toHaveValue(0);
  expect(screen.queryByText("Remove")).toBeNull();
});
it("reconciles repeated childcare with a one-off receipt and allows removal", async () => {
  await show();
  click("Childcare");
  change("Monthly amount", "225");
  change("Monthly through (blank for once)", "2027-03-01");
  expect(comparison()).toContain("450");
  add("receipt");
  change("Amount", "150");
  expect(comparison()).toContain("300");
  click("Remove Childcare");
  change("Name", "Refund");
  expect(comparison()).toContain("150");
  click("Remove Refund");
  add("cost");
  change("Amount", "6000");
  expect(
    screen.getByText("First spending gap").parentElement,
  ).toHaveTextContent("Feb 2027");
  change("Starts", "2027-01-05");
  expect(screen.getByRole("alert")).toHaveTextContent(
    /after the opening balances/,
  );
});
it("lets a person change hours or leave, with an editable four-day estimate", async () => {
  await show();
  click("Four-day week");
  const timeline = within(
    screen.getByRole("region", { name: "Plan timeline" }),
  );
  expect(timeline.getByLabelText("Monthly take-home")).toHaveValue(800);
  change("Monthly take-home", "750", timeline);
  change("Total monthly pension in", "50");
  expect(comparison()).toContain("900");
  change("Whose work changes?", "b");
  click("Leave work");
  expect(screen.queryByRole("alert")).toBeNull();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  click("Reset household timeline");
  add("work");
  expect(timeline.getByLabelText("Monthly take-home")).toHaveValue(1000);
});
it("updates consultancy estimates and rejects an unaffordable salary", async () => {
  await show();
  add("consultancy");
  change("Tax jurisdiction", "scotland");
  expect(screen.getByRole("alert")).toHaveTextContent(/Scottish/);
  change("Tax jurisdiction", "england-and-northern-ireland");
  change("Day rate before VAT (£)", "600");
  change("Days per week", "4");
  change("Weeks off per year", "5");
  change("Annual company costs (£)", "500");
  change("Annual director salary (£)", "13000");
  expect(screen.queryByRole("alert")?.textContent).toBeUndefined();
  expect(screen.getByText(/Corporation tax/)).toBeVisible();
  change("Day rate before VAT (£)", "1");
  expect(screen.getByText(/Check the contract terms/)).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(/Outside-IR35 contract/);
});
const job = {
  id: "new",
  name: "Offer",
  employmentStatus: "employed",
  householdMemberId: "a",
  transitionDate: "2027-02-01",
  roleStartDate: "2027-03-01",
  employer: "New",
  baseGrossPay: 30000,
  jurisdiction: "England",
  currency: "GBP",
  replacedRecurringFlowIds: ["wages"],
  destinationAccountId: "cash",
  includedFutureCashFlowIds: ["fee"],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
} as const;
it("includes linked job costs once and flags a missing link", async () => {
  const { input, tracker } = setup();
  tracker.jobMoveScenarios = [JobMoveScenarioSchema.parse(job)];
  await show({ input, tracker });
  add("job:new");
  expect(screen.getByText(/Annual estimate/)).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(/payments linked/);
  tracker.futureCashFlows = [
    {
      id: "fee",
      kind: "decision",
      name: "Travel",
      currency: "GBP",
      stages: [
        {
          id: "trip",
          expectedAmount: 30,
          expectedDate: "2027-02-03",
          direction: "payment",
          fromAccountId: "cash",
          actuals: [],
        },
      ],
    },
  ] as unknown as ScenarioTracker["futureCashFlows"];
  const draft = fresh(input, tracker);
  draft.events = [
    {
      kind: "job",
      id: "role",
      memberId: "a",
      jobId: "new",
      date: job.transitionDate,
      label: "Offer",
    },
  ];
  const { result, baseline, tax } = compareHousehold(input, tracker, draft);
  expect(result?.summary.spending).toBe(630);
  expect(baseline?.summary.spending).toBe(600);
  expect(tax?.personal).toBeGreaterThan(0);
});

it("uses statement receipts for same-day costs without borrowing", () => {
  const { input, tracker } = setup();
  tracker.household.activeScope = { kind: "member", memberId: "a" };
  input.facts.plannedRetirementDate = "2028-01-01";
  input.facts.contributionPlans = [
    { accountId: "pot", annualEmployeeGross: 0, annualEmployer: 1200 },
  ];
  input.facts.plannedFlows = [
    { label: "Grant", date: "2027-02-28", amount: 3000, accountId: "cash" },
  ];
  const draft = fresh(input, tracker);
  expect(draft.members).toMatchObject([
    { memberId: "a", stopDate: input.endDate, pensionAccountId: "pot" },
  ]);
  draft.events = [
    {
      kind: "cost",
      label: "Fees",
      date: "2027-02-01",
      id: "school",
      amount: 3000,
    },
  ];
  const { result } = compareHousehold(input, tracker, draft);
  expect(result?.rows[1]).toMatchObject({
    shortfall: 0,
    balances: { cash: 1000 },
  });
  expect(
    compareHousehold(input, tracker, { ...draft, annualSpending: 0 }).error,
  ).toMatch(/annual spending/);
});
it("assigns older manual job offers to the primary member and hides them from other members", async () => {
  const { input, tracker } = setup();
  tracker.jobMoveScenarios = [
    JobMoveScenarioSchema.parse({
      ...job,
      householdMemberId: undefined,
      includedFutureCashFlowIds: undefined,
      jurisdiction: "Ireland",
      annualTakeHomeOverride: 24000,
    }),
  ];
  await show({ input, tracker });
  add("job:new");
  expect(screen.getByText(/Manual take-home/)).toBeVisible();
  expect(screen.getByText(/Tax breakdown unavailable for 2/)).toBeVisible();
  tracker.household.activeScope = { kind: "member", memberId: "b" };
  render(<HouseholdScenarios input={input} />);
  const second = screen.getAllByText("Compare household timelines").at(-1);
  if (!second?.parentElement) throw new Error("Missing comparison");
  fireEvent.click(second);
  const other = within(second.parentElement);
  await other.findByText("Add event");
  expect(other.queryByText("Job · Offer")).toBeNull();
});

it("uses the edited version on save and compares a copy with its saved original", async () => {
  const { input, tracker } = setup();
  const original = { ...fresh(input, tracker), name: "Current hours" };
  tracker.householdScenarios = [original];
  await show({ input, tracker });
  click("Make a copy");
  const status = screen.getByRole("status", { name: "Timeline status" });
  expect(status).toHaveTextContent("Unsaved timeline changes.");
  expect(screen.getByLabelText("Compare against")).toHaveValue(original.id);
  change("Timeline name", "Part time");
  const alex = within(screen.getByRole("group", { name: "Alex" }));
  change("Monthly take-home", "900", alex);
  expect(comparison()).toContain("300");
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(status).toHaveTextContent("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      previous: undefined,
      scenario: expect.objectContaining({
        name: "Part time",
        compareId: original.id,
      }),
    }),
  );
});

it("keeps unsaved edits after a rejected save and confirms switching and deleting", async () => {
  const { input, tracker } = setup();
  const current = { ...fresh(input, tracker), name: "Earlier hours" };
  const other = { ...current, id: "other", name: "New hours" };
  tracker.householdScenarios = [current, other];
  vi.mocked(tracker.saveHouseholdScenario).mockRejectedValueOnce(
    new AssetTrackerDataError("Changed in another tab."),
  );
  await show({ input, tracker });
  change("Timeline name", "My edit");
  click("Save timeline");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Changed in another tab.",
  );
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({ previous: current }),
  );
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  change("Saved timeline", other.id);
  expect(screen.getByLabelText("Timeline name")).toHaveValue("My edit");
  confirm.mockReturnValue(true);
  change("Saved timeline", other.id);
  change("Compare against", current.id);
  expect(
    screen.getByRole("columnheader", { name: "Earlier hours" }),
  ).toBeVisible();
  change("Compare against", "");
  confirm.mockReturnValueOnce(false);
  click("Delete timeline");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledTimes(1);
  click("Delete timeline");
  await screen.findByText("Timeline deleted.");
  expect(tracker.saveHouseholdScenario).toHaveBeenLastCalledWith(
    expect.objectContaining({ previous: other, scenario: undefined }),
  );
});
it("rejects stale comparison links, changed horizons and different household members", () => {
  const { input, tracker } = setup();
  const draft = { ...fresh(input, tracker), compareId: "before" };
  expect(compareHousehold(input, tracker, draft).error).toMatch(
    /another saved timeline/,
  );
  tracker.householdScenarios = [
    { ...draft, id: "before", compareId: undefined, endDate: "2030-03-01" },
  ];
  expect(compareHousehold(input, tracker, draft).error).toMatch(
    /forecast end date/,
  );
  tracker.householdScenarios = [
    {
      ...draft,
      id: "before",
      compareId: undefined,
      members: draft.members.slice(0, 1),
    },
  ];
  expect(compareHousehold(input, tracker, draft).error).toMatch(/same people/);
});

it("keeps the edited version through forecast updates and rejects stale saves without losing edits", async () => {
  const { input, tracker } = setup();
  const original = { ...fresh(input, tracker), name: "Original" };
  tracker.householdScenarios = [original];
  const view = await show({ input, tracker });
  change("Timeline name", "Editing");
  tracker.householdScenarios = [{ ...original, name: "Updated elsewhere" }];
  vi.mocked(tracker.saveHouseholdScenario).mockRejectedValueOnce(
    new AssetTrackerDataError("Reload before saving."),
  );
  view.rerender(
    <HouseholdScenarios
      input={{ ...input, facts: { ...input.facts, annualSpending: 3000 } }}
    />,
  );
  click("Save timeline");
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Reload before saving.",
  );
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({ previous: original }),
  );
  expect(screen.getByLabelText("Timeline name")).toHaveValue("Editing");
});

it("follows forecast defaults until edited and lets a draft adopt a new end date", async () => {
  const { input, tracker } = setup();
  const view = await show({ input, tracker });
  const label = "Annual spending excluding scheduled mortgage payments";
  const revised = { ...input, facts: { ...input.facts, annualSpending: 3000 } };
  view.rerender(<HouseholdScenarios input={revised} />);
  expect(screen.getByLabelText(label)).toHaveValue(3000);
  change(label, "2700");
  view.rerender(
    <HouseholdScenarios input={{ ...revised, endDate: "2027-08-31" }} />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent("forecast end date");
  expect(screen.getByRole("button", { name: "Save timeline" })).toBeDisabled();
  click("Use forecast end date 2027-08-31");
  expect(screen.queryByRole("alert")).toBeNull();
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      scenario: expect.objectContaining({
        endDate: "2027-08-31",
        annualSpending: 2700,
      }),
    }),
  );
});

it("lets a draft recover when its comparison is deleted elsewhere", async () => {
  const { input, tracker } = setup();
  const original = { ...fresh(input, tracker), name: "Original" };
  tracker.householdScenarios = [original];
  const view = await show({ input, tracker });
  click("Make a copy");
  vi.mocked(useAssetTracker).mockReturnValue({
    ...tracker,
    householdScenarios: [],
  } as unknown as ReturnType<typeof useAssetTracker>);
  view.rerender(<HouseholdScenarios input={{ ...input }} />);
  expect(screen.getByLabelText("Compare against")).toHaveDisplayValue(
    "Missing timeline",
  );
  expect(screen.getByRole("button", { name: "Save timeline" })).toBeDisabled();
  change("Compare against", "");
  expect(screen.getByLabelText("Timeline name")).toHaveValue("Original (copy)");
  expect(screen.getByRole("button", { name: "Save timeline" })).toBeEnabled();
});

it("reopens and copies saved hours after newer balances cover earlier payments", async () => {
  const { input, tracker } = setup();
  const saved = fresh(input, tracker);
  saved.events = [
    {
      kind: "work",
      id: "hours",
      label: "Reduced hours",
      memberId: "a",
      date: "2027-02-01",
      monthlyTakeHome: 800,
      monthlyPension: 80,
    },
    { kind: "cost", id: "fee", label: "Fee", date: "2027-03-01", amount: 500 },
    {
      kind: "cost",
      id: "care",
      label: "Care",
      date: "2027-02-01",
      through: "2027-04-01",
      amount: 50,
    },
  ];
  tracker.householdScenarios = [saved];
  input.facts.startDate = "2027-03-31";
  const { result, baseline } = compareHousehold(input, tracker, saved);
  expect(result?.rows[1]).toMatchObject({
    date: "2027-04-30",
    balances: { cash: 750, pot: 80 },
  });
  expect(baseline?.rows[1]?.balances).toMatchObject({ cash: 1000, pot: 100 });
  const other = { ...fresh(input, tracker), compareId: saved.id };
  expect(compareHousehold(input, tracker, other).baseline?.rows).toEqual(
    result?.rows,
  );
  const rescheduled = {
    ...saved,
    events: saved.events.map((e) =>
      e.id === "hours" ? { ...e, date: "2027-03-01" } : e,
    ),
  };
  expect(compareHousehold(input, tracker, rescheduled).error).toMatch(
    /after the opening balances/,
  );
  input.endDate = "2027-09-30";
  await show({ input, tracker });
  click("Use forecast end date 2027-09-30");
  expect(screen.queryByRole("alert")).toBeNull();
  click("Make a copy");
  change("Compare against", "");
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      previous: undefined,
      scenario: expect.objectContaining({
        events: saved.events,
        endDate: input.endDate,
      }),
    }),
  );
});

it("adds new people to an older plan without replacing edits or historical events", async () => {
  const { input, tracker } = setup();
  const saved = fresh(input, tracker);
  saved.members = saved.members.slice(0, 1);
  saved.events = [
    {
      kind: "work",
      id: "prior",
      label: "Earlier hours",
      date: "2027-02-01",
      memberId: "a",
      monthlyTakeHome: 750,
      monthlyPension: 0,
    },
  ];
  input.facts.startDate = "2027-03-31";
  tracker.householdScenarios = [saved];
  await show({ input, tracker });
  change("Timeline name", "Updated plan");
  expect(screen.getByRole("button", { name: "Save timeline" })).toBeDisabled();
  click("Add missing household members");
  expect(screen.getByRole("group", { name: "Sam" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      previous: saved,
      scenario: {
        ...saved,
        name: "Updated plan",
        members: fresh(input, tracker).members,
      },
    }),
  );
});

it("keeps a past work change with the person it was saved for", async () => {
  const { input, tracker } = setup();
  const saved = fresh(input, tracker);
  saved.events = [
    {
      kind: "work",
      id: "prior",
      label: "Earlier hours",
      date: "2027-02-01",
      memberId: "a",
      monthlyTakeHome: 750,
      monthlyPension: 0,
    },
  ];
  input.facts.startDate = "2027-03-31";
  tracker.householdScenarios = [saved];
  await show({ input, tracker });
  change("Person", "b");
  expect(screen.getByRole("alert")).toHaveTextContent(
    /after the opening balances/,
  );
  expect(screen.getByRole("button", { name: "Save timeline" })).toBeDisabled();
  change("Starts", "2027-04-01");
  expect(screen.queryByRole("alert")).toBeNull();
});

function mockResizeObserver() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}
it("compares balances and runs shared market paths only on request", {
  timeout: 15000,
}, async () => {
  mockResizeObserver();
  const { input, tracker } = setup();
  await show({ input, tracker });
  fireEvent.click(screen.getByText("Compare balances over time"));
  expect(
    await screen.findByRole("img", { name: "Timeline comparison · Net worth" }),
  ).toBeInTheDocument();
  click("Borrowing");
  click("Cash");
  expect(
    screen.getByRole("img", { name: "Timeline comparison · Cash" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByText("How often does each plan cover spending?"));
  await screen.findByLabelText("UK stocks (%)");
  change("Cash (%)", "10");
  change("Historical cash interest before inflation (%/yr)", "105");
  expect(screen.getByRole("button", { name: "Save timeline" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Run 2,000 paired simulations" }),
  ).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Historical cash interest/), {
    target: { value: "2" },
  });
  click("Run 2,000 paired simulations");
  expect(
    await screen.findByText(/Both funded in 2,000 paths/, undefined, {
      timeout: 10000,
    }),
  ).toBeVisible();
  change("UK stocks (%)", "70");
  expect(screen.queryByText(/Both funded in/)).toBeNull();
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      scenario: expect.objectContaining({
        riskMix: { stocks: 70, cash: 10, cashRate: 2 },
      }),
    }),
  );
});

it("inspects the opening balance, earlier payment gap and later statement pay", async () => {
  const { input, tracker } = setup();
  input.facts.plannedFlows = [
    {
      date: "2027-02-10",
      label: "School fees",
      amount: -300,
      accountId: "cash",
    },
  ];
  await show({ input, tracker });
  fireEvent.click(screen.getByText("Inspect monthly funding"));
  click("First gap");
  expect(
    screen.getByText(/of the gap arose before statement income/),
  ).toHaveTextContent("£200.00");
  expect(screen.getByText("Statement income").parentElement).toHaveTextContent(
    "£1,000.00",
  );
  expect(
    screen.getByRole("list", { name: "Dated movements" }),
  ).toHaveTextContent("School fees");
  expect(
    screen.getByRole("table", { name: "Balances on 2027-02-28" }),
  ).toHaveTextContent("£900.00");
  change("Inspect household month", "0");
  expect(screen.getByText("Opening balances")).toBeVisible();
  click("All work stops");
  expect(screen.getByLabelText("Inspect household month")).toHaveAttribute(
    "aria-valuetext",
    "May 2027",
  );
});

it("compares milestone dates and distinguishes missing tax from zero tax", async () => {
  const { input, tracker } = setup();
  await show({ input, tracker });
  click("Four-day week");
  expect(
    screen.getByText("Income and dividend tax").parentElement,
  ).toHaveTextContent("£0Unknown");
  click("Compare FI dates and market stress");
  const full = await screen.findByText("Full FI");
  expect(full.parentElement).toHaveTextContent("Mar 2027Mar 2027");
  expect(screen.getByText("Coast FI").parentElement).toHaveTextContent(
    "Mar 2027Mar 2027",
  );
  expect(
    screen.getByText("25% investment fall at retirement").parentElement,
  ).toHaveTextContent("CoveredCovered");
  change("Annual spending excluding scheduled mortgage payments", "240000");
  expect(screen.queryByText("Full FI")).toBeNull();
  click("Compare FI dates and market stress");
  expect((await screen.findByText("Full FI")).parentElement).toHaveTextContent(
    "Not reached",
  );
  expect(
    screen.getByText("25% investment fall at retirement").parentElement,
  ).toHaveTextContent("Gap in Feb 2027");
});

it("cancels pending searches and simulations without restarting them", async () => {
  mockResizeObserver();
  const jobs: { key: Comparison; terminate: () => void }[] = [];
  vi.stubGlobal(
    "Worker",
    class {
      terminate = vi.fn();
      postMessage({ key }: { key: Comparison }) {
        jobs.push({ key, terminate: this.terminate });
      }
    },
  );
  await show();
  click("Compare FI dates and market stress");
  click("Cancel search");
  fireEvent.click(screen.getByText("How often does each plan cover spending?"));
  await screen.findByLabelText("UK stocks (%)");
  change("UK stocks (%)", "60");
  click("Run 2,000 paired simulations");
  click("Cancel simulation");
  // The decision report can also start a fundingOptions worker while we interact.
  await waitFor(() => {
    const manual = jobs.filter(({ key }) => key !== "fundingOptions");
    expect(manual.map(({ key }) => key)).toEqual(["timelines", "pairedRisk"]);
    for (const job of manual) expect(job.terminate).toHaveBeenCalledOnce();
  });
  expect(screen.getByLabelText("Simulation status")).toBeEmptyDOMElement();
});

function allocationSetup() {
  const { input, tracker } = setup();
  const current = input.facts.accounts[0];
  if (!current) throw new Error("Missing cash");
  current.balance = 5000;
  input.facts.accounts.push({
    ...current,
    id: "shares",
    name: "Shares",
    assetType: "stocks",
    balance: 0,
  });
  input.facts.withdrawalOrder.push("shares");
  Object.assign(tracker, {
    accountDetails: input.facts.accounts,
    householdAccounts: input.facts.accounts.map((a) => ({
      id: a.id,
      ownership: { kind: "personal", memberId: a.id === "pot" ? "a" : "b" },
    })),
    taxEstimate: {
      taxYear: "2026-27",
      people: [
        { memberId: "b", allowances: { isaContributionsPence: 1950000 } },
      ],
    },
  });
  return { input, tracker };
}

it("saves a valid copy without losing the reference when its old split cannot run", async () => {
  const { input, tracker } = allocationSetup();
  const original = fresh(input, tracker);
  original.name = "Old split";
  original.savings = {
    reserve: 0,
    transfers: false,
    targets: [{ accountId: "closed", start: "2027-02-01", amount: 100 }],
  };
  tracker.householdScenarios = [original];
  await show({ input, tracker });
  expect(screen.getByRole("button", { name: "Save timeline" })).toBeDisabled();
  click("Make a copy");
  click("Remove plan split");
  expect(screen.getByRole("alert")).toHaveTextContent(
    /Cannot compare with “Old split”/,
  );
  expect(screen.queryByText(/Change in final net worth/)).toBeNull();
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      scenario: expect.objectContaining({ compareId: original.id }),
    }),
  );
});

it("shows the scheduled payments displaced by an opening ISA deposit", async () => {
  const { input, tracker } = allocationSetup();
  await show({ input, tracker });
  click("Set my own monthly split");
  change("Destination", "shares");
  change("Per month (£)", "300");
  fireEvent.click(screen.getByText(/Where could the next/));
  await screen.findByLabelText("Cash reserve to use");
  change("Reduction in spendable cash", "500");
  change("Sam · Shares · remaining ISA room", "500");
  click("Compare allocations");
  await screen.findByText(/scheduled payments are reduced or skipped by £500/);
});

it("compares each person's allocation and saves only the inputs with the timeline", async () => {
  const { input, tracker } = allocationSetup();
  await show({ input, tracker });
  fireEvent.click(screen.getByText(/Where could the next/));
  await screen.findByLabelText("Cash reserve to use");
  change("Sam · Shares · remaining ISA room", "1500");
  const pension = screen.getByLabelText(
    /Alex · Alex pension · amount reaching/,
  );
  fireEvent.change(pension, { target: { value: "1250" } });
  fireEvent.click(screen.getByLabelText(/Confirm manual pension amounts/));
  click("Compare allocations");
  await screen.findByText(/Shares · ISA allowance exceeded/);
  expect(screen.getByText(/Keep cash ·/)).toBeVisible();
  expect(screen.getByText(/Alex pension · £1,250/)).toBeVisible();
  change("Reduction in spendable cash", "500");
  expect(screen.queryByText(/Keep cash ·/)).toBeNull();
  expect(pension).toHaveValue(0);
  click("Compare allocations");
  await screen.findByText(/Sam · Shares · £500/);
  expect(screen.getByText(/Enter confirmed gross contribution/)).toBeVisible();
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      scenario: expect.objectContaining({
        allocation: {
          source: "cash",
          cost: 500,
          overrides: [{ accountId: "shares", amount: 1500 }],
        },
      }),
    }),
  );
});

it("checks ISA usage in the opening tax year when the projection starts next year", async () => {
  const { input, tracker } = allocationSetup();
  Object.assign(tracker, {
    taxEstimate: {
      taxYear: "2025-26",
      people: [
        { memberId: "b", allowances: { isaContributionsPence: 1950000 } },
      ],
    },
  });
  await show({ input, tracker }, "2026-04-05");
  fireEvent.click(screen.getByText(/Where could the next/));
  await screen.findByLabelText("Cash reserve to use");
  change("Sam · Shares · remaining ISA room", "1500");
  click("Compare allocations");
  await screen.findByText(/Sam · Shares · £1,000/);
});

it("requires a manual pension amount when a newer salary disagrees with saved pay", async () => {
  const { input, tracker } = allocationSetup();
  input.facts.startDate = "2026-12-01";
  tracker.householdScenarios = [fresh(input, tracker)];
  Object.assign(tracker.employmentPayReferences[0] ?? {}, {
    pensionMethod: "salarySacrifice",
    annualGrossSalary: 50000,
  });
  await show({ input, tracker });
  fireEvent.click(screen.getByText(/Where could the next/));
  await screen.findByLabelText("Cash reserve to use");
  expect(
    screen.queryByText(/estimated from current annual salary sacrifice/),
  ).toBeNull();
  expect(
    screen.getByLabelText(/Alex · Alex pension · amount reaching/),
  ).toBeVisible();
});

it("explains why a fund without an individual owner is missing from the choices", async () => {
  const { input, tracker } = allocationSetup();
  tracker.householdAccounts = tracker.householdAccounts.filter(
    (a) => a.id !== "shares",
  );
  await show({ input, tracker });
  fireEvent.click(screen.getByText(/Where could the next/));
  await screen.findByLabelText("Cash reserve to use");
  expect(
    screen.getByText(/Shares · No individual owner in this view/),
  ).toBeVisible();
  expect(screen.queryByLabelText(/Shares · remaining ISA room/)).toBeNull();
});

it("requires fresh confirmation when a saved manual contribution reappears after an automatic quote", async () => {
  const { input, tracker } = allocationSetup();
  input.facts.startDate = "2026-12-01";
  Object.assign(tracker.employmentPayReferences[0] ?? {}, {
    pensionMethod: "salarySacrifice",
  });
  tracker.householdScenarios = [
    {
      ...fresh(input, tracker),
      allocation: {
        cost: 1000,
        source: "cash",
        overrides: [{ accountId: "pot", amount: 1250 }],
      },
    },
  ];
  await show({ input, tracker });
  fireEvent.click(screen.getByText(/Where could the next/));
  await screen.findByText(/estimated from current annual salary sacrifice/);
  const alex = within(screen.getByRole("group", { name: "Alex" }));
  change("Monthly take-home", "750", alex);
  const confirm = () => screen.getByLabelText(/Confirm manual pension amounts/);
  expect(confirm()).not.toBeChecked();
  expect(
    screen.getByRole("button", { name: "Compare allocations" }),
  ).toBeDisabled();
  fireEvent.click(confirm());
  click("Compare allocations");
  await screen.findByText(/Alex pension · £1,250/);
  change("Monthly take-home", "1000", alex);
  expect(screen.queryByLabelText(/Confirm manual pension amounts/)).toBeNull();
  change("Monthly take-home", "750", alex);
  expect(confirm()).not.toBeChecked();
  expect(screen.queryByText(/Alex pension · £1,250/)).toBeNull();
});

it("uses the current workplace terms only on a linked active pension", async () => {
  const { input, tracker } = allocationSetup();
  Object.assign(tracker.employmentPayReferences[0] ?? {}, {
    pensionMethod: "salarySacrifice",
  });
  input.facts.startDate = "2026-12-01";
  await show({ input, tracker });
  fireEvent.click(screen.getByText(/Where could the next/));
  await screen.findByText(/estimated from current annual salary sacrifice/);
  click("Compare allocations");
  await screen.findByText(/Alex · Alex pension · £/);
  const alex = within(screen.getByRole("group", { name: "Alex" }));
  change("Monthly take-home", "750", alex);
  expect(
    screen.getByLabelText(/Alex · Alex pension · amount reaching/),
  ).toBeVisible();
  expect(
    screen.queryByText(/estimated from current annual salary sacrifice/),
  ).toBeNull();
});

it("asks for a replacement when the saved reserve is missing and shows the gap from locking cash", async () => {
  const { input, tracker } = allocationSetup();
  const opening = input.facts.accounts[0];
  if (!opening) throw new Error("Missing cash");
  opening.balance = 1000;
  input.facts.plannedFlows = [
    { date: "2027-02-10", label: "Bill", amount: -300, accountId: "cash" },
  ];
  tracker.householdScenarios = [
    {
      ...fresh(input, tracker),
      allocation: {
        cost: 1000,
        source: "removed",
        overrides: [{ accountId: "pot", amount: 1250 }],
      },
    },
  ];
  await show({ input, tracker });
  fireEvent.click(screen.getByText(/Where could the next/));
  await screen.findByText("Choose a cash account");
  expect(
    screen.getByRole("button", { name: "Compare allocations" }),
  ).toBeDisabled();
  change("Cash reserve to use", "cash");
  fireEvent.click(screen.getByLabelText(/Confirm manual pension amounts/));
  click("Compare allocations");
  await screen.findByText(/First shortfall Feb 2027/);
  expect(
    screen.getByText(/Sam · Shares · Enter unused ISA allowance/),
  ).toBeVisible();
  expect(screen.getByText(/Full FI · Beyond plan/)).toBeVisible();
});

it("edits, caps and saves a dated monthly split, including recovery from an invalid payment", async () => {
  const { input, tracker } = allocationSetup();
  await show({ input, tracker });
  click("Set my own monthly split");
  expect(screen.getByRole("alert")).toHaveTextContent(/Choose a destination/);
  change("Destination", "shares");
  change("Per month (£)", "300");
  expect(
    screen.getByText(/Projected monthly payments total/),
  ).toHaveTextContent("£800");
  expect(
    screen.getByText(/Projected monthly payments total/),
  ).toHaveTextContent("Reduced or missed payments 1");
  change("Cash reserve (£)", "8000");
  expect(
    screen.getByText(/Projected monthly payments total/),
  ).toHaveTextContent("£0");
  change("Cash reserve (£)", "0");
  change("Start month", "2027-03");
  change("Stop before", "2027-04");
  expect(
    screen.getByText(/Projected monthly payments total/),
  ).toHaveTextContent("£300");
  click("Add monthly payment");
  const remove = screen.getAllByRole("button", { name: "Remove" }).at(-1);
  if (!remove) throw new Error("Missing payment");
  fireEvent.click(remove);
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      scenario: expect.objectContaining({
        savings: {
          reserve: 0,
          transfers: false,
          targets: [
            {
              accountId: "shares",
              amount: 300,
              start: "2027-03-01",
              until: "2027-04-01",
            },
          ],
        },
      }),
    }),
  );
  click("Remove plan split");
  expect(screen.queryByText(/Projected monthly payments total/)).toBeNull();
});

function pensionSetup() {
  const { input, tracker } = allocationSetup();
  const pot = input.facts.accounts.find((a) => a.id === "pot");
  if (!pot) throw new Error("No pension");
  Object.assign(pot, {
    accessPolicy: {
      accessibleFromDate: "2040-01-01",
      accessDelayMonths: 0,
      withdrawalFeeRate: 0,
      taxTreatment: { kind: "fixed-rate", rate: 0.2 },
      canFundOrdinarySpending: true,
    },
  });
  input.facts.withdrawalOrder.push("pot");
  return { input, tracker, pot };
}

it("reopens a saved split during a break and waits for the matching payroll to return", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-31T12:00:00Z"));
  const { input, tracker } = pensionSetup();
  Object.assign(tracker.employmentPayReferences[0] ?? {}, {
    pensionMethod: "salarySacrifice",
  });
  const saved = fresh(input, tracker);
  saved.savings = {
    reserve: 0,
    transfers: false,
    targets: [{ accountId: "pot", amount: 100, start: "2027-01-01" }],
  };
  saved.events = [
    {
      id: "break",
      kind: "break",
      date: "2027-01-01",
      through: "2027-02-01",
      memberId: "a",
      label: "Career break",
    },
  ];
  tracker.householdScenarios = [saved];
  const { result, error } = compareHousehold(input, tracker, saved);
  expect(error).toBeUndefined();
  expect(result?.rows[1]).toMatchObject({
    date: "2027-02-28",
    saving: { costs: {} },
  });
  expect(result?.rows[2]).toMatchObject({
    date: "2027-03-31",
    saving: { costs: { pot: 100 } },
  });
});

it("uses the same person's second pension for partial transfers without stopping payroll", async () => {
  const { input, tracker, pot } = pensionSetup();
  input.facts.withdrawalOrder.push("sipp");
  input.facts.accounts.push({ ...pot, name: "Personal pension", id: "sipp" });
  Object.assign(tracker, {
    householdAccounts: [
      ...tracker.householdAccounts,
      { id: "sipp", ownership: { kind: "personal", memberId: "a" } },
    ],
  });
  await show({ input, tracker });
  change(
    "Pension account",
    "pot",
    within(screen.getByRole("group", { name: "Alex" })),
  );
  fireEvent.click(screen.getByText(/Compare a SIPP/));
  change("Personal pension for monthly savings", "sipp");
  change("Workplace fees (%/yr)", "0.2");
  change("SIPP fees (%/yr)", "0.1");
  change("Partial transfer (£)", "50");
  change("Every (working months)", "1");
  change("Charge per transfer (£)", "1");
  fireEvent.click(screen.getByLabelText("One month out of the market"));
  click("Set my own monthly split");
  fireEvent.click(screen.getByLabelText("Include configured SIPP transfers"));
  click("Remove");
  expect(screen.queryByRole("alert")?.textContent).toBeUndefined();
  expect(
    screen.getByText(/Projected monthly payments total/),
  ).toHaveTextContent("Pension transfers 3");
});

// The browser tests run the real simulations on the main thread. Wait for
// the submitted comparison instead of racing the DOM query timeout under coverage.
async function runStudy(label: string) {
  mockResizeObserver();
  const run = vi.spyOn(comparisons, "runComparison");
  try {
    await act(async () => {
      click(label);
      expect(run).toHaveBeenCalledTimes(1);
      await run.mock.results[0]?.value;
    });
  } finally {
    run.mockRestore();
  }
}

it("compares protection quotes and materialises the insured path as a new timeline", {
  timeout: 20000,
}, async () => {
  const state = setup();
  const original = {
    ...fresh(state.input, state.tracker),
    name: "Saved household timeline",
  };
  state.tracker.householdScenarios = [original];
  await show(state);
  fireEvent.click(screen.getByText("Compare insurance and protection"));
  expect(
    await screen.findByRole("region", {
      name: "Insurance and protection",
    }),
  ).toBeVisible();
  change("Monthly premium", "35");
  change("Monthly benefit (£)", "2500");
  change("Months off work", "1.5");
  expect(screen.getByLabelText("Months off work")).toHaveValue(1.5);
  screen.getByLabelText("Months off work").focus();
  change("Months off work", "12");
  expect(screen.getByLabelText("Months off work")).toHaveFocus();
  expect(
    await screen.findByRole("button", { name: "Compare cover" }),
  ).toBeVisible();
  await runStudy("Compare cover");
  const outcomes = screen.getByRole("region", {
    name: "Protection outcomes",
  });
  expect(outcomes).toHaveTextContent("With cover");
  expect(outcomes).toHaveTextContent("Self-insure");
  expect(
    screen.getByRole("region", { name: "Household protection gap" }),
  ).toBeVisible();
  fireEvent.click(
    screen.getByText("Premiums, payouts and savings needed during the wait"),
  );
  expect(screen.getByText("Total net payout")).toBeVisible();
  await runStudy("Incident date");
  expect(
    screen.getByRole("img", { name: "Provider comparison" }),
  ).toBeVisible();
  fireEvent.click(
    within(outcomes).getByRole("button", {
      name: "Use With cover as new scenario",
    }),
  );
  expect(screen.getByLabelText("Timeline name")).toHaveValue(
    "Income protection · insured · Saved household timeline",
  );
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(state.tracker.saveHouseholdScenario).toHaveBeenLastCalledWith(
    expect.objectContaining({
      previous: undefined,
      scenario: expect.objectContaining({
        name: "Income protection · insured · Saved household timeline",
      }),
    }),
  );
});

it("reviews pasted quote terms and compares statutory sickness support", {
  timeout: 30000,
}, async () => {
  const state = setup();
  state.input.endDate = "2030-07-31";
  state.input.facts.plannedRetirementDate = "2028-05-31";
  await show(state);
  change(
    "Monthly take-home",
    "900",
    within(screen.getByRole("group", { name: "Sam" })),
  );
  fireEvent.click(screen.getByText("Compare insurance and protection"));
  await screen.findByRole("region", { name: "Insurance and protection" });

  fireEvent.click(screen.getByText("Read terms from a PDF or pasted quote"));
  const importer = screen
    .getByText("Read terms from a PDF or pasted quote")
    .closest("details");
  if (!importer) throw new Error("Missing quote importer");
  change(
    "Paste policy terms",
    "Monthly premium: £17.40 Monthly benefit £2,500 Waiting period: 3 months Maximum payment period 2 years",
    within(importer),
  );
  for (const field of within(importer).getAllByRole("checkbox"))
    fireEvent.click(field);
  fireEvent.click(
    within(importer).getByRole("button", { name: "Apply reviewed terms" }),
  );
  expect(screen.getByLabelText("Monthly premium")).toHaveValue(17.4);
  expect(screen.getByLabelText("Monthly benefit (£)")).toHaveValue(2500);
  expect(screen.getByLabelText("Maximum months paid")).toHaveValue(24);

  fireEvent.click(screen.getByRole("button", { name: "Add quote" }));
  change("Provider", "Second insurer");
  change("Monthly premium", "25");
  fireEvent.click(screen.getByText("Compare wording and provider checks"));
  change("Incapacity definition", "Own");
  change("Premium terms", "Guaranteed");
  change("Benefits", "Increasing");
  fireEvent.click(screen.getByLabelText(/Test combinations too/));

  fireEvent.click(screen.getByLabelText(/Estimate UK sick pay/));
  change("Normal taxable salary (£/year)", "48000");
  change("Average weekly earnings for SSP (£)", "900");
  change("Stop ESA and credits from", "2030-01");
  change("Latest retirement to test", "2029-05");
  await runStudy("Compare retirement dates");
  expect(screen.getByText(/Extra work from/)).toBeVisible();
  expect(screen.getByText(/Statutory support during absence/)).toBeVisible();
  expect(
    screen.getByRole("region", { name: "ESA and retirement" }),
  ).toHaveTextContent(/No ESA.*Up to one year.*Support group/);

  await runStudy("Compare cover");
  expect(
    screen.getByRole("region", { name: "ESA and borrowing" }),
  ).toHaveTextContent(/No ESA.*Up to one year.*Support group/);
  fireEvent.click(
    screen.getByText("Simulate risk and find the lowest-cost option"),
  );
  change("Annual incident chance (%)", "2");
  change("Monthly return to work chance (%)", "10");
  change("Maximum shortfall risk (%)", "4");
  expect(screen.getByText(/Simulations use/)).toBeVisible();
});

it("checks a monthly split on the dated timeline without saving over the original", {
  timeout: 20000,
}, async () => {
  const { input, tracker } = pensionSetup();
  Object.assign(tracker.employmentPayReferences[0] ?? {}, {
    pensionMethod: "salarySacrifice",
  });
  const original = fresh(input, tracker);
  original.riskMix = { stocks: 80, cash: 0, cashRate: 0 };
  original.savings = {
    reserve: 0,
    transfers: false,
    targets: [{ accountId: "shares", start: "2027-02-01", amount: 10 }],
  };
  tracker.householdScenarios = [original];
  await show({ input, tracker });
  fireEvent.click(
    screen.getByText("Compare monthly savings and working hours"),
  );
  await screen.findByLabelText("Monthly budget (£)");
  change("Monthly budget (£)", "100");
  change("Reserve (months)", "0");
  await runStudy("Compare monthly allocations");
  await runStudy("Rank by retirement date");
  await runStudy("Check 1,000 paths");
  expect(screen.getByText(/tied for the most funded paths/)).toBeVisible();
  click("Remove split and keep cash");
  expect(screen.queryByText("Remove plan split")).toBeNull();
  expect(original.savings.targets[0]?.amount).toBe(10);
  expect(tracker.saveHouseholdScenario).not.toHaveBeenCalled();
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      scenario: expect.objectContaining({
        savings: { reserve: 0, transfers: false, targets: [] },
      }),
    }),
  );
  click("Use default cash routing");
  expect(screen.getByText("Set my own monthly split")).toBeVisible();
});

it("keeps unsupported payroll out of the work comparison", async () => {
  const { input, tracker } = pensionSetup();
  Object.assign(tracker.employmentPayReferences[0] ?? {}, {
    unsupportedPayroll: true,
  });
  await show({ input, tracker });
  fireEvent.click(
    screen.getByText("Compare monthly savings and working hours"),
  );
  fireEvent.click(
    await screen.findByText("Working hours, pension and retirement"),
  );
  const alex = screen.getByRole("checkbox", { name: "Alex" });
  expect(alex).toBeDisabled();
  expect(alex).not.toBeChecked();
  expect(screen.getByText(/can’t estimate this payroll/)).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Compare work patterns" }),
  ).toBeDisabled();
});

it("applies the winning workplace quote to the draft and preserves the existing stop month", {
  timeout: 20000,
}, async () => {
  const { input, tracker } = pensionSetup();
  const salary = createSalaryBreakdownCalculator("2027-01-31", "wales", {
    pensionMethod: "salary-sacrifice",
    annualEmployeePension: 2400,
    annualEmployerPension: 1200,
  })?.(30000);
  if (!salary || !input.facts.accounts[0])
    throw new Error("Missing payroll fixture");
  input.facts.accounts[0].balance = 50;
  input.facts.annualSpending = 8760;
  Object.assign(tracker.employmentPayReferences[0] ?? {}, {
    annualGrossSalary: 30000,
    annualTakeHome: salary.takeHomePayPence / 100,
    annualEmployeePension: 2400,
    pensionMethod: "salarySacrifice",
  });
  const draft = fresh(input, tracker);
  draft.riskMix = { stocks: 80, cash: 0, cashRate: 0 };
  draft.optimiser = {
    monthlyBudget: 100,
    reserveMonths: 0,
    essentialMonthly: 500,
    minimumSuccess: 90,
  };
  tracker.householdScenarios = [draft];
  await show({ input, tracker });
  fireEvent.click(
    screen.getByText("Compare monthly savings and working hours"),
  );
  await screen.findByLabelText("Monthly budget (£)");
  await runStudy("Compare monthly allocations");
  const button = screen.getByRole("button", {
    name: "Apply split to this plan",
  });
  expect(screen.getByText(/£100 less salary sacrifice/)).toBeVisible();
  expect(screen.getByText(/Up to £100\/mo/)).toBeVisible();
  fireEvent.click(button);
  expect(screen.getByText(/Projected monthly payments total/)).toBeVisible();
  expect(screen.queryByText("Apply split to this plan")).toBeNull();
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  expect(tracker.saveHouseholdScenario).toHaveBeenCalledWith(
    expect.objectContaining({
      scenario: expect.objectContaining({
        members: draft.members,
        savings: expect.objectContaining({
          targets: [expect.objectContaining({ accountId: "pot", amount: 100 })],
        }),
      }),
    }),
  );
});

function propertySetup() {
  const { input, tracker } = setup();
  const home = {
    id: "home",
    name: "House",
    assetType: "property" as const,
    provider: "",
    balance: 100000,
    expectedAnnualReturn: 0,
    liquidity: "illiquid" as const,
  };
  const loan = {
    ...home,
    id: "loan",
    name: "Home loan",
    assetType: "mortgage" as const,
    balance: -60000,
  };
  const bank = input.facts.accounts[0];
  if (!bank) throw new Error("Missing cash account");
  bank.balance = 5000;
  input.facts.accounts.push(home, loan);
  input.facts.mortgagePayments = ["2027-02-10", "2027-03-10", "2027-04-10"].map(
    (date) => ({
      accountId: loan.id,
      date,
      principal: 300,
      interest: 100,
      fees: 0,
    }),
  );
  const period = {
    date: "2020-01-01",
    use: "home" as const,
    rent: 0,
    management: 0,
    vacancy: 0,
    repairs: 0,
    insurance: 0,
  };
  const profile = {
    country: "UK",
    region: "Wales",
    purchasePrice: 85000,
    allowableCosts: 500,
    receiptId: "cash",
    expenseId: "cash",
    history: [period],
  };
  tracker.accountDetails = [
    { ...home, currency: "GBP", isOpen: true, propertyProfile: profile },
    {
      ...loan,
      currency: "GBP",
      isOpen: true,
      linkedAccountId: home.id,
      latestBalance: loan.balance,
    },
  ] as unknown as ScenarioTracker["accountDetails"];
  tracker.householdAccounts.push({
    ...home,
    ownership: { kind: "personal", memberId: "a" },
  });
  const letHouse = {
    ...period,
    propertyId: home.id,
    date: "2027-02-01",
    use: "rental" as const,
    rent: 1000,
    saleFees: 0,
  };
  const sale = {
    ...letHouse,
    date: "2027-03-10",
    use: "sell" as const,
    saleFees: 1000,
  };
  return { input, tracker, profile, letHouse, sale };
}

it("keeps the baseline mortgage, credits rent once and stops payments after settlement", () => {
  const { input, tracker, profile, letHouse, sale } = propertySetup();
  const draft = { ...fresh(input, tracker), propertyChanges: [sale, letHouse] };
  const { result, baseline, error } = compareHousehold(input, tracker, draft);
  expect(error).toBeUndefined();
  expect(result?.rows[1]?.propertyMonths?.[0]).toMatchObject({
    date: "2027-02-28",
    rent: 1000,
    principal: 300,
    interest: 100,
    loan: 59700,
  });
  const sold = result?.rows[2]?.propertyMonths?.[0];
  expect(sold).toMatchObject({
    sale: true,
    loan: 59400,
    proceeds: 39600,
    relief: 1,
  });
  expect(result?.rows[3]).toMatchObject({
    property: 0,
    liabilities: 0,
    interest: 0,
  });
  expect(baseline?.rows[3]).toMatchObject({
    property: 100000,
    liabilities: -59100,
    interest: 100,
  });
  expect(result?.summary.netWorth).toBeCloseTo(
    (baseline?.summary.netWorth ?? 0) +
      2000 +
      100 -
      1000 -
      (result?.summary.tax ?? 0),
    2,
  );
  expect(profile.history).toHaveLength(1);
});

it("edits a rental, inspects the sale statement and saves only scenario data", async () => {
  const { input, tracker } = propertySetup();
  await show({ input, tracker });
  click("Change use or sell");
  change("Monthly rent (GBP)", "1000");
  expect(
    screen.getByText(/After costs, tax and mortgage in/),
  ).toHaveTextContent("Feb 2027");
  expect(screen.getByText(/Alex 100%/)).toHaveTextContent("Home loan");
  click("Change use or sell");
  const second = screen.getAllByLabelText("Property use")[1];
  if (!second) throw new Error("Missing sale selector");
  fireEvent.change(second, { target: { value: "sell" } });
  change("Selling fees (GBP)", "1000");
  expect(screen.getByText(/Net sale proceeds/)).toHaveTextContent("39,600");
  change("Rental month", "1");
  expect(screen.getByText(/Sale releases/)).toHaveTextContent(
    "Private Residence Relief",
  );
  const remove = screen.getAllByRole("button", { name: "Remove change" })[0];
  if (!remove) throw new Error("Missing removal");
  fireEvent.click(remove);
  expect(screen.getByLabelText("Property use")).toBe(second);
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  const saved = vi.mocked(tracker.saveHouseholdScenario).mock.calls[0]?.[0]
    .scenario?.propertyChanges;
  expect(saved).toEqual([
    expect.objectContaining({
      use: "sell",
      saleFees: 1000,
      propertyId: "home",
    }),
  ]);
  expect(saved?.[0]).not.toHaveProperty("rowId");
  click("Remove change");
  expect(screen.queryByText(/Net sale proceeds/)).toBeNull();
});

it("compares a separate buy-to-let plan and restores it after saving", async () => {
  const { input, tracker } = setup();
  const firstView = await show({ input, tracker });

  click("Try buying");
  expect(screen.getByText(/Buy to let/)).toHaveTextContent("Feb 2027");
  expect(screen.getByText("Let or invest?")).toBeVisible();
  change("Monthly rent (£)", "1200");
  change("Sale month · blank to hold", "2027-05");
  expect(screen.getByText(/Net sale proceeds in May 2027/)).toBeVisible();
  await runStudy("Compare paths and retirement dates");
  expect(
    screen.getByRole("img", { name: "Rental alternatives" }),
  ).toBeVisible();
  expect(screen.getByText("Earliest funded retirement")).toBeVisible();
  change("Rental month", "0");
  expect(
    screen
      .getAllByText(/purchase tax/)
      .some((element) => element.textContent?.startsWith("Upfront cash")),
  ).toBe(true);

  click("Save timeline");
  await screen.findByText("Timeline saved.");
  const saved = vi.mocked(tracker.saveHouseholdScenario).mock.calls[0]?.[0]
    .scenario;
  expect(saved?.rental).toMatchObject({
    existing: false,
    start: "2027-02-28",
    rent: 1200,
    saleDate: "2027-05-01",
    owners: [{ memberId: "a", share: 100 }],
  });

  firstView.unmount();
  tracker.householdScenarios = saved ? [saved] : [];
  vi.mocked(tracker.saveHouseholdScenario).mockClear();
  const view = render(<HouseholdScenarios input={input} />);
  const comparison = screen.getByText("Compare household timelines");
  fireEvent.click(comparison);
  expect(await screen.findByLabelText("Monthly rent (£)")).toHaveValue(1200);
  expect(screen.getByLabelText("Sale month · blank to hold")).toHaveValue(
    "2027-05",
  );
  view.unmount();
});

it("models an underwater existing let, joint owners and refinancing", async () => {
  await show();

  click("Model an existing let");
  expect(screen.getByText(/Existing let/)).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "outside England and Northern Ireland",
  );
  change("Balance owed (£)", "220000");
  await runStudy("Compare paths and retirement dates");
  expect(screen.getAllByText(/needed at completion/).length).toBeGreaterThan(0);
  expect(
    screen
      .getAllByText(/still needed/)
      .some((element) =>
        element.textContent?.includes("Financing is unconfirmed"),
      ),
  ).toBe(true);

  click("Split equally");
  expect(screen.getAllByLabelText("Share (%)")).toHaveLength(2);
  change("Loan type", "repay");
  change("Refinance month (optional)", "2027-04");
  expect(screen.getByLabelText("New rate (%)")).toHaveValue(6);
  change("Balance owed (£)", "0");
  expect(screen.queryByLabelText("New rate (%)")).toBeNull();

  click("Remove from plan");
  expect(screen.getByRole("button", { name: "Try buying" })).toBeVisible();
});

it("models and saves a home move from recorded accounts", async () => {
  const setup = propertySetup();
  const { input, tracker } = setup;
  const home = tracker.accountDetails.find((account) => account.id === "home");
  const cash = input.facts.accounts.find((account) => account.id === "cash");
  if (!home || !cash) throw new Error("Missing move accounts");
  home.latestBalance = 100000;
  tracker.accountDetails.push({
    ...home,
    id: cash.id,
    name: cash.name,
    assetType: "cash",
    latestBalance: cash.balance,
    linkedAccountId: undefined,
    propertyProfile: undefined,
  });
  await show(setup);
  change("Add to timeline", "move");
  click("Add event");
  change("Current home", "let");
  expect(
    screen.getByText(/Set the letting start and rent in Recorded properties/),
  ).toBeVisible();
  change("Current home", "sell");
  change("Property sold", "home");
  expect(screen.getByText(/Mortgages to clear/)).toHaveTextContent("Home loan");
  change("Cash account for sale", "cash");
  change("Sale price", "130000");
  change("Replacement home price", "80000");
  change("Monthly rent after move", "1200");
  change("Moving and legal fees", "1000");
  change("Taxes on move", "500");
  expect(
    screen.getByText("Compare buying and renting after this move"),
  ).toBeVisible();
  fireEvent.click(
    screen.getByText("Compare buying and renting after this move"),
  );
  expect(
    screen.getByRole("columnheader", { name: "Rent after move" }),
  ).toBeVisible();
  expect(screen.getByText(/For Move home in Feb 2027/)).toBeVisible();
  click("Save timeline");
  await screen.findByText("Timeline saved.");
  const saved = vi.mocked(tracker.saveHouseholdScenario).mock.calls[0]?.[0]
    .scenario;
  expect(saved?.events).toEqual([
    expect.objectContaining({
      kind: "move",
      propertyId: "home",
      mortgageId: "loan",
      cashId: "cash",
      salePrice: 130000,
      replacementPrice: 80000,
      monthlyRent: 1200,
      fees: 1000,
      tax: 500,
    }),
  ]);
  const comparison = saved && compareHousehold(input, tracker, saved);
  expect(comparison?.error).toBeUndefined();
  expect(comparison?.result?.rows[1]).toMatchObject({
    date: "2027-02-28",
    balances: { home: 80000, loan: 0 },
  });
});

it("settles every linked mortgage when moving from an unprofiled home", () => {
  const { input, tracker } = propertySetup();
  const home = tracker.accountDetails.find((account) => account.id === "home");
  const loan = tracker.accountDetails.find((account) => account.id === "loan");
  const loanAccount = input.facts.accounts.find(
    (account) => account.id === "loan",
  );
  const cash = input.facts.accounts[0];
  if (!home || !loan || !loanAccount || !cash)
    throw new Error("Missing move accounts");
  home.propertyProfile = undefined;
  tracker.accountDetails.push({
    ...loan,
    id: "second-loan",
    name: "Second home loan",
    latestBalance: -20000,
  });
  input.facts.accounts.push({
    ...loanAccount,
    id: "second-loan",
    name: "Second home loan",
    balance: -20000,
  });
  input.facts.mortgagePayments = [
    ...(input.facts.mortgagePayments ?? []),
    ...["2027-02-10", "2027-03-10", "2027-04-10"].map((date) => ({
      accountId: "second-loan",
      date,
      principal: 100,
      interest: 50,
      fees: 0,
    })),
  ];
  const draft = fresh(input, tracker);
  draft.events = [
    {
      id: "move",
      kind: "move",
      label: "Move home",
      date: "2027-02-01",
      propertyId: home.id,
      mortgageId: loan.id,
      cashId: cash.id,
      salePrice: 130000,
      replacementPrice: 0,
      fees: 0,
      tax: 0,
    },
  ];
  const { result, error } = compareHousehold(input, tracker, draft);
  expect(error).toBeUndefined();
  expect(result?.rows[1]?.balances).toMatchObject({
    home: 0,
    loan: 0,
    "second-loan": 0,
  });
  expect(result?.rows[2]?.instalments).toBeUndefined();
});

it("keeps home moves in household scope and requires mortgage links", async () => {
  const setup = propertySetup();
  setup.tracker.household.activeScope = { kind: "member", memberId: "a" };
  await show(setup);
  expect(
    within(screen.getByLabelText("Add to timeline")).queryByRole("option", {
      name: "Move home",
    }),
  ).toBeNull();

  const household = propertySetup();
  const loan = household.tracker.accountDetails.find(
    (account) => account.id === "loan",
  );
  if (!loan) throw new Error("Missing mortgage");
  loan.linkedAccountId = undefined;
  const scenario = fresh(household.input, household.tracker);
  scenario.events = [
    {
      kind: "move",
      id: "move",
      label: "Move home",
      date: "2027-02-01",
      propertyId: "home",
      cashId: "cash",
      salePrice: 100000,
      replacementPrice: 0,
      fees: 0,
      tax: 0,
    },
  ];
  expect(
    compareHousehold(household.input, household.tracker, scenario).error,
  ).toMatch(/Link each mortgage/);
});

it("schedules changes after today and the property's latest planned use", async () => {
  await show(propertySetup(), "2027-02-14");
  click("Change use or sell");
  expect(screen.getByLabelText("From")).toHaveValue("2027-03-14");
  change("From", "2027-05-21");
  click("Change use or sell");
  expect(screen.getAllByLabelText("From")[1]).toHaveValue("2027-06-21");
});

it("keeps missing and unsupported properties recoverable in a saved trial", async () => {
  const { input, tracker, letHouse, profile } = propertySetup();
  profile.country = "France";
  const home = tracker.accountDetails[0];
  if (!home) throw new Error("Missing property");
  tracker.accountDetails.push({
    ...home,
    id: "other",
    propertyProfile: undefined,
  });
  tracker.householdScenarios = [
    {
      ...fresh(input, tracker),
      propertyChanges: [{ ...letHouse, propertyId: "gone" }],
    },
  ];
  await show({ input, tracker });
  expect(screen.getByText(/UK property in GBP/)).toBeVisible();
  expect(screen.getByText(/Open this property in Accounts/)).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(/save the UK property/i);
  click("Remove unavailable property change");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("hides UK property actions outside a GBP workspace", async () => {
  const setup = propertySetup();
  setup.tracker.baseCurrency = "USD";
  await show(setup);
  expect(
    screen.queryByRole("button", { name: "Change use or sell" }),
  ).toBeNull();
  expect(screen.getByText(/require a GBP workspace/)).toBeVisible();
});

it("scales the rent, fees and basis once for the selected member and keeps their income bands", async () => {
  const { input, tracker, letHouse, sale } = propertySetup();
  tracker.household.activeScope = { kind: "member", memberId: "a" };
  const house = tracker.householdAccounts.find((a) => a.id === "home");
  const pay = tracker.employmentPayReferences[0];
  if (!house || !pay) throw new Error("Missing owner");
  house.ownership = {
    kind: "shared",
    shares: [
      { memberId: "a", share: 0.25 },
      { memberId: "b", share: 0.75 },
    ],
  };
  pay.annualGrossSalary = 35000;
  pay.annualEmployeePension = 1200;
  pay.pensionMethod = "netPay";
  const s = fresh(input, tracker);
  const member = s.members.find((m) => m.memberId === "a");
  if (!member) throw new Error("Missing scenario member");
  member.monthlyLaterIncome = 100;
  member.laterIncomeDate = "2027-04-01";
  const scenario = {
    ...s,
    propertyChanges: [letHouse, sale],
  };
  const { result, error } = compareHousehold(input, tracker, scenario);
  expect(error).toBeUndefined();
  expect(result?.plan.properties?.[0]).toMatchObject({
    basis: 21375,
    share: 0.25,
    owners: [
      {
        memberId: "a",
        share: 100,
        income: 33800,
        laterIncome: 1200,
        laterIncomeDate: "2027-04-01",
      },
    ],
  });
  expect(result?.rows[1]?.propertyMonths?.[0]).toMatchObject({ rent: 250 });
  expect(result?.rows[2]?.propertyMonths?.[0]?.saleFees).toBe(250);
  tracker.householdScenarios = [scenario];
  await show({ input, tracker });
  expect(screen.getByText(/Alex 25%/)).toBeVisible();
});

it("requires a matching mortgage balance and avoids selling the same home twice", () => {
  const { input, tracker, sale } = propertySetup();
  const saved = fresh(input, tracker);
  const draft = { ...saved, propertyChanges: [sale] };
  const loan = tracker.accountDetails.find((a) => a.id === "loan");
  if (!loan) throw new Error("Missing mortgage");
  loan.linkedAccountId = undefined;
  expect(compareHousehold(input, tracker, draft).error).toMatch(
    /Link each mortgage/,
  );
  tracker.householdAccounts.push({
    id: "loan",
    name: "Loan",
    provider: "",
    linkedAccountId: "home",
    ownership: { kind: "personal", memberId: "a" },
  });
  expect(
    compareHousehold(input, tracker, draft).result?.rows[2]?.liabilities,
  ).toBe(0);
  input.facts.housingReleases = [
    {
      id: "release",
      date: "2027-03-31",
      sourcePropertyAccountId: "home",
      destinationAccountId: "cash",
      grossProceeds: 100000,
      retainedHousingValue: 0,
      tax: 0,
      fees: 0,
      liabilitySettlements: [],
    },
  ];
  expect(compareHousehold(input, tracker, draft).error).toMatch(
    /Turn off home equity release/,
  );
  const profile = tracker.accountDetails.find(
    (account) => account.id === "home",
  )?.propertyProfile;
  const current = profile?.history[0];
  if (!profile || !current) throw new Error("Missing property history");
  profile.history.unshift({
    ...current,
    date: "2019-01-01",
    use: "rental",
    rent: 500,
  });
  expect(
    compareHousehold(input, tracker, saved).result?.plan.properties,
  ).toBeUndefined();
  input.facts.housingReleases = [];
  input.facts.accounts = input.facts.accounts.filter((a) => a.id !== "loan");
  input.facts.mortgagePayments = [];
  expect(compareHousehold(input, tracker, draft).error).toMatch(
    /mortgage balance/,
  );
});

it("requires a statement after opening for a change of use", () => {
  const { input, tracker, letHouse } = propertySetup();
  input.endDate = "2027-07-15";
  const s = fresh(input, tracker);
  const check = (date: string) =>
    compareHousehold(input, tracker, {
      ...s,
      propertyChanges: [{ ...letHouse, date }],
    }).error;
  expect(check("2027-01-31")).toMatch(/after the opening balances/);
  expect(check("2027-07-01")).toMatch(/forecast statement/);
});

it("keeps a saved rental change after balances pass it and rejects rewriting that history", () => {
  const { input, tracker, letHouse } = propertySetup();
  const saved = {
    ...fresh(input, tracker),
    propertyChanges: [letHouse],
  };
  tracker.householdScenarios = [saved];
  input.facts.startDate = "2027-03-31";
  const current = compareHousehold(input, tracker, saved);
  expect(current.error).toBeUndefined();
  expect(current.result?.rows[1]?.propertyMonths?.[0]).toMatchObject({
    use: "rental",
    rent: 1000,
  });
  expect(
    compareHousehold(input, tracker, {
      ...saved,
      propertyChanges: [{ ...letHouse, date: "2027-03-01" }],
    }).error,
  ).toMatch(/after the opening balances/);
});

it("rejects a saved sale after opening balances advance past it", () => {
  const { input, tracker, sale } = propertySetup();
  const saved = {
    ...fresh(input, tracker),
    propertyChanges: [sale],
  };
  tracker.householdScenarios = [saved];
  input.facts.startDate = "2027-03-31";
  expect(compareHousehold(input, tracker, saved).error).toMatch(
    /Schedule property sales after the opening balances/,
  );
});

it("shows cash needed to clear an underwater mortgage in the sale month", async () => {
  const { input, tracker, sale } = propertySetup();
  const home = input.facts.accounts.find((a) => a.id === "home");
  if (!home) throw new Error("Missing property");
  home.balance = 50000;
  tracker.householdScenarios = [
    { ...fresh(input, tracker), propertyChanges: [sale] },
  ];
  await show({ input, tracker });
  expect(screen.getByText(/Cash needed for sale/)).toHaveTextContent("10,400");
  expect(screen.getByText(/Sale needs/)).toHaveTextContent("10,400");
});
