import { exchangeRateObservations } from "personal-finance-contracts/demo-household";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDurableAssetTrackerApi } from "../../api/durable-assettracker";
import { balanceReviewKey } from "../../domain/assetTrackerCommands";
import { buildRepository } from "../../domain/assetTrackerRepository";
import { linkFundTaxes } from "../../domain/equityFunds";
import { valuePortfolioAtDate } from "../../domain/portfolioValuation";
import { withdrawalComparison } from "../../domain/withdrawalComparison";
import { plan } from "../fixtures/retirementRisk";

const householdId = "30000000-0000-4000-8000-000000000001";
const openingBalanceCases = [
  { name: "a positive opening balance", openingBalance: 1250.5 },
  { name: "an explicit zero opening balance", openingBalance: 0 },
];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
    status,
  });
}

function durableService() {
  let revision = 0;
  const accounts: Array<Record<string, unknown>> = [];
  const members: Array<{
    id: string;
    displayName: string;
    birthMonth?: string;
  }> = [{ id: "primary", displayName: "Me" }];
  const balances: Array<Record<string, unknown>> = [];
  const capitalFlows: Array<Record<string, unknown>> = [];
  const hmrcLabels: Array<Record<string, unknown>> = [];
  const hmrcObservations: Array<Record<string, unknown>> = [];
  const income: Array<Record<string, unknown>> = [];
  const recurringFlows: Array<Record<string, unknown>> = [];
  const salary: Array<Record<string, unknown>> = [];
  const transfers: Array<Record<string, unknown>> = [];
  let jobMoveScenarios: unknown[] = [];
  let householdScenarios: unknown[] = [];
  let savingScenarios: unknown[] = [];
  let fundScenarios: unknown[] = [];
  let cashFlowPlanning = { futureCashFlows: [], planningCases: [] };
  let forecastAssumptionSets: Array<Record<string, unknown>> = [];
  const spendingBaselines: Array<Record<string, unknown>> = [];
  const emergencyFundPlans: Array<Record<string, unknown>> = [];
  const settings: Record<string, unknown> = {
    baseCurrency: "GBP",
    expectedAnnualInflation: 0.025,
    targetIsReal: false,
    targetNetWorth: null,
    valuationMaxAgeDays: 7,
    version: 1,
    withdrawalRate: 0.04,
  };
  const householdRoot = `/api/v1/households/${householdId}`;
  const accountURL = `${householdRoot}/accounts`;
  function snapshot(snapshotRevision = revision) {
    const meta = { revision: snapshotRevision, role: "owner" };
    return {
      accounts: { ...meta, accounts, members },
      balances: { ...meta, balances },
      capitalFlows: { ...meta, flows: capitalFlows },
      hmrc: { ...meta, labels: hmrcLabels, observations: hmrcObservations },
      income: { ...meta, income },
      planning: {
        revision: snapshotRevision,
        decisionRecords: [],
        mortgageScenarios: [],
        foreignExchangeDecisions: [],
        jobMoveScenarios,
        ...cashFlowPlanning,
        householdScenarios,
        savingScenarios,
        fundScenarios,
        emergencyFundPlans,
        forecastAssumptionSets,
        spendingBaselines,
      },
      recurringFlows: { ...meta, recurringFlows },
      revision: snapshotRevision,
      salary: { ...meta, records: salary },
      settings: { ...meta, settings },
      transfers: { ...meta, transfers },
    };
  }
  const readHandlers = new Map<string, () => Response>([
    [
      "/api/v1/households",
      () =>
        jsonResponse({
          households: [
            { householdId, name: "My household", revision, role: "owner" },
          ],
        }),
    ],
    [`${householdRoot}/projection`, () => jsonResponse(snapshot())],
  ]);
  const fetcher = vi.fn(
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: This in-memory HTTP fixture keeps its state transitions in one route dispatcher.
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const balanceMatch = url.match(
        new RegExp(
          `${householdRoot}/accounts/([^/]+)/balances/(\\d{4}-\\d{2}-\\d{2})$`,
        ),
      );
      const accountHistoryMatch = url.match(
        new RegExp(`${accountURL}/([^/]+)/history$`),
      );
      if (accountHistoryMatch && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as {
          balances: Array<Record<string, unknown>>;
          capitalFlows: Array<Record<string, unknown>>;
          capitalFlowKind: string;
          expectedRevision: number;
        };
        if (body.expectedRevision !== revision) return jsonResponse({}, 409);
        const accountId = decodeURIComponent(accountHistoryMatch[1] ?? "");
        balances.push(
          ...body.balances.map((balance) => ({
            ...balance,
            accountId,
            recordId: crypto.randomUUID(),
          })),
        );
        capitalFlows.push(
          ...body.capitalFlows.map((flow) => ({
            ...flow,
            accountId,
            kind: body.capitalFlowKind,
            recordId: crypto.randomUUID(),
          })),
        );
        revision += 1;
        return jsonResponse({ revision });
      }
      if (url === `${householdRoot}/balance-history` && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as {
          balances: Array<Record<string, unknown>>;
          importId: string;
        };
        balances.splice(0, balances.length, ...body.balances);
        revision += 1;
        return jsonResponse({ importId: body.importId, revision });
      }
      if (url === `${householdRoot}/planning` && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as {
          expectedRevision: number;
          householdScenarios?: unknown[];
          jobMoveScenarios?: unknown[];
          savingScenarios?: unknown[];
          fundScenarios?: unknown[];
          cashFlowPlanning?: typeof cashFlowPlanning;
          reserveVersions?: typeof emergencyFundPlans;
          forecastAssumptionSets?: typeof forecastAssumptionSets;
          spendingBaseline?: (typeof spendingBaselines)[number];
        };
        if (body.expectedRevision !== revision) {
          return jsonResponse(
            { error: { message: "The household changed since it was loaded" } },
            409,
          );
        }
        if (body.jobMoveScenarios) jobMoveScenarios = body.jobMoveScenarios;
        if (body.savingScenarios) savingScenarios = body.savingScenarios;
        if (body.fundScenarios) fundScenarios = body.fundScenarios;
        if (body.householdScenarios)
          householdScenarios = body.householdScenarios;
        if (body.cashFlowPlanning) cashFlowPlanning = body.cashFlowPlanning;
        if (body.forecastAssumptionSets)
          forecastAssumptionSets = body.forecastAssumptionSets;
        if (body.spendingBaseline) {
          const prior = spendingBaselines.find(
            ({ id }) => id === body.spendingBaseline?.supersedesId,
          );
          if (prior) prior.status = "superseded";
          spendingBaselines.push(body.spendingBaseline);
        }
        for (const plan of body.reserveVersions ?? []) {
          const prior = emergencyFundPlans.find(
            ({ id }) => id === plan.supersedesId,
          );
          if (prior) prior.status = "superseded";
          emergencyFundPlans.push(plan);
        }
        revision += 1;
        return jsonResponse({ revision });
      }
      if (balanceMatch && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        balances.push({
          accountId: balanceMatch[1],
          balance: body.balance,
          date: balanceMatch[2],
          recordId: body.recordId,
        });
        revision += 1;
        return jsonResponse({ revision }, 201);
      }
      if (balanceMatch && method === "DELETE") {
        const index = balances.findIndex(
          (balance) =>
            balance.accountId === balanceMatch[1] &&
            balance.date === balanceMatch[2],
        );
        if (index >= 0) balances.splice(index, 1);
        revision += 1;
        return jsonResponse({ revision });
      }
      const balanceHistoryMatch = url.match(
        new RegExp(`${householdRoot}/accounts/([^/]+)/balances$`),
      );
      if (balanceHistoryMatch && method === "DELETE") {
        const accountId = balanceHistoryMatch[1];
        for (let index = balances.length - 1; index >= 0; index -= 1) {
          if (balances[index]?.accountId === accountId)
            balances.splice(index, 1);
        }
        revision += 1;
        return jsonResponse({ revision });
      }
      if (url === `${householdRoot}/capital-flow-history` && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as {
          flows: Array<Record<string, unknown>>;
        };
        capitalFlows.splice(0, capitalFlows.length, ...body.flows);
        revision += 1;
        return jsonResponse({ revision });
      }
      if (url === `${householdRoot}/hmrc-imports` && method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          labels: Record<string, string>;
          rows: Array<Record<string, unknown>>;
        };
        for (const [index, row] of body.rows.entries()) {
          hmrcObservations.push({
            ...row,
            acceptedAt: "2026-12-01T12:00:00.000Z",
            id: `hmrc-observation-${index}`,
          });
          const reference = String(row.payeReference);
          const label = body.labels[reference];
          if (label) {
            hmrcLabels.push({
              id: `hmrc-label-${index}`,
              label,
              memberId: row.memberId,
              payeReference: reference,
              recordedAt: "2026-12-01T12:00:00.000Z",
              source: "manual",
              taxYear: row.taxYear,
            });
          }
        }
        revision += 1;
        return jsonResponse({ revision }, 201);
      }
      if (url === `${householdRoot}/income-history` && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as {
          importId: string;
          income: Array<Record<string, unknown>>;
        };
        const { memberId, mode } = body as { memberId?: string; mode?: string };
        const dates = new Set(body.income.map((row) => row.date));
        const keep = income.filter(
          (row) =>
            (row.memberId ?? "primary") !== (memberId ?? "primary") ||
            (mode === "merge" && !dates.has(row.date)),
        );
        income.splice(
          0,
          income.length,
          ...keep,
          ...body.income.map((row) => ({ ...row, memberId })),
        );
        revision += 1;
        return jsonResponse({ importId: body.importId, revision });
      }
      if (url === `${householdRoot}/salary-history` && method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          records: Array<Record<string, unknown>>;
        };
        salary.push(...body.records);
        revision += 1;
        return jsonResponse({ revision }, 201);
      }
      if (url === `${householdRoot}/settings` && method === "PUT") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        Object.assign(settings, body, { version: 1 });
        delete settings.expectedRevision;
        revision += 1;
        return jsonResponse({ revision });
      }
      if (url === `${householdRoot}/transfers` && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        transfers.push({
          currency: "GBP",
          fromAccountId: null,
          toAccountId: null,
          conversionProvider: null,
          receivedAmount: null,
          receivedCurrency: null,
          ...body,
        });
        revision += 1;
        return jsonResponse({ revision, transferId: body.transferId }, 201);
      }
      if (
        method === "POST" &&
        (url === accountURL || url === `${accountURL}/with-opening-balance`)
      ) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        accounts.push({
          accountId: body.accountId,
          assetType: body.assetType,
          closedOn: null,
          currency: body.currency,
          expectedAnnualReturn: body.expectedAnnualReturn,
          linkedAccountId: body.linkedAccountId,
          taxWrapper: body.taxWrapper,
          liquidity: body.liquidity,
          mortgageTerms: body.mortgageTerms,
          name: body.name,
          openedOn: body.openedOn,
          ownership: body.ownership,
          provider: body.provider,
          version: 1,
        });
        if (body.openingBalance != null) {
          balances.push({
            accountId: body.accountId,
            balance: body.openingBalance,
            recordId: crypto.randomUUID(),
            date: body.openedOn,
          });
        }
        revision += 1;
        return jsonResponse({ accountId: body.accountId, revision }, 201);
      }
      const closeAccountMatch = url.match(
        new RegExp(`${householdRoot}/accounts/([^/]+)/close$`),
      );
      if (url.endsWith("/assumptions") && method === "PATCH") {
        const accountId = decodeURIComponent(url.split("/").at(-2) ?? "");
        const account = accounts.find(
          (candidate) => candidate.accountId === accountId,
        );
        if (!account) return jsonResponse({}, 404);
        const body = JSON.parse(String(init?.body)) as {
          taxWrapper?: string | null;
          liquidity?: string;
          mortgageTerms?: Record<string, unknown>;
          ownership?: unknown;
          returnChange?: { effectiveFrom: string; rate: number };
        };
        if ("taxWrapper" in body) account.taxWrapper = body.taxWrapper;
        if (body.liquidity) account.liquidity = body.liquidity;
        if (body.mortgageTerms) account.mortgageTerms = body.mortgageTerms;
        if (body.ownership) account.ownership = body.ownership;
        if (body.returnChange) {
          account.expectedReturnChanges = [
            {
              date: body.returnChange.effectiveFrom,
              rate: body.returnChange.rate,
            },
          ];
        }
        revision += 1;
        return jsonResponse({ accountId, revision });
      }
      if (
        url.startsWith(`${householdRoot}/planning-members/`) &&
        method === "PUT"
      ) {
        const id = decodeURIComponent(url.split("/").at(-1) ?? "");
        const body = JSON.parse(String(init?.body)) as {
          action: string;
          displayName: string;
        };
        if (body.action === "rename") {
          const person = members.find((candidate) => candidate.id === id);
          if (!person) return jsonResponse({}, 404);
          person.displayName = body.displayName;
        } else {
          members.push({ id, displayName: body.displayName });
        }
        revision += 1;
        return jsonResponse(
          { memberId: id, revision },
          body.action === "rename" ? 200 : 201,
        );
      }
      if (closeAccountMatch && method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          closedOn: string;
        };
        const account = accounts.find(
          (candidate) => candidate.accountId === closeAccountMatch[1],
        );
        if (account == null) {
          return jsonResponse(
            { error: { message: "Account was not found" } },
            404,
          );
        }
        account.closedOn = body.closedOn;
        revision += 1;
        return jsonResponse({ accountId: account.accountId, revision });
      }
      if (url === `${householdRoot}/recurring-flows` && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const { expectedRevision: _, ...flow } = body;
        recurringFlows.push({ ...flow, version: 1 });
        revision += 1;
        return jsonResponse({ flowId: body.flowId, revision, version: 1 }, 201);
      }
      if (url === `${householdRoot}/transfer-batches` && method === "POST") {
        const body = JSON.parse(String(init?.body));
        for (const transfer of body.transfers)
          transfers.push({
            currency: "GBP",
            fromAccountId: null,
            toAccountId: null,
            conversionProvider: null,
            receivedAmount: null,
            receivedCurrency: null,
            flowId: body.flowId,
            ...transfer,
          });
        return jsonResponse({ revision: ++revision });
      }
      if (
        url.startsWith(`${householdRoot}/recurring-flows/`) &&
        method === "DELETE"
      ) {
        recurringFlows.splice(0);
        return jsonResponse({ revision: ++revision });
      }
      const read = readHandlers.get(url);
      if (method === "GET" && read) return read();
      return jsonResponse(
        { error: { message: `Unexpected request: ${method} ${url}` } },
        500,
      );
    },
  );
  return {
    accounts,
    balances,
    capitalFlows,
    fetcher,
    hmrcLabels,
    members,
    hmrcObservations,
    income,
    recurringFlows,
    salary,
    settings,
    snapshot,
    transfers,
  };
}

describe("createDurableAssetTrackerApi", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("saves one person's income through the API without replacing another's same date", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    await api.addHouseholdMember({ displayName: "Taylor" });
    const date = "2026-01-31";
    await api.importIncomeHistory({ income: [{ date, amount: 1000 }] });
    await api.importIncomeHistory({
      income: [{ date, amount: 500 }],
      ownership: { kind: "personal", memberId: "taylor" },
    });
    const { data } = await createDurableAssetTrackerApi(
      "private",
      service.fetcher,
    ).load();
    expect(data.incomeHistory).toMatchObject([
      { date, amount: 1000 },
      { date, amount: 500, memberId: "taylor" },
    ]);
  });

  it("loads forecast assumption versions and the spending baseline in a fresh client", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    await api.createForecastAssumptionSet({ name: "Plans" });
    const withInput = await api.addForecastAssumption({
      setId: "plans-v1",
      name: "Annual insurance",
      kind: "expenditure",
      startDate: "2026-01-01",
      currency: "GBP",
      source: { kind: "manual" },
      monthlyChange: { minimum: 30, expected: 40, maximum: 50 },
      ownership: { kind: "personal", memberId: "primary" },
    });
    expect(withInput.forecastAssumptionSets[0]?.assumptions).toHaveLength(1);
    const withVersion = await api.versionForecastAssumptionSet({
      id: "plans-v1",
    });
    const newAssumption = withVersion.forecastAssumptionSets.find(
      ({ id }) => id === "plans-v2",
    )?.assumptions[0];
    if (!newAssumption) throw new Error("Expected the copied assumption");
    await api.deleteForecastAssumption({
      setId: "plans-v2",
      assumptionId: newAssumption.id,
    });
    await api.saveSpendingBaseline({
      effectiveDate: "2026-01-01",
      currency: "GBP",
      annualEssentialSpending: 12000,
      annualDiscretionarySpending: 2000,
      annualDebtCashFlow: 500,
      source: { kind: "manual" },
      ownership: { kind: "personal", memberId: "primary" },
    });
    const { data } = await createDurableAssetTrackerApi(
      "private",
      service.fetcher,
    ).load();
    expect(data.forecastAssumptionSets).toMatchObject([
      {
        id: "plans-v1",
        status: "superseded",
        assumptions: [{ name: "Annual insurance" }],
      },
      { id: "plans-v2", status: "active", assumptions: [] },
    ]);
    expect(data.spendingBaselines).toMatchObject([
      { annualEssentialSpending: 12000, version: 1 },
    ]);
  });

  it("persists monthly comparisons without changing actual flows or balances", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    const original = await api.load();
    const saving = {
      id: "trial",
      name: "Match",
      memberId: "primary",
      annualExtra: 2000,
      startDate: "2027-01-01",
      retirementDate: "2040-01-01",
      allowanceDate: "2026-11-12",
      isaUsed: 1220,
      shockPercent: 25,
      tiers: [
        { employeeRateUpToBasisPoints: 800, matchRatioBasisPoints: 5000 },
      ],
    };
    const fund = {
      id: "gia",
      accountId: "global",
      name: "Index fund",
      memberId: "primary",
      date: "2026-09-20",
      isin: "GB00BD3RZ582",
      jurisdiction: "england-and-northern-ireland",
      fund: "uk-accumulation",
      rules: "reviewed",
      amount: 12345.67,
      pooledCost: 5000,
      isa: 2000,
      pay: 47000,
      totalReturn: 0.05,
      incomeYield: 0,
      dividends: 100,
      interest: 200,
      gains: 0,
      workingYears: 10,
      retirementYears: 30,
      retirementIncome: 60000,
      draw: 5000,
      firstRoom: 1000,
      laterRoom: 2000,
      exemptOnly: true,
    } as const;
    const holdingA = { ...fund, amount: 6000, pooledCost: 1000 };
    const holdingB = {
      ...fund,
      id: "second",
      isin: "GB00B3X7QG63",
      amount: 4000,
      pooledCost: 4000,
    };
    await api.saveFundScenarios({
      localDatasetId: householdId,
      memberId: "primary",
      previous: [],
      scenarios: [holdingA, holdingB],
    });
    await api.saveSavingScenario({
      localDatasetId: householdId,
      scenario: saving,
    });
    const second = createDurableAssetTrackerApi("private", service.fetcher);
    const { data } = await second.load();
    expect(data.savingScenarios).toEqual([saving]);
    expect(data.fundScenarios).toEqual([holdingA, holdingB]);
    const trial = {
      ...plan,
      annualSpending: 120000,
      retirementDate: plan.startDate,
      endDate: "2027-01-01",
      accounts: [
        {
          id: "global",
          name: "Global",
          balance: 10000,
          kind: "taxable" as const,
          annualRealReturn: 0,
          feeRate: 0,
          taxRate: 0.2,
          accessibleFrom: plan.startDate,
        },
      ],
      withdrawalOrder: ["global"],
    };
    const tracker = {
      fundScenarios: data.fundScenarios,
      accountDetails: [
        {
          id: "global",
          isOpen: true,
          currency: "GBP",
          assetType: "stocks",
          taxWrapper: "taxable",
        },
      ],
      householdAccounts: [
        { id: "global", ownership: { kind: "personal", memberId: "primary" } },
      ],
    } as const;
    const linked = linkFundTaxes(tracker, trial);
    expect(linked.accounts).toHaveLength(1);
    expect(linked.accounts[0]?.fundTax?.positions).toMatchObject([
      { amountPence: 600000, pooledCostPence: 100000 },
      { amountPence: 400000, pooledCostPence: 400000 },
    ]);
    const forecast = withdrawalComparison(linked, {
      people: [],
      ownership: {},
    });
    expect(forecast.rows).toMatchObject([
      { gross: 10000, tax: 480, net: 9520 },
    ]);
    expect(forecast.shortfall?.shortfall).toBeCloseTo(480);
    expect(linkFundTaxes({ ...tracker, householdAccounts: [] }, trial)).toEqual(
      trial,
    );
    expect(trial.accounts[0]?.taxRate).toBe(0.2);
    await second.saveFundScenarios({
      localDatasetId: householdId,
      memberId: "primary",
      previous: [holdingA, holdingB],
      scenarios: [],
    });
    expect(data.snapshots).toEqual(original.data.snapshots);
    expect(data.recurringFlows).toEqual(original.data.recurringFlows);
    await second.saveSavingScenario({
      localDatasetId: householdId,
      previous: saving,
    });
    await expect(
      api.saveSavingScenario({ localDatasetId: householdId, previous: saving }),
    ).rejects.toThrow("household changed");
    expect((await api.load()).data.savingScenarios).toEqual([]);
  });

  it("saves, reopens and removes a scenario without changing household balances", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    const original = await api.load();
    const saved = {
      id: "test",
      currency: "GBP" as const,
      name: "Together",
      optimiser: {
        monthlyBudget: 600,
        reserveMonths: 4,
        essentialMonthly: 950,
        minimumSuccess: 90,
      },
      events: [
        {
          kind: "cost" as const,
          id: "care",
          label: "Childcare",
          date: "2029-06-01",
          through: "2033-08-01",
          amount: 500,
        },
      ],
      annualSpending: 12000,
      endDate: "2050-01-01",
      members: [
        {
          memberId: "primary",
          stopDate: "2035-01-01",
          monthlyTakeHome: 1000,
          monthlyPension: 0,
          monthlyLaterIncome: 0,
        },
      ],
    };
    await api.saveHouseholdScenario({
      localDatasetId: householdId,
      scenario: saved,
    });
    const second = createDurableAssetTrackerApi("private", service.fetcher);
    const after = await second.load();
    expect(after.data.householdScenarios).toEqual([saved]);
    expect(after.data.snapshots).toEqual(original.data.snapshots);
    await second.saveHouseholdScenario({
      localDatasetId: householdId,
      previous: saved,
    });
    await expect(
      api.saveHouseholdScenario({
        localDatasetId: householdId,
        previous: saved,
      }),
    ).rejects.toThrow("household changed");
    expect((await api.load()).data.householdScenarios).toEqual([]);
  });

  it("reloads server-owned planning records and rejects a stale browser's changes", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    await api.createAccount({
      assetType: "cash",
      currency: "GBP",
      name: "Savings",
      expectedAnnualReturn: 0,
      openingDate: "2026-01-01",
      provider: "Example Bank",
    });
    const staleBrowser = createDurableAssetTrackerApi(
      "private",
      service.fetcher,
    );
    await staleBrowser.load();
    await api.createPlanningCase({ name: "Holiday" });
    const data = await api.addCommitment({
      name: "Tickets",
      planningCaseId: "holiday",
      currency: "GBP",
      stages: [
        { amount: 100, dueDate: "2099-01-01", fromAccountId: "savings" },
      ],
    });
    const [flow] = data.futureCashFlows;
    if (!flow?.stages[0]) throw new Error("Expected a saved commitment");
    await api.recordActualCashFlow({
      futureCashFlowId: flow.id,
      stageId: flow.stages[0].id,
      date: "2026-01-01",
      amount: 60,
      direction: "payment",
    });
    await expect(
      staleBrowser.createPlanningCase({ name: "Duplicate edit" }),
    ).rejects.toThrow("household changed");
    const reloaded = createDurableAssetTrackerApi("private", service.fetcher);
    expect((await reloaded.load()).data).toMatchObject({
      futureCashFlows: [
        {
          name: "Tickets",
          planningCaseId: "holiday",
          stages: [{ actuals: [{ amount: 60 }] }],
        },
      ],
      planningCases: [{ id: "holiday" }],
    });
    await reloaded.deleteFutureCashFlow({ id: flow.id });
    expect((await api.load()).data.futureCashFlows).toEqual([]);
  });

  it("loads the remote household without reading or overwriting the old browser snapshot", async () => {
    const service = durableService();
    const oldSnapshot = "{invalid legacy data";
    window.localStorage.setItem("assettracker:data:v1", oldSnapshot);
    const getItem = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("Browser storage is unavailable");
      });
    const api = createDurableAssetTrackerApi("private", service.fetcher);

    const result = await api.load().finally(() => getItem.mockRestore());

    expect(result.persisted).toBe(true);
    expect(result.data).toMatchObject({
      accounts: [],
      household: { id: householdId },
      salaryHistory: [],
      snapshots: [],
    });
    expect(window.localStorage.getItem("assettracker:data:v1")).toBe(
      oldSnapshot,
    );
    expect(
      service.fetcher.mock.calls.map(([url, init]) => [
        String(url),
        init?.method ?? "GET",
      ]),
    ).toEqual([
      ["/api/v1/households", "GET"],
      [`/api/v1/households/${householdId}/projection`, "GET"],
    ]);
  });

  it.each([
    { path: "balances.revision", section: { revision: 0 } },
    { path: "balances.role", section: { role: "unknown" } },
    {
      path: "balances.balances.0.recordId",
      section: {
        balances: [{ accountId: "cash", date: "2026-01-01", balance: 100 }],
      },
    },
  ])(
    "rejects invalid $path without replacing the loaded revision",
    async ({ path, section }) => {
      const service = durableService();
      const api = createDurableAssetTrackerApi("private", service.fetcher);
      await api.load();
      const body = service.snapshot(1);
      service.fetcher.mockResolvedValueOnce(
        jsonResponse({
          ...body,
          balances: { ...body.balances, ...section },
        }),
      );

      await expect(api.load()).rejects.toThrow(
        `Invalid household data at ${path}.`,
      );
      const data = await api.createPlanningCase({ name: "Holiday" });
      expect(data.planningCases).toMatchObject([{ id: "holiday" }]);
    },
  );

  it.each(openingBalanceCases)(
    "creates an account with $name in one request",
    async ({ openingBalance }) => {
      const service = durableService();
      const api = createDurableAssetTrackerApi("private", service.fetcher);
      await api.load();
      service.fetcher.mockClear();

      const data = await api.createAccount({
        assetType: "cash",
        currency: "GBP",
        expectedAnnualReturn: 0,
        name: "Savings",
        openingBalance,
        openingDate: "2026-12-01",
        provider: "Example Bank",
      });

      expect(
        service.fetcher.mock.calls.map(([url, init]) => [
          String(url),
          init?.method ?? "GET",
        ]),
      ).toEqual([
        [
          `/api/v1/households/${householdId}/accounts/with-opening-balance`,
          "POST",
        ],
        [`/api/v1/households/${householdId}/projection`, "GET"],
      ]);
      expect(
        JSON.parse(String(service.fetcher.mock.calls[0]?.[1]?.body)),
      ).toMatchObject({
        accountId: "savings",
        expectedRevision: 0,
        openingBalance,
      });
      expect(data.snapshots).toMatchObject([
        { accountId: "savings", date: "2026-12-01", balance: openingBalance },
      ]);
    },
  );

  it("creates a slug-keyed account through the durable command API", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    await api.load();

    const data = await api.createAccount({
      assetType: "cash",
      currency: "GBP",
      expectedAnnualReturn: 0.03,
      liquidity: "cash",
      name: "Emergency Fund",
      openingDate: "2026-12-01",
      provider: "Example Bank",
    });

    expect(service.accounts).toEqual([
      expect.objectContaining({ accountId: "emergency-fund" }),
    ]);
    expect(data.accounts).toEqual([
      expect.objectContaining({
        expectedAnnualReturn: 0.03,
        id: "emergency-fund",
      }),
    ]);
    const commandCall = service.fetcher.mock.calls.find(
      ([url, init]) =>
        String(url).endsWith(`/${householdId}/accounts`) &&
        init?.method === "POST",
    );
    expect(commandCall?.[1]?.headers).toMatchObject({
      "idempotency-key": expect.any(String),
    });
    const updated = await api.setExpectedReturn({
      accountId: "emergency-fund",
      effectiveFrom: "2027-01-01",
      rate: 0.04,
    });
    await api.setAccountWrapper({
      reviewedAccountKey: balanceReviewKey(updated, "emergency-fund") ?? "",
      accountId: "emergency-fund",
      taxWrapper: "isa",
    });
    await api.setAccountLiquidity({
      accountId: "emergency-fund",
      liquidity: "liquid",
    });
    const reloaded = await createDurableAssetTrackerApi(
      "private",
      service.fetcher,
    ).load();
    expect(reloaded.data.accounts).toMatchObject([
      {
        id: "emergency-fund",
        expectedAnnualReturn: 0.03,
        taxWrapper: "isa",
        expectedReturnChanges: [{ date: "2027-01-01", rate: 0.04 }],
        liquidity: "liquid",
      },
    ]);
  });

  it("restores people and account ownership after a fresh login and applies changes to past records", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    await api.load();
    await api.addHouseholdMember({ displayName: "Taylor" });
    await api.renameHouseholdMember({
      memberId: "taylor",
      displayName: "Taylor Example",
    });

    const data = await api.createAccount({
      assetType: "cash",
      currency: "GBP",
      expectedAnnualReturn: 0,
      liquidity: "cash",
      name: "Current Account",
      openingDate: "2026-12-01",
      openingBalance: 10_000,
      ownership: { kind: "personal", memberId: "primary" },
      provider: "Example Bank",
    });

    expect(data.household.members).toContainEqual({
      id: "taylor",
      displayName: "Taylor Example",
    });
    const ownership = {
      kind: "shared" as const,
      shares: [
        { memberId: "primary", share: 0.4 },
        { memberId: "taylor", share: 0.6 },
      ],
    };
    const updated = await api.setAccountOwnership({
      accountId: "current-account",
      ownership,
    });
    expect(
      updated.ownership.snapshots["current-account\0" + "2026-12-01"],
    ).toEqual(ownership);
    const reloaded = await createDurableAssetTrackerApi(
      "private",
      service.fetcher,
    ).load();
    expect(reloaded.data.household.members).toContainEqual({
      id: "taylor",
      displayName: "Taylor Example",
    });
    expect(reloaded.data.ownership).toEqual(updated.ownership);
  });

  it("loads a linked mortgage and its edited terms from the service after reload", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    await api.load();
    const opening = {
      currency: "GBP" as const,
      expectedAnnualReturn: 0,
      openingDate: "2026-01-01",
      provider: "Example Bank",
    };
    await api.createAccount({
      ...opening,
      name: "Home",
      assetType: "property",
    });
    await api.createAccount({
      ...opening,
      name: "Mortgage",
      assetType: "mortgage",
      linkedAccountId: "home",
      mortgageTerms: {
        firstPaymentDate: "2026-02-01",
        remainingTermMonths: 264,
        fees: [{ date: "2026-02-01", amount: 100 }],
        overpayments: [],
        termChanges: [],
      },
    });
    await api.setMortgageTerms({
      accountId: "mortgage",
      firstPaymentDate: "2026-03-01",
      remainingTermMonths: 240,
      annualInterestRate: 0.04,
      interestRateEffectiveFrom: "2026-03-01",
    });
    const reloaded = await createDurableAssetTrackerApi(
      "private",
      service.fetcher,
    ).load();
    expect(reloaded.data.accounts).toContainEqual(
      expect.objectContaining({
        id: "mortgage",
        linkedAccountId: "home",
        expectedReturnChanges: [{ date: "2026-03-01", rate: 0.04 }],
        mortgageTerms: expect.objectContaining({
          firstPaymentDate: "2026-03-01",
          remainingTermMonths: 240,
          fees: [{ date: "2026-02-01", amount: 100 }],
        }),
      }),
    );
  });

  it("cannot repeat a committed import when the following projection read fails", async () => {
    const service = durableService();
    let failRefresh = false;
    const api = createDurableAssetTrackerApi("private", (url, init) => {
      if (failRefresh && String(url).endsWith("/projection")) {
        failRefresh = false;
        return Promise.resolve(jsonResponse({}, 503));
      }
      return service.fetcher(url, init);
    });
    await api.load();
    await api.createAccount({
      assetType: "cash",
      currency: "GBP",
      expectedAnnualReturn: 0,
      name: "Current Account",
      openingDate: "2026-01-01",
      provider: "Example Bank",
    });
    const history = {
      accountId: "current-account",
      balances: [{ date: "2026-12-01", value: 100 }],
      capitalFlows: [],
    };
    failRefresh = true;
    await expect(api.importAccountHistory(history)).rejects.toThrow(
      "server accepted the change",
    );
    await expect(api.importAccountHistory(history)).rejects.toThrow("409");
    expect((await api.load()).data.snapshots).toHaveLength(1);
    await expect(
      api.createPlanningCase({ name: "New plan" }),
    ).resolves.toMatchObject({
      planningCases: [{ name: "New plan" }],
    });
  });

  it("imports account balances and capital flows durably", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    await api.load();
    await api.createAccount({
      assetType: "cash",
      currency: "GBP",
      expectedAnnualReturn: 0,
      liquidity: "cash",
      name: "Current Account",
      openingDate: "2026-01-01",
      provider: "Example Bank",
    });

    service.fetcher.mockClear();
    await api.importAccountHistory({
      accountId: "current-account",
      balances: [{ date: "2026-12-01", value: 12_345 }],
      capitalFlows: [{ date: "2026-12-01", value: 500 }],
      capitalFlowKind: "personalSaving",
    });

    expect(
      service.fetcher.mock.calls.filter(([, init]) => init?.method === "PUT"),
    ).toEqual([
      [
        expect.stringMatching(/\/accounts\/current-account\/history$/),
        expect.anything(),
      ],
    ]);
    expect(service.balances).toEqual([
      expect.objectContaining({
        accountId: "current-account",
        balance: 12_345,
        date: "2026-12-01",
      }),
    ]);
    expect(service.capitalFlows).toEqual([
      expect.objectContaining({
        accountId: "current-account",
        amount: 500,
        date: "2026-12-01",
        kind: "personalSaving",
      }),
    ]);

    await api.deleteSnapshot({
      accountId: "current-account",
      date: "2026-12-01",
    });
    await api.deleteCapitalFlow({
      accountId: "current-account",
      date: "2026-12-01",
      kind: "personalSaving",
    });

    expect(service.balances).toEqual([]);
    expect(service.capitalFlows).toEqual([]);
  });

  it("accepts reviewed HMRC values through the normalized backend", async () => {
    const service = durableService();
    const api = createDurableAssetTrackerApi("private", service.fetcher);
    await api.load();

    const data = await api.acceptHmrcImport({
      labels: { "123/AB456": "Example Ltd" },
      rows: [
        {
          memberId: "primary",
          observedTaxablePay: 50_000,
          payeReference: "123/AB456",
          sources: [
            {
              api: "individual-income",
              fingerprint: "a".repeat(64),
              importedAt: "2026-12-01T10:00:00.000Z",
              objectPath: "/employments/0/payFromEmployment",
              version: "1.2",
            },
          ],
          taxYear: "2025-26",
        },
      ],
    });

    expect(service.hmrcObservations).toEqual([
      expect.objectContaining({
        memberId: "primary",
        observedTaxablePay: 50_000,
      }),
    ]);
    expect(service.hmrcLabels).toEqual([
      expect.objectContaining({ label: "Example Ltd" }),
    ]);
    expect(data.hmrcEmploymentObservations).toEqual([
      expect.objectContaining({ observedTaxablePay: 50_000 }),
    ]);
  });
});

describe("demo household commands", () => {
  it("values the demo USD balance in GBP without supplying fictional rates to private accounts", async () => {
    const service = durableService();
    service.fetcher.mockResolvedValueOnce(
      jsonResponse({ householdId, exchangeRateObservations }),
    );
    const api = createDurableAssetTrackerApi("demo", service.fetcher);
    const date = "2024-12-01";
    await api.createAccount({
      ...account,
      currency: "USD",
      openingDate: date,
      openingBalance: 11000,
    });
    const demo = await api.load();
    expect(valuePortfolioAtDate(buildRepository(demo.data), date).total).toBe(
      8593.75,
    );
    const personal = await createDurableAssetTrackerApi(
      "private",
      service.fetcher,
    ).load();
    expect(
      valuePortfolioAtDate(buildRepository(personal.data), date).total,
    ).toBeNull();
  });

  function demoClient() {
    const service = durableService();
    service.fetcher.mockResolvedValueOnce(jsonResponse({ householdId }));
    const api = createDurableAssetTrackerApi("demo", service.fetcher);
    return { api, service };
  }

  const accountId = "savings";
  const account = {
    name: "Savings",
    provider: "Example",
    assetType: "cash",
    currency: "GBP",
    expectedAnnualReturn: 0,
    openingDate: "2026-01-01",
  } as const;

  it("marks every read and write and never retries an expired demo as private", async () => {
    const { api, service } = demoClient();
    await api.load();
    await api.setInflation({ rate: 0.025 });
    const configured = await api.setNetWorthTarget({
      target: 100000,
      inTodaysMoney: true,
    });
    expect(configured.settings).toMatchObject({
      expectedAnnualInflation: 0.025,
      targetNetWorth: { amount: 100000 },
    });
    service.fetcher.mockResolvedValueOnce(
      jsonResponse({ error: { message: "Demo ended" } }, 401),
    );
    await expect(api.setWithdrawalRate({ rate: 0.04 })).rejects.toThrow(
      "Demo ended",
    );
    const [start, ...calls] = service.fetcher.mock.calls;
    expect(start).toEqual([
      "/api/v1/demo-session",
      expect.objectContaining({ method: "POST" }),
    ]);
    for (const [url, init] of calls) {
      expect(String(url)).toContain(`/households/${householdId}/`);
      expect(init?.headers).toMatchObject({ "x-finance-demo": householdId });
    }
    expect(calls.at(-1)?.[1]?.method).toBe("PUT");
  });

  it.each([null, {}, { householdId: "bad" }])(
    "rejects malformed sessions without looking up private data (%j)",
    async (body) => {
      const fetcher = vi.fn(async () => jsonResponse(body));
      await expect(
        createDurableAssetTrackerApi("demo", fetcher).load(),
      ).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it("reloads edits, deleted snapshots and closure from the server", async () => {
    const { api } = demoClient();
    await api.createAccount(account);
    const row = { accountId, date: "2026-02-01" };
    expect(
      (await api.recordBalance({ ...row, balance: 500 })).snapshots,
    ).toContainEqual({ ...row, balance: 500 });
    expect((await api.deleteSnapshot(row)).snapshots).toEqual([]);
    await api.recordBalance({ ...row, balance: 100 });
    expect(
      (await api.clearAccountHistory({ accountId, kind: "balances" }))
        .snapshots,
    ).toEqual([]);
    const closed = await api.closeAccount({
      accountId,
      closedAt: "2099-01-01",
    });
    expect(closed.accounts[0]?.closedAt).toBe("2099-01-01");
  });

  it("materializes recurring transfers only once", async () => {
    const { api } = demoClient();
    await api.createAccount(account);
    await api.recordTransfer({
      toAccountId: accountId,
      date: "2026-02-01",
      amount: 25,
    });
    await api.addRecurringFlow({
      name: "Test income",
      toAccountId: accountId,
      amount: 100,
      frequency: "monthly",
      startDate: "2099-01-01",
    });
    const input = { flowId: "test-income", throughDate: "2099-02-01" };
    const data = await api.materializeFlow(input);
    expect(data.transfers).toHaveLength(3);
    expect((await api.materializeFlow(input)).transfers).toEqual(
      data.transfers,
    );
    expect(
      (await api.deleteRecurringFlow({ id: input.flowId })).recurringFlows,
    ).toEqual([]);
  });

  it("deduplicates salary imports and preserves corrections", async () => {
    const { api } = demoClient();
    const original = {
      id: "salary-fixture-2",
      person: "Alex Example",
      employer: "Northstar Ltd",
      employmentId: "northstar-engineer",
      currency: "GBP" as const,
      jurisdiction: "UK",
      effectiveStart: "2021-04-01",
      effectiveEnd: "2021-09-30",
      payFrequency: "monthly" as const,
      amountKind: "annualSalary" as const,
      grossPay: 48_000,
      source: {
        kind: "file" as const,
        fileName: "salary.csv",
        fingerprint: "fixture",
        row: 2,
      },
      acceptedAt: "2025-01-01T00:00:00.000Z",
    };
    await api.importSalaryHistory({ records: [original] });
    await api.importSalaryHistory({ records: [original] });
    const corrected = await api.saveSalaryRecord({
      correctsId: original.id,
      facts: {
        person: original.person,
        employer: original.employer,
        employmentId: original.employmentId,
        currency: original.currency,
        jurisdiction: original.jurisdiction,
        effectiveStart: original.effectiveStart,
        effectiveEnd: original.effectiveEnd,
        payFrequency: original.payFrequency,
        amountKind: original.amountKind,
        grossPay: 50_000,
      },
    });
    expect(corrected.salaryHistory).toHaveLength(2);
    expect(corrected.salaryHistory[1]?.grossPay).toBe(50000);
  });
  it("keeps the selected member across refreshes and falls back if removed", async () => {
    const { api, service } = demoClient();
    await api.addHouseholdMember({ displayName: "Taylor" });
    const scope = { kind: "member", memberId: "taylor" } as const;
    await api.setActiveHouseholdScope(scope);
    expect((await api.load()).data.household.activeScope).toEqual(scope);
    service.members.pop();
    expect((await api.load()).data.household.activeScope).toEqual({
      kind: "household",
    });
    await expect(
      api.setBirthMonth({
        memberId: "missing",
        birthMonth: "1990-02",
        expectedBirthMonth: null,
      }),
    ).rejects.toThrow();
    await expect(
      api.setStatePension({
        memberId: "missing",
        forecast: null,
        previous: null,
      }),
    ).rejects.toThrow();
    await expect(
      api.setDefaultCashAccount({
        memberId: "missing",
        accountId: null,
        previous: null,
      }),
    ).rejects.toThrow();
    service.fetcher.mockResolvedValueOnce(
      jsonResponse({ householdId, exchangeRateObservations }),
    );
    const fresh = await api.reset();
    expect(fresh.exchangeRateObservations).toEqual(exchangeRateObservations);
    expect(service.fetcher).toHaveBeenCalledWith(
      "/api/v1/demo-session?restart=1",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-finance-demo": householdId }),
      }),
    );
    await expect(
      createDurableAssetTrackerApi("private", service.fetcher).reset(),
    ).rejects.toThrow(/cannot replace/);
  });

  it("persists household spending choices and rejects missing source accounts", async () => {
    const { api } = demoClient();
    await api.createAccount(account);
    const purchase = {
      name: "Furniture",
      amount: 500,
      date: "2099-04-01",
      fromAccountId: accountId,
    };
    await expect(
      api.addPlannedExpenditure({ ...purchase, fromAccountId: "missing" }),
    ).rejects.toThrow("source account");
    const saved = await api.addPlannedExpenditure(purchase);
    expect(saved.futureCashFlows[0]?.name).toBe("Furniture");
    await api.deletePlannedExpenditure({ id: "furniture" });
    await api.createPlanningCase({ name: "Summer plans" });
    await api.addCommitment({
      name: "Firm booking",
      planningCaseId: "summer-plans",
      labels: [],
      currency: "GBP",
      refundable: true,
      stages: [
        {
          fromAccountId: accountId,
          dueDate: "2099-03-01",
          amount: 1_000,
        },
      ],
    });
    await api.addCashFlowDecision({
      name: "Optional upgrade",
      planningCaseId: "summer-plans",
      labels: [],
      currency: "GBP",
      confidence: 0.7,
      dependencyIds: ["firm-booking"],
      alternativeToIds: [],
      stages: [
        {
          fromAccountId: accountId,
          expectedDate: "2099-05-01",
          minimumAmount: 500,
          expectedAmount: 750,
          maximumAmount: 1_000,
        },
      ],
    });
    await api.setCashFlowDecisionStatus({
      id: "optional-upgrade",
      status: "selected",
    });
    expect((await api.load()).data.futureCashFlows).toHaveLength(2);
  });
  it("keeps job changes separate from the actual salary", async () => {
    const { api } = demoClient();
    await api.createAccount(account);
    await api.addRecurringFlow({
      name: "Salary",
      toAccountId: accountId,
      amount: 2500,
      frequency: "monthly",
      startDate: "2026-01-01",
    });
    const saved = await api.saveJobMoveScenario({
      scenario: {
        name: "Leave work",
        employmentStatus: "unemployed",
        transitionDate: "2027-04-01",
        baseGrossPay: 0,
        variableGrossPay: 0,
        payFrequency: "monthly",
        currency: "GBP",
        jurisdiction: "England",
        employeePensionRate: 0,
        employeePensionMethod: "salarySacrifice",
        employerPensionRate: 0,
        replacedRecurringFlowIds: ["salary"],
      },
    });
    const scenario = saved.jobMoveScenarios?.find(
      ({ name }) => name === "Leave work",
    );
    if (scenario == null) throw new Error("Expected saved scenario");

    await api.duplicateJobMoveScenario({ id: scenario.id });
    const duplicated = (await api.load()).data;
    expect(duplicated.jobMoveScenarios).toContainEqual(
      expect.objectContaining({ name: "Leave work copy" }),
    );
    await api.deleteJobMoveScenario({ id: scenario.id });
    const data = (await api.load()).data;
    expect(data.jobMoveScenarios).toHaveLength(1);
    expect(data.salaryHistory).toEqual([]);
  });
  it("refuses edits to decisions absent from the current household", async () => {
    const { api, service } = demoClient();
    await api.load();
    await expect(
      api.addDecisionInterpretation({
        decisionId: "missing",
        reason: "New evidence",
        revisedRationale: "Costs changed",
        assumptionChanges: [],
      }),
    ).rejects.toThrow();
    await expect(
      api.recordDecisionObservation({
        decisionId: "missing",
        checkpointId: "first",
        actualAmount: 200,
        note: "Updated amount",
        divergenceSources: [],
      }),
    ).rejects.toThrow();
    expect(service.fetcher).toHaveBeenCalledTimes(2);
  });
  it("clears demo income without replacing the household", async () => {
    const { api } = demoClient();
    await api.setBaseCurrency({ currency: "GBP" });
    expect((await api.clearIncomeHistory()).incomeHistory).toEqual([]);
    expect((await api.load()).data.localDatasetId).toBe(householdId);
  });
});
