import { fireEvent, render, screen } from "@testing-library/react";
import type { FundScenario } from "personal-finance-contracts/planner-drafts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SavingPanel } from "../../components/saving-panel";
import { loan, savingsForecast, savingsInput } from "../fixtures/saving";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: (select: (state: unknown) => unknown) =>
    select({ ...initial, ...changes }),
}));
vi.mock("../../components/planning-series-chart", () => ({
  PlanningSeriesChart: ({ label }: { label: string }) => <span>{label}</span>,
  planningSeriesColor: () => "blue",
}));
const pay = {
  id: "p1",
  displayName: "Pat",
  annualGrossSalary: 60000,
  annualEmployeePension: 3000,
  annualEmployerPension: 2000,
  jurisdiction: "england-and-northern-ireland",
  pensionMethod: "salarySacrifice",
};
const save = vi.fn();
const saveFunds = vi.fn();
const initial = {
  localDatasetId: "local",
  household: { activeScope: { kind: "household" }, members: [pay] },
  householdAccounts: ["cash", "isa", "fund", "p", "home"].map((id) => ({
    id,
    ownership: { kind: "personal", memberId: "p1" },
  })),
  accountDetails: [
    { id: "home", assetType: "mortgage", ...loan },
    {
      id: "fund",
      isOpen: true,
      assetType: "stocks",
      taxWrapper: "taxable",
      currency: "GBP",
    },
  ],
  taxPosition: { profiles: [], contributions: [] },
  currentSalaryHistory: [],
  savingScenarios: [],
  saveSavingScenario: save,
  fundScenarios: [],
  saveFundScenarios: saveFunds,
  employmentPayReferences: [pay],
  taxEstimate: {
    taxYear: "2026-27",
    people: [{ memberId: "p1", allowances: { isaContributionsPence: 20000 } }],
  },
};
function linkedFund(): FundScenario {
  return {
    id: "linked",
    memberId: "p1",
    accountId: "fund",
    name: "Global fund",
    date: "2026-12-05",
    isin: "GB00BD3RZ582",
    jurisdiction: "england-and-northern-ireland",
    fund: "uk-accumulation",
    rules: "reviewed",
    amount: 6_000,
    pooledCost: 5_000,
    isa: 0,
    pay: 60_000,
    totalReturn: 0.05,
    incomeYield: 0.02,
    dividends: 0,
    interest: 0,
    gains: 0,
    workingYears: 1,
    retirementYears: 1,
    retirementIncome: 0,
    draw: 0,
    firstRoom: 0,
    laterRoom: 0,
    exemptOnly: true,
  };
}
let changes: Record<string, unknown>;
const change = (label: RegExp, value: string | number) =>
  fireEvent.change(screen.getByLabelText(label), {
    target: { value: String(value) },
  });
const click = (text: string) => fireEvent.click(screen.getByText(text));
function open() {
  const view = render(<SavingPanel input={savingsForecast()} />);
  click("Compare monthly savings and one-off deposits");
  return view;
}
beforeEach(() => {
  vi.setSystemTime(new Date("2026-12-05T12:00:00Z"));
  changes = {};
  save.mockReset();
  saveFunds.mockReset();
});

it("saves a taxable fund comparison with its acquisition cost", async () => {
  open();
  fireEvent.click(
    await screen.findByText("Compare a taxable fund with ISA withdrawals"),
  );
  change(/Share class or ISIN/, "gb00b3x7qg63");
  fireEvent.click(screen.getByLabelText(/Already own/));
  change(/Fund market value/, 8000);
  change(/Pooled cost incl/, 5000);
  click("Save comparison");
  await screen.findByText("Comparison saved.");
  expect(saveFunds).toHaveBeenCalledWith({
    localDatasetId: "local",
    memberId: "p1",
    previous: [],
    scenarios: [
      expect.objectContaining({
        memberId: "p1",
        isin: "GB00B3X7QG63",
        amount: 8000,
        pooledCost: 5000,
        fund: "uk-accumulation",
      }),
    ],
  });
});

it("compares taxable-fund withdrawal and Bed and ISA paths", async () => {
  open();
  fireEvent.click(
    await screen.findByText("Compare a taxable fund with ISA withdrawals"),
  );
  change(/New fund purchase/, 10000);
  change(/ISA in the same fund/, 5000);
  change(/Retirement spending from fund/, 3000);
  change(/Unused ISA room/, 2000);
  change(/Room in each later year/, 1000);
  click("Compare fund strategies");
  await screen.findByText(
    "What you could spend after selling the remaining fund",
  );
  expect(screen.getByText("Fund first + Bed and ISA")).toBeInTheDocument();
  expect(screen.getByText("ISA first + Bed and ISA")).toBeInTheDocument();
  fireEvent.click(screen.getByText("ISA first + Bed and ISA"));
  expect(
    screen.getByText(/ISA first \+ Bed and ISA · 2026-27/),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Fund and ISA after selling each year"),
  ).toBeInTheDocument();
});

it("updates shared linked-fund assumptions and confirms deletion", async () => {
  const linked = linkedFund();
  const other = {
    ...linked,
    id: "other",
    name: "Other fund",
    isin: "GB00B3X7QG63",
    amount: 4_000,
    pooledCost: 3_000,
  };
  changes = { fundScenarios: [linked, other] };
  open();
  fireEvent.click(
    await screen.findByText("Compare a taxable fund with ISA withdrawals"),
  );
  change(/Saved comparison/, "linked");
  expect(
    screen.getByText(/Account split · £10,000 entered/),
  ).toBeInTheDocument();
  change(/Tax rules/, "start-year");
  change(/Annual pay after sacrifice/, 70_000);
  fireEvent.click(screen.getByLabelText(/Apply income and tax settings/));
  click("Save comparison");
  await screen.findByText("Comparison saved.");
  expect(saveFunds).toHaveBeenLastCalledWith({
    localDatasetId: "local",
    memberId: "p1",
    previous: [linked, other],
    scenarios: expect.arrayContaining([
      expect.objectContaining({ id: "linked", pay: 70_000 }),
      expect.objectContaining({ id: "other", pay: 70_000 }),
    ]),
  });
  click("Delete comparison");
  expect(screen.getByText("Confirm deletion")).toBeInTheDocument();
  click("Confirm deletion");
  await screen.findByText("Comparison deleted.");
  expect(saveFunds).toHaveBeenLastCalledWith({
    localDatasetId: "local",
    memberId: "p1",
    previous: [
      expect.objectContaining({
        id: "other",
        pay: 70_000,
        rules: "start-year",
      }),
      expect.objectContaining({
        id: "linked",
        pay: 70_000,
        rules: "start-year",
      }),
    ],
    scenarios: [
      expect.objectContaining({
        id: "other",
        pay: 70_000,
        rules: "start-year",
      }),
    ],
  });
});

it("keeps the editable fund baseline when provider state changes", async () => {
  const linked = linkedFund();
  changes = { fundScenarios: [linked] };
  const view = open();
  fireEvent.click(
    await screen.findByText("Compare a taxable fund with ISA withdrawals"),
  );
  change(/Saved comparison/, "linked");
  changes = { fundScenarios: [{ ...linked, amount: 12_000 }] };
  view.rerender(<SavingPanel input={savingsForecast()} />);
  click("Save comparison");
  await screen.findByText("Comparison saved.");
  expect(saveFunds).toHaveBeenLastCalledWith({
    localDatasetId: "local",
    memberId: "p1",
    previous: [linked],
    scenarios: [linked],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it("compares the household plan with extra monthly saving and clears results on an edit", async () => {
  open();
  await screen.findByLabelText("Scenario name");
  change(/Extra gross pension/, 1500);
  change(/First contribution/, "2027-02");
  change(/Target retirement/, "2027-07");
  change(/Market fall/, 25);
  click("Add match tier");
  change(/Up to/, 10);
  change(/Match \(%/, 50);
  click("Add match tier");
  const [, remove] = screen.getAllByText("Remove");
  if (!remove) throw new Error("Missing second tier");
  fireEvent.click(remove);
  click("Compare monthly savings");
  await screen.findByText("Current plan");
  expect(screen.getByText(/25% market fall/)).toBeInTheDocument();
  expect(screen.getByText(/2026-27 · 3 pays/)).toBeInTheDocument();
  expect(screen.getByText("Work")).toBeInTheDocument();
  expect(screen.getByText("Loan")).toBeInTheDocument();
  change(/ISA paid/, 20000);
  expect(screen.queryByText("Current plan")).toBeNull();
  click("Compare monthly savings");
  await screen.findByText(/ISA allowance exceeded/);
});
it.each(["2025-12-01", "2026-12-01"])(
  "refreshes allowances from %s and keeps the original revision through a save failure and removal",
  async (allowanceDate) => {
    const previous = { ...savingsInput().scenario, allowanceDate };
    changes = {
      savingScenarios: [previous],
      taxPosition: {
        profiles: [],
        contributions: [
          {
            memberId: "p1",
            date: "2026-11-30",
            kind: "pension",
            amountPence: 10500,
          },
        ],
      },
    };
    open();
    await screen.findByText(/Refresh this year/);
    expect(screen.getByText("Compare monthly savings")).toBeDisabled();
    click("Refresh from records");
    expect(screen.getByLabelText(/Pension to date/)).toHaveValue(105);
    change(/Pension to date/, "");
    change(/Pension to date/, 400);
    change(/Scenario name/, "Updated");
    save.mockRejectedValueOnce(new Error("Storage unavailable"));
    click("Save scenario");
    await screen.findByText("Storage unavailable");
    click("Save scenario");
    await screen.findByText("Scenario saved.");
    const scenario = {
      ...previous,
      name: "Updated",
      pensionPaid: 400,
      isaUsed: 200,
      allowanceDate: "2026-12-05",
    };
    expect(save).toHaveBeenLastCalledWith({
      localDatasetId: "local",
      previous,
      scenario,
    });
    vi.spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValue(true);
    click("Remove scenario");
    expect(save).toHaveBeenCalledTimes(2);
    click("Remove scenario");
    await screen.findByText("Scenario removed.");
    expect(save).toHaveBeenLastCalledWith({
      localDatasetId: "local",
      previous: scenario,
      scenario: undefined,
    });
    change(/Saved contribution/, "trial");
    expect(screen.getByLabelText("Scenario name")).toHaveValue("Save");
    change(/Saved contribution/, "");
    expect(screen.getByLabelText("Scenario name")).toHaveValue(
      "Monthly savings",
    );
  },
);
it("refreshes through today when the opening valuation is still in the future", async () => {
  vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
  changes = {
    savingScenarios: [
      { ...savingsInput().scenario, allowanceDate: "2026-11-01" },
    ],
  };
  open();
  await screen.findByText(/Refresh this year/);
  expect(screen.getByText("Compare monthly savings")).toBeDisabled();
  click("Refresh from records");
  expect(screen.getByText(/Figures as of 2026-11-20/)).toHaveTextContent(
    "Include expected payments up to the opening valuation on 2026-12-05.",
  );
  click("Compare monthly savings");
  await screen.findByText("Current plan");
});

it("shows equal-cash alternatives and resets when the salary or person changes", async () => {
  changes = {
    employmentPayReferences: [pay, { ...pay, id: "p2", displayName: "Sam" }],
  };
  open();
  await screen.findByLabelText("Scenario name");
  click("Compare a one-off deposit from available cash");
  change(/Extra gross sacrifice/, 60000);
  expect(screen.getByText(/Compare at/)).toBeDisabled();
  change(/Extra gross sacrifice/, 800);
  change(/Employer match on extra/, 50);
  change(/Other ISA subscriptions/, 0);
  change(/Gross salary/, "1e20");
  expect(screen.getByText(/Compare at/)).toBeDisabled();
  change(/Gross salary/, 65000);
  change(/Current salary sacrifice/, 3500);
  change(/Employer pension/, 2500);
  change(/Cash used/, "cash");
  click("Compare at Jun 2027");
  await screen.findByText("Mortgage · Loan");
  expect(screen.getByText(/£1,200 added/)).toBeInTheDocument();
  expect(screen.getAllByText(/after-tax wealth$/)).toHaveLength(4);
  change(/Extra gross sacrifice/, 750);
  expect(screen.queryByText("Mortgage · Loan")).toBeNull();
  change(/Whose pay/, "p2");
  expect(screen.getByText(/Add a cash account/)).toBeInTheDocument();
  expect(screen.getByText(/Assign an investment/)).toHaveTextContent("Sam");
});
it("explains missing or unsuitable pay and flexible access", async () => {
  changes = { employmentPayReferences: [] };
  const view = open();
  await screen.findByText(/Add current pay/);
  changes = { employmentPayReferences: [{ ...pay, jurisdiction: undefined }] };
  view.rerender(<SavingPanel input={savingsForecast()} />);
  expect(screen.getByText(/Monthly comparisons need/)).toBeInTheDocument();
  expect(screen.getByText(/UK tax region/)).toBeInTheDocument();
  changes = {
    taxPosition: {
      profiles: [{ memberId: "p1", flexiblyAccessedPension: true }],
      contributions: [],
    },
  };
  view.rerender(<SavingPanel input={savingsForecast()} />);
  expect(screen.getAllByText(/separate .*allowance check/)).toHaveLength(2);
});

it("opens the planning link, overrides a match and does not recast a shared loan from a member's share", async () => {
  const employerPolicy = {
    kind: "matching",
    basis: "gross-pay",
    schemeMinimumRateBasisPoints: 0,
    tiers: [
      { employeeRateUpToBasisPoints: 1000, matchRatioBasisPoints: 10000 },
    ],
  };
  changes = {
    household: {
      ...initial.household,
      activeScope: { kind: "member", memberId: "p1" },
    },
    householdAccounts: [
      ...initial.householdAccounts.filter((a) => a.id !== "home"),
      {
        id: "home",
        ownership: { kind: "shared", shares: [{ memberId: "p1", share: 0.5 }] },
      },
    ],
    employmentPayReferences: [{ ...pay, employerPolicy }],
  };
  const previous = location.href;
  try {
    history.replaceState(null, "", "#monthly-saving");
    render(<SavingPanel input={savingsForecast()} />);
    await screen.findByText(/Using the salary’s employer/);
    click("Compare a one-off deposit from available cash");
    click("Override salary match policy");
    change(/Employer match on extra/, 25);
    click("Compare at Jun 2027");
    await screen.findByText("No matching account");
    expect(screen.getByText(/£1,250 added/)).toBeInTheDocument();
    expect(screen.queryByText("Mortgage · Loan")).toBeNull();
  } finally {
    history.replaceState(null, "", previous);
  }
});

it("opens and reveals the taxable-fund planning link", async () => {
  const previous = location.href;
  try {
    history.replaceState(null, "", "#taxable-funds");
    render(<SavingPanel input={savingsForecast()} />);
    const section = await screen.findByText(
      "Compare a taxable fund with ISA withdrawals",
    );
    expect(section.closest("details")).toHaveAttribute("open");
    fireEvent.click(
      screen.getByText("Compare monthly savings and one-off deposits"),
    );
    expect(
      screen
        .getByText("Compare monthly savings and one-off deposits")
        .closest("details"),
    ).not.toHaveAttribute("open");
  } finally {
    history.replaceState(null, "", previous);
  }
});

it("keeps the surviving tier's input and saves only its rates", async () => {
  const original = {
    ...savingsInput().scenario,
    tiers: [
      { employeeRateUpToBasisPoints: 500, matchRatioBasisPoints: 10000 },
      { employeeRateUpToBasisPoints: 1000, matchRatioBasisPoints: 5000 },
    ],
  };
  changes = { savingScenarios: [original] };
  open();
  await screen.findByLabelText("Scenario name");
  expect(screen.getByText("Save scenario")).toBeDisabled();
  const [, second] = screen.getAllByLabelText(/Up to/);
  const [firstRemove] = screen.getAllByText("Remove");
  if (!second || !firstRemove) throw new Error("Expected two match tiers");
  fireEvent.change(second, { target: { value: "12" } });
  fireEvent.click(firstRemove);
  expect(screen.getByLabelText(/Up to/)).toBe(second);
  expect(screen.getByLabelText(/Match \(%/)).toHaveValue(50);
  click("Save scenario");
  await screen.findByText("Scenario saved.");
  expect(screen.getByLabelText(/Up to/)).toBe(second);
  expect(save).toHaveBeenCalledWith({
    previous: original,
    localDatasetId: "local",
    scenario: {
      ...original,
      tiers: [
        { employeeRateUpToBasisPoints: 1200, matchRatioBasisPoints: 5000 },
      ],
    },
  });
});

it("uses dated pay and checks shared loan limits against scheduled payments", async () => {
  const shared = {
    kind: "shared",
    shares: [
      { memberId: "p2", share: 0.4 },
      { memberId: "p1", share: 0.6 },
    ],
  };
  const mortgageTerms = {
    ...loan.mortgageTerms,
    overpaymentAllowance: { amount: 100, chargeRate: 0.05 },
  };
  changes = {
    householdAccounts: initial.householdAccounts.map((a) =>
      a.id === "home" || a.id === "cash" ? { ...a, ownership: shared } : a,
    ),
    accountDetails: [{ ...initial.accountDetails[0], mortgageTerms }],
    currentSalaryHistory: [
      {
        id: "salary",
        person: "p1",
        employmentId: "role",
        currency: "GBP",
        effectiveStart: "2026-01-01",
        payFrequency: "annual",
        amountKind: "annualSalary",
        grossPay: 60000,
      },
    ],
  };
  open();
  await screen.findByLabelText("Scenario name");
  change(/Market fall/, 0);
  change(/Target retirement/, "2027-03");
  click("Compare monthly savings");
  await screen.findByText(/Check early repayment charges/);
  expect(screen.getByText(/First year uses dated salary/)).toBeInTheDocument();
  click("Compare a one-off deposit from available cash");
  click("Compare at Jun 2027");
  await screen.findByText("Above penalty-free allowance");
});

it("lets a member supply missing salary details and shows when spending first falls short", async () => {
  changes = {
    employmentPayReferences: [
      { ...pay, annualGrossSalary: null, annualRecordedGrossPay: 0 },
    ],
    taxEstimate: undefined,
  };
  const input = savingsForecast();
  input.facts.annualSpending = 120000;
  render(<SavingPanel input={input} />);
  click("Compare monthly savings and one-off deposits");
  await screen.findByText(/Monthly comparisons need/);
  click("Compare a one-off deposit from available cash");
  expect(screen.getByText(/Compare at/)).toBeDisabled();
  change(/Gross salary/, 60000);
  click("Compare at Jun 2027");
  expect((await screen.findAllByText(/First gap/)).length).toBeGreaterThan(0);
});

it("reserves the selected member’s planned cash ISA deposits in both comparisons", async () => {
  const input = savingsForecast();
  const extraAccounts = ["mine", "theirs"].map(
    (id) =>
      ({
        id,
        name: id,
        provider: "Bank",
        liquidity: "liquid",
        expectedAnnualReturn: 0,
        balance: 0,
        assetType: "cash",
        taxWrapper: "isa",
      }) as const,
  );
  input.facts.accounts = [...input.facts.accounts, ...extraAccounts];
  changes = {
    householdAccounts: [
      ...initial.householdAccounts,
      { id: "mine", ownership: { kind: "personal", memberId: "p1" } },
      { id: "theirs", ownership: { kind: "personal", memberId: "p2" } },
    ],
  };
  input.facts.plannedFlows = extraAccounts.map(({ id }) => ({
    date: "2027-02-01",
    amount: 500,
    accountId: id,
    label: "Deposit",
  }));
  render(<SavingPanel input={input} />);
  click("Compare monthly savings and one-off deposits");
  await screen.findByLabelText("Scenario name");
  change(/ISA paid/, 19500);
  click("Compare monthly savings");
  await screen.findByText(/ISA allowance exceeded/);
  click("Compare a one-off deposit from available cash");
  change(/Other ISA subscriptions/, 19500);
  change(/Extra gross sacrifice/, 700);
  expect(screen.getByText(/ISA headroom £0/)).toBeInTheDocument();
  click("Compare at Jun 2027");
  await screen.findByText("ISA allowance exceeded");
});
