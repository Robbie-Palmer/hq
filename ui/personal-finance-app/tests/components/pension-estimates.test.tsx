import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type AssetTrackerContextValue,
  useAssetTracker,
} from "../../components/asset-tracker-provider";
import { PensionTrials } from "../../components/pension-estimates";
import type { Household } from "../../domain/household";

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: vi.fn(),
}));
const saved = {
  startDate: "2062-04-01",
  annualNet: 9300,
  asOfDate: "2026-01-01",
  source: "DWP",
};
const household: Household = {
  id: "home",
  activeScope: { kind: "household" },
  members: [
    {
      id: "a",
      displayName: "Alex",
      birthMonth: "1994-04",
      statePension: saved,
    },
    { id: "b", displayName: "Sam", birthMonth: "1996-01" },
  ],
};
function setup(changes: Record<string, unknown> = {}) {
  vi.mocked(useAssetTracker).mockReturnValue({
    household,
    baseCurrency: "GBP",
    localDatasetId: "workspace",
    employmentPayReferences: [
      { id: "b", annualTakeHome: 42000, jurisdiction: "wales" },
    ],
    pensionEvidence: () => [
      {
        memberId: "b",
        asOfDate: "2026-12-01",
        startDate: "2064-01-01",
        ageMonths: 816,
        qualifyingYears: 6,
        years: [],
      },
    ],
    ...changes,
  } as unknown as AssetTrackerContextValue);
}
function select(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 1));
  setup();
});
afterEach(() => vi.useRealTimers());

it("tests later and reduced payments without taxing or editing the saved net forecast", () => {
  render(<PensionTrials />);
  expect(screen.getByText("Alex · Saved forecast")).toBeVisible();
  expect(screen.getByText("Sam · Provisional estimate")).toBeVisible();
  expect(screen.getAllByText(/£9,300.00 a year/)).toHaveLength(2);
  expect(screen.getByText(/rates for Wales/)).toBeVisible();
  select("Earliest payment", "70");
  expect(screen.getByText("From 2064-04")).toBeVisible();
  select("Earliest payment", "72");
  select("Payment retained", "50");
  expect(screen.getByText("From 2066-04")).toBeVisible();
  expect(screen.getByText("From 2068-01")).toBeVisible();
  expect(screen.getByText(/£4,650.00 a year/)).toBeVisible();
  expect(
    screen.getAllByText(/42 NI years, including 36 projected/),
  ).toHaveLength(2);
  select("Earliest payment", "");
  select("Payment retained", "0");
  expect(screen.getByLabelText("Earliest payment")).toBeDisabled();
  expect(screen.getAllByText(/£0.00 a year/)).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Reset payments" }));
  expect(screen.getAllByText(/£9,300.00 a year/)).toHaveLength(2);
  expect(saved.annualNet).toBe(9300);
});

it("recalculates the tax on provisional pay and excludes future years when work stops", () => {
  render(<PensionTrials />);
  const income = screen.getByLabelText(/Sam · other taxable/);
  expect(screen.getAllByText(/£12,547.60 a year/)).toHaveLength(2);
  fireEvent.change(income, { target: { value: "20000" } });
  expect(screen.getAllByText(/£10,038.08 a year/)).toHaveLength(2);
  expect(screen.getAllByText(/£2,509.52 extra Income Tax/)).toHaveLength(2);
  select("Payment retained", "50");
  expect(screen.getByText(/£5,019.04 a year/)).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.getAllByText(/6 NI years, including 0 projected/)).toHaveLength(
    2,
  );
  expect(screen.getAllByText(/£0.00 a year/)).toHaveLength(2);
});

it("hides an invalid trial amount and clears it on a workspace switch", () => {
  const view = render(<PensionTrials />);
  const income = screen.getByLabelText(/Sam · other taxable/);
  for (const value of ["-1", "0.005", "10000001", ""]) {
    fireEvent.change(income, { target: { value } });
    expect(screen.getByRole("alert")).toHaveTextContent("Enter an amount");
    expect(screen.queryByText(/£12,547.60 a year/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/£9,300.00 a year/)).toHaveLength(2);
  }
  setup({ localDatasetId: "another" });
  view.rerender(<PensionTrials />);
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.getByLabelText(/Sam · other taxable/)).toHaveValue(0);
});

it("keeps a fixed personal forecast usable without a birth month and respects member scope", () => {
  setup({
    household: {
      ...household,
      activeScope: { kind: "member", memberId: "a" },
      members: household.members.map((p) => ({ ...p, birthMonth: undefined })),
    },
  });
  render(<PensionTrials />);
  expect(screen.getByLabelText("Earliest payment")).toBeDisabled();
  expect(screen.getByText(/Add a birth month for everyone/)).toBeVisible();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.queryByText(/Sam/)).not.toBeInTheDocument();
  expect(screen.queryByText(/weekly rate/)).not.toBeInTheDocument();
});

it("labels the default tax region and does not project work without pay", () => {
  setup({ employmentPayReferences: [] });
  render(<PensionTrials />);
  expect(
    screen.getByText(/England and Northern Ireland \(assumed\)/),
  ).toBeVisible();
  expect(screen.getAllByText(/6 NI years, including 0 projected/)).toHaveLength(
    2,
  );
});

it("hides the comparison outside GBP", () => {
  setup({ baseCurrency: "USD" });
  const { container } = render(<PensionTrials />);
  expect(container).toBeEmptyDOMElement();
});
