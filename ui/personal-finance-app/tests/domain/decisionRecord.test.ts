import { describe, expect, it } from "vitest";
import {
  AssetTrackerDataSchema,
  applyAddDecisionInterpretation,
  applyAdoptDecisionForecast,
  applyCreateDecisionRecord,
  applyRecordActualCashFlow,
  applyRecordDecisionObservation,
  applyRecordTransfer,
  applyRevisitAdoptedDecision,
  buildAdoptDecisionForecastInput,
  buildRepository,
  type DecisionScenarioComparison,
  reconcileAdoptedDecisionForecast,
  reconcileDecisionRecord,
} from "@/personal-finance-app/domain";

import {
  cashReview,
  forecastHistory,
  latestPosition,
  reviewAccuracy,
} from "../../domain/forecastHistory";

const recordedAt = "2026-10-17T12:00:00.000Z";

function decisionInput() {
  return {
    question: "Should we invest the cash reserve?",
    decisionDate: "2026-10-17",
    selectedScenario: { id: "invest", label: "Invest £10,000" },
    rationale: "The emergency fund remains above six months of spending.",
    action: "Invest £10,000 in the household index fund.",
    forecast: {
      calculationVersion: "portfolio-forecast-v3",
      lineage: [
        {
          id: "cash-balance",
          kind: "financial-fact" as const,
          label: "Cash balance",
          value: "£30,000",
          source: "Bank statement 2026-10",
          validAt: "2026-10-17",
        },
        {
          id: "return-rate",
          kind: "rate" as const,
          label: "Expected return",
          value: "5% nominal",
          source: "Household planning policy",
          validAt: "2026-10-17",
          version: "2026.2",
        },
        {
          id: "isa-rule",
          kind: "tax-rule" as const,
          label: "ISA allowance",
          value: "£20,000",
          source: "HMRC ISA guidance",
          validAt: "2026-10-17",
          version: "2026-27",
        },
        {
          id: "contribution-assumption",
          kind: "assumption" as const,
          label: "Contributions",
          value: "£500 monthly",
          source: "Household plan",
          validAt: "2026-10-17",
        },
      ],
      checkpoints: [
        {
          id: "year-one",
          label: "Portfolio after one year",
          dueDate: "2027-10-17",
          expectedAmount: 16_650,
          currency: "GBP" as const,
        },
      ],
    },
  };
}

describe("decision records", () => {
  it("keeps the frozen forecast when reality and a correction are appended", () => {
    const empty = AssetTrackerDataSchema.parse({ accounts: [], snapshots: [] });
    const created = applyCreateDecisionRecord(
      empty,
      decisionInput(),
      recordedAt,
    );
    const decision = created.decisionRecords?.[0];
    if (decision?.kind !== "tracked")
      throw new Error("Expected tracked decision");
    const originalForecast = structuredClone(decision.forecast);

    const observed = applyRecordDecisionObservation(
      created,
      {
        decisionId: decision.id,
        checkpointId: "year-one",
        actualAmount: 15_300,
        note: "Markets fell and one contribution was missed.",
        divergenceSources: [
          {
            kind: "changed-assumption",
            label: "Market return",
            impactAmount: -850,
          },
          {
            kind: "changed-reality",
            label: "Missed contribution",
            impactAmount: -500,
          },
        ],
      },
      "2027-10-18T08:00:00.000Z",
    );
    const corrected = applyAddDecisionInterpretation(
      observed,
      {
        decisionId: decision.id,
        reason: "The contribution plan was entered incorrectly.",
        revisedRationale:
          "Investing remained affordable with £400 monthly contributions.",
        assumptionChanges: [
          {
            label: "Monthly contribution",
            previousValue: "£500",
            revisedValue: "£400",
          },
        ],
      },
      "2027-10-18T09:00:00.000Z",
    );
    const saved = buildRepository(corrected).decisionRecords[0];
    if (saved?.kind !== "tracked") throw new Error("Expected tracked decision");

    expect(saved.forecast).toEqual(originalForecast);
    expect(saved.observations).toHaveLength(1);
    expect(saved.interpretations).toHaveLength(1);
    expect(reconcileDecisionRecord(saved)[0]).toMatchObject({
      variance: -1_350,
      largestDivergenceSources: [
        { kind: "changed-assumption", impactAmount: -850 },
        { kind: "changed-reality", impactAmount: -500 },
      ],
    });
  });

  it("rejects a second observation for the same checkpoint", () => {
    const empty = AssetTrackerDataSchema.parse({ accounts: [], snapshots: [] });
    const created = applyCreateDecisionRecord(
      empty,
      decisionInput(),
      recordedAt,
    );
    const decision = created.decisionRecords?.[0];
    if (decision?.kind !== "tracked")
      throw new Error("Expected tracked decision");
    const observed = applyRecordDecisionObservation(
      created,
      {
        decisionId: decision.id,
        checkpointId: "year-one",
        actualAmount: 16_000,
        note: "First observation",
        divergenceSources: [],
      },
      "2027-10-18T08:00:00.000Z",
    );

    expect(() =>
      applyRecordDecisionObservation(
        observed,
        {
          decisionId: decision.id,
          checkpointId: "year-one",
          actualAmount: 16_100,
          note: "Replacement observation",
          divergenceSources: [],
        },
        "2027-10-19T08:00:00.000Z",
      ),
    ).toThrow(/already has an observation/);
  });

  it("adopts differently structured planning cases through the same forecast schema", () => {
    const data = liveForecastData();
    const repository = buildRepository(data);
    const home = buildAdoptDecisionForecastInput(
      repository,
      liveComparison({
        decisionId: "renovation",
        actionKind: "payment",
        actionDate: "2026-06-01",
        actionAmount: 8_000,
        planningCaseId: "home-plan",
      }),
      {
        title: "Kitchen renovation live forecast",
        calculationVersion: "decision-scenario-v1",
        reserveMonths: 6,
      },
    );
    const travel = buildAdoptDecisionForecastInput(
      repository,
      liveComparison({
        decisionId: "travel-break",
        actionKind: "receipt",
        actionDate: "2026-09-01",
        actionAmount: 2_000,
        planningCaseId: "travel-plan",
      }),
      {
        title: "Extended travel live forecast",
        calculationVersion: "decision-scenario-v1",
        reserveMonths: null,
      },
    );

    expect(home.planningCases).toEqual([
      { id: "home-plan", name: "Improve the house" },
    ]);
    expect(travel.planningCases).toEqual([
      { id: "travel-plan", name: "Time away" },
    ]);
    expect(home.actions[0]).toMatchObject({ kind: "payment" });
    expect(travel.actions[0]).toMatchObject({ kind: "receipt" });
    expect(home).toMatchObject({
      commitments: [{ id: "council-tax", name: "Council tax" }],
      reservePreference: { coverageMonths: 6 },
      assumptionSets: [
        {
          incomeAssumptionIds: ["bonus"],
          expenditureAssumptionIds: ["energy"],
        },
      ],
    });
  });

  it("counts a matched checkpoint once, excluding late observations and hindsight", () => {
    expect(
      reviewAccuracy(
        [
          { date: "2026-05-01", values: { original: 5, observed: 4 } },
          {
            date: "2026-06-01",
            values: { original: 8, revised: 7, later: 6, observed: 6 },
          },
          { date: "2026-07-01", values: { revised: 10 } },
          { date: "2026-07-03", values: { observed: 25 } },
        ],
        [
          { id: "original", adopted: "2026-04-01" },
          { id: "revised", adopted: "2026-05-15" },
          { id: "later", adopted: "2026-06-01" },
        ],
      ),
    ).toEqual({ count: 2, below: 2, above: 0, mean: -1 });
  });
  it("does not fall back to a replaced plan when checkpoint days change", () => {
    const lines = [
      { id: "original", adopted: "2026-04-01" },
      { id: "replacement", adopted: "2026-05-15" },
    ];
    expect(
      reviewAccuracy(
        [
          { date: "2026-06-01", values: { original: 100, observed: 20 } },
          { date: "2026-06-15", values: { replacement: 50, observed: 52 } },
        ],
        lines,
      ),
    ).toEqual({ count: 1, below: 0, above: 1, mean: 2 });
  });

  it.each([null, "2026-07-01"])(
    "freezes the FI result %s and dates late observations separately",
    (expectedDate) => {
      const data = liveForecastData();
      const comparison = liveComparison({
        decisionId: "renovation",
        actionKind: "payment",
        actionDate: "2026-06-01",
        actionAmount: 8000,
        planningCaseId: "home-plan",
      });
      comparison.fiTarget = 12000;
      comparison.goalDates.expected = expectedDate;
      const input = buildAdoptDecisionForecastInput(
        buildRepository(data),
        comparison,
        { title: "Forecast", calculationVersion: "v1", reserveMonths: 6 },
      );
      const adopted = applyAdoptDecisionForecast(data, input, recordedAt);
      const forecast = AssetTrackerDataSchema.parse(
        adopted,
      ).decisionRecords?.find((r) => r.kind === "adopted-forecast");
      if (!forecast) throw new Error("Missing forecast");
      expect(forecast.fiProjection).toEqual({
        expectedDate,
        through: "2026-07-01",
        target: 12000,
      });
      const latest = {
        ...forecast,
        id: "new",
        adoptedAt: "2026-11-01T12:00:00.000Z",
        calculationVersion: "v2",
      };
      const repository = buildRepository({
        ...data,
        snapshots: [{ accountId: "cash", date: "2026-07-03", balance: 10000 }],
      });
      const history = () =>
        forecastHistory([latest, forecast], "cash", (f) =>
          reconcileAdoptedDecisionForecast(f, repository),
        );
      const late = reconcileAdoptedDecisionForecast(
        { ...forecast, adoptedAt: "2026-04-17T12:00:00.000Z" },
        repository,
      );
      expect(late.balances[0]).toMatchObject({
        observedAt: "2026-07-03",
        variance: null,
      });
      expect(latestPosition(late)?.variance).toBeNull();
      expect(history()).toEqual(history());
      expect(history()?.lines.map((l) => l.version)).toEqual(["v1", "v2"]);
      expect(history()?.missing).toBe(0);
      const early = { ...forecast, adoptedAt: "2026-04-17T12:00:00Z" };
      const overdue = forecastHistory(
        [early, { ...early, id: "duplicate" }],
        "cash",
        (f) => reconcileAdoptedDecisionForecast(f, repository),
        "2026-07-02",
      );
      expect(overdue?.missing).toBe(1);
      expect(overdue?.data).toEqual([
        { date: "2026-07-01", values: { forecast0: 12000, forecast1: 12000 } },
      ]);
      expect(history()?.data).toEqual([
        { date: "2026-07-01", values: { forecast0: 12000, forecast1: 12000 } },
        { date: "2026-07-03", values: { observed: 10000 } },
      ]);
    },
  );
  it("replays the saved monthly checks and separates recurring cash changes from one-off movements", () => {
    const { data, adopted, forecast, dates } = monthlyForecast();
    const today = "2026-05-10";
    const inspect = (errors: number[], late = false) => {
      const repository = buildRepository({
        ...adopted,
        capitalFlows: [
          {
            accountId: "cash",
            date: "2026-03-10",
            amount: 1000,
            kind: "personalSaving",
          },
        ],
        snapshots: [
          ...data.snapshots,
          ...errors.map((e, i) => ({
            accountId: "cash",
            date: i === 1 && late ? "2026-03-02" : (dates[i] ?? ""),
            balance: 12000 + e + (i >= 2 ? 1000 : 0),
          })),
        ],
      });
      const history = forecastHistory(
        [forecast],
        "cash",
        (f) => reconcileAdoptedDecisionForecast(f, repository),
        today,
      );
      if (!history) throw new Error("Missing review");
      return { missing: history.missing, ...cashReview(history.review, today) };
    };
    expect(inspect([0, -28, -59, -89])).toMatchObject({
      missing: 0,
      next: "2026-06-01",
      suggestion: {
        monthly: -30,
        preview: {
          expected: 12000,
          rebased: 12911,
          adjusted: expect.closeTo(12880.45, 2),
        },
      },
    });
    expect(inspect([0, 28, 59, 89]).suggestion?.monthly).toBe(30);
    expect(inspect([-100, -100, -100, -100]).suggestion).toBeUndefined();
    expect(inspect([0, -28, 59, -89]).suggestion).toBeUndefined();
    expect(inspect([0, -28, -59, -89], true)).toEqual({
      missing: 1,
      next: "2026-06-01",
    });
  });

  it("does not count missing dates on a superseded monthly schedule", () => {
    const { forecast, adopted } = monthlyForecast();
    const replacement = {
      ...forecast,
      id: "revised",
      adoptedAt: "2026-02-15T12:00:00Z",
      balanceCheckpoints: forecast.balanceCheckpoints.map((c) => ({
        ...c,
        date: `${c.date.slice(0, 8)}15`,
      })),
    };
    const history = forecastHistory(
      [replacement, forecast],
      "cash",
      (f) => reconcileAdoptedDecisionForecast(f, buildRepository(adopted)),
      "2026-03-10",
    );
    expect(history?.missing).toBe(1);
  });

  it("reconciles instalments and refunds on their actual dates before suggesting cash changes", () => {
    const { adopted, forecast, dates } = monthlyForecast();
    const payments = [...dates.slice(0, 4), "2026-05-05"];
    const paid = payments.reduce(
      (data, date) =>
        applyRecordActualCashFlow(
          data,
          {
            futureCashFlowId: "renovation",
            stageId: "main",
            date,
            amount: 100,
            direction: "payment",
          },
          "2026-05-10",
        ),
      adopted,
    );
    const refunded = applyRecordActualCashFlow(
      paid,
      {
        futureCashFlowId: "renovation",
        stageId: "main",
        date: "2026-03-15",
        amount: 25,
        direction: "refund",
      },
      "2026-05-10",
    );
    const { balances } = reconcileAdoptedDecisionForecast(
      forecast,
      buildRepository({
        ...refunded,
        snapshots: [
          ...refunded.snapshots,
          ...dates.slice(0, 4).map((date, i) => ({
            accountId: "cash",
            date,
            balance: 12000 - 100 * (i + 1) + (i >= 2 ? 25 : 0),
          })),
        ],
      }),
    );
    expect(balances.slice(0, 4).map((b) => b.cashResidual)).toEqual([
      0, 0, 0, 0,
    ]);
    expect(cashReview(balances, "2026-05-10").suggestion).toBeUndefined();
  });

  it("converts each payment at its own rate and ignores later payments", () => {
    const { adopted, forecast } = monthlyForecast();
    const paid = ["2026-02-01", "2026-03-01", "2026-04-01"].reduce(
      (data, date) =>
        applyRecordActualCashFlow(
          data,
          {
            futureCashFlowId: "renovation",
            stageId: "main",
            date,
            amount: 100,
            direction: "payment",
          },
          "2026-05-10",
        ),
      adopted,
    );
    const repository = buildRepository({
      ...paid,
      snapshots: [
        ...paid.snapshots,
        { accountId: "cash", date: "2026-03-01", balance: 11850 },
      ],
      exchangeRateObservations: ["2026-02-01", "2026-03-01"].map((date, i) => ({
        id: `rate-${date}`,
        fromCurrency: "USD" as const,
        toCurrency: "GBP" as const,
        rate: i === 0 ? 0.8 : 0.7,
        validAt: date,
        acceptedAt: `${date}T00:00:00Z`,
        source: { kind: "manual" as const, id: "test-entry" },
      })),
    });
    const { balances } = reconcileAdoptedDecisionForecast(
      {
        ...forecast,
        actions: forecast.actions.map((action) => ({
          ...action,
          currency: "USD" as const,
        })),
      },
      repository,
    );
    expect(balances[1]?.cashResidual).toBe(0);
  });

  it("retains the observed variance but withholds cash advice without an opening balance", () => {
    const { adopted, forecast, dates } = monthlyForecast();
    const { balances } = reconcileAdoptedDecisionForecast(
      {
        ...forecast,
        sourceBalances: forecast.sourceBalances.map((b) => ({
          ...b,
          accountId: "other",
        })),
      },
      buildRepository({
        ...adopted,
        snapshots: dates.slice(0, 4).map((date, i) => ({
          accountId: "cash",
          date,
          balance: 12000 + (i + 1) * 100,
        })),
        capitalFlows: dates.slice(0, 4).map((date) => ({
          accountId: "cash",
          date,
          amount: 100,
          kind: "personalSaving" as const,
        })),
      }),
    );
    expect(balances[3]?.variance).toBe(400);
    expect(balances[3]?.cashResidual).toBeUndefined();
    expect(cashReview(balances, "2026-05-10").suggestion).toBeUndefined();
  });

  it("resumes cash checks after a transfer and ignores other accounts' movements", () => {
    const { forecast, adopted, dates } = monthlyForecast();
    const cash = adopted.accounts[0];
    if (!cash) throw new Error("Missing cash account");
    adopted.accounts.push({ ...cash, id: "savings", name: "Savings" });
    const moved = applyRecordTransfer(
      applyRecordTransfer(adopted, {
        date: "2026-02-14",
        fromAccountId: "cash",
        toAccountId: "savings",
        amount: 100,
      }),
      { date: "2026-03-15", toAccountId: "savings", amount: 50 },
    );
    const { balances } = reconcileAdoptedDecisionForecast(
      forecast,
      buildRepository({
        ...moved,
        snapshots: [
          ...moved.snapshots,
          ...dates.map((date) => ({ accountId: "cash", date, balance: 12000 })),
        ],
      }),
    );
    expect(balances[0]?.cashResidual).toBe(0);
    expect(balances[1]?.cashResidual).toBeUndefined();
    expect(balances[2]?.cashResidual).toBe(0);
  });

  it.each(["outgoing", "incoming"])(
    "keeps recorded %s transfers out of cash trend suggestions",
    (direction) => {
      const { forecast, adopted, dates } = monthlyForecast();
      const cash = adopted.accounts[0];
      if (!cash) throw new Error("Missing cash account");
      adopted.accounts.push({ ...cash, id: "savings", name: "Savings" });
      const moved = dates.slice(0, 4).reduce(
        (data, date) =>
          applyRecordTransfer(data, {
            date,
            amount: 100,
            fromAccountId: direction === "outgoing" ? "cash" : "savings",
            toAccountId: direction === "outgoing" ? "savings" : "cash",
          }),
        adopted,
      );
      const { balances } = reconcileAdoptedDecisionForecast(
        forecast,
        buildRepository(moved),
      );
      expect(balances[3]?.observedBalance).toBe(
        direction === "outgoing" ? 19600 : 20400,
      );
      expect(cashReview(balances, "2026-05-10")).toEqual({
        next: "2026-06-01",
      });
      expect(balances[3]?.cashResidual).toBeUndefined();
    },
  );

  it("reconciles actual cash flows and balances without changing the adopted forecast", () => {
    const data = liveForecastData();
    const input = buildAdoptDecisionForecastInput(
      buildRepository(data),
      liveComparison({
        decisionId: "renovation",
        actionKind: "payment",
        actionDate: "2026-06-01",
        actionAmount: 8_000,
        planningCaseId: "home-plan",
      }),
      {
        title: "Kitchen renovation live forecast",
        calculationVersion: "decision-scenario-v1",
        reserveMonths: 6,
      },
    );
    const adopted = applyAdoptDecisionForecast(
      data,
      input,
      "2026-04-17T12:00:00.000Z",
    );
    const forecast = adopted.decisionRecords?.find(
      (record) => record.kind === "adopted-forecast",
    );
    if (forecast?.kind !== "adopted-forecast") {
      throw new Error("Expected an adopted forecast");
    }
    const frozen = structuredClone(forecast);
    const observed = AssetTrackerDataSchema.parse({
      ...adopted,
      settings: {
        ...adopted.settings,
        baseCurrency: "USD",
        valuationMaxAgeDays: 365,
      },
      exchangeRateObservations: [
        {
          id: "gbp-usd-after-adoption",
          fromCurrency: "GBP",
          toCurrency: "USD",
          rate: 2,
          validAt: "2026-01-01",
          acceptedAt: "2026-01-01T12:00:00Z",
          source: { kind: "manual", id: "test-entry" },
        },
      ],
      snapshots: [
        ...adopted.snapshots,
        { accountId: "cash", date: "2026-07-01", balance: 13_400 },
      ],
      capitalFlows: [
        ...adopted.capitalFlows,
        {
          accountId: "cash",
          date: "2026-05-01",
          amount: 1_000,
          kind: "personalSaving",
        },
      ],
      futureCashFlows: adopted.futureCashFlows.map((record) =>
        record.id === "renovation"
          ? {
              ...record,
              stages: record.stages.map((stage) => ({
                ...stage,
                actuals: [
                  {
                    id: "renovation-paid",
                    date: "2026-06-08",
                    amount: 8_500,
                    direction: "payment" as const,
                  },
                ],
              })),
            }
          : record,
      ),
      forecastAssumptionSets: [
        {
          ...adopted.forecastAssumptionSets[0],
          status: "superseded" as const,
        },
        {
          ...adopted.forecastAssumptionSets[0],
          id: "household-v2",
          version: 2,
          status: "active" as const,
          supersedesId: "household-v1",
          assumptions: adopted.forecastAssumptionSets[0]?.assumptions.map(
            (assumption) => ({
              ...assumption,
              id: `${assumption.id}-v2`,
            }),
          ),
        },
      ],
    });
    const reconciliation = reconcileAdoptedDecisionForecast(
      forecast,
      buildRepository(observed),
    );

    expect(forecast).toEqual(frozen);
    const cash = reconciliation.balances[0];
    if (!cash) throw new Error("Missing cash checkpoint");
    const other = {
      ...cash,
      accountId: "savings",
      accountName: "Savings",
      variance: -200,
      expectedBalance: 500,
      observedBalance: 300,
    };
    const position = (observedAt: string) =>
      latestPosition({
        ...reconciliation,
        balances: [...reconciliation.balances, { ...other, observedAt }],
      });
    expect(position("2026-07-01")).toMatchObject({
      variance: 1200,
      observedCount: 2,
      largest: { accountId: "cash" },
    });
    expect(position("2026-07-03")).toMatchObject({
      variance: null,
      observedCount: 1,
      missing: [{ accountId: "savings" }],
    });
    expect(reconciliation.balances[0]).toMatchObject({
      currency: "GBP",
      expectedBalance: 12_000,
      observedBalance: 13_400,
      variance: 1_400,
    });
    expect(reconciliation.actions[0]).toMatchObject({
      actualAmount: 8_500,
      amountVariance: 500,
      timingVarianceDays: 7,
    });
    expect(
      new Set(reconciliation.varianceSources.map(({ kind }) => kind)),
    ).toEqual(
      new Set([
        "changed-amount",
        "changed-timing",
        "household-cash-flow",
        "unexplained",
        "revised-assumption",
      ]),
    );
    expect(
      reconciliation.varianceSources.find(
        ({ kind }) => kind === "changed-amount",
      )?.amount,
    ).toBe(500);
    expect(
      reconciliation.varianceSources.find(
        ({ kind }) => kind === "household-cash-flow",
      )?.amount,
    ).toBe(1_000);
    expect(
      reconciliation.varianceSources.find(({ kind }) => kind === "unexplained")
        ?.amount,
    ).toBe(900);
  });

  it("reopens one adopted choice without changing unrelated choices", () => {
    const data = liveForecastData();
    const input = buildAdoptDecisionForecastInput(
      buildRepository(data),
      {
        ...liveComparison({
          decisionId: "renovation",
          actionKind: "payment",
          actionDate: "2026-06-01",
          actionAmount: 8_000,
          planningCaseId: "home-plan",
        }),
        includedDecisionIds: ["renovation", "travel-break"],
        judgments: [
          {
            id: "renovation",
            name: "Renovate the kitchen",
            planningCaseId: "home-plan",
            reversibility: "partly-reversible",
          },
          {
            id: "travel-break",
            name: "Take an extended trip",
            planningCaseId: "travel-plan",
            reversibility: "reversible",
          },
        ],
      },
      {
        title: "Household live forecast",
        calculationVersion: "decision-scenario-v1",
        reserveMonths: 6,
      },
    );
    const adopted = applyAdoptDecisionForecast(data, input, recordedAt);
    const forecast = adopted.decisionRecords?.find(
      (record) => record.kind === "adopted-forecast",
    );
    if (forecast?.kind !== "adopted-forecast") {
      throw new Error("Expected an adopted forecast");
    }
    const revisited = applyRevisitAdoptedDecision(
      adopted,
      {
        forecastId: forecast.id,
        decisionId: "renovation",
        reason: "The contractor quote changed.",
      },
      "2026-02-01T12:00:00.000Z",
    );
    const statuses = new Map(
      revisited.futureCashFlows.flatMap((record) =>
        record.kind === "decision" ? [[record.id, record.status]] : [],
      ),
    );

    expect(statuses.get("renovation")).toBe("considering");
    expect(statuses.get("travel-break")).toBe("selected");
    expect(
      revisited.decisionRecords?.find(({ id }) => id === forecast.id),
    ).toMatchObject({
      reviews: [
        {
          decisionId: "renovation",
          reason: "The contractor quote changed.",
        },
      ],
    });
  });
});

function monthlyForecast() {
  const data = liveForecastData();
  const comparison = liveComparison({
    decisionId: "renovation",
    planningCaseId: "home-plan",
    actionKind: "payment",
    actionDate: "2026-06-01",
    actionAmount: 8000,
  });
  const sample = comparison.timeline[0];
  if (!sample) throw new Error("Missing checkpoint");
  const dates = [
    "2026-02-01",
    "2026-03-01",
    "2026-04-01",
    "2026-05-01",
    "2026-06-01",
    "2026-07-01",
  ];
  const input = buildAdoptDecisionForecastInput(
    buildRepository(data),
    {
      ...comparison,
      timeline: dates.map((date) => ({
        ...sample,
        date,
        isMaterialDate: date === sample.date,
      })),
    },
    {
      title: "Cash review",
      calculationVersion: "v1",
      reserveMonths: 3,
      reviewFrom: "2026-01-17",
    },
  );
  const adopted = applyAdoptDecisionForecast(
    data,
    input,
    "2026-01-17T12:00:00Z",
  );
  const forecast = AssetTrackerDataSchema.parse(adopted).decisionRecords?.find(
    (r) => r.kind === "adopted-forecast",
  );
  if (!forecast) throw new Error("Missing forecast");
  expect(forecast.balanceCheckpoints.map((b) => b.date)).toEqual(dates);
  return { data, adopted, forecast, dates };
}

function liveForecastData() {
  return AssetTrackerDataSchema.parse({
    accounts: [
      {
        id: "cash",
        name: "Current account",
        provider: "Bank",
        currency: "GBP",
        assetType: "cash",
        expectedAnnualReturn: 0.02,
        createdAt: "2025-01-01",
      },
    ],
    snapshots: [{ accountId: "cash", date: "2026-01-01", balance: 20_000 }],
    capitalFlows: [],
    planningCases: [
      { id: "home-plan", name: "Improve the house", labels: ["home"] },
      { id: "travel-plan", name: "Time away", labels: ["travel"] },
    ],
    futureCashFlows: [
      {
        id: "council-tax",
        name: "Council tax",
        kind: "commitment",
        status: "active",
        labels: [],
        currency: "GBP",
        stages: [
          {
            id: "annual-bill",
            direction: "payment",
            fromAccountId: "cash",
            dueDate: "2026-04-01",
            amount: 2_000,
            actuals: [],
          },
        ],
      },
      cashFlowDecision({
        id: "renovation",
        name: "Renovate the kitchen",
        planningCaseId: "home-plan",
        direction: "payment",
      }),
      cashFlowDecision({
        id: "travel-break",
        name: "Take an extended trip",
        planningCaseId: "travel-plan",
        direction: "receipt",
      }),
    ],
    forecastAssumptionSets: [
      {
        id: "household-v1",
        seriesId: "household",
        name: "Household changes",
        version: 1,
        status: "active",
        createdAt: "2026-01-01T12:00:00Z",
        assumptions: [
          {
            id: "bonus",
            name: "Annual bonus",
            kind: "income",
            startDate: "2026-03-01",
            monthlyChange: { minimum: 0, expected: 100, maximum: 200 },
            currency: "GBP",
            ownership: { kind: "personal", memberId: "primary" },
            accountId: "cash",
            source: { kind: "manual" },
          },
          {
            id: "energy",
            name: "Energy price change",
            kind: "expenditure",
            startDate: "2026-03-01",
            monthlyChange: { minimum: 50, expected: 75, maximum: 100 },
            currency: "GBP",
            ownership: { kind: "personal", memberId: "primary" },
            source: { kind: "manual" },
          },
        ],
      },
    ],
  });
}

function cashFlowDecision(input: {
  id: string;
  name: string;
  planningCaseId: string;
  direction: "payment" | "receipt";
}) {
  return {
    id: input.id,
    name: input.name,
    planningCaseId: input.planningCaseId,
    kind: "decision" as const,
    status: "considering" as const,
    labels: [],
    currency: "GBP" as const,
    reversibility: "reversible" as const,
    dependencyIds: [],
    alternativeToIds: [],
    stages: [
      {
        id: "main",
        direction: input.direction,
        ...(input.direction === "payment"
          ? { fromAccountId: "cash" }
          : { toAccountId: "cash" }),
        expectedDate: "2026-06-01",
        minimumAmount: 1_000,
        expectedAmount: 2_000,
        maximumAmount: 3_000,
        actuals: [],
      },
    ],
  };
}

function liveComparison(input: {
  decisionId: string;
  planningCaseId: string;
  actionKind: "payment" | "receipt";
  actionDate: string;
  actionAmount: number;
}): DecisionScenarioComparison {
  const totalAfter =
    20_000 + (input.actionKind === "receipt" ? 1 : -1) * input.actionAmount;
  return {
    requestedDecisionIds: [input.decisionId],
    includedDecisionIds: [input.decisionId],
    includedDependencyIds: [],
    warnings: [],
    materialDates: ["2026-07-01"],
    timeline: [
      {
        date: "2026-07-01",
        isMaterialDate: true,
        baseline: scenarioMetrics(20_000),
        lowCost: scenarioMetrics(totalAfter),
        expected: scenarioMetrics(totalAfter),
        highCost: scenarioMetrics(totalAfter),
        cumulativeEffect: scenarioEffect(totalAfter - 20_000),
        marginalEffect: scenarioEffect(totalAfter - 20_000),
        accountEffects: [
          {
            accountId: "cash",
            accountName: "Current account",
            baselineBalance: 20_000,
            expectedBalance: totalAfter,
            lowCostBalance: totalAfter,
            highCostBalance: totalAfter,
            cumulativeEffect: totalAfter - 20_000,
            marginalEffect: totalAfter - 20_000,
          },
        ],
      },
    ],
    goalDates: {
      baseline: null,
      lowCost: null,
      expected: null,
      highCost: null,
    },
    actions: [
      {
        id: `${input.decisionId}:main`,
        sourceDecisionId: input.decisionId,
        sourceStageId: "main",
        accountId: "cash",
        date: input.actionDate,
        cadence: "once",
        kind: input.actionKind,
        name: input.decisionId,
        accountName: "Current account",
        amount: input.actionAmount,
        currency: "GBP",
        countsAsExpenditure: input.actionKind === "payment",
      },
    ],
    fundingMechanics: [
      {
        id: `${input.decisionId}:main`,
        accountId: "cash",
        decisionName: input.decisionId,
        stageName: "Main",
        accountName: "Current account",
        fundingMethod: "cash",
        liquidity: "cash",
        annualReturn: 0.02,
        accessDelayDays: null,
        currency: "GBP",
        convertsToBaseCurrency: false,
        taxAndFees: "Included",
      },
    ],
    judgments: [
      {
        id: input.decisionId,
        name: input.decisionId,
        planningCaseId: input.planningCaseId,
        reversibility: "reversible",
      },
    ],
  };
}

function scenarioMetrics(total: number) {
  return {
    cashBalance: total,
    liquidBalance: total,
    totalBalance: total,
    cashMonths: 10,
    liquidMonths: 10,
    totalMonths: 10,
    reserveCoverageMonths: 6,
    accountShortfalls: [],
  };
}

function scenarioEffect(total: number) {
  return {
    cash: total,
    liquid: total,
    total,
    cashMonths: 0,
    liquidMonths: 0,
    totalMonths: 0,
  };
}
