import worker, {app} from "../../src/index";
import contract from "../../openapi.json";
import { fundMarket } from "../../src/fund-market";
import { eq } from "drizzle-orm";
import {
  closeRuntimeDatabase,
  createRuntimeDatabase,
  schema,
} from "personal-finance-data";
import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";

declare global {
  namespace Cloudflare {
    interface Env {
      HYPERDRIVE: Hyperdrive;
      BETTER_AUTH_URL: string;
    }
    interface GlobalProps {
      mainModule: typeof import("../../src/index");
    }
  }
}

const password = "preview-password-123";
type TestUser = { cookie: string; email: string; id: string };

// Each browser journey has its own client IP, as sign-up is rate limited per IP.
let client = 0;
beforeEach(() => { client++; });

function request(path: string, user?: TestUser, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("cf-connecting-ip", `192.0.2.${client}`);
  if (user) headers.set("cookie", user.cookie);
  if (init.method && init.method !== "GET") headers.set("origin", env.BETTER_AUTH_URL);
  return exports.default.fetch(new URL(path, env.BETTER_AUTH_URL), { ...init, headers });
}

function authenticate(path: string, body: object, user?: TestUser) {
  return request(`/api/finance/auth/${path}`, user, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function signedIn(response: Response): Promise<TestUser> {
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")?.split(";", 1)[0];
  if (!cookie) throw new Error("Missing session cookie");
  expect(cookie.split("=")[0]).toBe(contract.components.securitySchemes.sessionCookie.name);
  const { user } = await response.json<{ user: { email: string; id: string } }>();
  return { cookie, email: user.email, id: user.id };
}

async function createUser(suffix: string): Promise<TestUser> {
  const email = `${suffix}-${crypto.randomUUID()}@example.test`;
  const user = await signedIn(await authenticate("sign-up/email", {
    email, name: `User ${suffix}`, password,
  }));
  expect(user.email).toBe(email);
  return user;
}

async function session(user: TestUser) {
  const response = await request("/api/finance/auth/get-session", user);
  expect(response.status).toBe(200);
  return response.json();
}

describe("Personal Finance browser authentication", () => {
  it("creates a preview identity, restores its session, logs out, and signs in again", async () => {
    const user = await createUser("returning-user");
    await expect(session(user)).resolves.toMatchObject({ user: { email: user.email, id: user.id } });
    expect((await authenticate("sign-out", {}, user)).status).toBe(200);
    await expect(session(user)).resolves.toBeNull();
    const login = await signedIn(await authenticate("sign-in/email", { email: user.email, password }));
    await expect(session(login)).resolves.toMatchObject({ user: { id: user.id } });
  });

  it("rejects expired sessions and duplicate preview identities", async () => {
    const user = await createUser("expiring-user");
    const { client, db } = createRuntimeDatabase(env);
    try {
      await db.update(schema.session)
        .set({ expiresAt: new Date("2000-01-01T00:00:00.000Z") })
        .where(eq(schema.session.userId, user.id));
    } finally {
      await closeRuntimeDatabase(client);
    }
    await expect(session(user)).resolves.toBeNull();
    const duplicate = await authenticate("sign-up/email", {
      email: user.email, name: "Duplicate", password,
    });
    expect(duplicate.status).toBe(422);
  });

  it("serves an authorized projection with an atomic opening balance", async () => {
    const owner = await createUser("household-owner");
    const outsider = await createUser("household-outsider");
    const householdId = crypto.randomUUID();
    const created = await request("/api/v1/households", owner, {
      body: JSON.stringify({ householdId, name: "Private household" }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
      },
      method: "POST",
    });
    expect(created.status).toBe(201);

    const root = `/api/v1/households/${householdId}`;
    const account = await request(`${root}/accounts/with-opening-balance`, owner, {
      body: JSON.stringify({
        accountId: "current",
        assetType: "cash",
        currency: "GBP",
        expectedRevision: 0,
        liquidity: "cash",
        name: "Current account",
        openedOn: "2026-12-01",
        openingBalance: 0,
        provider: "Test bank",
      }),
      headers: {
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
      },
      method: "POST",
    });
    expect(account.status).toBe(201);
    await expect(account.json()).resolves.toEqual({ accountId: "current", revision: 1 });

    const projection = await request(`${root}/projection`, owner);
    expect(projection.status).toBe(200);
    expect(projection.headers.get("cache-control")).toBe("private, no-store");
    await expect(projection.json()).resolves.toMatchObject({
      accounts: { accounts: [{ accountId: "current" }] },
      balances: { balances: [{ accountId: "current", balance: 0, date: "2026-12-01" }] },
      revision: 1,
    });

    const put = (path: string, body: object, key = crypto.randomUUID()) => request(`${root}/${path}`, owner, {
      method: "PUT",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(body),
    });
    expect((await put("planning-members/other", {
      displayName: "Partner", action: "create", expectedRevision: 1,
    })).ok).toBe(true);
    const relationship = { memberId: "primary", otherMemberId: "other", kind: "cohabiting", expectedRevision: 2 };
    expect((await put("relationships", {
      ...relationship, plannedChange: { kind: "married", when: "2030-02-29" },
    })).status).toBe(400);
    const plannedChange = { kind: "married", when: "2030-06" };
    expect((await put("relationships", { ...relationship, plannedChange })).status).toBe(200);
    const refreshed = await request(`${root}/projection`, owner);
    const snapshot = await refreshed.json<{
      balances: { balances: { recordId: string; balance: number; accountId: string; date: string }[] };
    }>();
    expect(snapshot).toMatchObject({
      accounts: { relationships: [{kind: "cohabiting", plannedChange}] }, revision: 3,
    });

    const [opening] = snapshot.balances.balances;
    if (!opening) throw new Error("Missing opening balance");
    const unchanged = { expectedRevision: 3, importId: crypto.randomUUID(), balances: [opening] };
    const key = crypto.randomUUID();
    for (const attempt of [1, 2]) {
      const result = await put("balance-history", unchanged, key);
      expect(result.status, `attempt ${attempt}`).toBe(200);
      await expect(result.json()).resolves.toMatchObject({ revision: 4 });
    }

    const reusedImport = await put("balance-history", { ...unchanged, expectedRevision: 4 });
    expect(reusedImport.status).toBe(400);
    await expect(reusedImport.json()).resolves.toMatchObject({
      error: { code: "invalid_request", message: expect.stringContaining("fresh importId") },
    });
    const corrected = { ...opening, balance: 10 };
    const change = { expectedRevision: 4, importId: crypto.randomUUID() };
    const { recordId, date, accountId } = opening;
    for (const [path, body] of [
      ["balance-history", { ...change, balances: [corrected] }],
      [`accounts/${accountId}/balances/${date}`, { expectedRevision: 4, balance: 10, recordId }],
      ["income-history", { ...change, income: [{ recordId, amount: 10, date, currency: "GBP" }] }],
      ["capital-flow-history", { ...change, flows: [{ recordId, amount: 10, date, accountId, kind: "personalSaving" }] }],
    ] as const) {
      const result = await put(path, body);
      expect(result.status, path).toBe(400);
      await expect(result.json()).resolves.toMatchObject({
        error: { code: "invalid_request", message: expect.stringContaining("fresh recordId") },
      });
    }
    const receipt = (expectedRevision: number, feeAmount: number) => request(`${root}/transfers`, owner, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({ expectedRevision, feeAmount, toAccountId: accountId, amount: 100, transferId: "pay", date }),
    });
    expect((await receipt(4, 1)).status).toBe(400);
    expect((await put("balance-history", {
      ...change, balances: [{ ...corrected, recordId: crypto.randomUUID() }],
    })).status).toBe(200);
    expect((await receipt(5, 0)).status).toBe(201);

    const denied = await request(
      `${root}/projection`,
      outsider,
    );
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({
      error: { code: "household_access_denied" },
    });
  });
});

it("preserves retirement choices through restore, a spending edit and projection export", async () => {
  const owner = await createUser("retirement-owner");
  const households = "/api/v1/households";
  const write = (method: "POST" | "PUT", path: string, body: object) => request(path, owner, {
    method,
    headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
    body: JSON.stringify(body),
  });
  const householdId = crypto.randomUUID();
  const replacementId = crypto.randomUUID();
  const created = await write("POST", households, { householdId, name: "Original household" });
  expect(created.status).toBe(201);
  const retirementDraft = {
    startDate: "2026-01-01", plannedRetirementDate: "2040-01-01", annualSpending: 32000,
    annualNetEmploymentIncome: 50000, delayedIncomeAnnual: 0, delayedIncomeStartDate: "2055-01-01",
    pensionAccessDate: "2050-01-01", pensionAccessOverride: "2048-01-01", taxableWithdrawalTaxRate: 0,
    pensionWithdrawalTaxRate: 0.2, annualEmployeePensionContribution: 12000, annualEmployerPensionContribution: 0,
    lowerIncomeRate: 0.5, currency: "GBP", housingPropertyId: "home", housingStrategy: "release-equity",
    housingReleaseDate: "2055-01-01", housingReleaseTax: 0, housingReleaseFees: 0,
    housingRetainedValue: 0, assumptionSets: [],
  };
  const restored = await write("POST", `${households}/${householdId}/restores`, {
    expectedRevision: 0, replacementId,
    data: {
      members: [{ id: "primary", displayName: "Owner" }],
      accounts: [{
        accountId: "home", name: "Home", assetType: "property", currency: "GBP", liquidity: "illiquid",
        provider: "Example", openedOn: "2020-01-01", closedOn: null,
      }],
      balances: [], income: [], capitalFlows: [], salary: [], transfers: [], recurringFlows: [],
      hmrcObservations: [], hmrcLabels: [],
      settings: {
        baseCurrency: "GBP", expectedAnnualInflation: 0.025, targetIsReal: false,
        targetNetWorth: null, valuationMaxAgeDays: 7, withdrawalRate: 0.04,
      },
      planning: {
        futureCashFlows: [], planningCases: [], emergencyFundPlans: [], forecastAssumptionSets: [],
        spendingBaselines: [], decisionRecords: [], mortgageScenarios: [], foreignExchangeDecisions: [],
        jobMoveScenarios: [], retirementDraft,
      },
    },
  });
  expect(restored.status).toBe(201);
  const root = `${households}/${replacementId}`;
  const planning = await request(`${root}/planning`, owner);
  expect(planning.status).toBe(200);
  const saved = await planning.json<{ revision: number; retirementDraft: typeof retirementDraft }>();
  expect(saved.retirementDraft).toEqual(retirementDraft);
  const edited = { ...saved.retirementDraft, annualSpending: 33000 };
  const update = await write("PUT", `${root}/planning`, { expectedRevision: saved.revision, retirementDraft: edited });
  expect(update.status).toBe(200);
  const projection = await request(`${root}/projection`, owner);
  expect(projection.status).toBe(200);
  await expect(projection.json()).resolves.toMatchObject({ planning: { retirementDraft: edited } });
});

it("serves an honest empty fund snapshot without provider keys in workerd",async ()=>{
  const user = await createUser("market");
  const response = await request("/api/v1/funds/GB00BD3RZ582",user);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({isin:"GB00BD3RZ582",priceStatus:"unconfigured",holdingsStatus:"unconfigured",prices:[],weights:[],holdingsDate:null});
});

it("loads independent providers in workerd and serves the saved disclosure through the authenticated route", async () => {
  const user = await createUser("market-data");
  const isin = "GB00BD3RZ582";
  const today = new Date().toISOString().slice(0, 10);
  const { client, db } = createRuntimeDatabase(env);
  const download = vi.fn(async (url: URL, init: RequestInit) => {
    if (url.href === `https://fundfactsapi.com/api/v1/funds/${isin}` &&
      new Headers(init.headers).get("authorization") === "Bearer example-facts") {
      return Response.json({ isin, data: {
        dataAsOf: today, holdingsBasis: "portfolio", topHoldings: [{ name: "Example", weight: 5 }],
        geography: [], sector: [],
      } });
    }
    if (url.origin === "https://eodhd.com" && url.pathname === "/api/eod/VUAG.LSE") {
      return Response.json([{date: today, close: 104}]);
    }
    if (url.origin === "https://eodhd.com" && url.pathname === `/api/eod/${isin}.EUFUND` &&
      url.searchParams.get("api_token") === "example-price") {
      return Response.json([{ date: today, close: 201.0005, adjusted_close: 100 }]);
    }
    throw new Error("Unexpected provider request");
  });
  try {
    vi.stubGlobal("fetch", download);
    const keys = { FUND_MARKET_USER_ID: user.id, EODHD_API_TOKEN: "example-price", FUNDFACTS_API_KEY: "example-facts" };
    await worker.scheduled({}, { ...env, ...keys });
    expect(download).toHaveBeenCalledTimes(3);
    const result = await fundMarket(db, isin, keys);
    expect(result).toMatchObject({ priceStatus: "available", holdingsStatus: "available" });
    expect(await fundMarket(db, isin, keys)).toEqual(result);
    expect(download).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
    const other = await createUser("market-other");
    const read = async (who: TestUser, id: string) => {
      const req = new Request(new URL(`/api/v1/funds/${id}`, env.BETTER_AUTH_URL), {headers:{cookie: who.cookie}});
      return (await app.fetch(req, {...env, ...keys})).json();
    };
    expect(await read(other, isin)).toMatchObject({prices:[],weights:[],holdingsDate:null});
    expect(await read(other, "IE00BFMXXD54")).toMatchObject({prices:[]});
    expect(await read(user, "IE00BFMXXD54")).toMatchObject({prices:[{date:today,price:104}]});
    expect(await read(user, isin)).toEqual({
      isin, prices: [{ date: today, price: 201.0005 }], holdingsDate: today,
      weights: [{ dimension: "holding", label: "Example", weight: 0.05 }],
      priceStatus: "available", holdingsStatus: "available",
    });
  } finally {
    vi.unstubAllGlobals();
    try {
      await db.delete(schema.fundPrice).where(eq(schema.fundPrice.isin, `${user.id}:IE00BFMXXD54`));
      await db.delete(schema.fundRefresh).where(eq(schema.fundRefresh.isin, `${user.id}:IE00BFMXXD54`));
      await db.delete(schema.fundWeight).where(eq(schema.fundWeight.isin, `${user.id}:${isin}`));
      await db.delete(schema.fundPrice).where(eq(schema.fundPrice.isin, `${user.id}:${isin}`));
      await db.delete(schema.fundRefresh).where(eq(schema.fundRefresh.isin, `${user.id}:${isin}`));
    } finally {
      await closeRuntimeDatabase(client);
    }
  }
});

it("persists a private holdings import in workerd without changing other users' data", async () => {
  const owner = await createUser("disclosure");
  const other = await createUser("other-disclosure");
  const path = "/api/v1/funds/GB00BD3RZ582/personal-disclosure";
  const snapshot = {
    date: "2025-03-31",
    holdings: Array.from({ length: 6904 }, (_, i) => ({
      name: `Example ${i}`,
      country: "US",
      sector: null,
      weight: 0.00012,
    })),
  };
  const init = {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ snapshot, expectedRevision: null }),
  };
  expect((await request(path, undefined, init)).status).toBe(401);
  const saved = await request(path, owner, init);
  expect(saved.status).toBe(200);
  const { revision } = await saved.json() as { revision: string };
  expect(revision).toMatch(/^[a-f0-9]{64}$/);
  expect(await (await request(path, owner)).json()).toEqual({ snapshot, revision });
  expect(await (await request(path, other)).json()).toEqual({ snapshot: null, revision: null });

  const replace = (value: typeof snapshot | null, expectedRevision: string) =>
    request(path, owner, { ...init, body: JSON.stringify({ snapshot: value, expectedRevision }) });
  const revised = { ...snapshot, holdings: snapshot.holdings.slice(0, 1) };
  const updated = await replace(revised, revision);
  expect(updated.status).toBe(200);
  const latest = await updated.json() as { revision: string };
  expect(latest.revision).not.toBe(revision);
  expect((await replace(null, revision)).status).toBe(400);
  expect(await (await request(path, owner)).json()).toEqual({ snapshot: revised, revision: latest.revision });
  const cleared = await (await replace(null, latest.revision)).json() as { saved: boolean; revision: string };
  expect(cleared).toEqual({ saved: true, revision: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect((await request(path, owner, init)).status).toBe(400);
  expect(await (await request(path, owner)).json()).toEqual({ snapshot: null, revision: cleared.revision });
  expect((await replace(revised, cleared.revision)).status).toBe(200);
});

it("isolates private catalogue revisions, allocations and disclosures without enabling provider calls", async () => {
  const owner = await createUser("fund-owner");
  const other = await createUser("fund-other");
  const path = "/api/v1/fund-catalogue";
  const isin = "IE00BK5BQT80";
  const entry = { isin, name: "Other index", category: "Equity", policy: "accumulation",
    hedging: "unspecified", costBps: 20, costDate: "2025-04-30", reportDate: "2025-05-01" };
  const link = { isin, householdId: crypto.randomUUID(), sourceId: "account-pension", basisPoints: 7000 };
  const position = { householdId: link.householdId, sourceId:link.sourceId, isin:"GB00BD3RZ582",
    units: 11.12345678, cashMinor: 15, closingMinor: 320022, date:"2026-03-04" };
  const list = { revision: 0, entries: [entry], allocations: [link], positions:[position] };
  const put = (body: unknown) => ({ method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await request(path, undefined, put(list))).status).toBe(401);
  expect((await request(path, owner, put(list))).status).toBe(200);
  expect(await (await request(path, owner)).json()).toEqual({ ...list, revision: 1 });
  expect(await (await request(path, other)).json()).toEqual({ revision: 0, entries: [], allocations: [] });
  expect((await request(path, owner, put(list))).status).toBe(400);
  expect((await request(path, owner, put({ ...list, revision: 1, allocations: [link, link] }))).status).toBe(400);
  expect((await request(`/api/v1/funds/${isin}`, owner)).status).toBe(400);
  const url = `/api/v1/funds/${isin}/personal-disclosure`;
  const snapshot = { date: '2025-04-30', holdings: [{ name: 'Test', country: null, sector: null, weight: 0.5 }] };
  expect((await request(url, owner, put({ expectedRevision: null, snapshot }))).status).toBe(200);
  expect((await request(path, owner, put({ ...list, revision: 1, allocations: [] }))).status).toBe(200);
  expect(await (await request(path, owner)).json()).toMatchObject({positions:[position]});
  expect((await request(path, owner, put({...list,revision:2,positions:[position,position]}))).status).toBe(400);
  expect(await (await request(url, owner)).json()).toEqual({ snapshot, revision: expect.any(String) });
  expect(await (await request(url, other)).json()).toEqual({ snapshot: null, revision: null });
  expect(await (await request('/api/v1/funds/GB00BD3RZ582/personal-disclosure', owner)).json()).toEqual({ snapshot: null, revision: null });
});

it("isolates editable demos, private sessions and expired households", async () => {
  const start = async () => {
    const result = await request("/api/v1/demo-session", undefined, {method:"POST"});
    expect(result.status).toBe(200);
    const cookie = result.headers.get("set-cookie")!.split(";")[0]!;
    const {householdId, exchangeRateObservations} = await result.json<{householdId:string; exchangeRateObservations:unknown[]}>();
    expect(exchangeRateObservations).toContainEqual(expect.objectContaining({
      fromCurrency: "GBP", toCurrency: "USD", validAt: "2024-12-01", rate: 1.28,
    }));
    return {cookie,householdId,exchangeRateObservations};
  };
  const demo = await start();
  const resumed = await request("/api/v1/demo-session",undefined,{method:"POST",headers:{cookie:demo.cookie}});
  expect(await resumed.json()).toMatchObject({householdId:demo.householdId, exchangeRateObservations:demo.exchangeRateObservations});
  const other = await start();
  expect(other.householdId).not.toBe(demo.householdId);
  const base = "/api/v1/households/" + demo.householdId;
  const headers = {cookie:demo.cookie,"x-finance-demo":demo.householdId};
  const read = (cookie = demo.cookie) => request(base+"/projection",undefined,{headers:{...headers,cookie}});
  const first = await read();
  expect(first.status).toBe(200);
  const projection = await first.json<{revision:number}>();
  expect(projection).toMatchObject({
    salary:{records:expect.arrayContaining([expect.objectContaining({person:"Alex"})])},
    capitalFlows:{flows:expect.arrayContaining([expect.objectContaining({amount:600}),expect.objectContaining({amount:-500})])},
    transfers:{transfers:[expect.objectContaining({receivedAmount:1270})]},
    planning:{taxPosition:{taxYear:"2026-27",profiles:expect.arrayContaining([expect.objectContaining({memberId:"primary"})])}},
  });
  const {revision}=projection;
  const save = await request(base+"/settings",undefined,{
    method:"PUT", headers:{...headers,"content-type":"application/json","idempotency-key":crypto.randomUUID()},
    body:JSON.stringify({expectedRevision:revision, baseCurrency:"GBP",expectedAnnualInflation:0.03,targetIsReal:false,targetNetWorth:null,valuationMaxAgeDays:7,withdrawalRate:0.04}),
  });
  expect(save.status).toBe(200);
  expect(await (await read()).json()).toMatchObject({settings:{settings:{expectedAnnualInflation:0.03}}});
  expect((await read(other.cookie)).status).toBe(401);
  const privateUser = await createUser("private-after-demo");
  const both = demo.cookie+"; "+privateUser.cookie;
  expect((await read(both)).status).toBe(401);
  expect(await (await request("/api/v1/households",undefined,{headers:{cookie:both}})).json()).toEqual({households:[]});
  const {client,db}=createRuntimeDatabase(env);
  try {
    await db.update(schema.demoSession).set({expiresAt:new Date(0)}).where(eq(schema.demoSession.householdId,demo.householdId));
    expect((await read()).status).toBe(401);
    await worker.scheduled({}, env);
    expect(await db.select().from(schema.household).where(eq(schema.household.id,demo.householdId))).toHaveLength(0);
    expect(await db.select().from(schema.household).where(eq(schema.household.id,other.householdId))).toHaveLength(1);
  } finally {
    await closeRuntimeDatabase(client);
  }
});

it.each([
  ["https://thelongsum.com", "/api/auth", "/api/finance/auth"],
  ["https://robbiepalmer.me", "/api/finance/auth", "/api/auth"],
])("generates the Google callback for %s and rejects the other site's auth path", async (origin, path, other) => {
  const bindings = {
    ...env,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: "integration-secret-that-is-at-least-thirty-two-characters",
    GOOGLE_CLIENT_ID: "google-client-test",
    GOOGLE_CLIENT_SECRET: "google-secret-test",
    DEPLOYMENT_ENV: "production",
  };
  const read = (route: string) => app.fetch(new Request(origin + route), bindings);
  expect((await read(other + "/get-session")).status).toBe(404);
  expect((await read(other + "/capabilities")).status).toBe(404);
  const session = await read(path + "/get-session");
  expect(session.status).toBe(200);
  expect(await session.json()).toBeNull();
  expect(await (await read(path + "/capabilities")).json()).toEqual({ methods: ["google"] });
  const response = await app.fetch(new Request(origin + path + "/sign-in/social", {
    method: "POST",
    headers: { origin, "content-type": "application/json", "cf-connecting-ip": "192.0.2.30" },
    body: JSON.stringify({ provider: "google", callbackURL: origin + "/assettracker" }),
  }), bindings);
  expect(response.status).toBe(200);
  const { url } = await response.json<{ url: string }>();
  expect(new URL(url).searchParams.get("redirect_uri")).toBe(origin + path + "/callback/google");
});
