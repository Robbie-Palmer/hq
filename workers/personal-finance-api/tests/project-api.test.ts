import {
  FinanceResourceNotFoundError, FinanceValidationError, HouseholdAlreadyExistsError, IdempotencyKeyConflictError,
  HouseholdAccessDeniedError,
  HouseholdRevisionConflictError,
} from "personal-finance-data";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedSession } from "../src/auth";
import {
  registerProjectApiRoutes,
  type ProjectApiDependencies,
} from "../src/project-api-routes";
import { createRuntimeApp } from "../src/runtime";

function session(userId: string): AuthenticatedSession {
  return { session: {}, user: { id: userId } } as AuthenticatedSession;
}

function dependencies(): ProjectApiDependencies {
  return {
    acceptHmrcImport: vi.fn(async () => ({
      batchId: "e0000000-0000-4000-8000-000000000001",
      replayed: false,
      revision: 2,
    })),
    appendSalaryHistory: vi.fn(async () => ({
      batchId: "d0000000-0000-4000-8000-000000000001",
      replayed: false,
      revision: 1,
    })),
    closeAccount: vi.fn(async () => ({
      accountId: "current-account",
      replayed: false,
      revision: 3,
    })),
    createAccount: vi.fn(async () => ({
      accountId: "current-account",
      replayed: false,
      revision: 1,
    })),
    updateAccountAssumptions: vi.fn(async () => ({
      accountId: "current-account",
      replayed: false,
      revision: 2,
    })),
    createFounderHousehold: vi.fn(async () => ({
      householdId: "30000000-0000-4000-8000-000000000001",
      replayed: false,
      revision: 0,
    })),
    createRecurringFlow: vi.fn(async () => ({
      flowId: "monthly-dollar-investment",
      replayed: false,
      revision: 2,
      version: 1,
    })),
    deleteRecurringFlow: vi.fn(async () => ({
      flowId: "monthly-dollar-investment",
      replayed: false,
      revision: 3,
      version: 2,
    })),
    importAccountHistory: vi.fn(async () => ({ replayed: false, revision: 2 })),
    listAccounts: vi.fn(async () => ({
      accounts: [],
      members: [],
      relationships: [],
      revision: 0,
      role: "owner" as const,
    })),
    saveHouseholdPerson: vi.fn(async () => ({
      memberId: "taylor",
      replayed: false,
      revision: 2,
    })),
    saveHouseholdRelationship: vi.fn(async () => ({ revision: 1, replayed: false })),
    listBalances: vi.fn(async () => ({
      balances: [],
      revision: 0,
      role: "owner" as const,
    })),
    listHouseholds: vi.fn(async () => []),
    loadCapitalFlowHistory: vi.fn(async () => ({
      flows: [],
      revision: 0,
      role: "owner" as const,
    })),
    loadIncomeHistory: vi.fn(async () => ({
      income: [],
      revision: 0,
      role: "owner" as const,
    })),
    loadPlanning: vi.fn(async () => ({
      futureCashFlows: [],
      planningCases: [],
      emergencyFundPlans: [],
      forecastAssumptionSets: [],
      spendingBaselines: [],
      decisionRecords: [],
      mortgageScenarios: [],
      foreignExchangeDecisions: [],
      jobMoveScenarios: [],
      revision: 0,
    })),
    loadProjection: vi.fn(),
    savePosition: vi.fn(async () => ({ revision: 2, replayed: false })),
    restoreHousehold: vi.fn(async () => ({ householdId: "30000000-0000-4000-8000-000000000001", revision: 2 })),
    archiveHousehold: vi.fn(async () => ({ householdId: "30000000-0000-4000-8000-000000000001", revision: 0 })),
    materializeFlow: vi.fn(async () => ({ replayed: false, revision: 2 })),
    savePlanning: vi.fn(async () => ({ replayed: false, revision: 1 })),
    loadHmrcEmployment: vi.fn(async () => ({
      labels: [],
      observations: [],
      revision: 0,
      role: "owner" as const,
    })),
    loadSalaryHistory: vi.fn(async () => ({
      records: [],
      revision: 0,
      role: "owner" as const,
    })),
    listRecurringFlows: vi.fn(async () => ({
      recurringFlows: [],
      revision: 0,
      role: "owner" as const,
    })),
    loadSettings: vi.fn(async () => ({
      revision: 0,
      role: "owner" as const,
      settings: {
        baseCurrency: "GBP" as const,
        expectedAnnualInflation: 0.025,
        targetIsReal: false,
        targetNetWorth: null,
        valuationMaxAgeDays: 7,
        version: 1,
        withdrawalRate: 0.04,
      },
    })),
    listTransfers: vi.fn(async () => ({
      revision: 0,
      role: "owner" as const,
      transfers: [],
    })),
    recordBalance: vi.fn(async () => ({
      recordId: "50000000-0000-4000-8000-000000000001",
      replayed: false,
      revision: 2,
    })),
    recordTransfer: vi.fn(async () => ({
      replayed: false,
      revision: 2,
      transferId: "transfer-2026-12-01",
    })),
    replaceBalanceHistory: vi.fn(async () => ({
      importId: "a0000000-0000-4000-8000-000000000001",
      replayed: false,
      revision: 2,
    })),
    replaceIncomeHistory: vi.fn(async () => ({
      importId: "b0000000-0000-4000-8000-000000000001",
      replayed: false,
      revision: 2,
    })),
    replaceCapitalFlowHistory: vi.fn(async () => ({
      importId: "c0000000-0000-4000-8000-000000000001",
      replayed: false,
      revision: 2,
    })),
    updateSettings: vi.fn(async () => ({
      replayed: false,
      revision: 1,
      version: 2,
    })),
    voidBalance: vi.fn(async () => ({
      recordId: "50000000-0000-4000-8000-000000000002",
      replayed: false,
      revision: 3,
    })),
    voidAccountBalanceHistory: vi.fn(async () => ({
      recordId: "50000000-0000-4000-8000-000000000003",
      replayed: false,
      revision: 4,
    })),
    voidSalaryHistoryRecord: vi.fn(async () => ({
      batchId: "d0000000-0000-4000-8000-000000000002",
      replayed: false,
      revision: 2,
    })),
  };
}

function runtime(
  authenticatedSession: AuthenticatedSession | null,
  projectDependencies: ProjectApiDependencies,
) {
  const auth = {
    api: { getSession: vi.fn(async () => authenticatedSession) },
    handler: vi.fn(async () => new Response("auth")),
  } as never;
  return createRuntimeApp({
    closeDatabase: vi.fn(async () => undefined),
    connectDatabase: () => ({ client: {} as never, db: {} as never }),
    createAuth: () => auth,
    registerRoutes: (app) => registerProjectApiRoutes(app, projectDependencies),
  });
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("Personal Finance API v1", () => {
  it("requires a session and passes both history series with the account and revision", async () => {
    const projectDependencies = dependencies();
    const householdId = "30000000-0000-4000-8000-000000000001";
    const path = `/api/v1/households/${householdId}/accounts/current-account/history`;
    const body = {
      expectedRevision: 1,
      balances: [{ date: "2026-11-30", balance: 1000 }],
      capitalFlows: [{ date: "2026-11-30", amount: 100 }],
      capitalFlowKind: "personalSaving",
      replaceCapitalFlows: true,
    };
    const request = {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "40000000-0000-4000-8000-000000000001",
      },
      body: JSON.stringify(body),
    };
    expect((await runtime(null, projectDependencies).request(path, request)).status).toBe(401);
    const log = vi.mocked(console.error).mock.lastCall?.[0];
    expect(JSON.parse(log).path).toBe("/api/v1/households/:householdId/accounts/:accountId/history");
    expect(log).not.toContain(householdId);
    expect(log).not.toContain("current-account");
    const app = runtime(session("user:one"), projectDependencies);
    expect((await app.request(path, {
      ...request, body: JSON.stringify({ ...body, capitalFlowKind: "invalid" }),
    })).status).toBe(400);
    expect(projectDependencies.importAccountHistory).not.toHaveBeenCalled();

    const response = await app.request(path, request);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ revision: 2 });
    expect(projectDependencies.importAccountHistory).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), householdId, "user:one",
      expect.objectContaining({ ...body, accountId: "current-account", operation: "account_history.import" }),
    );
  });

  it("requires a session and validates household relationships", async () => {
    const projectDependencies = dependencies();
    const householdId = "30000000-0000-4000-8000-000000000001";
    const path = `/api/v1/households/${householdId}/relationships`;
    const body = { expectedRevision: 0, memberId: "primary", otherMemberId: "taylor", kind: "married" };
    const request = {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "40000000-0000-4000-8000-000000000001",
      },
      body: JSON.stringify(body),
    };
    expect((await runtime(null, projectDependencies).request(path, request)).status).toBe(401);
    const app = runtime(session("user:one"), projectDependencies);
    expect((await app.request(path, {
      ...request, body: JSON.stringify({ ...body, kind: "invalid" }),
    })).status).toBe(400);
    expect(projectDependencies.saveHouseholdRelationship).not.toHaveBeenCalled();
    expect((await app.request(path, request)).status).toBe(200);
    expect(projectDependencies.saveHouseholdRelationship).toHaveBeenCalledWith(
      expect.anything(), householdId, "user:one",
      expect.objectContaining({ ...body, operation: "household_relationship.set" }),
    );
  });

  it("requires a session and passes validated planning edits with their revision", async () => {
    const projectDependencies = dependencies();
    const path = "/api/v1/households/30000000-0000-4000-8000-000000000001/planning";
    expect((await runtime(null, projectDependencies).request(path)).status).toBe(401);

    const app = runtime(session("user:one"), projectDependencies);
    const createdAt = "2026-01-01T00:00:00.000Z";
    const forecastSet = { id: "demo-v1", seriesId: "demo", name: "Demo", version: 1, createdAt };
    const spendingBaseline = {
      id: "reference-v1", seriesId: "reference", version: 1, status: "active",
      effectiveDate: "2026-01-01", createdAt, currency: "GBP",
      annualEssentialSpending: 12000, annualDiscretionarySpending: 0, annualDebtCashFlow: 0,
      ownership: { kind: "personal", memberId: "primary" },
      source: { kind: "manual" },
    };
    const response = await app.request(path, {
      body: JSON.stringify({
        expectedRevision: 0,
        cashFlowPlanning: { futureCashFlows: [], planningCases: [{ id: "trip", name: "Trip" }] },
        forecastAssumptionSets: [forecastSet],
        spendingBaseline,
      }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": "40000000-0000-4000-8000-000000000001",
      },
      method: "PUT",
    });
    expect(response.status).toBe(200);
    expect(projectDependencies.savePlanning).toHaveBeenCalledWith(
      expect.anything(), "30000000-0000-4000-8000-000000000001", "user:one",
      expect.objectContaining({
        expectedRevision: 0, operation: "planning.save",
        cashFlowPlanning: { futureCashFlows: [], planningCases: [{ id: "trip", name: "Trip", labels: [], checklistItems: [] }] },
        forecastAssumptionSets: [{ ...forecastSet, status: "active", assumptions: [] }],
        spendingBaseline,
      }),
    );
  });

  it("requires authentication for household data", async () => {
    const app = runtime(null, dependencies());

    const response = await app.request("/api/v1/households", {}, {
      DEPLOYMENT_ENV: "test",
    } as never);

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "authentication_required",
        message: "Authentication required",
      },
    });
  });

  it("returns only households selected by the membership repository", async () => {
    const projectDependencies = dependencies();
    vi.mocked(projectDependencies.listHouseholds).mockResolvedValue([{
      householdId: "30000000-0000-4000-8000-000000000001",
      name: "Founder household",
      revision: 2,
      role: "owner",
    }]);
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request("/api/v1/households");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      households: [{ name: "Founder household", revision: 2, role: "owner" }],
    });
    expect(projectDependencies.listHouseholds).toHaveBeenCalledWith(
      expect.anything(),
      "user:one",
    );
  });

  it("rejects malformed v1 JSON without exposing its contents", async () => {
    const app = runtime(session("user:one"), dependencies());
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await app.request("/api/v1/households", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: '{"name":"private-name"',
      });
      expect(response.status).toBe(400);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_request" } });
      expect(log).toHaveBeenCalledWith(expect.stringContaining("invalid_request"));
      expect(JSON.stringify(log.mock.calls)).not.toContain("private-name");
    } finally {
      log.mockRestore();
    }
  });

  it("requires an idempotency key for founder household creation", async () => {
    const app = runtime(session("user:one"), dependencies());

    const response = await app.request("/api/v1/households", {
      body: JSON.stringify({
        householdId: "30000000-0000-4000-8000-000000000001",
        name: "Founder household",
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "invalid_request",
        message: "Request validation failed",
      },
    });
  });

  it("passes a bounded digest and command identity to household creation", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request("/api/v1/households", {
      body: JSON.stringify({
        householdId: "30000000-0000-4000-8000-000000000001",
        name: "Founder household",
      }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": "40000000-0000-4000-8000-000000000001",
      },
      method: "POST",
    });

    expect(response.status).toBe(201);
    expect(projectDependencies.createFounderHousehold).toHaveBeenCalledWith(
      expect.anything(),
      "user:one",
      expect.objectContaining({
        idempotencyKey: "40000000-0000-4000-8000-000000000001",
        operation: "household.create",
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("maps stale account commands to an explicit conflict", async () => {
    const projectDependencies = dependencies();
    vi.mocked(projectDependencies.createAccount).mockRejectedValue(
      new HouseholdRevisionConflictError(1, 2),
    );
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/accounts",
      {
        body: JSON.stringify({
          accountId: "current-account",
          assetType: "cash",
          currency: "GBP",
          expectedRevision: 1,
          liquidity: "cash",
          name: "Current account",
          openedOn: "2020-01-01",
          provider: "Example Bank",
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method: "POST",
      },
      { DEPLOYMENT_ENV: "test" } as never,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "revision_conflict" },
    });
  });

  it("maps membership failures without exposing household data", async () => {
    const projectDependencies = dependencies();
    vi.mocked(projectDependencies.listAccounts).mockRejectedValue(
      new HouseholdAccessDeniedError(),
    );
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/accounts",
      {},
      { DEPLOYMENT_ENV: "test" } as never,
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "household_access_denied" },
    });
  });

  it("records a balance with the path identity in the command digest", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/accounts/current-account/balances/2026-12-01",
      {
        body: JSON.stringify({
          balance: 1250.5,
          expectedRevision: 1,
          recordId: "50000000-0000-4000-8000-000000000001",
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method: "PUT",
      },
    );

    expect(response.status).toBe(201);
    expect(projectDependencies.recordBalance).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        accountId: "current-account",
        balance: 1250.5,
        date: "2026-12-01",
        operation: "balance.record",
        // Existing receipts include the account and date before the validated body.
        requestSha256: "cfafa4ce96950672544c1b5444360b9551054d31551907cdf199146b1d0c85fb",
      }),
    );
  });

  it("voids a balance with an immutable correction", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/accounts/current-account/balances/2026-12-01",
      {
        body: JSON.stringify({
          expectedRevision: 2,
          recordId: "50000000-0000-4000-8000-000000000002",
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000002",
        },
        method: "DELETE",
      },
    );

    expect(response.status).toBe(200);
    expect(projectDependencies.voidBalance).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        accountId: "current-account",
        date: "2026-12-01",
        operation: "balance.void",
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("updates household settings as an idempotent versioned command", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/settings",
      {
        body: JSON.stringify({
          baseCurrency: "GBP",
          expectedAnnualInflation: 0.03,
          expectedRevision: 0,
          targetIsReal: true,
          targetNetWorth: 1_000_000,
          valuationMaxAgeDays: 14,
          withdrawalRate: 0.035,
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method: "PUT",
      },
    );

    expect(response.status).toBe(200);
    expect(projectDependencies.updateSettings).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        expectedAnnualInflation: 0.03,
        operation: "household_settings.update",
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        targetNetWorth: 1_000_000,
      }),
    );
  });

  it("records a transfer as one revisioned command", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/transfers",
      {
        body: JSON.stringify({
          amount: 250,
          date: "2026-12-01",
          expectedRevision: 1,
          fromAccountId: "current-account",
          toAccountId: "savings-account",
          transferId: "transfer-2026-12-01",
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method: "POST",
      },
    );

    expect(response.status).toBe(201);
    expect(projectDependencies.recordTransfer).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        amount: 250,
        feeAmount: 0,
        operation: "transfer.record",
        // A retry must match the receipt generated before the schemas were shared.
        requestSha256: "dce192e52886f1fa7e1cc8ea0f786aa3d8137ceecbd53bd755ea7ce5df244e20",
      }),
    );
  });

  it("creates a normalized recurring flow command", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/recurring-flows",
      {
        body: JSON.stringify({
          amount: 100,
          conversion: {
            fee: { amount: 2, currency: "GBP" },
            provider: "Example FX",
            received: { amount: 125, currency: "USD" },
          },
          currency: "GBP",
          expectedRevision: 1,
          flowId: "monthly-dollar-investment",
          frequency: "monthly",
          fromAccountId: "current-account",
          name: "Monthly dollar investment",
          startDate: "2026-12-01",
          toAccountId: "savings-account",
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method: "POST",
      },
    );

    expect(response.status).toBe(201);
    expect(projectDependencies.createRecurringFlow).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        conversion: {
          feeAmount: 2,
          provider: "Example FX",
          receivedAmount: 125,
          receivedCurrency: "USD",
        },
        operation: "recurring_flow.create",
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("deletes a recurring flow by appending a revisioned tombstone", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/recurring-flows/monthly-dollar-investment",
      {
        body: JSON.stringify({ expectedRevision: 2 }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method: "DELETE",
      },
    );

    expect(response.status).toBe(200);
    expect(projectDependencies.deleteRecurringFlow).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        expectedRevision: 2,
        flowId: "monthly-dollar-investment",
        operation: "recurring_flow.delete",
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it.each([["PUT", "balance_history.replace"], ["PATCH", "balance_history.merge"]])("%s balance history as one revisioned command", async (method, operation) => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/balance-history",
      {
        body: JSON.stringify({
          balances: [{
            accountId: "current-account",
            balance: 1_250,
            date: "2026-11-30",
            recordId: "a0000000-0000-4000-8000-000000000002",
          }],
          expectedRevision: 1,
          importId: "a0000000-0000-4000-8000-000000000001",
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method,
      },
    );

    expect(response.status).toBe(200);
    expect(projectDependencies.replaceBalanceHistory).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        balances: [expect.objectContaining({ balance: 1_250 })],
        operation,
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("replaces classified capital flows as one revisioned command", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/capital-flow-history",
      {
        body: JSON.stringify({
          expectedRevision: 1,
          flows: [{
            accountId: "current-account",
            amount: 500,
            date: "2026-11-30",
            kind: "personalSaving",
            recordId: "c0000000-0000-4000-8000-000000000001",
          }],
          importId: "c0000000-0000-4000-8000-000000000002",
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method: "PUT",
      },
    );

    expect(response.status).toBe(200);
    expect(projectDependencies.replaceCapitalFlowHistory).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        flows: [expect.objectContaining({ kind: "personalSaving" })],
        operation: "capital_flow_history.replace",
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("appends normalized salary and pension history as one command", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/salary-history",
      {
        body: JSON.stringify({
          batchId: "d0000000-0000-4000-8000-000000000001",
          expectedRevision: 0,
          records: [{
            acceptedAt: "2026-01-02T10:00:00.000Z",
            amountKind: "annualSalary",
            currency: "GBP",
            effectiveStart: "2025-01-01",
            employer: "Example Ltd",
            employerPensionPolicy: {
              basis: "pensionable-pay",
              kind: "matching",
              tiers: [
                {
                  employeeRateUpToBasisPoints: 500,
                  matchRatioBasisPoints: 10_000,
                },
              ],
            },
            employmentId: "example-employment",
            grossPay: 60_000,
            id: "salary-original",
            jurisdiction: "England",
            payFrequency: "annual",
            person: "Owner",
            source: {
              fileName: "salary.csv",
              fingerprint: "salary-file-v1",
              kind: "file",
              row: 2,
            },
          }],
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000001",
        },
        method: "POST",
      },
    );

    expect(response.status).toBe(201);
    expect(projectDependencies.appendSalaryHistory).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        batchId: "d0000000-0000-4000-8000-000000000001",
        operation: "salary_history.append",
        records: [expect.objectContaining({ id: "salary-original" })],
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });

  it("voids a salary change and its paired closure as one command", async () => {
    const projectDependencies = dependencies();
    const app = runtime(session("user:one"), projectDependencies);

    const response = await app.request(
      "/api/v1/households/30000000-0000-4000-8000-000000000001/salary-records/salary-pay-rise",
      {
        body: JSON.stringify({
          batchId: "d0000000-0000-4000-8000-000000000002",
          expectedRevision: 1,
        }),
        headers: {
          "content-type": "application/json",
          "idempotency-key": "40000000-0000-4000-8000-000000000002",
        },
        method: "DELETE",
      },
    );

    expect(response.status).toBe(200);
    expect(projectDependencies.voidSalaryHistoryRecord).toHaveBeenCalledWith(
      expect.anything(),
      "30000000-0000-4000-8000-000000000001",
      "user:one",
      expect.objectContaining({
        operation: "salary_history.void",
        recordId: "salary-pay-rise",
        requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
  });
});

it("requires authentication and limits market requests to approved share classes", async () => {
  const path = "/api/v1/funds/";
  expect((await runtime(null, dependencies()).request(`${path}GB00BD3RZ582`)).status).toBe(401);
  expect((await runtime(session("user:one"), dependencies()).request(`${path}IE00B4L5Y983`)).status).toBe(400);
});

describe("authenticated household operations", () => {
  const household = "30000000-0000-4000-8000-000000000001";
  const root = "/api/v1/households/" + household;
  const id = "40000000-0000-4000-8000-000000000001";
  const headers = { "content-type": "application/json", "idempotency-key": id };
  const accountId = "current-account";

  const replacementId = "30000000-0000-4000-8000-000000000002";
  const backup = {
    members: [{ id: "primary", displayName: "Owner" }],
    accounts: [], balances: [], income: [], capitalFlows: [], salary: [], transfers: [],
    recurringFlows: [], hmrcObservations: [], hmrcLabels: [],
    settings: {
      baseCurrency: "GBP", expectedAnnualInflation: 0.025, targetIsReal: false,
      targetNetWorth: null, valuationMaxAgeDays: 7, withdrawalRate: 0.04,
    },
    planning: {
      futureCashFlows: [], planningCases: [], emergencyFundPlans: [], forecastAssumptionSets: [],
      spendingBaselines: [], decisionRecords: [], mortgageScenarios: [], foreignExchangeDecisions: [],
      jobMoveScenarios: [],
    },
  };

  it.each([
    ["POST", "archives", { replacementId }, "archiveHousehold", "household.archive", 201],
    ["POST", "restores", { replacementId, data: backup }, "restoreHousehold", "household.restore", 201],
    ["DELETE", "accounts/current-account/balances", { recordId: id }, "voidAccountBalanceHistory", "balance_history.void", 200],
    ["PUT", "positions", { change: { action: "remove", positionId: id } }, "savePosition", "position.save", 200],
    ["POST", "transfer-batches", {
      flowId: "salary", transfers: [{
        transferId: "pay", amount: 500, date: "2026-11-30", toAccountId: accountId, feeAmount: 0,
      }],
    }, "materializeFlow", "transfer.materialize", 201],
  ] as const)("requires a session and scopes %s %s to the selected household", async (
    method, path, change, writer, operation, status,
  ) => {
    const deps = dependencies();
    const body = { expectedRevision: 1, ...change };
    const send = (user: AuthenticatedSession | null) => runtime(user, deps).request(root + "/" + path, {
      method, headers, body: JSON.stringify(body),
    });
    expect((await send(null)).status).toBe(401);
    expect(deps[writer]).not.toHaveBeenCalled();
    expect((await send(session("user:one"))).status).toBe(status);
    expect(deps[writer]).toHaveBeenCalledWith(expect.anything(), household, "user:one",
      expect.objectContaining({
        ...body, operation, idempotencyKey: id, requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        ...(writer === "voidAccountBalanceHistory" ? { accountId } : {}),
      }));
  });

  it.each([["create", 201], ["rename", 200]] as const)("routes a planning member %s without granting access", async (action, status) => {
    const deps = dependencies();
    const response = await runtime(session("user:one"), deps).request(root + "/planning-members/taylor", {
      method: "PUT", headers,
      body: JSON.stringify({ action, displayName: " Taylor ", birthMonth: "1990-04", expectedRevision: 1, role: "owner" }),
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ memberId: "taylor", revision: 2 });
    expect(deps.saveHouseholdPerson).toHaveBeenCalledWith(expect.anything(), household, "user:one", {
      memberId: "taylor", displayName: "Taylor", birthMonth: "1990-04", expectedRevision: 1,
      operation: `household_person.${action}`, idempotencyKey: id, requestSha256: expect.any(String),
    });
  });

  it.each([
    ["accounts", "listAccounts", { accounts: [] }],
    ["balances", "listBalances", { balances: [] }],
    ["settings", "loadSettings", { settings: { baseCurrency: "GBP" } }],
    ["transfers", "listTransfers", { transfers: [] }],
    ["income-history", "loadIncomeHistory", { income: [] }],
    ["capital-flow-history", "loadCapitalFlowHistory", { flows: [] }],
    ["salary-history", "loadSalaryHistory", { records: [] }],
    ["hmrc-employment", "loadHmrcEmployment", { observations: [], labels: [] }],
    ["recurring-flows", "listRecurringFlows", { recurringFlows: [] }],
    ["planning", "loadPlanning", { planningCases: [] }],
  ] as const)("scopes %s to the signed-in user", async (path, reader, expected) => {
    const deps = dependencies();
    const response = await runtime(session("user:one"), deps).request(root + "/" + path);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ revision: 0, ...expected });
    expect(deps[reader]).toHaveBeenCalledWith(expect.anything(), household, "user:one");
  });

  it.each([
    [new FinanceValidationError("invalid date"), 400, "invalid_request"],
    [new FinanceValidationError("a".repeat(501)), 400, "invalid_request"],
    [new FinanceResourceNotFoundError("Account"), 404, "resource_not_found"],
    [new IdempotencyKeyConflictError(), 409, "command_conflict"],
    [new HouseholdAlreadyExistsError(), 409, "command_conflict"],
    [new Error("internal database detail"), 500, "internal_error"],
  ] as const)("maps %s to %i without leaking internal failures", async (error, status, code) => {
    const deps = dependencies();
    vi.mocked(deps.loadProjection).mockRejectedValue(error);
    const response = await runtime(session("user:one"), deps).request(root + "/projection");
    expect(response.status).toBe(status);
    const body = await response.json();
    expect(body).toMatchObject({ error: { code } });
    if (error.message.length > 500) {
      expect(body).toMatchObject({ error: { message: "Request validation failed" } });
    }
    expect(JSON.stringify(body)).not.toContain("internal database detail");
  });

  it("rejects empty planning updates and inflation beyond the storage precision", async () => {
    const app = runtime(session("user:one"), dependencies());
    const put = (path: string, values: object) => app.request(root + path, {
      method: "PUT", headers, body: JSON.stringify({ expectedRevision: 0, ...values }),
    });
    expect((await put("/planning", {})).status).toBe(400);
    expect((await put("/settings", { ...backup.settings, expectedAnnualInflation: 100_000_000 })).status).toBe(400);
    expect((await put("/settings", backup.settings)).status).toBe(200);
  });

  it("accepts whole pence while keeping absent tax distinct from zero", async () => {
    const deps = dependencies();
    const app = runtime(session("user:one"), deps);
    const row = {
      memberId: "primary", memberName: "Taylor", payeReference: "123/AB456", taxYear: "2024-25",
      sources: [{ api: "individual-income", version: "1.2", fingerprint: "a".repeat(64),
        importedAt: "2026-05-01T00:00:00Z", objectPath: "employments[0]" }],
    };
    const submit = (amounts: object) => app.request(root + "/hmrc-imports", {
      method: "POST", headers, body: JSON.stringify({
        expectedRevision: 1, batchId: id, labels: {}, rows: [{ ...row, ...amounts }],
      }),
    });
    for (const amounts of [{}, { observedIncomeTax: 0.291 }, { observedTaxablePay: -1 }]) {
      expect((await submit(amounts)).status).toBe(400);
    }
    expect(deps.acceptHmrcImport).not.toHaveBeenCalled();
    expect((await submit({ observedTaxablePay: 0.29 })).status).toBe(201);
    expect(deps.acceptHmrcImport).toHaveBeenCalledWith(expect.anything(), household, "user:one",
      expect.objectContaining({ rows: [{ ...row, observedTaxablePay: 0.29 }] }));
    expect((await submit({ observedIncomeTax: 0 })).status).toBe(201);
    expect((await submit({ observedIncomeTax: 0, observedTaxablePay: 0.29 })).status).toBe(201);
  });

  it("creates a funded account, updates its assumptions and closes it at successive revisions", async () => {
    const deps = dependencies();
    const app = runtime(session("user:one"), deps);
    const command = (path: string, method: string, body: object, key: string) =>
      app.request(root + "/accounts/" + path, {
        method, headers: { ...headers, "idempotency-key": key }, body: JSON.stringify(body),
      });
    const created = await command("with-opening-balance", "POST", {
      accountId, assetType: "cash", currency: "GBP", liquidity: "cash", name: "Current",
      provider: "Example", openedOn: "2026-01-01", openingBalance: 105.29, expectedRevision: 0,
    }, id);
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ accountId, revision: 1 });
    expect(deps.createAccount).toHaveBeenCalledWith(expect.anything(), household, "user:one",
      expect.objectContaining({ accountId, openingBalance: 105.29, operation: "account.create" }));
    const updated = await command(accountId + "/assumptions", "PATCH", {
      expectedRevision: 1, expectedAnnualReturn: 0.03,
    }, crypto.randomUUID());
    expect(await updated.json()).toEqual({ accountId, revision: 2 });
    const closed = await command(accountId + "/close", "POST", {
      closedOn: "2026-05-01", expectedRevision: 2, transferId: "final-transfer",
    }, crypto.randomUUID());
    expect(await closed.json()).toEqual({ accountId, revision: 3 });
  });

  it.each([
    ["PUT", "balance-history", "balances", "replaceBalanceHistory", "balance_history.replace"],
    ["PATCH", "balance-history", "balances", "replaceBalanceHistory", "balance_history.merge"],
    ["PUT", "income-history", "income", "replaceIncomeHistory", "income_history.replace"],
  ] as const)("rejects duplicate dates and IDs before %s of %s", async (method, path, field, writer, operation) => {
    const deps = dependencies();
    const app = runtime(session("user:one"), deps);
    const amounts = field === "income" ? { amount: 2500, currency: "GBP" } : { accountId, balance: 100 };
    const record = { ...amounts, date: "2026-01-01", recordId: id };
    const submit = (rows: object[]) => app.request(root + "/" + path, {
      method, headers, body: JSON.stringify({ expectedRevision: 1, importId: id, [field]: rows }),
    });
    expect((await submit([record, { ...record, recordId: crypto.randomUUID() }])).status).toBe(400);
    expect((await submit([record, { ...record, date: "2026-02-01" }])).status).toBe(400);
    expect(deps[writer]).not.toHaveBeenCalled();
    expect((await submit([record])).status).toBe(200);
    expect(deps[writer]).toHaveBeenCalledWith(expect.anything(), household, "user:one",
      expect.objectContaining({
        operation, expectedRevision: 1, [field]: [record], requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      }));
  });
});

it.each([
  ["PUT", "fund-catalogue", 2],
  ["PUT", "funds/GB00BD3RZ582/personal-disclosure", 4],
  ["PUT", "households/30000000-0000-4000-8000-000000000001/planning", 4],
  ["POST", "households/30000000-0000-4000-8000-000000000001/restores", 4],
  ["PUT", "households/30000000-0000-4000-8000-000000000001/accounts/cash/history", 2],
] as const)("rejects oversized %s %s before decoding the request", async (method, path, limit) => {
  const app = runtime(session("user:one"), dependencies());
  const body = "x".repeat(limit * 1024 * 1024 + 1);
  const response = await app.request("/api/v1/" + path, {
    method, body, headers: { "content-type": "application/json", "content-length": String(body.length) },
  });
  expect(response.status).toBe(413);
  expect(await response.json()).toMatchObject({ error: { code: "REQUEST_TOO_LARGE" } });
});

it("hides cached fund data from another signed-in user", async () => {
  const app = runtime(session("user:two"), dependencies());
  const response = await app.request("/api/v1/funds/GB00BD3RZ582", {}, { FUND_MARKET_USER_ID: "user:one" });
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toMatchObject({
    priceStatus: "unconfigured", holdingsStatus: "unconfigured", prices: [], weights: [],
  });
});
