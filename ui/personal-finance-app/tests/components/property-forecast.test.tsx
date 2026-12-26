import { fireEvent, render, screen } from "@testing-library/react";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { afterEach, expect, it, vi } from "vitest";
import {
  selectAssetTrackerViews,
  useAssetTracker,
} from "../../components/asset-tracker-provider";
import { PropertyFlows } from "../../components/property-flows";
import { PropertyForecast } from "../../components/property-forecast";
import { PropertyTax } from "../../components/property-tax";
import {
  savedRetirementScenarioInput,
  useSavedRetirementScenarioInput,
} from "../../components/retirement-stress-planner";
import { initialDraft } from "../../components/retirement-stress-planner-model";
import {
  type PropertyPeriod,
  propertyTaxes,
} from "../../domain/propertyForecast";
import { retirementDefaults } from "../../domain/retirementDefaults";
import { completionFlows, lettingFlows } from "../../lib/propertySankey";
import { createAssetTrackerStore } from "../../state/asset-tracker-store";

vi.mock("../../components/asset-tracker-provider", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../components/asset-tracker-provider")
  >()),
  useAssetTracker: vi.fn(),
}));
vi.mock(
  "../../components/retirement-stress-planner",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../components/retirement-stress-planner")
    >()),
    useSavedRetirementScenarioInput: vi.fn(),
  }),
);

afterEach(() => vi.useRealTimers());

function addPropertyForecastFixture(
  tracker: ReturnType<typeof selectAssetTrackerViews>,
  endDate: string,
) {
  const profile = (
    id: string,
    propertyProfile: NonNullable<
      (typeof tracker.accountDetails)[number]["propertyProfile"]
    >,
  ) => {
    const account = tracker.accountDetails.find(
      (candidate) => candidate.id === id,
    );
    if (!account) throw new Error(`Missing ${id}`);
    account.propertyProfile = propertyProfile;
  };
  profile("home", {
    country: "United Kingdom",
    region: "Bristol, England",
    purchasePrice: 285000,
    allowableCosts: 4000,
    receiptId: "nationwide-current",
    expenseId: "nationwide-current",
    history: [
      {
        date: "2023-03-01",
        use: "home",
        rent: 0,
        vacancy: 0,
        management: 0,
        repairs: 0,
        insurance: 0,
      },
    ],
  });
  profile("cardiff-property", {
    country: "United Kingdom",
    region: "Cardiff, Wales",
    purchasePrice: 300000,
    allowableCosts: 5000,
    receiptId: "nationwide-current",
    expenseId: "nationwide-current",
    history: [
      {
        date: "2024-06-01",
        use: "rental",
        rent: 1650,
        vacancy: 4,
        management: 10,
        repairs: 1200,
        insurance: 360,
      },
    ],
  });
  const members = ["alex", "sam"].map((memberId) => ({
    memberId,
    stopDate: "2040-04-01",
    monthlyTakeHome: memberId === "alex" ? 4200 : 2500,
    monthlyPension: 0,
    monthlyLaterIncome: 0,
  }));
  const base = {
    currency: "GBP" as const,
    annualSpending: 48000,
    endDate,
    members,
  };
  const sell = {
    use: "sell" as const,
    rent: 0,
    management: 0,
    vacancy: 0,
    repairs: 0,
    insurance: 0,
    saleFees: 4500,
  };
  const move = {
    id: "move-home",
    kind: "move" as const,
    date: "2027-09-01",
    propertyId: "home",
    mortgageId: "home-mortgage",
    cashId: "nationwide-current",
    fees: 3000,
    tax: 0,
  };
  tracker.householdScenarios = [
    {
      ...base,
      id: "sell-cardiff",
      name: "Sell the Cardiff rental",
      propertyChanges: [
        { ...sell, propertyId: "cardiff-property", date: "2028-02-01" },
      ],
    },
    {
      ...base,
      id: "underwater-sale",
      name: "Sell home in negative equity",
      events: [
        {
          ...move,
          label: "Sell below the mortgage balance",
          salePrice: 145000,
          replacementPrice: 0,
        },
        {
          id: "rent",
          kind: "cost",
          label: "Rent after moving",
          date: move.date,
          through: endDate,
          amount: 1350,
        },
      ],
    },
    {
      ...base,
      id: "let-home",
      name: "Let the former home, then sell",
      events: [
        {
          ...move,
          label: "Keep and let the old home",
          retain: true,
          salePrice: 0,
          replacementPrice: 220000,
          tax: 12000,
        },
      ],
      propertyChanges: [
        {
          propertyId: "home",
          date: move.date,
          use: "rental",
          rent: 1550,
          vacancy: 5,
          management: 10,
          repairs: 1500,
          insurance: 420,
          saleFees: 0,
        },
        { ...sell, propertyId: "home", date: "2033-07-01" },
      ],
    },
  ] satisfies HouseholdScenario[];
}

it("follows the demo from rental income to sale, tax by owner and negative equity", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
  const tracker = selectAssetTrackerViews(createAssetTrackerStore().getState());
  vi.mocked(useAssetTracker, { partial: true }).mockReturnValue(tracker);
  const saved = savedRetirementScenarioInput({
    ...tracker,
    saveRetirementDraft: vi.fn(),
  });
  if (!saved.input) throw new Error(saved.error ?? "Missing retirement plan");
  saved.input.facts.startDate = "2025-04-06";
  addPropertyForecastFixture(tracker, saved.input.endDate);
  vi.mocked(useSavedRetirementScenarioInput).mockReturnValue(saved);
  let periods: PropertyPeriod[] = [];
  render(
    <PropertyForecast>
      {(rows) => {
        periods = rows;
        return (
          <>
            <PropertyTax periods={rows} members={tracker.household.members} />
            <PropertyFlows periods={rows} />
          </>
        );
      }}
    </PropertyForecast>,
  );
  const select = (id: string) =>
    fireEvent.change(screen.getByLabelText("Property scenario"), {
      target: { value: `plan-${id}` },
    });
  const rent = periods.find((period) => period.rental?.rent)?.rental;
  if (!rent)
    throw new Error(document.body.textContent ?? "Missing recorded letting");
  expect(rent.rent).toBe(1584);
  expect(
    lettingFlows(rent).links.find((link) => link.label === "Management")?.value,
  ).toBe(158.4);
  select("sell-cardiff");
  const sold = periods.find((period) => period.sale);
  if (!sold?.sale) throw new Error(document.body.textContent ?? "Missing sale");
  expect(sold.sale.tax).toBeGreaterThan(0);
  const owners = propertyTaxes(periods, sold.year);
  expect(owners).toHaveLength(2);
  expect(owners.reduce((sum, owner) => sum + owner.cgt, 0)).toBeCloseTo(
    sold.sale.tax,
    2,
  );
  expect(propertyTaxes(periods, sold.year, ["sam"])).toEqual(
    owners.filter((owner) => owner.id === "sam"),
  );
  expect(screen.getByLabelText("Property tax year")).toHaveValue("2027-28");
  select("underwater-sale");
  const sale = periods.find((period) => period.sale)?.sale;
  if (!sale) throw new Error(document.body.textContent ?? "Missing move");
  expect(sale.negativeEquity).toBeGreaterThan(0);
  expect(sale.cashRequired).toBeCloseTo(sale.negativeEquity + 3000, 2);
  const links = completionFlows(sale).links;
  const total = (input: boolean) =>
    links
      .filter((link) => (link.target === 0) === input)
      .reduce((sum, link) => sum + link.value, 0);
  expect(total(true)).toBeCloseTo(total(false), 2);
  expect(links.some((link) => link.label === "Cash released")).toBe(false);
  select("let-home");
  expect(periods.find((period) => period.purchase)?.purchase).toMatchObject({
    price: 220000,
    tax: 12000,
    cash: 235000,
  });
  expect(periods.find((period) => period.id === "home")?.date).toBe(
    "2027-09-06",
  );
  expect(
    periods.find((period) => period.id === "home" && period.sale)?.rental
      ?.relief,
  ).toBeGreaterThan(0);
}, 10_000);

it("keeps regular cash flows alone for a household without properties", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
  vi.mocked(useAssetTracker, { partial: true }).mockReturnValue({
    baseCurrency: "GBP",
    accountDetails: [],
    household: {
      id: "household",
      members: [],
      activeScope: { kind: "household" },
    },
    householdScenarios: [],
  });
  vi.mocked(useSavedRetirementScenarioInput).mockClear();
  render(
    <PropertyForecast regular={<p>Own cash flows</p>}>
      {() => null}
    </PropertyForecast>,
  );
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText("Own cash flows")).toBeVisible();
  expect(useSavedRetirementScenarioInput).toHaveBeenCalledWith(false);
});

it("keeps recorded property tax independent of unrelated saved timelines", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
  const tracker = selectAssetTrackerViews(createAssetTrackerStore().getState());
  const saved = savedRetirementScenarioInput({
    ...tracker,
    saveRetirementDraft: vi.fn(),
  });
  if (!saved.input) throw new Error(saved.error ?? "Missing retirement plan");
  saved.input.facts.startDate = "2025-04-06";
  addPropertyForecastFixture(tracker, saved.input.endDate);
  const rental = tracker.accountDetails.find(
    (account) => account.id === "cardiff-property",
  )?.propertyProfile;
  if (!rental) throw new Error("Missing rental profile");
  const history = rental.history[0];
  if (!history) throw new Error("Missing rental history");
  rental.history[0] = {
    ...history,
    rent: 5000,
    vacancy: 0,
    management: 0,
    repairs: 0,
    insurance: 0,
  };
  const unrelated = tracker.householdScenarios[0];
  if (!unrelated) throw new Error("Missing unrelated timeline");
  tracker.householdScenarios[0] = {
    ...unrelated,
    members: unrelated.members.map((member) => ({
      ...member,
      monthlyTakeHome: 100_000,
    })),
  };
  vi.mocked(useAssetTracker, { partial: true }).mockReturnValue(tracker);
  vi.mocked(useSavedRetirementScenarioInput).mockReturnValue(saved);
  let periods: PropertyPeriod[] = [];
  const show = () =>
    render(
      <PropertyForecast>
        {(rows) => {
          periods = rows;
          return null;
        }}
      </PropertyForecast>,
    );
  const incomeTax = () =>
    [...new Set(periods.map((period) => period.year))].reduce(
      (total, year) =>
        total +
        propertyTaxes(periods, year).reduce(
          (tax, owner) => tax + owner.incomeTax,
          0,
        ),
      0,
    );
  const withUnrelatedPlan = show();
  const plannedTax = incomeTax();
  withUnrelatedPlan.unmount();
  tracker.householdScenarios = [];
  show();
  expect(plannedTax).toBeGreaterThan(0);
  expect(plannedTax).toBeCloseTo(incomeTax(), 2);
});

it("opens property forecasts on the latest statement after a saved plan", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
  const tracker = selectAssetTrackerViews(createAssetTrackerStore().getState());
  tracker.valuationDate = "2025-04-06";
  const opening = tracker.valuationDate;
  if (!opening) throw new Error("Missing statement date");
  tracker.retirementDraft = {
    ...initialDraft(retirementDefaults("2020-01-01", 42_000, [])),
    currency: "GBP",
    plannedRetirementDate: "2020-01-01",
  };
  const saved = savedRetirementScenarioInput({
    ...tracker,
    saveRetirementDraft: vi.fn(),
  });
  expect(saved.error).toBeNull();
  expect(saved.input?.facts).toMatchObject({
    startDate: opening,
    plannedRetirementDate: opening,
  });
  if (!saved.input) throw new Error("Missing current retirement input");
  addPropertyForecastFixture(tracker, saved.input.endDate);
  const scenario = tracker.householdScenarios[0];
  if (!scenario) throw new Error("Missing saved property timeline");
  const previousYear = Number(saved.input.endDate.slice(0, 4)) - 1;
  tracker.householdScenarios[0] = {
    ...scenario,
    endDate: `${previousYear}${saved.input.endDate.slice(4)}`,
  };
  vi.mocked(useAssetTracker, { partial: true }).mockReturnValue(tracker);
  vi.mocked(useSavedRetirementScenarioInput).mockReturnValue(saved);
  let periods: PropertyPeriod[] = [];
  render(
    <PropertyForecast>
      {(rows) => {
        periods = rows;
        return null;
      }}
    </PropertyForecast>,
  );
  fireEvent.change(screen.getByLabelText("Property scenario"), {
    target: { value: "plan-sell-cardiff" },
  });
  if (!periods.some((period) => period.sale))
    throw new Error(document.body.textContent ?? "Missing saved sale");
  expect(tracker.householdScenarios[0]?.endDate).not.toBe(saved.input.endDate);
});
