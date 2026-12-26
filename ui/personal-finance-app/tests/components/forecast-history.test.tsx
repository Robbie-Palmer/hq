import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ForecastHistory } from "../../components/forecast-history";
import {
  type AdoptedBalanceReconciliation,
  AdoptedDecisionForecastRecordSchema,
} from "../../domain/decisionRecord";

let balances: AdoptedBalanceReconciliation[] = [];

vi.mock("../../components/asset-tracker-provider", () => ({
  useAssetTracker: () => ({
    reconcileAdoptedForecast: () => ({ balances }),
  }),
}));

function forecast() {
  return AdoptedDecisionForecastRecordSchema.parse({
    id: "legacy",
    kind: "adopted-forecast",
    title: "Earlier",
    adoptedAt: "2026-01-01T00:00:00.000Z",
    calculationVersion: "v1",
    selectedDecisions: [{ id: "trip", name: "Trip" }],
    undecidedDecisions: [],
    planningCases: [],
    commitments: [],
    assumptionSets: [],
    reservePreference: { coverageMonths: 3 },
    rates: [],
    actions: [],
    sourceBalances: [
      {
        accountId: "a",
        accountName: "Simple",
        date: "2026-01-01",
        currency: "GBP",
        balance: 100,
      },
    ],
    balanceCheckpoints: [
      {
        date: "2030-01-01",
        accounts: [
          {
            accountId: "a",
            accountName: "Simple",
            currency: "GBP",
            expectedBalance: 120,
          },
        ],
      },
    ],
  });
}

describe("Forecast history", () => {
  beforeEach(() =>
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    ),
  );
  afterEach(() => {
    balances = [];
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it("shows the latest same-day comparisons and a cash preview without editing the plan", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-05-10T12:00:00Z"));
    balances = [
      "2026-02-01",
      "2026-03-01",
      "2026-04-01",
      "2026-05-01",
      "2026-06-01",
    ].map((checkpointDate, i) => {
      const variance = i === 4 ? null : -(i + 1) * 100;
      return {
        checkpointDate,
        accountId: "a",
        accountName: "Simple",
        currency: "GBP",
        expectedBalance: 1000,
        observedAt: variance == null ? null : checkpointDate,
        observedBalance: variance == null ? null : 1000 + variance,
        variance,
        cashResidual: variance ?? undefined,
      };
    });
    const saved = {
      ...forecast(),
      fiProjection: {
        target: 200,
        through: "2030-01-01",
        expectedDate: "2029-04-01",
      },
    };
    render(<ForecastHistory forecasts={[saved]} />);
    expect(screen.getByLabelText("Cash forecast adjustment")).toHaveTextContent(
      "Balance on 1 Jun 2026",
    );
    expect(screen.getByText("If the trend continues")).toBeVisible();
    expect(screen.getByText(/Across 4 same-day checks/)).toHaveTextContent(
      "£250 below forecast",
    );
    expect(
      screen.getByLabelText("Projected FI date by forecast adoption date"),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Saved forecasts and dated account balances"),
    ).toBeInTheDocument();
    expect(screen.getByText(/Current household FI projection/)).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Household FI date at each review" }),
    ).toBeVisible();
    expect(saved.fiProjection.expectedDate).toBe("2029-04-01");
  });
  it("switches accounts without carrying over errors or cash suggestions", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-05-10T12:00:00Z"));
    const saved = forecast();
    saved.balanceCheckpoints[0]?.accounts.push({
      accountId: "b",
      accountName: "Reserve",
      currency: "GBP",
      expectedBalance: 500,
    });
    balances = ["2026-02-01", "2026-03-01", "2026-04-01"].map(
      (checkpointDate) => ({
        accountId: "a",
        accountName: "Simple",
        currency: "GBP",
        checkpointDate,
        expectedBalance: 100,
        observedAt: checkpointDate,
        observedBalance: 150,
        variance: 50,
      }),
    );
    balances.push({
      accountId: "b",
      accountName: "Reserve",
      currency: "GBP",
      checkpointDate: "2026-06-01",
      expectedBalance: 500,
      observedAt: null,
      observedBalance: null,
      variance: null,
    });
    render(
      <ForecastHistory
        forecasts={[
          {
            ...saved,
            fiProjection: {
              target: null,
              through: "2030-01-01",
              expectedDate: null,
            },
          },
        ]}
      />,
    );
    expect(screen.getByText("No FI target")).toBeVisible();
    expect(screen.getByText(/Every check was above plan/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Forecast account"), {
      target: { value: "b" },
    });
    expect(
      screen.queryByText(/How close were your forecasts/),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Record this balance on/)).toHaveTextContent(
      "1 Jun 2026",
    );
    expect(
      screen.queryByLabelText("Cash forecast adjustment"),
    ).not.toBeInTheDocument();
  });
  it("distinguishes a missing FI result from a target outside the reviewed horizon", () => {
    const original = forecast();
    const revised = {
      ...original,
      id: "revised",
      title: "Later",
      adoptedAt: "2026-02-01T00:00:00.000Z",
      calculationVersion: "v2",
      fiProjection: { through: "2030-01-01", target: 200, expectedDate: null },
    };
    render(<ForecastHistory forecasts={[original, revised]} />);
    expect(screen.getByText("FI date not recorded")).toBeInTheDocument();
    expect(screen.getByText(/Not reached by 2030-01-01/)).toBeInTheDocument();
    expect(screen.getByText(/Model changed to v2/)).toBeInTheDocument();
  });
});
