import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextSaving } from "../../components/next-saving";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: (select: (state: unknown) => unknown) =>
    select({ ...initial, ...changes }),
}));
let changes: Record<string, unknown>;
const initial = {
  baseCurrency: "GBP",
  accountDetails: [
    {
      id: "loan",
      assetType: "mortgage",
      name: "Home",
      latestBalance: -100000,
      isOpen: true,
      expectedAnnualReturn: 0.05,
      currency: "GBP",
    },
  ],
  householdAccounts: [
    { id: "loan", ownership: { kind: "personal", memberId: "p" } },
  ],
  household: {
    activeScope: { kind: "household" },
    members: [
      { id: "p", displayName: "Pat" },
      { id: "q", displayName: "Alex" },
    ],
  },
  employmentPayReferences: [
    {
      id: "p",
      annualGrossSalary: 110000,
      displayName: "Pat",
      annualEmployerPension: 4000,
      annualEmployeePension: 7000,
      pensionMethod: "salarySacrifice",
      jurisdiction: "england-and-northern-ireland",
    },
  ],
};
const [pay] = initial.employmentPayReferences;
const [home] = initial.accountDetails;
const set = (label: RegExp, value: number | string) =>
  fireEvent.change(screen.getByLabelText(label), {
    target: { value: String(value) },
  });
async function openTrial() {
  fireEvent.click(screen.getByText("Compare the next contribution"));
  await screen.findByLabelText("Years until withdrawal");
}

describe("Next saving opportunity", () => {
  beforeEach(() => {
    changes = {};
    vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());
  it("checks the terms before attributing employer money or partner capacity", async () => {
    render(<NextSaving />);
    expect(screen.getByText(/Check whether your employer/)).toBeVisible();
    await openTrial();
    expect(screen.getByText("Overpay Home")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Years until withdrawal"), {
      target: { value: "26" },
    });
    expect(screen.getByText(/8.05% annualised/)).toBeVisible();
    expect(screen.getByText(/3.05 percentage points/)).toBeVisible();
    expect(screen.getByText(/Capital Gains Tax £0/)).toBeVisible();
    expect(screen.getByText("ISA benchmark")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Years until withdrawal"), {
      target: { value: "1" },
    });
    expect(screen.getByText(/Pension £1,323 ahead/)).toBeVisible();
    expect(screen.getByText("Overpay Home")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/checked my employer/));
    expect(screen.getByText(/Compare restoring/)).toBeVisible();
    set(/Pension exit tax/, 62);
    expect(screen.getByText("Same value")).toBeVisible();
    set(/Pension exit tax/, 20);
    set(/Match on extra/, 100);
    set(/remaining matchable/, 500);
    expect(screen.getByText(/£1,000 into your pension/)).toBeVisible();
    expect(screen.queryByText("Your ISA")).toBeNull();
    set(/My ISA subscriptions/, 20000);
    fireEvent.click(screen.getByLabelText(/checked ISA payments/));
    set(/Alex’s confirmed/, 2000);
    expect(screen.getByText("Gift for Alex’s ISA")).toBeVisible();
    set(/My ISA subscriptions/, 0);
    expect(screen.queryByText("Gift for Alex’s ISA")).toBeNull();
  });

  it("allows investment losses without allowing a negative contribution", async () => {
    render(<NextSaving />);
    await openTrial();
    set(/Years until withdrawal/, 1);
    const growth = screen.getByLabelText(/Growth after fees/);
    await userEvent.clear(growth);
    await userEvent.type(growth, "-10");
    await userEvent.tab();
    expect(growth).toHaveValue(-10);
    expect(screen.getByText(/Pension £1,134 ahead/)).toBeVisible();
    set(/Growth after fees/, -100);
    expect(screen.getByRole("status")).toHaveTextContent(
      /Check the trial amounts/,
    );
    set(/Extra salary sacrifice/, -500);
    expect(screen.getByLabelText(/Extra salary sacrifice/)).toHaveValue(0);
  });

  it("resets the gift allowance when changing recipients and clears confirmations between people", async () => {
    changes = {
      household: {
        ...initial.household,
        members: [...initial.household.members, { id: "r", displayName: "Jo" }],
      },
      employmentPayReferences: [pay, { ...pay, id: "q", displayName: "Alex" }],
      taxEstimate: {
        taxYear: "2026-27",
        people: [
          { memberId: "p", allowances: { isaContributionsPence: 2000000 } },
        ],
      },
    };
    render(<NextSaving />);
    await openTrial();
    expect(screen.getByLabelText(/My ISA subscriptions/)).toHaveValue(20000);
    fireEvent.click(screen.getByLabelText(/checked ISA payments/));
    set(/Alex’s confirmed/, 3000);
    expect(screen.getByText("Gift for Alex’s ISA")).toBeVisible();
    set(/Gift recipient/, "r");
    expect(screen.getByLabelText(/Jo’s confirmed/)).toHaveValue(0);
    expect(screen.queryByText(/Gift for/)).toBeNull();
    set(/Jo’s confirmed/, 1500);
    expect(screen.getByText("Gift for Jo’s ISA")).toBeVisible();
    fireEvent.click(screen.getByLabelText(/checked my employer/));
    set(/Whose savings/, "q");
    await openTrial();
    expect(screen.getByLabelText(/checked my employer/)).not.toBeChecked();
    expect(screen.getByLabelText(/checked ISA payments/)).not.toBeChecked();
    expect(screen.getByLabelText(/My ISA subscriptions/)).toHaveValue(0);
    expect(screen.queryByText(/Overpay Home/)).toBeNull();
  });
  it("shows the reserve gap first and omits restricted loans and gifts in a member view", async () => {
    changes = {
      household: {
        ...initial.household,
        activeScope: { kind: "member", memberId: "p" },
      },
      accountDetails: [
        {
          ...home,
          mortgageTerms: {
            overpaymentAllowance: { amount: 2000, chargeRate: 0.03 },
            overpayments: [
              { date: "2026-01-10", amount: 1500 },
              { date: "2025-11-30", amount: 1000 },
            ],
          },
        },
        { ...home, id: "foreign", currency: "USD" },
        { ...home, id: "closed", isOpen: false },
        { ...home, id: "credit", latestBalance: 2000 },
        { ...home, id: "other" },
        {
          ...home,
          id: "shared",
          name: "Joint loan",
          assetType: "debt",
          expectedReturnChanges: [{ date: "2026-06-01", rate: 0.07 }],
        },
      ],
      householdAccounts: [
        ...initial.householdAccounts,
        {
          id: "shared",
          ownership: {
            kind: "shared",
            shares: [
              { memberId: "p", share: 0.5 },
              { memberId: "q", share: 0.5 },
            ],
          },
        },
      ],
      emergencyFundAnalysis: {
        policyTargets: [{ months: 6, fundingGap: 500 }],
      },
      currentSalaryHistory: [
        {
          person: "Pat",
          employmentId: "job",
          amountKind: "annualSalary",
          currency: "GBP",
          effectiveStart: "2025-05-01",
          grossPay: 110000,
        },
      ],
    };
    render(<NextSaving />);
    expect(screen.getByText(/6-month reserve · £500 short/)).toBeVisible();
    expect(screen.getByText(/£3,000 above the taper/)).toBeVisible();
    await openTrial();
    expect(screen.queryByText("Overpay Home")).toBeNull();
    expect(screen.getByText("Overpay Joint loan")).toBeVisible();
    set(/Extra salary sacrifice/, 1000);
    expect(screen.getByText("Overpay Home")).toBeVisible();
    expect(screen.getByText(/7.00% interest avoided/)).toBeVisible();
    set(/My ISA subscriptions/, 20000);
    fireEvent.click(screen.getByLabelText(/checked ISA payments/));
    expect(screen.queryByLabelText(/Alex’s confirmed/)).toBeNull();
  });
  it("matches the gross salary rate against pensionable pay until manually overridden", async () => {
    changes = {
      employmentPayReferences: [
        {
          ...pay,
          annualGrossSalary: 60000,
          annualPensionablePayPence: 4000000,
          annualEmployeePension: 3000,
          annualEmployerPension: 2000,
          employeeBasis: "gross-pay",
          employerPolicy: {
            kind: "matching",
            basis: "pensionable-pay",
            schemeMinimumRateBasisPoints: 0,
            tiers: [
              {
                employeeRateUpToBasisPoints: 1000,
                matchRatioBasisPoints: 10000,
              },
            ],
          },
        },
      ],
    };
    render(<NextSaving />);
    expect(screen.getByText(/Compare the extra employer match/)).toBeVisible();
    await openTrial();
    set(/Extra salary sacrifice/, 600);
    expect(screen.getByText(/£400 extra employer contribution/)).toBeVisible();
    expect(screen.getByText(/£1,000 into your pension/)).toBeVisible();
    fireEvent.click(screen.getByLabelText(/checked my employer/));
    expect(screen.getByText(/£600 into your pension/)).toBeVisible();
  });
  it("uses the recorded match unless explicitly overridden and recovers from out-of-range trials", async () => {
    changes = {
      employmentPayReferences: [
        {
          ...pay,
          employerPolicy: {
            kind: "matching",
            basis: "gross-pay",
            schemeMinimumRateBasisPoints: 0,
            tiers: [
              {
                employeeRateUpToBasisPoints: 1000,
                matchRatioBasisPoints: 10000,
              },
            ],
          },
        },
      ],
    };
    render(<NextSaving />);
    expect(screen.getByText(/Compare the extra employer match/)).toBeVisible();
    await openTrial();
    fireEvent.click(screen.getByLabelText(/checked my employer/));
    set(/Extra salary sacrifice/, 110000);
    expect(screen.getByRole("status")).toHaveTextContent(
      /Check the trial amounts/,
    );
    fireEvent.click(screen.getByText("Reset suggested amount"));
    set(/Pension exit tax/, 90);
    set(/Dividend yield/, 3);
    fireEvent.click(screen.getByLabelText(/Prioritise investments/));
    fireEvent.click(screen.getByLabelText(/checked ISA payments/));
    expect(screen.getByText(/Your ISA leads/)).toBeVisible();
    expect(screen.getAllByText(/Pension .* behind/)).toHaveLength(2);
    set(/Growth after fees/, 100);
    set(/Years until withdrawal/, 60);
    expect(screen.getByRole("status")).toHaveTextContent(
      /Reduce the growth rate/,
    );
    set(/Years until withdrawal/, 1);
    expect(screen.getByText("ISA")).toBeVisible();
    set(/Extra salary sacrifice/, 55000);
    expect(
      screen.getByText(/exceeds the modelled pension allowance/),
    ).toBeVisible();
  });
  it.each([
    [100000, "At the taper threshold"],
    [99000, "£1,000 below the taper"],
  ] as const)(
    "labels dated pay of £%i against the taper",
    (grossPay, label) => {
      changes = {
        employmentPayReferences: [{ ...pay, annualEmployeePension: 0 }],
        currentSalaryHistory: [
          {
            person: "Pat",
            employmentId: "job",
            amountKind: "annualSalary",
            currency: "GBP",
            effectiveStart: "2025-05-01",
            grossPay,
          },
        ],
        taxPosition: {
          profiles: [
            {
              memberId: "p",
              residence: "full-year-uk",
              nationalInsuranceCategory: "A",
              isCompanyDirector: false,
              hasTaxableBenefits: false,
            },
          ],
        },
      };
      render(<NextSaving />);
      expect(screen.getByText(label)).toBeVisible();
    },
  );
  it("excludes unavailable regional estimates and prompts for unsupported pay", async () => {
    changes = {
      employmentPayReferences: [
        {
          ...pay,
          jurisdiction: "scotland",
          annualGrossSalary: null,
          annualRecordedGrossPay: 85000,
        },
      ],
    };
    const { rerender } = render(<NextSaving />);
    await openTrial();
    expect(screen.getByText(/Fund tax unavailable/)).toBeVisible();
    fireEvent.click(screen.getByLabelText(/Prioritise investments/));
    expect(screen.getByText(/No option fits/)).toBeVisible();
    changes.taxPosition = {
      profiles: [{ memberId: "p", flexiblyAccessedPension: true }],
    };
    rerender(<NextSaving />);
    expect(screen.getByText(/after flexible access/)).toBeVisible();
    changes.taxPosition = {
      profiles: [{ memberId: "p", residence: "non-uk" }],
    };
    rerender(<NextSaving />);
    expect(screen.getByText(/needs a UK salary/)).toBeVisible();
    changes.baseCurrency = "USD";
    rerender(<NextSaving />);
    expect(screen.getByText(/select GBP/)).toBeVisible();
  });
});
