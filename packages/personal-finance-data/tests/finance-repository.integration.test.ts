import type { ForeignExchangeDecisionRecord } from "personal-finance-contracts/foreign-exchange";
import type { FutureCashFlow, Commitment, CashFlowDecision } from "personal-finance-contracts/future-cash-flow";
import type { Position } from "personal-finance-contracts/positions";
import { PropertyIndexHistoryDefinitionSchema, type PropertyIndexHistoryDefinition } from "personal-finance-contracts/property-history";

import { and, asc, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  acceptHmrcImport,
  FinanceValidationError,
  readPersonalCatalogue,
  savePersonalCatalogue,
  type SalaryHistoryRecord,
  type AcceptHmrcImportCommand,
  appendSalaryHistory,
  balanceFact,
  closeAccount,
  closeRuntimeDatabase,
  createAccount,
  createDemo,
  demoSession,
  findDemo,
  purgeExpiredDemos,
  createFounderHousehold,
  createFounderHouseholdCommand,
  createRecurringFlow,
  createRuntimeDatabase,
  deleteRecurringFlow,
  factSource,
  financialAccount,
  financialEntity,
  financialRecord,
  HouseholdAccessDeniedError,
  HouseholdAlreadyExistsError,
  HouseholdRevisionConflictError,
  household,
  householdMembership,
  IdempotencyKeyConflictError,
  importAccountHistory,
  listAuthorizedHouseholds,
  loadFundMarket,
  loadHouseholdAccounts,
  loadHouseholdBalances,
  loadHouseholdCapitalFlowHistory,
  loadHouseholdHmrcEmployment,
  loadHouseholdIncomeHistory,
  loadHouseholdPlanning,
  loadHouseholdProjection,
  loadHouseholdRecurringFlows,
  loadHouseholdSalaryHistory,
  loadHouseholdSettings,
  loadHouseholdTransfers,
  materializeRecurringFlow,
  type RestoreHouseholdCommand,
  personalFundHolding,
  planRecord,
  readPersonalDisclosure,
  recordBalance,
  recordTransfer,
  replaceBalanceHistory,
  replaceCapitalFlowHistory,
  replaceIncomeHistory,
  replacePersonalDisclosure,
  restoreHousehold,
  retirementDraftPlan,
  saveHouseholdPerson,
  saveHouseholdPlanning,
  saveHouseholdRelationship,
  transferFact,
  updateAccountAssumptions,
  updateHouseholdSettings,
  user,
  voidBalance,
  voidSalaryHistoryRecord,
} from "../src";
import * as householdCommand from "../src/household-command";
import * as financeRepository from "../src/finance-repository";
import { savePosition } from "../src/position-repository";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const { client, db } = createRuntimeDatabase({ DATABASE_URL: connectionString });

const ownerId = "integration-owner";
const outsiderId = "integration-outsider";
const digestA = "a".repeat(64);
const digestB = "b".repeat(64);

beforeEach(async () => {
  await db.delete(demoSession);
  await db.delete(household);
  await db.delete(user);
  await db.insert(user).values([
    { email: "owner@example.test", emailVerified: true, id: ownerId, name: "Owner" },
    { email: "outsider@example.test", emailVerified: true, id: outsiderId, name: "Outsider" },
  ]);
});

afterAll(async () => closeRuntimeDatabase(client));

function accountCommand(overrides: Partial<Parameters<typeof createAccount>[3]> = {}) {
  return {
    accountId: "current-account",
    assetType: "cash" as const,
    currency: "GBP" as const,
    expectedRevision: 0,
    idempotencyKey: "20000000-0000-4000-8000-000000000001",
    liquidity: "cash" as const,
    name: "Current account",
    openedOn: "2020-01-01",
    operation: "account.create" as const,
    provider: "Example Bank",
    requestSha256: digestA,
    ...overrides,
  };
}

const openingBalanceCases = [
  { name: "no opening balance", amount: undefined, balances: [] },
  { name: "zero opening balance", amount: 0, balances: [{ balance: 0 }] },
  { name: "a positive opening balance", amount: 1250.5, balances: [{ balance: 1250.5 }] },
  { name: "a negative opening balance", amount: -150, balances: [{ balance: -150 }] },
];

describe("household projection and atomic account creation", () => {
  it.each(openingBalanceCases)("commits $name in one revision and replays it", async ({ amount, balances }) => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const command = accountCommand({ openingBalance: amount });
    const result = await createAccount(db, householdId, ownerId, command);
    expect(result).toEqual({ accountId: command.accountId, replayed: false, revision: 1 });
    await expect(createAccount(db, householdId, ownerId, command))
      .resolves.toEqual({ ...result, replayed: true });
    const projection = await loadHouseholdProjection(db, householdId, ownerId);
    expect(projection.revision).toBe(1);
    expect(projection.accounts.accounts).toMatchObject([{ accountId: command.accountId }]);
    expect(projection.balances.balances).toMatchObject(balances.map((balance) => ({
      ...balance,
      accountId: command.accountId,
      date: command.openedOn,
    })));
  });

  it("rolls back the account, revision, and receipt when PostgreSQL rejects the opening balance", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const command = accountCommand({ openingBalance: 1e16 });

    await expect(createAccount(db, householdId, ownerId, command))
      .rejects.toMatchObject({ cause: { code: "22003" } });
    await expect(loadHouseholdProjection(db, householdId, ownerId)).resolves.toMatchObject({
      accounts: { accounts: [] },
      balances: { balances: [] },
      revision: 0,
    });
    await expect(createAccount(db, householdId, ownerId, {
      ...command,
      openingBalance: 250,
      requestSha256: digestB,
    })).resolves.toMatchObject({ replayed: false, revision: 1 });
  });

  it("rolls back a failed account history import and retries without changing other accounts or kinds", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const { accountId } = await createAccount(db, householdId, ownerId, accountCommand({ openingBalance: 100 }));
    const other = await createAccount(db, householdId, ownerId, accountCommand({
      accountId: "other-account",
      name: "Other account",
      openingBalance: 200,
      expectedRevision: 1,
      idempotencyKey: crypto.randomUUID(),
    }));
    const importHistory = (overrides: Partial<Parameters<typeof importAccountHistory>[3]> = {}) => ({
      accountId,
      expectedRevision: 2,
      idempotencyKey: crypto.randomUUID(),
      operation: "account_history.import",
      requestSha256: digestA,
      balances: [],
      capitalFlows: [],
      capitalFlowKind: "personalSaving" as const,
      replaceCapitalFlows: false,
      ...overrides,
    });
    const olderSaving = { date: "2025-01-01", amount: 50 };
    const external = { date: "2025-02-01", amount: 75 };
    await importAccountHistory(db, householdId, ownerId, importHistory({ capitalFlows: [olderSaving] }));
    await importAccountHistory(db, householdId, ownerId, importHistory({
      expectedRevision: 3, capitalFlows: [external], capitalFlowKind: "external",
    }));
    await importAccountHistory(db, householdId, ownerId, importHistory({
      expectedRevision: 4, accountId: other.accountId, capitalFlows: [olderSaving],
    }));
    const before = await loadHouseholdProjection(db, householdId, ownerId);
    const balance = { date: "2026-01-01", balance: 123 };
    const flow = { date: "2026-01-01", amount: 100 };
    const command = importHistory({
      expectedRevision: 5,
      balances: [balance],
      capitalFlows: [{ ...flow, amount: 1e16 }],
      replaceCapitalFlows: true,
    });
    await expect(importAccountHistory(db, householdId, ownerId, command))
      .rejects.toMatchObject({ cause: { code: "22003" } });
    await expect(loadHouseholdProjection(db, householdId, ownerId)).resolves.toEqual(before);

    const retry = { ...command, capitalFlows: [flow], requestSha256: digestB };
    await expect(importAccountHistory(db, householdId, ownerId, retry))
      .resolves.toEqual({ replayed: false, revision: 6 });
    await expect(importAccountHistory(db, householdId, ownerId, retry))
      .resolves.toEqual({ replayed: true, revision: 6 });

    const after = await loadHouseholdProjection(db, householdId, ownerId);
    expect(after.balances.balances).toHaveLength(3);
    expect(after.balances.balances).toEqual(expect.arrayContaining([
      ...before.balances.balances,
      expect.objectContaining({ accountId, ...balance }),
    ]));
    expect(after.capitalFlows.flows).toHaveLength(3);
    expect(after.capitalFlows.flows).toEqual(expect.arrayContaining([
      ...before.capitalFlows.flows.filter((row) => row.accountId === other.accountId || row.kind === "external"),
      expect.objectContaining({ accountId, ...flow, kind: "personalSaving" }),
    ]));
  });

  it("holds a standalone balance read at the revision seen during authorisation", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const concurrent = createRuntimeDatabase({ DATABASE_URL: connectionString });
    const activeRole = householdCommand.activeRole;
    const read = vi.spyOn(householdCommand, "activeRole").mockImplementationOnce(async (...args) => {
      const role = await activeRole(...args);
      await createAccount(concurrent.db, householdId, ownerId, accountCommand({ openingBalance: 100 }));
      return role;
    });
    try {
      await expect(loadHouseholdBalances(db, householdId, ownerId)).resolves.toMatchObject({ balances: [], revision: 0 });
      await expect(loadHouseholdBalances(db, householdId, ownerId)).resolves.toMatchObject({
        balances: [{ balance: 100 }], revision: 1,
      });
    } finally {
      read.mockRestore();
      await closeRuntimeDatabase(concurrent.client);
    }
  });

  it("reads every section at the same revision when another connection commits midway", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const concurrent = createRuntimeDatabase({ DATABASE_URL: connectionString });
    const readAccounts = financeRepository.readHouseholdAccounts;
    const read = vi.spyOn(financeRepository, "readHouseholdAccounts")
      .mockImplementationOnce(async (...args) => {
        const accounts = await readAccounts(...args);
        await createAccount(concurrent.db, householdId, ownerId, accountCommand({ openingBalance: 100 }));
        return accounts;
      });
    try {
      const projection = await loadHouseholdProjection(db, householdId, ownerId);
      expect(read).toHaveBeenCalledOnce();
      for (const section of Object.values(projection)) {
        expect(typeof section === "number" ? section : section.revision).toBe(0);
      }
      expect(projection.accounts.accounts).toEqual([]);
      expect(projection.balances.balances).toEqual([]);
      await expect(loadHouseholdProjection(db, householdId, ownerId)).resolves.toMatchObject({
        accounts: { accounts: [{ accountId: "current-account" }] },
        balances: { balances: [{ accountId: "current-account", balance: 100 }] },
        revision: 1,
      });
    } finally {
      read.mockRestore();
      await closeRuntimeDatabase(concurrent.client);
    }
  });
});

function backupRestoreCommand(): RestoreHouseholdCommand {
  return {
    operation: "household.restore", expectedRevision: 0, idempotencyKey: crypto.randomUUID(),
    requestSha256: digestA, replacementId: crypto.randomUUID(),
    data: {
      members: [{ id: "primary", displayName: "Account owner" },{id:"other",displayName:"Partner"}],
      relationships:[{memberId:"primary",otherMemberId:"other",kind:"cohabiting",plannedChange:{kind:"married",when:"2030-06"}}],
      accounts: [{
        accountId:"flat",name:"Flat",assetType:"property",currency:"GBP",liquidity:"illiquid",provider:"Example",
        openedOn:"2020-01-01",closedOn:null,ownership:[{memberId:"primary",share:1}],
        propertyProfile:{country:"United Kingdom",region:"Antrim",purchasePrice:150000,allowableCosts:1300,
          receiptId:"savings",expenseId:"savings",history:[
            {date:"2020-01-01",use:"home",rent:0,vacancy:0,management:0,insurance:0,repairs:0},
            {date:"2025-01-01",use:"second",rent:0,vacancy:0,management:0,insurance:0,repairs:0}]},
      },{
        accountId: "savings", name: "Savings", assetType: "cash", currency: "GBP",
        liquidity: "cash", provider: "Example Bank", openedOn: "2024-01-01", closedOn: null,
        ownership: [{ memberId: "primary", share: 1 }],
        expectedAnnualReturn: 0.03, expectedReturnChanges: [{ date: "2025-01-01", rate: 0.04 }],
      },{
        accountId:"equity",name:"Global tracker",assetType:"stocks",taxWrapper:"taxable",currency:"GBP",
        liquidity:"liquid",provider:"Example",openedOn:"2024-01-01",closedOn:null,
        ownership:[{memberId:"other",share:1}],expectedAnnualReturn:0.05,expectedReturnChanges:[],
      },...["work","sipp"].map(accountId=>({
        accountId,name:accountId,assetType:"stocks" as const,taxWrapper:"pension" as const,currency:"GBP" as const,
        liquidity:"illiquid" as const,provider:"Example",openedOn:"2024-01-01",closedOn:null,
        ownership:[{memberId:"primary",share:1}],expectedAnnualReturn:0.05,expectedReturnChanges:[],
      }))],
      balances: [{ accountId: "savings", balance: 1750, date: "2025-01-02" }],
      capitalFlows: [], salary: [], recurringFlows: [],
      income: [{ amount: 1200, currency: "GBP", date: "2025-01-02" },
        { amount: 700, currency: "GBP", date: "2025-01-02", memberId:"other" }],
      transfers: [{
        transferId: "deposit", flowId: "deleted-standing-order", amount: 1200,
        date: "2025-01-01", feeAmount: 0, toAccountId: "savings",
      }],
      settings: {
        baseCurrency: "GBP", expectedAnnualInflation: 0.02, targetIsReal: false,
        targetNetWorth: 100_000, valuationMaxAgeDays: 14, withdrawalRate: 0.04,
      },
      planning: {
        futureCashFlows: [], planningCases: [], emergencyFundPlans: [], decisionRecords: [], mortgageScenarios: [],
        jobMoveScenarios: [], forecastAssumptionSets: [], spendingBaselines: [], foreignExchangeDecisions: [],
        taxPosition: {
          taxYear: "2025-26", profiles: [], contributions: [], disposals: [], unsupportedCases: [],
          income: [{
            id: "employment-income", memberId: "primary", date: "2025-08-01", kind: "employment",
            amountPence: 123_456, evidence: { kind: "observed", sourceRecordId: "hmrc-observation", detail: "Imported return" },
          }],
        },
        fundScenarios:[{
          id:"gia", accountId:"equity", name:"Index fund", memberId:"other", date:"2026-09-20", isin:"GB00BD3RZ582",
          jurisdiction:"england-and-northern-ireland", fund:"uk-accumulation", rules:"reviewed",
          amount:12345.67, pooledCost:11000.12, isa:2000, pay:47000, totalReturn:0.05, incomeYield:0.02,
          dividends:100, interest:200, gains:0, workingYears:10, retirementYears:30, retirementIncome:10000,
          draw:5000, firstRoom:1000, laterRoom:2000, exemptOnly:true,
        }],
        savingScenarios:[{
          id:"save",name:"Extra pension",retirementDate:"2040-01-01",memberId:"other",annualExtra:2400,allowanceDate:"2026-09-20",
          startDate:"2026-10-01",isaUsed:1050,pensionPaid:2100,shockPercent:20,
          tiers:[{employeeRateUpToBasisPoints:400,matchRatioBasisPoints:10000},{employeeRateUpToBasisPoints:800,matchRatioBasisPoints:5000}],
        }],
        householdScenarios:[{
          propertyChanges:[{propertyId:"flat",date:"2030-01-01",use:"rental",rent:1100,vacancy:2,management:12,repairs:200,insurance:105,saleFees:0}],
          rental:{existing:false,start:"2027-05-01",value:200000,region:"england-ni",additional:true,
            costBasis:0,purchaseFees:1300,saleFees:2500,rent:1200,vacancy:4.5,management:8,
            repairs:750,insurance:250,growth:1,loan:120000,interestOnly:true,rate:4.5,years:25,
            resetDate:"2030-01-01",resetRate:6,resetFee:995,saleDate:"2035-05-01",benchmarkRate:3,
            owners:[{memberId:"other",share:40,income:32000,laterIncome:7000},{memberId:"primary",share:60,income:52000,laterIncome:13000}]},
          riskMix:{stocks:63,cash:15,cashRate:2.75},compareId:"early",
          savings:{reserve:7503,transfers:true,targets:[
            {accountId:"work",amount:211.57,start:"2027-01-01",until:"2030-04-01"},
            {accountId:"equity",amount:300,start:"2030-04-01"},
          ]},
          optimiser:{monthlyBudget:501.25,essentialMonthly:1250.50,reserveMonths:6,minimumSuccess:90,validationTrials:5000},
          allocation:{cost:1250.50,source:"savings",overrides:[{accountId:"savings",amount:873.12}]},
          protection:{type:"Critical illness",provider:"Example",product:"Plan A",declinedPercent:6,combine:true,
            retirementTest:{memberId:"primary",until:"2055-11-01"},
            existingLump:4000,support:110.10,incidence:0.15,recovery:20,maxRisk:3.5,discount:2,
            alternatives:[{provider:"Other",product:"B",premiumWaiver:"never",reviewNotes:"Check portability",premiumBasis:"Guaranteed",indexation:"Increasing",premium:7.55,wait:0,limit:0,lump:70000,monthly:0},{premium:35,wait:0,limit:0,monthly:0,lump:20000,declinedPercent:0}],
            coverEnd:"2038-10-01",exclusions:"Check qualifying conditions",
            benefitTaxPercent:20.5,sickPay:540.27,sickMonths:2,initialCost:1500,monthlyCost:340,lumpDelay:1,
            incident:"2030-01-01",memberId:"other",absent:12,wait:1,limit:6,monthly:1000,premium:13.45,lump:200},
          id:"early",name:"Retire separately",currency:"GBP",endDate:"2075-01-01",annualSpending:32000,
          events:[
            {id:"relocate",kind:"move",propertyId:"flat",cashId:"savings",retain:true,date:"2030-01-01",salePrice:0,replacementPrice:0,monthlyRent:1250,tax:0,fees:500,label:"Move"},
            {id:"gap",kind:"break",memberId:"primary",date:"2027-04-01",through:"2027-09-01",niCredits:{from:"2027-05-01",through:"2027-09-01"},label:"Leave"},
            {id:"contract",kind:"consultancy",memberId:"primary",date:"2027-10-01",label:"Contract",dayRate:500,annualCosts:1200,directorSalary:12570,monthlyPension:0,daysPerWeek:5,weeksOff:6,jurisdiction:"england-and-northern-ireland"},
            {id:"child",kind:"cost",date:"2029-04-01",through:"2034-03-01",amount:845.51,label:"Childcare"},
          ],
          members:[
            {memberId:"primary",pensionAccountId:"work",sipp:{accountId:"sipp",intervalMonths:6,transferAmount:2000,fee:7.50,cashMonth:true,workplaceFee:0.5,sippFee:0.25},stopDate:"2040-01-01",monthlyTakeHome:3000,monthlyPension:0,monthlyLaterIncome:0},
            {memberId:"other",stopDate:"2045-01-01",monthlyTakeHome:2000,monthlyPension:0,monthlyLaterIncome:700,laterIncomeDate:"2050-01-01"},
          ],
        },{
          id:"illness",name:"Long illness",currency:"GBP",endDate:"2075-01-01",annualSpending:32000,
          members:[{memberId:"primary",stopDate:"2040-01-01",monthlyTakeHome:3000,monthlyPension:0,monthlyLaterIncome:0}],
          protection:{type:"Income protection",incident:"2030-01-01",memberId:"primary",absent:360,
            wait:6,limit:240,monthly:2000,premium:80,lump:0,premiumWaiver:"claim",
            sickness:{annualPay:47000,weeklyEarnings:903.85,jurisdiction:"wales",esa:"support",creditSsp:false,
              otherIncome:250,esaUntil:"2052-02-01",pensionFrom:"2050-04-01",weeklyPension:100}},
        }],
        retirementDraft: {
          startDate:"2026-01-01",plannedRetirementDate:"2040-01-01",annualSpending:32000,annualNetEmploymentIncome:50000,
          delayedIncomeAnnual:0,delayedIncomeStartDate:"2055-01-01",pensionAccessDate:"2050-01-01",taxableWithdrawalTaxRate:0,
          pensionWithdrawalTaxRate:0.2,annualEmployeePensionContribution:12000,annualEmployerPensionContribution:0,
          lowerIncomeRate:0.5,housingStrategy:"retain-home",housingReleaseDate:"2055-01-01",housingReleaseTax:0,housingReleaseFees:0,
          housingRetainedValue:0,assumptionSets:[],exploration:{riskMix:{stocks:0,cash:100,cashRate:3.5},endAge:97,initialFall:14.5,
          mode:"simulation",seed:4294967295,gridSeed:0,control:false,accessDates:[{accountId:"savings",date:"2045-05-01"}]},
        },
        growthDraft: {
          id: "growth", name: "Growth test", startDate: "2025-01-01", horizonMonths: 24, principal: 10000,
          selectedAccountIds: ["savings"], contributionTiming: "beginning", annualReturn: 0.025, annualFeeRate: 0.002,
          returnConvention: { kind: "nominal-annual", compoundingPeriods: 12 }, returnType: "uncertain-investment",
          wrapper: "isa", taxableGrowthTaxRate: 0, futureInflationRate: 0.02, stressReturnDelta: -0.01, stressInflationDelta: 0.01,
          recurringFlow: { id: "savings", label: "Savings", kind: "contribution", amount: 200, startDate: "2025-01-01", frequency: "monthly" },
          oneOffFlow: { id: "bonus", label: "Bonus", kind: "contribution", amount: 600, startDate: "2025-04-01", frequency: "once" },
        },
      },
      hmrcObservations: [{
        id: "hmrc-observation", memberId: "primary", taxYear: "2025-26", payeReference: "123/TEST",
        acceptedAt: "2026-01-01T00:00:00.000Z", observedTaxablePay: 1234.56,
        sources: [{
          api: "individual-income", version: "1.2", fingerprint: digestB, objectPath: "test-return",
          importedAt: "2026-01-01T00:00:00.000Z",
        }],
      }],
      hmrcLabels: [],
    },
  };
}

describe("normalized Personal Finance store", () => {
  it("restores a household atomically, preserving saved balances, planning, and source links", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const command = backupRestoreCommand();
    const { replacementId, data } = command;
    const { growthDraft } = data.planning;
    if (!growthDraft) throw new Error("Growth draft fixture is missing");
    await expect(restoreHousehold(db, householdId, outsiderId, command)).rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    await expect(restoreHousehold(db, householdId, ownerId, {
      ...command, requestSha256: digestB,
      data: { ...data, planning: { ...data.planning, growthDraft: {
        ...growthDraft, selectedAccountIds: ["missing-account"],
      } } },
    })).rejects.toThrow();
    expect(await listAuthorizedHouseholds(db, ownerId)).toMatchObject([{ householdId, revision: 0 }]);
    await expect(loadHouseholdAccounts(db, replacementId, ownerId)).rejects.toBeInstanceOf(HouseholdAccessDeniedError);

    const fund = data.planning.fundScenarios?.[0];
    if (!fund) throw new Error("Missing test fund");
    const firstAccount = data.accounts.find(a=>a.accountId==="equity");
    if (!firstAccount) throw new Error("Missing first account");
    data.accounts.push({...firstAccount,accountId:"second",name:"Second broker"});
    fund.entries=[{kind:"opening",ref:"start",date:"2026-05-02",units:"10",amount:1100012,fees:0},{kind:"statement",ref:"end",date:"2026-08-02",units:"10",amount:1234567,fees:0}];
    const second = {
      ...fund, id: "second", accountId: "second", name: "Second broker", pooledCost: 11000.12,
      entries: fund.entries.map(entry => ({ ...entry, units: "10.000000000001" })),
    };
    data.planning.fundScenarios?.push({...fund,id:"other-share",entries:undefined,isin:"GB00B3X7QG63",pooledCost:123},second);
    for (const [fundScenarios, reason] of [
      [[fund,{...second,pay:0}], "same income"],
      [[{ ...fund, memberId:"primary" }], "owned solely"],
      [[fund, { ...fund, id:"dup" }], "Only one linked fund"],
    ] as const) {
      await expect(restoreHousehold(db, householdId, ownerId, {
        ...command, idempotencyKey:crypto.randomUUID(), requestSha256:digestB,
        data: { ...data, planning:{ ...data.planning, fundScenarios:[...fundScenarios] } },
      })).rejects.toThrow(reason);
    }
    const scenarios = data.planning.householdScenarios;
    const original = scenarios?.[0];
    if (!scenarios || !original?.rental) throw new Error("Rental fixture missing");
    scenarios.push({
      ...original, id: "hold", name: "Keep rental", compareId: undefined,
      rental: { ...original.rental, resetDate: undefined, saleDate: undefined },
    });
    const restored = await restoreHousehold(db, householdId, ownerId, command);
    expect(restored).toMatchObject({ householdId: replacementId, revision: expect.any(Number) });
    expect(await restoreHousehold(db, householdId, ownerId, command)).toEqual(restored);
    expect(await listAuthorizedHouseholds(db, ownerId)).toMatchObject([{ householdId: replacementId }]);
    await expect(loadHouseholdHmrcEmployment(db, householdId, ownerId)).rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    expect(await loadHouseholdHmrcEmployment(db, replacementId, ownerId)).toMatchObject({ observations: data.hmrcObservations });
    expect((await loadHouseholdIncomeHistory(db, replacementId, ownerId)).income).toEqual(expect.arrayContaining(data.income.map(i => expect.objectContaining(i))));
    expect(await loadHouseholdBalances(db, replacementId, ownerId)).toMatchObject({ balances: data.balances });
    expect(await loadHouseholdTransfers(db, replacementId, ownerId)).toMatchObject({ transfers: data.transfers });
    expect((await loadHouseholdAccounts(db,replacementId,ownerId)).relationships).toMatchObject([
      {kind:"cohabiting",plannedChange:{kind:"married",when:"2030-06"}},
    ]);
    const { planning: loaded } = await loadHouseholdProjection(db, replacementId, ownerId);
    const held = loaded.householdScenarios?.find(plan => plan.id === "hold")?.rental;
    expect(held?.resetDate).toBeUndefined();
    expect(held?.saleDate).toBeUndefined();
    // Plans restored in one transaction share a timestamp. The tie-breaker is a generated UUID.
    const byId = (a:{id:string},b:{id:string}) => a.id.localeCompare(b.id);
    expect({...loaded,householdScenarios:loaded.householdScenarios?.toSorted(byId)})
      .toMatchObject({...data.planning,householdScenarios:data.planning.householdScenarios?.toSorted(byId)});
    await updateAccountAssumptions(db,replacementId,ownerId,{
      accountId:"flat",expectedAnnualReturn:0.04,expectedRevision:restored.revision,idempotencyKey:crypto.randomUUID(),
      requestSha256:digestB,operation:"account_assumptions.update",
    });
    expect(await restoreHousehold(db, householdId, ownerId, command)).toEqual(restored);
    expect((await loadHouseholdAccounts(db,replacementId,ownerId)).accounts.find(a=>a.accountId==="flat")?.propertyProfile).toEqual(data.accounts.find(a=>a.accountId==="flat")?.propertyProfile);
  });

  it("commits linked cash flows, checklists and reserve history at one revision", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    await createAccount(db, householdId, ownerId, accountCommand());
    await saveHouseholdPerson(db, householdId, ownerId, {
      memberId: "other", displayName: "Other member", expectedRevision: 1,
      idempotencyKey: crypto.randomUUID(), requestSha256: digestA, operation: "household_person.create",
    });
    const createdAt = "2026-01-01T10:00:00.000Z";
    const reserve = {
      id: "reserves-v1", seriesId: "reserves", version: 1, status: "active" as const, createdAt,
      name: "Household reserves", essentialMonthlyExpenditure: 1250.23, annualIrregularEssentialCosts: 120,
      monthlyDebtPayments: 0, employmentMonthlyIncome: 2300, monthlySideIncome: 100, accessNeedDays: 4,
      coverageMonths: [3, 6], missingData: ["Confirm side income"],
      accountPolicies: [{
        accountId: "current-account", included: true, kind: "cash" as const, accessDelayDays: 0,
        capitalRiskRate: 0, withdrawalFee: 0, protectionLimit: 100_000, protectionSourceUrl: "https://example.test",
      }],
      stressScenarios: [{
        id: "income-loss", name: "Income interruption", durationMonths: 3, employmentIncomeLossRate: 1,
        sideIncomeDelayMonths: 2, unexpectedCost: 552.227, annualInflationRate: 0.031,
      }],
    };
    const command: Parameters<typeof saveHouseholdPlanning>[3] = {
      expectedRevision: 2,
      idempotencyKey: crypto.randomUUID(),
      operation: "planning.save",
      requestSha256: digestA,
      reserveVersions: [reserve],
      cashFlowPlanning: {
        futureCashFlows: [{
          id: "trip", name: "Trip", kind: "decision", status: "selected", reversibility: "reversible",
          currency: "GBP", planningCaseId: "travel", labels: ["travel"], dependencyIds: [], alternativeToIds: [],
          costSharing: { kind: "shared", shares: [{ memberId: "primary", share: 0.5 }, { memberId: "other", share: 0.5 }] },
          groups: [{ id: "booking", name: "Booking", status: "committed", unresolvedCosts: [
            { id: "luggage", name: "Luggage", date: "2026-04-01" },
          ] }],
          stages: [{
            id: "ticket", direction: "payment", fromAccountId: "current-account", groupId: "booking",
            earliestDate: "2026-01-01", expectedDate: "2026-03-01", latestDate: "2026-04-01",
            minimumAmount: 100, expectedAmount: 135.52, maximumAmount: 200,
            actuals: [{ id: "deposit", date: "2026-01-01", amount: 104.25, direction: "payment" }],
            amountBreakdown: {
              grossAmount: 160.52, netAmount: 135.52, taxAmount: 5, feeAmount: 10,
              deductions: [{ label: "Credit", amount: 10 }], calculationLineage: ["Quote"],
            },
          }],
        }],
        planningCases: [{
          id: "travel", name: "Trip checklist", labels: [],
          checklistItems: [{
            id: "book", title: "Book tickets", category: "Travel", owner: "Me",
            schedule: { kind: "date_range", startsOn: "2026-02-01", endsOn: "2026-03-01" },
            priority: "high", status: "in_progress", dependencyIds: [],
            financialLinks: [{ kind: "payment_action", recordId: "deposit" }],
            statusHistory: [
              { changedAt: createdAt, status: "not_started", changedBy: "Me" },
              { changedAt: "2026-02-02T12:00:00.000Z", status: "in_progress", changedBy: "Me" },
            ],
          }],
        }],
      },
    };
    const saved = await saveHouseholdPlanning(db, householdId, ownerId, command);
    expect(saved).toEqual({ replayed: false, revision: 3 });
    expect(await saveHouseholdPlanning(db, householdId, ownerId, command)).toEqual({ ...saved, replayed: true });
    await expect(loadHouseholdPlanning(db, householdId, ownerId)).resolves.toEqual({
      ...command.cashFlowPlanning, emergencyFundPlans: [reserve],
      forecastAssumptionSets: [], spendingBaselines: [], decisionRecords: [], mortgageScenarios: [], foreignExchangeDecisions: [], jobMoveScenarios: [], propertyIndexHistories: [], revision: 3,
    });
    await expect(loadHouseholdPlanning(db, householdId, outsiderId)).rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    await expect(saveHouseholdPlanning(db, householdId, outsiderId, command)).rejects.toBeInstanceOf(HouseholdAccessDeniedError);

    const revised = {
      ...reserve, id: "reserves-v2", supersedesId: reserve.id, version: 2,
      createdAt: "2026-02-01T10:00:00.000Z", coverageMonths: [4, 8],
    };
    const commandTwo = {
      ...command, expectedRevision: 3, idempotencyKey: crypto.randomUUID(),
      cashFlowPlanning: { futureCashFlows: [], planningCases: [] }, reserveVersions: [revised],
    };
    await expect(saveHouseholdPlanning(db, householdId, ownerId, { ...commandTwo, expectedRevision: 1 }))
      .rejects.toBeInstanceOf(HouseholdRevisionConflictError);
    await expect(saveHouseholdPlanning(db, householdId, ownerId, {
      ...commandTwo, idempotencyKey: crypto.randomUUID(),
      reserveVersions: [{ ...revised, supersedesId: "missing" }],
    })).rejects.toThrow("Reserve versions must extend the active version");
    expect(await loadHouseholdPlanning(db, householdId, ownerId)).toMatchObject({ ...command.cashFlowPlanning, revision: 3 });
    await saveHouseholdPlanning(db, householdId, ownerId, { ...commandTwo, idempotencyKey: crypto.randomUUID() });
    expect(await loadHouseholdPlanning(db, householdId, ownerId)).toEqual({
      futureCashFlows: [], planningCases: [], forecastAssumptionSets: [], spendingBaselines: [], decisionRecords: [], mortgageScenarios: [], foreignExchangeDecisions: [], jobMoveScenarios: [], propertyIndexHistories: [], revision: 4,
      emergencyFundPlans: [{ ...reserve, status: "superseded" }, revised],
    });
  });

  it("round-trips a contractor time-off override and restores matching on the next revision", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    await createAccount(db, householdId, ownerId, accountCommand());
    await createRecurringFlow(db, householdId, ownerId, {
      flowId: "salary", name: "Salary", currency: "GBP", frequency: "monthly", startDate: "2025-01-01",
      toAccountId: "current-account", amount: 3_000, expectedRevision: 1, idempotencyKey: crypto.randomUUID(),
      operation: "recurring_flow.create", requestSha256: digestA,
    });
    const { JobMoveScenarioSchema } = await import("personal-finance-contracts/job-move-scenarios");
    const comparison = {
      salariedRole: "prospective", salariedWeeksOff: 6, workingDaysPerWeek: 5,
      dayRate: 500, annualCosts: 1_250.5, directorSalary: 12_570,
    } as const;
    const scenario = JobMoveScenarioSchema.parse({
      id: "job-offer", name: "Offer", employmentStatus: "employed", currency: "GBP",
      createdAt: "2026-04-06T12:00:00.000Z", updatedAt: "2026-04-06T12:00:00.000Z",
      transitionDate: "2026-04-06", roleStartDate: "2026-04-06", employer: "Example employer",
      baseGrossPay: 80_000, destinationAccountId: "current-account", replacedRecurringFlowIds: ["salary"],
      consultancyComparison: { ...comparison, contractorWeeksOff: 8.25, companyPension: 0 },
    });
    const command = (expectedRevision: number) => ({
      operation: "planning.save" as const, expectedRevision, idempotencyKey: crypto.randomUUID(), requestSha256: digestA,
    });
    await saveHouseholdPlanning(db, householdId, ownerId, { ...command(2), jobMoveScenarios: [scenario] });
    await expect(loadHouseholdPlanning(db, householdId, ownerId)).resolves.toMatchObject({
      jobMoveScenarios: [scenario], revision: 3,
    });
    await saveHouseholdPlanning(db, householdId, ownerId, {
      ...command(3), jobMoveScenarios: [{ ...scenario, name: "Renamed offer", consultancyComparison: undefined }],
    });
    await expect(loadHouseholdPlanning(db, householdId, ownerId)).resolves.toMatchObject({
      jobMoveScenarios: [{ ...scenario, name: "Renamed offer" }], revision: 4,
    });
    await saveHouseholdPlanning(db, householdId, ownerId, {
      ...command(4), jobMoveScenarios: [{ ...scenario, consultancyComparison: comparison }],
    });
    const { jobMoveScenarios } = await loadHouseholdPlanning(db, householdId, ownerId);
    expect(jobMoveScenarios[0]?.consultancyComparison).toEqual(comparison);
  });

  it("preserves forecast history and appends reconciled spending baselines with household ownership", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    await createAccount(db, householdId, ownerId, accountCommand());
    await saveHouseholdPerson(db, householdId, ownerId, {
      memberId: "other", displayName: "Other member", expectedRevision: 1,
      idempotencyKey: crypto.randomUUID(), requestSha256: digestA, operation: "household_person.create",
    });
    const { ForecastAssumptionSetSchema, SpendingBaselineSchema } = await import("personal-finance-contracts/forecast-inputs");
    const createdAt = "2026-01-01T12:00:00.000Z";
    const ownership = {
      kind: "shared",
      shares: [{ memberId: "primary", share: 0.37 }, { memberId: "other", share: 0.63 }],
    };
    const assumption = {
      id: "pay-rise", name: "Pay rise", kind: "income", startDate: "2026-09-01", endDate: "2027-03-01",
      monthlyChange: { minimum: -2.194, expected: 80.54, maximum: 200.11 },
      currency: "GBP", confidence: 0.76, accountId: "current-account", ownership,
      source: { kind: "tax-derived", taxYear: "2026-27", calculationVersion: "calc-1", ruleDatasetVersion: "rules-1" },
      sourceNotes: "Illustrative net pay",
    };
    const set = ForecastAssumptionSetSchema.parse({
      id: "income-v1", name: "Income", seriesId: "income", createdAt, version: 1, assumptions: [assumption],
    });
    const baseline = SpendingBaselineSchema.parse({
      id: "spending-v1", seriesId: "spending", version: 1, status: "active", createdAt,
      effectiveDate: "2025-12-31", annualEssentialSpending: 25000.01, annualDiscretionarySpending: 8000,
      annualDebtCashFlow: 250, currency: "GBP", ownership, sourceNotes: "Reviewed last year",
      source: { kind: "reconciled", periodStartDate: "2025-01-01", periodEndDate: "2025-12-31" },
    });
    const command = (expectedRevision: number) => ({
      operation: "planning.save" as const, expectedRevision, idempotencyKey: crypto.randomUUID(), requestSha256: digestA,
    });
    const first = { ...command(2), forecastAssumptionSets: [set], spendingBaseline: baseline };
    await expect(saveHouseholdPlanning(db, householdId, ownerId, {
      ...first, forecastAssumptionSets: [{ ...set, createdAt: "2026-02-30T12:00:00Z" }],
    })).rejects.toThrow();
    await saveHouseholdPlanning(db, householdId, ownerId, first);
    await expect(saveHouseholdPlanning(db, householdId, ownerId, first)).resolves.toEqual({ replayed: true, revision: 3 });
    await expect(loadHouseholdPlanning(db, householdId, ownerId)).resolves.toMatchObject({
      forecastAssumptionSets: [set], spendingBaselines: [baseline], revision: 3,
    });
    const superseded = { ...set, status: "superseded" as const };
    const next = { ...set, id: "income-v2", supersedesId: set.id, version: 2, assumptions: [] };
    const nextBaseline = { ...baseline, id: "spending-v2", supersedesId: baseline.id, version: 2, currency: "USD" as const };
    await expect(saveHouseholdPlanning(db, householdId, ownerId, {
      ...command(3), forecastAssumptionSets: [{ ...superseded, assumptions: [] }, next],
    })).rejects.toThrow("Superseded forecast assumptions are read-only");
    await expect(saveHouseholdPlanning(db, householdId, ownerId, {
      ...command(3), forecastAssumptionSets: [superseded, next],
      spendingBaseline: { ...nextBaseline, ownership: { kind: "personal", memberId: outsiderId } },
    })).rejects.toThrow("owner must be a household member");
    await expect(loadHouseholdPlanning(db, householdId, ownerId)).resolves.toMatchObject({ forecastAssumptionSets: [set], revision: 3 });
    await saveHouseholdPlanning(db, householdId, ownerId, {
      ...command(3), forecastAssumptionSets: [superseded, next], spendingBaseline: nextBaseline,
    });
    const reloaded = await loadHouseholdPlanning(db, householdId, ownerId);
    expect(reloaded.forecastAssumptionSets.toSorted((a, b) => a.version - b.version)).toEqual([superseded, next]);
    expect(reloaded.spendingBaselines).toEqual([{ ...baseline, status: "superseded" }, nextBaseline]);
    expect(reloaded.revision).toBe(4);
  });
  it("round-trips a saved decision and its checklist link, then appends reconciliation", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const { TrackedFinancialDecisionRecordSchema } = await import("personal-finance-contracts/decision-records");
    const createdAt = "2026-01-01T12:00:00.000Z";
    const decision = TrackedFinancialDecisionRecordSchema.parse({
      id: "travel", kind: "tracked", question: "How should we travel?", decisionDate: "2026-01-01",
      selectedScenario: { id: "train", label: "Train" }, rationale: "Existing connection", action: "Book a ticket",
      forecast: {
        capturedAt: createdAt, calculationVersion: "estimate-1",
        lineage: ["financial-fact", "rate", "tax-rule", "assumption"].map((kind) => ({
          id: kind, kind, label: kind, value: "Reviewed", source: "Example", validAt: "2026-01-01",
        })),
        checkpoints: [{ id: "ticket", label: "Fare", dueDate: "2026-02-01", expectedAmount: 50.123, currency: "GBP" }],
      },
    });
    const plan = {
      id: "travel-planning", name: "Travel", labels: [],
      checklistItems: [{
        id: "check", title: "Check fare", category: "Expenses", owner: "Me",
        priority: "normal" as const, status: "not_started" as const, dependencyIds: [],
        financialLinks: [{ kind: "reconciliation" as const, recordId: decision.id }],
        statusHistory: [{ status: "not_started" as const, changedAt: createdAt, changedBy: "Me" }],
      }],
    };
    const command = (expectedRevision: number) => ({
      operation: "planning.save" as const, expectedRevision, idempotencyKey: crypto.randomUUID(), requestSha256: digestA,
    });
    await saveHouseholdPlanning(db, householdId, ownerId, {
      ...command(0), decisionLedger: { decisionRecords: [decision], mortgageScenarios: [] },
      cashFlowPlanning: { futureCashFlows: [], planningCases: [plan] },
    });
    const reconciled = {
      ...decision,
      observations: [{
        id: "actual", observedAt: "2026-02-01T12:00:00.000Z", actualAmount: 55.12, checkpointId: "ticket",
        note: "Recorded fare", divergenceSources: [{ kind: "changed-reality" as const, label: "Fare change", impactAmount: 4.997 }],
      }],
    };
    await saveHouseholdPlanning(db, householdId, ownerId, {
      ...command(1), decisionLedger: { decisionRecords: [reconciled], mortgageScenarios: [] },
    });
    await expect(loadHouseholdPlanning(db, householdId, ownerId)).resolves.toMatchObject({
      decisionRecords: [reconciled], planningCases: [plan], revision: 2,
    });
    await expect(saveHouseholdPlanning(db, householdId, ownerId, {
      ...command(2), decisionLedger: { decisionRecords: [decision], mortgageScenarios: [] },
    })).rejects.toThrow("only add observations");
  });

  it("retains each adopted FI estimate and keeps old forecasts and households separate", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Forecast home");
    const { AdoptedDecisionForecastRecordSchema } = await import("personal-finance-contracts/decision-records");
    const legacy = AdoptedDecisionForecastRecordSchema.parse({
      id: "legacy", kind: "adopted-forecast", title: "Before FI estimates",
      adoptedAt: "2026-01-01T12:00:00.000Z", calculationVersion: "forecast-1",
      selectedDecisions: [{ id: "travel", name: "Travel" }], undecidedDecisions: [],
      planningCases: [], commitments: [], rates: [], actions: [], assumptionSets: [],
      reservePreference: { coverageMonths: 3 },
      sourceBalances: [{ accountId: "cash", accountName: "Cash", date: "2026-01-01", balance: 120, currency: "GBP" }],
      balanceCheckpoints: [{ date: "2026-02-01", accounts: [
        { accountId: "cash", accountName: "Cash", expectedBalance: 220, currency: "GBP" },
      ] }],
    });
    const original = {
      ...legacy, id: "first",
      fiProjection: { target: 200, through: "2026-02-01", expectedDate: "2026-02-01" },
      undecidedDecisions: [{ id: "move", name: "Move home", planningCaseId: "housing" }],
      planningCases: [{ id: "housing", name: "Housing" }],
      commitments: [{ id: "deposit", name: "Hotel deposit" }],
      assumptionSets: [
        { id: "work", seriesId: "career", name: "Job", version: 2,
          incomeAssumptionIds: ["salary", "bonus"], expenditureAssumptionIds: ["commute"] },
        { id: "rent", seriesId: "home", name: "Rent", version: 1,
          incomeAssumptionIds: [], expenditureAssumptionIds: ["rent", "utilities"] },
      ],
      reviews: [{ id: "check", decisionId: "travel", requestedAt: "2026-01-03T12:00:00.000Z", reason: "New quote" }],
    };
    const revised = { ...legacy, id: "next", calculationVersion: "forecast-2",
      fiProjection: { ...original.fiProjection, target: 300, expectedDate: null } };
    const save = (expectedRevision: number, decisionRecords: (typeof legacy)[]) =>
      saveHouseholdPlanning(db, householdId, ownerId, {
        operation: "planning.save", expectedRevision, idempotencyKey: crypto.randomUUID(), requestSha256: digestA,
        decisionLedger: { decisionRecords, mortgageScenarios: [] },
      });
    await save(0, [legacy, original]);
    await save(1, [legacy, original, revised]);
    const reloaded = await loadHouseholdPlanning(db, householdId, ownerId);
    expect(reloaded.decisionRecords).toEqual(expect.arrayContaining([legacy, original, revised]));
    await expect(save(2, [legacy, { ...original, fiProjection: revised.fiProjection }, revised])).rejects.toThrow("only add observations");
    await expect(loadHouseholdPlanning(db, householdId, outsiderId)).rejects.toBeInstanceOf(HouseholdAccessDeniedError);
  });

  it("round-trips multiple mortgage rates and loads scenarios saved without them", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const { MortgageScenarioSchema } = await import("personal-finance-contracts/mortgage-scenarios");
    const older = MortgageScenarioSchema.parse({
      id: "fixed", name: "Fixed mortgage", createdAt: "2026-01-01", source: {},
      assumptions: {
        purchasePrice: 300_000, availableFunds: 50_000, depositAmount: 50_000,
        firstPaymentDate: "2026-02-01", fixedPeriodEnd: "2028-02-01", initialAnnualRate: 0.03, followOnAnnualRate: 0.05,
        termMonths: 240, repaymentType: "repayment", refinanceFee: 0, purchaseFees: 0, taxes: 0, transactionCosts: 0,
        monthlyOverpayment: 0, overpaymentAllowance: 0, overpaymentChargeRate: 0,
      },
    });
    const variable = MortgageScenarioSchema.parse({
      ...older, id: "variable", name: "Changing variable rates",
      assumptions: { ...older.assumptions, additionalRateChanges: [{ date: "2028-07-01", rate: 0.061 }, { date: "2029-02-01", rate: 0.0575 }] },
    });
    await saveHouseholdPlanning(db, householdId, ownerId, {
      operation: "planning.save", expectedRevision: 0, idempotencyKey: crypto.randomUUID(), requestSha256: digestA,
      decisionLedger: { decisionRecords: [], mortgageScenarios: [older, variable] },
    });
    await saveHouseholdPlanning(db, householdId, ownerId, {
      operation: "planning.save", expectedRevision: 1, idempotencyKey: crypto.randomUUID(), requestSha256: digestB,
      decisionLedger: { decisionRecords: [], mortgageScenarios: [
        { ...older, assumptions: { ...older.assumptions, additionalRateChanges: [] } }, variable,
      ] },
    });
    const { mortgageScenarios } = await loadHouseholdPlanning(db, householdId, ownerId);
    expect(mortgageScenarios.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual([older, variable]);
  });

  it("materialises recurring transfers in one transaction and preserves the source flow", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    await createAccount(db, householdId, ownerId, accountCommand());
    await createRecurringFlow(db, householdId, ownerId, {
      flowId: "rent", name: "Rent", currency: "GBP", frequency: "monthly", startDate: "2025-01-01",
      fromAccountId: "current-account", amount: 100, expectedRevision: 1, idempotencyKey: crypto.randomUUID(),
      operation: "recurring_flow.create", requestSha256: digestA,
    });
    const transfers = [
      { transferId: "rent-jan", fromAccountId: "current-account", date: "2025-01-01", amount: 100, feeAmount: 0 },
      { transferId: "rent-feb", fromAccountId: "current-account", date: "2025-02-01", amount: 100, feeAmount: 0 },
    ];
    const command = {
      expectedRevision: 2, flowId: "rent", operation: "transfer.materialize" as const,
      transfers, idempotencyKey: crypto.randomUUID(), requestSha256: digestA,
    };
    await expect(materializeRecurringFlow(db, householdId, ownerId, {
      ...command, idempotencyKey: crypto.randomUUID(), transfers: [...transfers, {
        transferId: "wrong", fromAccountId: "current-account", date: "2025-01-01", amount: 100, feeAmount: 0,
      }],
    })).rejects.toThrow("date order");
    await expect(loadHouseholdTransfers(db, householdId, ownerId)).resolves.toMatchObject({ transfers: [], revision: 2 });
    await expect(materializeRecurringFlow(db, householdId, ownerId, command)).resolves.toEqual({ replayed: false, revision: 3 });
    await expect(materializeRecurringFlow(db, householdId, ownerId, command)).resolves.toEqual({ replayed: true, revision: 3 });
    const result = await loadHouseholdTransfers(db, householdId, ownerId);
    expect(result.transfers).toHaveLength(2);
    expect(result.transfers.every(({ flowId }) => flowId === "rent")).toBe(true);
  });

  it("replays founder household creation without creating duplicate tenancy", async () => {
    const command = {
      householdId: "A0000000-0000-4000-8000-000000000001",
      idempotencyKey: "40000000-0000-4000-8000-000000000001",
      name: "Founder household",
      operation: "household.create" as const,
      requestSha256: digestA,
    };

    const first = await createFounderHouseholdCommand(db, ownerId, command);
    const replay = await createFounderHouseholdCommand(db, ownerId, command);

    expect(first).toEqual({
      householdId: command.householdId.toLowerCase(),
      replayed: false,
      revision: 0,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    await expect(createFounderHouseholdCommand(db, ownerId, {
      ...command,
      requestSha256: digestB,
    })).rejects.toBeInstanceOf(IdempotencyKeyConflictError);
    await expect(createFounderHouseholdCommand(db, ownerId, {
      ...command,
      idempotencyKey: "40000000-0000-4000-8000-000000000002",
    })).rejects.toBeInstanceOf(HouseholdAlreadyExistsError);
  });

  it("uses active household membership as the read authorization predicate", async () => {
    const created = await createFounderHousehold(db, ownerId, "Founder household");

    await expect(listAuthorizedHouseholds(db, ownerId)).resolves.toEqual([
      expect.objectContaining({ householdId: created.householdId, revision: 0, role: "owner" }),
    ]);
    await expect(listAuthorizedHouseholds(db, outsiderId)).resolves.toEqual([]);
    await expect(loadHouseholdAccounts(db, created.householdId, outsiderId))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);
  });

  it("authorises retries and keeps rejected keys reserved across different household writes", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const account = accountCommand();
    await createAccount(db, householdId, ownerId, account);
    await expect(createAccount(db, householdId, outsiderId, account))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    await expect(createAccount(db, householdId, ownerId, { ...account, requestSha256: digestB }))
      .rejects.toBeInstanceOf(IdempotencyKeyConflictError);

    const balance = {
      accountId: account.accountId,
      balance: 100,
      date: account.openedOn,
      expectedRevision: 0,
      idempotencyKey: crypto.randomUUID(),
      operation: "balance.record" as const,
      recordId: crypto.randomUUID(),
      requestSha256: digestB,
    };
    const record = (command: typeof balance) => recordBalance(db, householdId, ownerId, command);
    await expect(record(balance)).rejects.toMatchObject({ expectedRevision: 0, actualRevision: 1 });
    await expect(createAccount(db, householdId, ownerId, {
      ...account, idempotencyKey: balance.idempotencyKey, requestSha256: digestB,
    })).rejects.toBeInstanceOf(IdempotencyKeyConflictError);
    await expect(record({ ...balance, expectedRevision: 1, idempotencyKey: crypto.randomUUID() }))
      .resolves.toEqual({ recordId: balance.recordId, replayed: false, revision: 2 });
    await expect(record(balance)).rejects.toMatchObject({ expectedRevision: 0, actualRevision: 2 });
    await expect(createAccount(db, householdId, ownerId, account))
      .resolves.toEqual({ accountId: account.accountId, replayed: true, revision: 1 });
    expect((await loadHouseholdBalances(db, householdId, ownerId)).revision).toBe(2);
  });

  it("prevents an archive from closing the household during a revision write", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
    const concurrent = createRuntimeDatabase({ DATABASE_URL: connectionString });
    try {
      await householdCommand.runRevisionCommand(db, householdId, ownerId, accountCommand(), {
        resourceType: "household",
        responseStatus: 200,
        async persist() {
          // NO KEY UPDATE would be compatible with a foreign key lock alone.
          await expect(concurrent.db.transaction(async (tx) => {
            await tx.select().from(household).where(eq(household.id, householdId))
              .for("no key update", { noWait: true });
          })).rejects.toMatchObject({ cause: { code: "55P03" } });
          return { resourceId: householdId };
        },
        result: () => ({}),
      });
    } finally {
      await closeRuntimeDatabase(concurrent.client);
    }
  });

  it("lets only one concurrent writer advance a household revision", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const results = await Promise.allSettled([
      createAccount(db, householdId, ownerId, accountCommand()),
      createAccount(db, householdId, ownerId, accountCommand({
        accountId: "savings-account",
        idempotencyKey: "20000000-0000-4000-8000-000000000002",
        name: "Savings account",
        requestSha256: digestB,
      })),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({ reason: expect.any(HouseholdRevisionConflictError) });
    const workspace = await loadHouseholdAccounts(db, householdId, ownerId);
    expect(workspace).toMatchObject({ revision: 1, role: "owner" });
    expect(workspace.accounts).toHaveLength(1);
  });

  it("versions owned shares and keeps planning people separate from authorization", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const person = {
      memberId: outsiderId,
      displayName: "Taylor",
      expectedRevision: 0,
      idempotencyKey: crypto.randomUUID(),
      operation: "household_person.create" as const,
      requestSha256: digestA,
    };
    const added = await saveHouseholdPerson(db, householdId, ownerId, person);
    await expect(saveHouseholdPerson(db, householdId, ownerId, person))
      .resolves.toEqual({ ...added, replayed: true });
    await expect(listAuthorizedHouseholds(db, outsiderId)).resolves.toEqual([]);
    const account = await createAccount(db, householdId, ownerId, accountCommand({
      expectedRevision: added.revision,
      ownership: [{ memberId: "primary", share: 1 }],
    }));
    const rename = {
      ...person,
      displayName: "Taylor Example",
      birthMonth: "1990-02",
      expectedRevision: account.revision,
      idempotencyKey: crypto.randomUUID(),
      operation: "household_person.rename" as const,
    };
    await expect(saveHouseholdPerson(db, householdId, outsiderId, rename))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    await expect(saveHouseholdPerson(db, householdId, ownerId, { ...rename, birthMonth: "1990-13" }))
      .rejects.toThrow("Enter a valid birth month");
    await expect(saveHouseholdPerson(db, householdId, ownerId, {
      ...rename, defaultCashAccountId: account.accountId,
    })).rejects.toThrow("owned by this person");
    const renamed = await saveHouseholdPerson(db, householdId, ownerId, rename);
    const ownership = [{ memberId: outsiderId, share: 0.4 }, { memberId: "primary", share: 0.6 }];
    const edit = {
      accountId: account.accountId,
      expectedRevision: renamed.revision,
      idempotencyKey: crypto.randomUUID(),
      operation: "account_assumptions.update" as const,
      ownership,
      requestSha256: digestA,
    };
    await expect(updateAccountAssumptions(db, householdId, ownerId, {
      ...edit, ownership: [{ memberId: "other-household", share: 1 }],
    })).rejects.toThrow("Household person was not found");
    const edited = await updateAccountAssumptions(db, householdId, ownerId, edit);
    await expect(loadHouseholdAccounts(db, householdId, ownerId)).resolves.toMatchObject({
      accounts: [{ accountId: account.accountId, ownership }],
      members: [{ id: "primary", displayName: "Me" }, { id: outsiderId, displayName: "Taylor Example", birthMonth: "1990-02" }],
      revision: edited.revision,
    });
    await saveHouseholdPerson(db, householdId, ownerId, {
      ...rename, expectedRevision: edited.revision, idempotencyKey: crypto.randomUUID(), birthMonth: null,
    });
    const { members } = await loadHouseholdAccounts(db, householdId, ownerId);
    expect(members?.find(({ id }) => id === outsiderId)).not.toHaveProperty("birthMonth");
    const set = await saveHouseholdPerson(db, householdId, ownerId, {
      ...rename, expectedRevision: edited.revision + 1, idempotencyKey: crypto.randomUUID(),
      defaultCashAccountId: account.accountId,
    });
    const readPerson = async () => (await loadHouseholdAccounts(db, householdId, ownerId)).members.find(m => m.id === outsiderId);
    expect(await readPerson()).toMatchObject({ defaultCashAccountId: account.accountId });
    await saveHouseholdPerson(db, householdId, ownerId, {
      ...rename, expectedRevision: set.revision, idempotencyKey: crypto.randomUUID(), defaultCashAccountId: null,
    });
    expect(await readPerson()).not.toHaveProperty("defaultCashAccountId");
    const forecast = { startDate: "2057-03-02", asOfDate: "2026-04-06", source: "Personal forecast", annualNet: 1234.56 };
    let revision = set.revision + 1;
    for (const statePension of [{ ...forecast, qualifyingYears: 13, accruedNet: 0 }, forecast, undefined, null]) {
      const command = { ...rename, statePension, expectedRevision: revision, idempotencyKey: crypto.randomUUID() };
      revision = (await saveHouseholdPerson(db, householdId, ownerId, command)).revision;
      expect((await saveHouseholdPerson(db, householdId, ownerId, command)).replayed).toBe(true);
      const people = (await loadHouseholdAccounts(db, householdId, ownerId)).members;
      expect(people.find(m => m.id === outsiderId)?.statePension).toEqual(statePension === null ? undefined : statePension ?? forecast);
      expect(people.find(m => m.id === "primary")?.statePension).toBeUndefined();
    }
  });

  it.each(["viewer","editor","owner"] as const)("keeps unfiltered records private from a linked %s", async (role) => {
    const {householdId} = await createFounderHousehold(db, ownerId, "Private");
    await db.insert(financialEntity).values({householdId,kind:"person",name:"Another person",externalKey:"partner",authenticatedUserId:outsiderId});
    await db.insert(householdMembership).values({householdId,userId:outsiderId,role,status:"active",activatedAt:new Date()});
    expect(await listAuthorizedHouseholds(db,outsiderId)).toEqual([]);
    for (const read of [loadHouseholdProjection,loadHouseholdSalaryHistory,loadHouseholdHmrcEmployment,loadHouseholdBalances,loadHouseholdPlanning]) {
      await expect(read(db,householdId,outsiderId)).rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    }
    await expect(saveHouseholdPerson(db,householdId,outsiderId,{
      operation:"household_person.rename",memberId:"primary",displayName:"Other",expectedRevision:0,
      idempotencyKey:crypto.randomUUID(),requestSha256:digestA,
    })).rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    expect((await loadHouseholdAccounts(db,householdId,ownerId)).revision).toBe(0);
  });

  it("saves only explicit household relationships and preserves membership access", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const savedMember = await saveHouseholdPerson(db, householdId, ownerId, {
      memberId: "taylor",
      displayName: "Taylor",
      expectedRevision: 0,
      idempotencyKey: crypto.randomUUID(),
      operation: "household_person.create",
      requestSha256: digestA,
    });
    expect((await loadHouseholdAccounts(db, householdId, ownerId)).relationships).toEqual([]);
    const relationship = {
      memberId: " primary ",
      otherMemberId: " taylor ",
      kind: "married" as const,
      plannedChange:{kind:"cohabiting" as const,when:"2030-07-28"},
      expectedRevision: savedMember.revision,
      idempotencyKey: crypto.randomUUID(),
      operation: "household_relationship.set" as const,
      requestSha256: digestB,
    };
    await expect(saveHouseholdRelationship(db, householdId, outsiderId, relationship))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    const saved = await saveHouseholdRelationship(db, householdId, ownerId, relationship);
    await expect(saveHouseholdRelationship(db, householdId, ownerId, relationship))
      .resolves.toMatchObject({ revision: saved.revision, replayed: true });
    const rows = (await loadHouseholdAccounts(db, householdId, ownerId)).relationships;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe("married");
    expect(rows[0]?.plannedChange).toEqual(relationship.plannedChange);
    const changed = await saveHouseholdRelationship(db,householdId,ownerId,{
      ...relationship, kind: "cohabiting", plannedChange: undefined,
      expectedRevision: saved.revision, idempotencyKey: crypto.randomUUID(),
    });
    expect((await loadHouseholdAccounts(db,householdId,ownerId)).relationships[0]?.plannedChange).toBeUndefined();
    const cancelled = await saveHouseholdRelationship(db,householdId,ownerId,{
      ...relationship,plannedChange:null,expectedRevision:changed.revision,idempotencyKey:crypto.randomUUID(),
    });
    expect((await loadHouseholdAccounts(db,householdId,ownerId)).relationships[0]?.plannedChange).toBeUndefined();
    expect(new Set([rows[0]?.memberId, rows[0]?.otherMemberId])).toEqual(new Set(["primary", "taylor"]));
    await expect(listAuthorizedHouseholds(db, outsiderId)).resolves.toEqual([]);
    await saveHouseholdRelationship(db, householdId, ownerId, {
      ...relationship,
      memberId: "taylor",
      otherMemberId: "primary",
      kind: null,plannedChange:null,
      expectedRevision: cancelled.revision,
      idempotencyKey: crypto.randomUUID(),
    });
    expect((await loadHouseholdAccounts(db, householdId, ownerId)).relationships).toEqual([]);
  });

  it("versions account assumptions, replaces the return for the same date, and preserves them on closure", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const { accountId } = await createAccount(db, householdId, ownerId, accountCommand({
      expectedAnnualReturn: 0.023,
      taxWrapper: "isa",
    }));
    expect((await loadHouseholdAccounts(db, householdId, ownerId)).accounts[0]?.taxWrapper).toBe("isa");
    const change = {
      accountId,
      expectedRevision: 1,
      idempotencyKey: crypto.randomUUID(),
      liquidity: "liquid" as const,
      taxWrapper: "lifetime-isa" as const,
      operation: "account_assumptions.update" as const,
      requestSha256: digestA,
      returnChange: { effectiveFrom: "2025-01-01", rate: 0.07 },
    };
    await expect(updateAccountAssumptions(db, householdId, outsiderId, change))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    const first = await updateAccountAssumptions(db, householdId, ownerId, change);
    await expect(updateAccountAssumptions(db, householdId, ownerId, change))
      .resolves.toEqual({ ...first, replayed: true });
    await expect(updateAccountAssumptions(db, householdId, ownerId, {
      ...change, idempotencyKey: crypto.randomUUID(),
    })).rejects.toBeInstanceOf(HouseholdRevisionConflictError);
    const updated = await updateAccountAssumptions(db, householdId, ownerId, {
      ...change,
      expectedRevision: first.revision,
      taxWrapper: undefined,
      idempotencyKey: crypto.randomUUID(),
      requestSha256: digestB,
      returnChange: { ...change.returnChange, rate: 0.08 },
    });
    await closeAccount(db, householdId, ownerId, {
      accountId,
      closedOn: "2026-01-01",
      expectedRevision: updated.revision,
      idempotencyKey: crypto.randomUUID(),
      operation: "account.close",
      requestSha256: digestA,
      transferId: "closing-transfer",
    });
    const workspace = await loadHouseholdAccounts(db, householdId, ownerId);
    expect(workspace.accounts).toMatchObject([{
      accountId,
      closedOn: "2026-01-01",
      expectedAnnualReturn: 0.023,
      taxWrapper: "lifetime-isa",
      expectedReturnChanges: [{ date: "2025-01-01", rate: 0.08 }],
      liquidity: "liquid",
    }]);
  });

  it("saves mortgage terms and their linked account and revises the schedule with the rate", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const home = await createAccount(db, householdId, ownerId, accountCommand({ assetType: "property" }));
    const terms = {
      firstPaymentDate: "2026-02-01",
      remainingTermMonths: 264,
      fees: [{ date: "2026-02-01", amount: 499 }],
      overpaymentAllowance: { amount: 20_000, chargeRate: 0.02 },
      overpayments: [{ date: "2026-02-01", amount: 100 }, { date: "2026-02-01", amount: 50 }],
      termChanges: [{ date: "2026-11-01", remainingTermMonths: 250 }],
    };
    const mortgage = await createAccount(db, householdId, ownerId, accountCommand({
      accountId: "mortgage",
      assetType: "mortgage",
      expectedRevision: home.revision,
      idempotencyKey: crypto.randomUUID(),
      linkedAccountId: home.accountId,
      mortgageTerms: terms,
    }));
    const workspace = await loadHouseholdAccounts(db, householdId, ownerId);
    expect(workspace.accounts).toContainEqual(expect.objectContaining({
      accountId: "mortgage",
      linkedAccountId: home.accountId,
      mortgageTerms: terms,
    }));
    const updatedTerms = { ...terms, fees: [], remainingTermMonths: 240 };
    const update = {
      accountId: mortgage.accountId,
      expectedRevision: mortgage.revision,
      idempotencyKey: crypto.randomUUID(),
      mortgageTerms: updatedTerms,
      operation: "account_assumptions.update" as const,
      requestSha256: digestA,
      returnChange: { effectiveFrom: "2026-02-01", rate: 0.045 },
    };
    await expect(updateAccountAssumptions(db, householdId, ownerId, {
      ...update,
      accountId: home.accountId,
    })).rejects.toThrow("Mortgage terms require a mortgage account");
    const edited = await updateAccountAssumptions(db, householdId, ownerId, update);
    const reloaded = await loadHouseholdAccounts(db, householdId, ownerId);
    expect(reloaded.revision).toBe(edited.revision);
    expect(reloaded.accounts).toContainEqual(expect.objectContaining({
      accountId: "mortgage",
      expectedReturnChanges: [{ date: "2026-02-01", rate: 0.045 }],
      linkedAccountId: home.accountId,
      mortgageTerms: updatedTerms,
    }));

    const recordedPayments = [{ date: "2026-01-31", amount: 703.40 }];
    const entered = await updateAccountAssumptions(db, householdId, ownerId, {
      ...update,
      expectedRevision: edited.revision,
      idempotencyKey: crypto.randomUUID(),
      mortgageTerms: { ...updatedTerms, recordedPayments },
      returnChange: undefined,
    });
    await updateAccountAssumptions(db, householdId, ownerId, {
      ...update,
      expectedRevision: entered.revision,
      idempotencyKey: crypto.randomUUID(),
      mortgageTerms: { ...updatedTerms, remainingTermMonths: 230 },
      returnChange: undefined,
    });
    const withPayments = await loadHouseholdAccounts(db, householdId, ownerId);
    expect(withPayments.accounts.find(({ accountId }) => accountId === "mortgage")?.mortgageTerms)
      .toEqual({ ...updatedTerms, remainingTermMonths: 230, recordedPayments });
  });

  it("retains corrections as immutable bitemporal history", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    const account = await createAccount(db, householdId, ownerId, accountCommand());
    const [storedAccount] = await db.select({ id: financialAccount.id })
      .from(financialAccount)
      .where(and(
        eq(financialAccount.householdId, householdId),
        eq(financialAccount.externalKey, account.accountId),
      ))
      .limit(1);
    if (!storedAccount) throw new Error("Stored account is missing");
    const [source] = await db.insert(factSource).values({
      createdByUserId: ownerId,
      householdId,
      kind: "manual",
      label: "Manual balance",
    }).returning({ id: factSource.id });
    if (!source) throw new Error("Source creation failed");
    const [original] = await db.insert(financialRecord).values({
      acceptedAt: new Date("2026-01-02T10:00:00Z"),
      createdByUserId: ownerId,
      householdId,
      recordKind: "balance",
      sourceId: source.id,
      validFrom: "2026-01-01",
    }).returning({ id: financialRecord.id });
    if (!original) throw new Error("Original fact creation failed");
    await db.insert(balanceFact).values({
      accountId: storedAccount.id,
      balance: "100.00",
      currency: "GBP",
      householdId,
      recordId: original.id,
    });
    const [correction] = await db.insert(financialRecord).values({
      acceptedAt: new Date("2026-01-03T10:00:00Z"),
      correctsRecordId: original.id,
      createdByUserId: ownerId,
      householdId,
      recordKind: "balance",
      sourceId: source.id,
      validFrom: "2026-01-01",
    }).returning({ id: financialRecord.id });
    if (!correction) throw new Error("Correction creation failed");
    await db.insert(balanceFact).values({
      accountId: storedAccount.id,
      balance: "110.00",
      currency: "GBP",
      householdId,
      recordId: correction.id,
    });

    const history = await db.select({
      acceptedAt: financialRecord.acceptedAt,
      balance: balanceFact.balance,
      correctsRecordId: financialRecord.correctsRecordId,
    }).from(financialRecord).innerJoin(balanceFact, and(
      eq(balanceFact.householdId, financialRecord.householdId),
      eq(balanceFact.recordId, financialRecord.id),
    )).where(eq(financialRecord.householdId, householdId)).orderBy(asc(financialRecord.acceptedAt));

    expect(history).toEqual([
      expect.objectContaining({ balance: "100.00000000", correctsRecordId: null }),
      expect.objectContaining({ balance: "110.00000000", correctsRecordId: original.id }),
    ]);
    await expect(db.update(financialRecord).set({ isVoid: true }).where(eq(financialRecord.id, original.id)))
      .rejects.toMatchObject({
        cause: expect.objectContaining({ message: expect.stringMatching(/immutable/) }),
      });
  });

  it("records and replays correction-aware account balances", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    const account = await createAccount(db, householdId, ownerId, accountCommand());
    const firstCommand = {
      accountId: account.accountId,
      balance: 100,
      date: "2026-12-01",
      expectedRevision: 1,
      idempotencyKey: "60000000-0000-4000-8000-000000000001",
      operation: "balance.record" as const,
      recordId: "70000000-0000-4000-8000-000000000001",
      requestSha256: digestA,
    };

    await expect(recordBalance(db, householdId, ownerId, { ...firstCommand, balance: NaN }))
      .rejects.toThrow("finite");
    const first = await recordBalance(db, householdId, ownerId, firstCommand);
    const replay = await recordBalance(db, householdId, ownerId, firstCommand);
    const correction = await recordBalance(db, householdId, ownerId, {
      ...firstCommand,
      balance: 125,
      expectedRevision: 2,
      idempotencyKey: "60000000-0000-4000-8000-000000000002",
      recordId: "70000000-0000-4000-8000-000000000002",
      requestSha256: digestB,
    });

    expect(first).toEqual({
      recordId: firstCommand.recordId,
      replayed: false,
      revision: 2,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(correction.revision).toBe(3);
    await expect(loadHouseholdBalances(db, householdId, ownerId)).resolves.toEqual({
      balances: [{
        accountId: account.accountId,
        balance: 125,
        date: "2026-12-01",
        recordId: correction.recordId,
      }],
      revision: 3,
      role: "owner",
    });
    await expect(loadHouseholdBalances(db, householdId, outsiderId))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);

    const deletionCommand = {
      accountId: account.accountId,
      date: "2026-12-01",
      expectedRevision: 3,
      idempotencyKey: "60000000-0000-4000-8000-000000000003",
      operation: "balance.void" as const,
      recordId: "70000000-0000-4000-8000-000000000003",
      requestSha256: digestA,
    };
    const deletion = await voidBalance(
      db,
      householdId,
      ownerId,
      deletionCommand,
    );
    const deletionReplay = await voidBalance(
      db,
      householdId,
      ownerId,
      deletionCommand,
    );
    expect(deletion).toEqual({
      recordId: deletionCommand.recordId,
      replayed: false,
      revision: 4,
    });
    expect(deletionReplay).toEqual({ ...deletion, replayed: true });
    await expect(loadHouseholdBalances(db, householdId, ownerId)).resolves.toEqual({
      balances: [],
      revision: 4,
      role: "owner",
    });
  });

  it("closes an account with its transfer and closing balances atomically", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    await createAccount(db, householdId, ownerId, accountCommand());
    await createAccount(db, householdId, ownerId, accountCommand({
      accountId: "savings-account",
      expectedRevision: 1,
      idempotencyKey: "20000000-0000-4000-8000-000000000002",
      name: "Savings account",
      requestSha256: digestB,
    }));
    await recordBalance(db, householdId, ownerId, {
      accountId: "current-account",
      balance: 100,
      date: "2026-12-01",
      expectedRevision: 2,
      idempotencyKey: "60000000-0000-4000-8000-000000000011",
      operation: "balance.record",
      recordId: "70000000-0000-4000-8000-000000000011",
      requestSha256: digestA,
    });
    await recordBalance(db, householdId, ownerId, {
      accountId: "savings-account",
      balance: 50,
      date: "2026-12-01",
      expectedRevision: 3,
      idempotencyKey: "60000000-0000-4000-8000-000000000012",
      operation: "balance.record",
      recordId: "70000000-0000-4000-8000-000000000012",
      requestSha256: digestB,
    });
    const command = {
      accountId: "current-account",
      closedOn: "2026-12-01",
      expectedRevision: 4,
      idempotencyKey: "80000000-0000-4000-8000-000000000001",
      operation: "account.close" as const,
      requestSha256: digestA,
      transferId: "closing-transfer",
      transferToAccountId: "savings-account",
    };

    const closed = await closeAccount(db, householdId, ownerId, command);
    const replay = await closeAccount(db, householdId, ownerId, command);

    expect(closed).toEqual({
      accountId: "current-account",
      replayed: false,
      revision: 5,
    });
    expect(replay).toEqual({ ...closed, replayed: true });
    await expect(loadHouseholdAccounts(db, householdId, ownerId)).resolves.toMatchObject({
      accounts: expect.arrayContaining([
        expect.objectContaining({
          accountId: "current-account",
          closedOn: "2026-12-01",
          version: 2,
        }),
        expect.objectContaining({
          accountId: "savings-account",
          closedOn: null,
          version: 1,
        }),
      ]),
      revision: 5,
    });
    await expect(loadHouseholdBalances(db, householdId, ownerId)).resolves.toMatchObject({
      balances: expect.arrayContaining([
        expect.objectContaining({ accountId: "current-account", balance: 0 }),
        expect.objectContaining({ accountId: "savings-account", balance: 150 }),
      ]),
      revision: 5,
    });
    await expect(loadHouseholdTransfers(db, householdId, ownerId)).resolves.toMatchObject({
      transfers: [expect.objectContaining({ transferId: "closing-transfer" })],
    });
  });

  it("versions household settings and replays the recorded version", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    await expect(loadHouseholdSettings(db, householdId, ownerId)).resolves.toEqual({
      revision: 0,
      role: "owner",
      settings: {
        baseCurrency: "GBP",
        expectedAnnualInflation: 0.025,
        targetIsReal: false,
        targetNetWorth: null,
        valuationMaxAgeDays: 7,
        version: 1,
        withdrawalRate: 0.04,
      },
    });
    const firstCommand = {
      baseCurrency: "GBP" as const,
      expectedAnnualInflation: 0.03,
      expectedRevision: 0,
      idempotencyKey: "80000000-0000-4000-8000-000000000001",
      operation: "household_settings.update" as const,
      requestSha256: digestA,
      targetIsReal: true,
      targetNetWorth: 1_000_000,
      valuationMaxAgeDays: 14,
      withdrawalRate: 0.035,
    };
    const first = await updateHouseholdSettings(
      db,
      householdId,
      ownerId,
      firstCommand,
    );
    await updateHouseholdSettings(db, householdId, ownerId, {
      ...firstCommand,
      expectedAnnualInflation: 0.02,
      expectedRevision: 1,
      idempotencyKey: "80000000-0000-4000-8000-000000000002",
      requestSha256: digestB,
    });
    const replay = await updateHouseholdSettings(
      db,
      householdId,
      ownerId,
      firstCommand,
    );

    expect(first).toEqual({ replayed: false, revision: 1, version: 2 });
    expect(replay).toEqual({ replayed: true, revision: 1, version: 2 });
    await expect(loadHouseholdSettings(db, householdId, ownerId)).resolves.toMatchObject({
      revision: 2,
      settings: { expectedAnnualInflation: 0.02, version: 3 },
    });
    await expect(loadHouseholdSettings(db, householdId, outsiderId))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);
  });

  it("projects only the current transfer and honours a subsequent void", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Founder household");
    await createAccount(db, householdId, ownerId, accountCommand());
    const [account] = await db.select().from(financialAccount).where(eq(financialAccount.householdId, householdId));
    const [source] = await db.insert(factSource).values({ householdId, kind: "manual" }).returning();
    if (!account || !source) throw new Error("Transfer fixture is missing");
    const record = {
      householdId, sourceId: source.id, recordKind: "transfer" as const, validFrom: "2026-12-01",
    };
    const original = crypto.randomUUID();
    const replacement = crypto.randomUUID();
    await db.insert(financialRecord).values([
      { ...record, id: original },
      { ...record, id: replacement, correctsRecordId: original },
    ]);
    const fact = { householdId, fromAccountId: account.id, currency: "GBP" };
    await db.insert(transferFact).values([
      { ...fact, recordId: original, externalKey: "original", amount: "300" },
      { ...fact, recordId: replacement, externalKey: "replacement", amount: "200" },
    ]);

    const projection = await loadHouseholdProjection(db, householdId, ownerId);
    expect(projection.transfers.transfers).toMatchObject([{ transferId: "replacement", amount: 200 }]);
    await db.insert(financialRecord).values({ ...record, correctsRecordId: replacement, isVoid: true });
    expect((await loadHouseholdTransfers(db, householdId, ownerId)).transfers).toEqual([]);
  });

  it("records transfers and derives both account balances atomically", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    const source = await createAccount(
      db,
      householdId,
      ownerId,
      accountCommand(),
    );
    const destination = await createAccount(
      db,
      householdId,
      ownerId,
      accountCommand({
        accountId: "savings-account",
        expectedRevision: 1,
        idempotencyKey: "20000000-0000-4000-8000-000000000002",
        name: "Savings account",
        requestSha256: digestB,
      }),
    );
    await recordBalance(db, householdId, ownerId, {
      accountId: source.accountId,
      balance: 1_000,
      date: "2026-12-01",
      expectedRevision: 2,
      idempotencyKey: "60000000-0000-4000-8000-000000000010",
      operation: "balance.record",
      recordId: "70000000-0000-4000-8000-000000000010",
      requestSha256: digestA,
    });
    await recordBalance(db, householdId, ownerId, {
      accountId: destination.accountId,
      balance: 100,
      date: "2026-12-01",
      expectedRevision: 3,
      idempotencyKey: "60000000-0000-4000-8000-000000000011",
      operation: "balance.record",
      recordId: "70000000-0000-4000-8000-000000000011",
      requestSha256: digestB,
    });
    const command = {
      amount: 250,
      date: "2026-12-01",
      expectedRevision: 4,
      feeAmount: 5,
      fromAccountId: source.accountId,
      idempotencyKey: "90000000-0000-4000-8000-000000000010",
      operation: "transfer.record" as const,
      requestSha256: digestA,
      toAccountId: destination.accountId,
      transferId: "transfer-2026-12-01",
    };

    await expect(recordTransfer(db, householdId, ownerId, {
      ...command, fromAccountId: undefined, idempotencyKey: crypto.randomUUID(),
    })).rejects.toThrow("fee requires a source account");

    const first = await recordTransfer(db, householdId, ownerId, command);
    const replay = await recordTransfer(db, householdId, ownerId, command);

    expect(first).toEqual({
      replayed: false,
      revision: 5,
      transferId: command.transferId,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    await expect(recordTransfer(db, householdId, outsiderId, command))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);
    await expect(recordTransfer(db, householdId, ownerId, {
      ...command,
      requestSha256: digestB,
    })).rejects.toBeInstanceOf(IdempotencyKeyConflictError);
    const stale = {
      ...command,
      idempotencyKey: "90000000-0000-4000-8000-000000000011",
    };
    await expect(recordTransfer(db, householdId, ownerId, stale))
      .rejects.toBeInstanceOf(HouseholdRevisionConflictError);
    await expect(recordTransfer(db, householdId, ownerId, stale))
      .rejects.toBeInstanceOf(HouseholdRevisionConflictError);
    await expect(loadHouseholdBalances(db, householdId, ownerId)).resolves.toMatchObject({
      revision: 5,
      balances: expect.arrayContaining([
        expect.objectContaining({ accountId: source.accountId, balance: 745 }),
        expect.objectContaining({
          accountId: destination.accountId,
          balance: 350,
        }),
      ]),
    });
    await expect(loadHouseholdTransfers(db, householdId, ownerId)).resolves.toEqual({
      revision: 5,
      role: "owner",
      transfers: [{
        amount: 250,
        conversionProvider: null,
        currency: "GBP",
        date: "2026-12-01",
        feeAmount: 5,
        fromAccountId: source.accountId,
        receivedAmount: null,
        receivedCurrency: null,
        toAccountId: destination.accountId,
        transferId: command.transferId,
      }],
    });
  });

  it("versions normalized recurring flows and retains deletion history", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    const sterling = await createAccount(
      db,
      householdId,
      ownerId,
      accountCommand(),
    );
    const dollars = await createAccount(
      db,
      householdId,
      ownerId,
      accountCommand({
        accountId: "dollar-account",
        currency: "USD",
        expectedRevision: 1,
        idempotencyKey: "20000000-0000-4000-8000-000000000002",
        name: "Dollar account",
        requestSha256: digestB,
      }),
    );
    const conversionCommand = {
      amount: 100,
      conversion: {
        feeAmount: 2,
        provider: "Example FX",
        receivedAmount: 125,
        receivedCurrency: "USD" as const,
      },
      currency: "GBP" as const,
      expectedRevision: 2,
      flowId: sterling.accountId, // Account and recurring-flow IDs have separate namespaces.
      frequency: "monthly" as const,
      fromAccountId: sterling.accountId,
      idempotencyKey: "a0000000-0000-4000-8000-000000000002",
      name: "Monthly dollar investment",
      operation: "recurring_flow.create" as const,
      requestSha256: digestA,
      startDate: "2026-12-01",
      toAccountId: dollars.accountId,
    };
    const conversion = await createRecurringFlow(
      db,
      householdId,
      ownerId,
      conversionCommand,
    );
    await expect(createRecurringFlow(db, householdId, ownerId, {
      ...conversionCommand, expectedRevision: 3, idempotencyKey: crypto.randomUUID(),
    })).rejects.toThrow("recurring flow already exists");
    const compensation = await createRecurringFlow(
      db,
      householdId,
      ownerId,
      {
        amount: 3_000,
        compensationKind: "takeHomeIncome",
        currency: "GBP",
        expectedRevision: 3,
        flowId: "salary",
        frequency: "monthly",
        grossAmount: 5_000,
        idempotencyKey: "a0000000-0000-4000-8000-000000000004",
        name: "Salary",
        operation: "recurring_flow.create",
        requestSha256: digestB,
        startDate: "2026-12-01",
        toAccountId: sterling.accountId,
      },
    );

    expect(conversion).toEqual({
      flowId: conversionCommand.flowId,
      replayed: false,
      revision: 3,
      version: 1,
    });
    expect(compensation).toMatchObject({ revision: 4, version: 1 });
    await expect(
      loadHouseholdRecurringFlows(db, householdId, ownerId),
    ).resolves.toMatchObject({
      recurringFlows: expect.arrayContaining([
        expect.objectContaining({
          conversion: {
            fee: { amount: 2, currency: "GBP" },
            provider: "Example FX",
            received: { amount: 125, currency: "USD" },
          },
          flowId: conversionCommand.flowId,
          version: 1,
        }),
        expect.objectContaining({
          compensationKind: "takeHomeIncome",
          grossAmount: 5_000,
          name: "Salary",
        }),
      ]),
      revision: 4,
      role: "owner",
    });
    const deleteCommand = {
      expectedRevision: 4,
      flowId: conversionCommand.flowId,
      idempotencyKey: "a0000000-0000-4000-8000-000000000005",
      operation: "recurring_flow.delete" as const,
      requestSha256: digestA,
    };
    const deleted = await deleteRecurringFlow(
      db,
      householdId,
      ownerId,
      deleteCommand,
    );
    const replay = await deleteRecurringFlow(
      db,
      householdId,
      ownerId,
      deleteCommand,
    );

    expect(deleted).toEqual({
      flowId: conversionCommand.flowId,
      replayed: false,
      revision: 5,
      version: 2,
    });
    expect(replay).toEqual({ ...deleted, replayed: true });
    await expect(
      loadHouseholdRecurringFlows(db, householdId, ownerId),
    ).resolves.toMatchObject({
      recurringFlows: [expect.objectContaining({ name: "Salary" })],
      revision: 5,
    });
  });

  it("keeps same-date household incomes independent on merge, retry and legacy clear", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Household");
    await saveHouseholdPerson(db, householdId, ownerId, {
      memberId: "other", displayName: "Other member", expectedRevision: 0,
      idempotencyKey: crypto.randomUUID(), requestSha256: digestA, operation: "household_person.create",
    });
    const command = (expectedRevision: number, amounts: number[], memberId?: string) => ({
      expectedRevision, memberId, mode: memberId ? "merge" as const : "replace" as const,
      importId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(),
      operation: "income_history.replace" as const, requestSha256: digestB,
      income: amounts.map((amount,i)=>({amount,recordId:crypto.randomUUID(),currency:"GBP" as const,date:`2025-0${i+1}-01`})),
    });
    const save = (input:ReturnType<typeof command>) => replaceIncomeHistory(db,householdId,ownerId,input);
    await save(command(1,[900]));
    await expect(save(command(2,[75],"missing"))).rejects.toThrow(/member/);
    const mixed = command(2,[75],"other");
    await expect(replaceIncomeHistory(db, householdId, ownerId, {
      ...mixed, income: mixed.income.map(row => ({...row,currency:"USD"})),
    })).rejects.toThrow(/currency/);
    const added = command(2,[400,450],"other");
    await save(added);
    expect((await save(added)).replayed).toBe(true);
    await save(command(3,[425],"other"));
    const read = async () => (await loadHouseholdIncomeHistory(db,householdId,ownerId)).income;
    expect(await read()).toHaveLength(3);
    expect(await read()).toContainEqual(expect.objectContaining({amount:900}));
    await save(command(4,[]));
    expect(await read()).toMatchObject([{amount:425,memberId:"other"},{amount:450,memberId:"other"}]);
  });

  it("replaces income history with immutable corrections and voids", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    const firstCommand = {
      expectedRevision: 0,
      idempotencyKey: "b0000000-0000-4000-8000-000000000001",
      importId: "b0000000-0000-4000-8000-000000000002",
      income: [
        {
          amount: 1_000,
          currency: "GBP" as const,
          date: "2026-10-31",
          recordId: "b0000000-0000-4000-8000-000000000003",
        },
        {
          amount: 1_100,
          currency: "GBP" as const,
          date: "2026-11-30",
          recordId: "b0000000-0000-4000-8000-000000000004",
        },
      ],
      operation: "income_history.replace" as const,
      requestSha256: digestA,
    };
    const first = await replaceIncomeHistory(
      db,
      householdId,
      ownerId,
      firstCommand,
    );
    const replay = await replaceIncomeHistory(
      db,
      householdId,
      ownerId,
      firstCommand,
    );
    const second = await replaceIncomeHistory(
      db,
      householdId,
      ownerId,
      {
        expectedRevision: 1,
        idempotencyKey: "b0000000-0000-4000-8000-000000000005",
        importId: "b0000000-0000-4000-8000-000000000006",
        income: [
          {
            amount: 1_200,
            currency: "GBP",
            date: "2026-11-30",
            recordId: "b0000000-0000-4000-8000-000000000007",
          },
          {
            amount: 1_300,
            currency: "GBP",
            date: "2026-12-31",
            recordId: "b0000000-0000-4000-8000-000000000008",
          },
        ],
        operation: "income_history.replace",
        requestSha256: digestB,
      },
    );

    expect(first).toEqual({
      importId: firstCommand.importId,
      replayed: false,
      revision: 1,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(second).toMatchObject({ replayed: false, revision: 2 });
    await expect(
      loadHouseholdIncomeHistory(db, householdId, ownerId),
    ).resolves.toEqual({
      income: [
        {
          amount: 1_200,
          currency: "GBP",
          date: "2026-11-30",
          recordId: "b0000000-0000-4000-8000-000000000007",
        },
        {
          amount: 1_300,
          currency: "GBP",
          date: "2026-12-31",
          recordId: "b0000000-0000-4000-8000-000000000008",
        },
      ],
      revision: 2,
      role: "owner",
    });
    await expect(loadHouseholdIncomeHistory(db, householdId, outsiderId))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);
  });

  it("merges only mapped balances in one revision and rolls back an unavailable account", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Household");
    await createAccount(db, householdId, ownerId, accountCommand());
    await createAccount(db, householdId, ownerId, accountCommand({
      accountId: "card", name: "Card", assetType: "debt", expectedRevision: 1, idempotencyKey: crypto.randomUUID(),
    }));
    const observation = (accountId: string, balance: number, date = "2026-01-31") => ({
      accountId, date, balance, recordId: crypto.randomUUID(),
    });
    const merge = (expectedRevision: number, balances: ReturnType<typeof observation>[]) => ({
      balances, expectedRevision, operation: "balance_history.merge" as const,
      importId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), requestSha256: digestB,
    });
    const write = (command: ReturnType<typeof merge>) => replaceBalanceHistory(db, householdId, ownerId, command);
    await write(merge(2,[observation("current-account",10),observation("card",-5)]));
    await expect(write(merge(3,[observation("card",-7),observation("missing",900)]))).rejects.toThrow();
    const next = merge(3,[observation("current-account",12),observation("card",0,"2026-02-28")]);
    expect(await write(next)).toMatchObject({revision:4});
    expect(await write(next)).toMatchObject({revision:4,replayed:true});
    const { balances } = await loadHouseholdBalances(db,householdId,ownerId);
    expect(balances.map(row => row.balance).sort((a,b)=>a-b)).toEqual([-5,0,12]);
  });

  it("replaces balance history with immutable corrections and voids", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    const account = await createAccount(
      db,
      householdId,
      ownerId,
      accountCommand(),
    );
    const firstCommand = {
      balances: [
        {
          accountId: account.accountId,
          balance: 1_000,
          date: "2026-10-31",
          recordId: "90000000-0000-4000-8000-000000000001",
        },
        {
          accountId: account.accountId,
          balance: 1_100,
          date: "2026-11-30",
          recordId: "90000000-0000-4000-8000-000000000002",
        },
      ],
      expectedRevision: 1,
      idempotencyKey: "90000000-0000-4000-8000-000000000003",
      importId: "90000000-0000-4000-8000-000000000004",
      operation: "balance_history.replace" as const,
      requestSha256: digestA,
    };
    const first = await replaceBalanceHistory(
      db,
      householdId,
      ownerId,
      firstCommand,
    );
    const replay = await replaceBalanceHistory(
      db,
      householdId,
      ownerId,
      firstCommand,
    );
    const second = await replaceBalanceHistory(
      db,
      householdId,
      ownerId,
      {
        balances: [
          {
            accountId: account.accountId,
            balance: 1_200,
            date: "2026-11-30",
            recordId: "90000000-0000-4000-8000-000000000005",
          },
          {
            accountId: account.accountId,
            balance: 1_300,
            date: "2026-12-31",
            recordId: "90000000-0000-4000-8000-000000000006",
          },
        ],
        expectedRevision: 2,
        idempotencyKey: "90000000-0000-4000-8000-000000000007",
        importId: "90000000-0000-4000-8000-000000000008",
        operation: "balance_history.replace",
        requestSha256: digestB,
      },
    );

    expect(first).toEqual({
      importId: firstCommand.importId,
      replayed: false,
      revision: 2,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(second).toMatchObject({ replayed: false, revision: 3 });
    await expect(
      loadHouseholdBalances(db, householdId, ownerId),
    ).resolves.toEqual({
      balances: [
        {
          accountId: account.accountId,
          balance: 1_200,
          date: "2026-11-30",
          recordId: "90000000-0000-4000-8000-000000000005",
        },
        {
          accountId: account.accountId,
          balance: 1_300,
          date: "2026-12-31",
          recordId: "90000000-0000-4000-8000-000000000006",
        },
      ],
      revision: 3,
      role: "owner",
    });
  });

  it("restores more capital flows than fit in a single PostgreSQL insert", async () => {
    const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
    const { accountId } = await createAccount(db, householdId, ownerId, accountCommand());
    const flows = Array.from({ length: 11_000 }, (_, day) => ({
      accountId,
      amount: 1,
      date: new Date(Date.UTC(2020, 0, day + 1)).toISOString().slice(0, 10),
      kind: "personalSaving" as const,
      recordId: crypto.randomUUID(),
    }));
    await replaceCapitalFlowHistory(db, householdId, ownerId, {
      expectedRevision: 1, flows, idempotencyKey: crypto.randomUUID(), importId: crypto.randomUUID(),
      operation: "capital_flow_history.replace", requestSha256: digestA,
    });
    const history = await loadHouseholdCapitalFlowHistory(db, householdId, ownerId);
    expect(history.flows).toHaveLength(flows.length);
    expect(history.revision).toBe(2);
  }, 20_000);

  it("replaces classified capital flows with immutable corrections", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    const account = await createAccount(
      db,
      householdId,
      ownerId,
      accountCommand(),
    );
    const firstCommand = {
      expectedRevision: 1,
      flows: [
        {
          accountId: account.accountId,
          amount: 500,
          date: "2026-10-31",
          kind: "personalSaving" as const,
          recordId: "c0000000-0000-4000-8000-000000000001",
        },
        {
          accountId: account.accountId,
          amount: -50,
          date: "2026-11-30",
          kind: "external" as const,
          recordId: "c0000000-0000-4000-8000-000000000002",
        },
      ],
      idempotencyKey: "c0000000-0000-4000-8000-000000000003",
      importId: "c0000000-0000-4000-8000-000000000004",
      operation: "capital_flow_history.replace" as const,
      requestSha256: digestA,
    };
    const first = await replaceCapitalFlowHistory(
      db,
      householdId,
      ownerId,
      firstCommand,
    );
    const replay = await replaceCapitalFlowHistory(
      db,
      householdId,
      ownerId,
      firstCommand,
    );
    const second = await replaceCapitalFlowHistory(
      db,
      householdId,
      ownerId,
      {
        expectedRevision: 2,
        flows: [{
          accountId: account.accountId,
          amount: 600,
          date: "2026-10-31",
          kind: "personalSaving",
          recordId: "c0000000-0000-4000-8000-000000000005",
        }],
        idempotencyKey: "c0000000-0000-4000-8000-000000000006",
        importId: "c0000000-0000-4000-8000-000000000007",
        operation: "capital_flow_history.replace",
        requestSha256: digestB,
      },
    );

    expect(first).toEqual({
      importId: firstCommand.importId,
      replayed: false,
      revision: 2,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(second).toMatchObject({ replayed: false, revision: 3 });
    await expect(
      loadHouseholdCapitalFlowHistory(db, householdId, ownerId),
    ).resolves.toEqual({
      flows: [{
        accountId: account.accountId,
        amount: 600,
        date: "2026-10-31",
        kind: "personalSaving",
        recordId: "c0000000-0000-4000-8000-000000000005",
      }],
      revision: 3,
      role: "owner",
    });
  });

  it("accepts reviewed HMRC values as normalized correction history", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    const baseCommand = {
      batchId: "E0000000-0000-4000-8000-000000000001",
      expectedRevision: 0,
      idempotencyKey: "e0000000-0000-4000-8000-000000000002",
      labels: { " 123/ab456 ": "Example Ltd" },
      operation: "hmrc_import.accept" as const,
      requestSha256: digestA,
      rows: [{
        memberId: " primary ",
        memberName: "Owner",
        observedTaxablePay: 50_000,
        payeReference: "123/AB456",
        sources: [{
          api: "individual-income" as const,
          fingerprint: digestA,
          importedAt: "2026-12-01T10:00:00.000Z",
          objectPath: "/employments/0/payFromEmployment",
          version: "1.2" as const,
        }],
        taxYear: "2025-26",
      }],
    };

    const first = await acceptHmrcImport(db, householdId, ownerId, baseCommand);
    const replay = await acceptHmrcImport(db, householdId, ownerId, baseCommand);
    const second = await acceptHmrcImport(db, householdId, ownerId, {
      ...baseCommand,
      batchId: "e0000000-0000-4000-8000-000000000003",
      expectedRevision: 1,
      idempotencyKey: "e0000000-0000-4000-8000-000000000004",
      labels: {},
      requestSha256: digestB,
      rows: [{
        memberId: "primary",
        memberName: "Owner",
        observedIncomeTax: 10_000,
        payeReference: "123/AB456",
        sources: [{
          api: "individual-tax" as const,
          fingerprint: digestB,
          importedAt: "2026-12-02T10:00:00.000Z",
          objectPath: "/employments/0/taxTakenOffPay",
          version: "1.1" as const,
        }],
        taxYear: "2025-26",
      }],
    });

    expect(first).toEqual({
      batchId: baseCommand.batchId,
      replayed: false,
      revision: 1,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(second).toMatchObject({ replayed: false, revision: 2 });
    await expect(
      loadHouseholdHmrcEmployment(db, householdId, ownerId),
    ).resolves.toMatchObject({
      labels: [expect.objectContaining({
        label: "Example Ltd",
        memberId: "primary",
        payeReference: "123/AB456",
      })],
      observations: [
        expect.objectContaining({
          memberId: "primary",
          observedTaxablePay: 50_000,
          payeReference: "123/AB456",
          sources: [expect.objectContaining({ api: "individual-income" })],
        }),
        expect.objectContaining({
          correctsId: expect.stringMatching(/^hmrc-observation-/),
          observedIncomeTax: 10_000,
          observedTaxablePay: 50_000,
          sources: [
            expect.objectContaining({ api: "individual-income" }),
            expect.objectContaining({ api: "individual-tax" }),
          ],
        }),
      ],
      revision: 2,
      role: "owner",
    });
  });

  it("appends normalized salary and pension facts with immutable corrections", async () => {
    const { householdId } = await createFounderHousehold(
      db,
      ownerId,
      "Founder household",
    );
    const command = {
      batchId: "d0000000-0000-4000-8000-000000000001",
      expectedRevision: 0,
      idempotencyKey: "d0000000-0000-4000-8000-000000000002",
      operation: "salary_history.append" as const,
      records: [
        {
          acceptedAt: "2026-01-02T10:00:00.000Z",
          amountKind: "annualSalary" as const,
          currency: "GBP" as const,
          effectiveStart: "2025-01-01",
          employeePension: {
            arrangement: "salarySacrifice" as const,
            basis: "pensionablePay" as const,
            rate: 0.05,
          },
          employer: "Example Ltd",
          employerPensionPolicy: {
            basis: "pensionable-pay" as const,
            kind: "matching" as const,
            tiers: [
              { employeeRateUpToBasisPoints: 300, matchRatioBasisPoints: 10_000 },
              { employeeRateUpToBasisPoints: 500, matchRatioBasisPoints: 5_000 },
            ],
          },
          employmentId: "example-employment",
          grossPay: 60_000,
          id: "salary-original",
          jurisdiction: "England",
          payFrequency: "annual" as const,
          pensionablePay: 60_000,
          person: "Owner",
          source: {
            fileName: "salary.csv",
            fingerprint: "salary-file-v1",
            kind: "file" as const,
            row: 2,
          },
        },
        {
          acceptedAt: "2026-01-03T10:00:00.000Z",
          amountKind: "annualSalary" as const,
          correctsId: "salary-original",
          currency: "GBP" as const,
          effectiveStart: "2025-01-01",
          employeePension: {
            arrangement: "salarySacrifice" as const,
            basis: "pensionablePay" as const,
            rate: 0.05,
          },
          employer: "Example Ltd",
          employerPensionPolicy: {
            basis: "pensionable-pay" as const,
            kind: "flat-rate" as const,
            rateBasisPoints: 500,
          },
          employmentId: "example-employment",
          grossPay: 62_000,
          id: "salary-correction",
          jurisdiction: "England",
          payFrequency: "annual" as const,
          pensionablePay: 62_000,
          person: "Owner",
          source: { kind: "manual" as const },
        },
      ],
      requestSha256: digestA,
    };

    const first = await appendSalaryHistory(db, householdId, ownerId, command);
    const replay = await appendSalaryHistory(db, householdId, ownerId, command);

    expect(first).toEqual({
      batchId: command.batchId,
      replayed: false,
      revision: 1,
    });
    expect(replay).toEqual({ ...first, replayed: true });
    await expect(
      loadHouseholdSalaryHistory(db, householdId, ownerId),
    ).resolves.toMatchObject({
      records: [
        {
          acceptedAt: "2026-01-02T10:00:00.000Z",
          employeePension: {
            arrangement: "salarySacrifice",
            basis: "pensionablePay",
            rate: 0.05,
          },
          employerPensionPolicy: {
            kind: "matching",
            schemeMinimumRateBasisPoints: 0,
            tiers: [
              { employeeRateUpToBasisPoints: 300, matchRatioBasisPoints: 10_000 },
              { employeeRateUpToBasisPoints: 500, matchRatioBasisPoints: 5_000 },
            ],
          },
          grossPay: 60_000,
          id: "salary-original",
          source: {
            fileName: "salary.csv",
            fingerprint: "salary-file-v1",
            kind: "file",
            row: 2,
          },
        },
        {
          correctsId: "salary-original",
          employerPensionPolicy: {
            kind: "flat-rate",
            rateBasisPoints: 500,
            schemeMinimumRateBasisPoints: 0,
          },
          grossPay: 62_000,
          id: "salary-correction",
          source: { kind: "manual" },
        },
      ],
      revision: 1,
      role: "owner",
    });
    await expect(loadHouseholdSalaryHistory(db, householdId, outsiderId))
      .rejects.toBeInstanceOf(HouseholdAccessDeniedError);

    const deletionCommand = {
      batchId: "d0000000-0000-4000-8000-000000000003",
      expectedRevision: 1,
      idempotencyKey: "d0000000-0000-4000-8000-000000000004",
      operation: "salary_history.void" as const,
      recordId: "salary-correction",
      requestSha256: digestB,
    };
    const deletion = await voidSalaryHistoryRecord(
      db,
      householdId,
      ownerId,
      deletionCommand,
    );
    const deletionReplay = await voidSalaryHistoryRecord(
      db,
      householdId,
      ownerId,
      deletionCommand,
    );
    expect(deletion).toEqual({
      batchId: deletionCommand.batchId,
      replayed: false,
      revision: 2,
    });
    expect(deletionReplay).toEqual({ ...deletion, replayed: true });
    await expect(
      loadHouseholdSalaryHistory(db, householdId, ownerId),
    ).resolves.toMatchObject({
      records: [{ id: "salary-original" }],
      revision: 2,
      role: "owner",
    });

    const correction = command.records[1];
    if (!correction) throw new Error("Missing salary correction fixture");
    const correct = (id: string, correctsId: string, expectedRevision: number) =>
      appendSalaryHistory(db, householdId, ownerId, {
        ...command, batchId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), expectedRevision,
        records: [{ ...correction, acceptedAt: "2026-02-01T10:00:00.000Z", id, correctsId }],
      });
    const remove = (recordId: string, expectedRevision: number) =>
      voidSalaryHistoryRecord(db, householdId, ownerId, {
        ...deletionCommand, batchId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(), expectedRevision, recordId,
      });
    await expect(correct("bad", "salary-correction", 2)).rejects.toThrow("no longer current");
    await correct("replacement", "salary-original", 2);
    await expect(loadHouseholdSalaryHistory(db, householdId, ownerId)).resolves.toMatchObject({
      records: [{ id: "salary-original" }, { id: "replacement", correctsId: "salary-original" }],
    });
    await expect(remove("salary-original", 3)).rejects.toThrow("Salary record");
    await remove("replacement", 3);
    await remove("salary-original", 4);
    await expect(loadHouseholdSalaryHistory(db, householdId, ownerId)).resolves.toMatchObject({
      records: [], revision: 5,
    });
  });
});

it("fences, corrects and removes loan entries without creating cash transfers", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Example");
  const positionId = crypto.randomUUID();
  const command = (expectedRevision: number, amountPence: number) => ({
    expectedRevision,
    idempotencyKey: crypto.randomUUID(),
    requestSha256: digestA,
    operation: "position.save",
    change: {
      action: "save" as const,
      position: {
        positionId,
        name: "Shared bill",
        kind: "loan" as const,
        creditor: "primary",
        outsideParty: "Friend",
        entries: [{ date: "2026-01-01", kind: "advance" as const, amountPence }],
      },
    },
  });
  const add = command(0, 3000);
  await expect(savePosition(db, householdId, outsiderId, add)).rejects.toThrow();
  await savePosition(db, householdId, ownerId, add);
  expect((await savePosition(db, householdId, ownerId, add)).replayed).toBe(true);
  await expect(savePosition(db, householdId, ownerId, command(0, 100))).rejects.toThrow();
  await savePosition(db, householdId, ownerId, command(1, 1200));
  const p = await loadHouseholdProjection(db, householdId, ownerId);
  expect(p.positions.positions).toMatchObject([{ creditor: "primary", entries: [{ amountPence: 1200 }] }]);
  expect(p.transfers.transfers).toHaveLength(0);
  await savePosition(db, householdId, ownerId, {
    ...command(2, 0),
    change: { action: "remove", positionId: positionId.toUpperCase() },
  });
  expect((await loadHouseholdProjection(db, householdId, ownerId)).positions.positions).toEqual([]);
});

it("shares one refresh across concurrent reads and retains good quotes and holdings independently after errors", async () => {
  const isin = "GB00BD3RZ582";
  const now = new Date("2026-11-01Z");
  const prices = vi.fn(async () => [{date:"2026-10-30",price:200.1245}]);
  const holdings = vi.fn(async () => ({date:"2026-10-01",weights:[{dimension:"holding" as const,label:"Example",weight:0.05}]}));
  const read = (days=0) => loadFundMarket(db,isin,ownerId,{prices,holdings},new Date(+now+days*86400000));
  await Promise.all([read(),read()]);
  const first = await read();
  expect(await loadFundMarket(db,isin,outsiderId,{},now)).toMatchObject({prices:[],weights:[]});
  expect(first.prices[0]?.price).toBe(200.1245);
  expect(first.weights[0]?.weight).toBe(0.05);
  expect(prices).toHaveBeenCalledTimes(1);
  prices.mockRejectedValueOnce(new Error("network"));
  expect(await read(1)).toEqual({...first,priceStatus:"unavailable"});
  expect(holdings).toHaveBeenCalledTimes(1);
  holdings.mockResolvedValueOnce({date:"2026-10-01",weights:[{dimension:"holding",label:"Invalid",weight:2}]});
  expect(await read(8)).toEqual({...first,holdingsStatus:"unavailable"});
  expect(holdings).toHaveBeenCalledTimes(2);
  const zero = { dimension: "holding" as const, label: "Rounded", weight: 0 };
  holdings.mockResolvedValueOnce({ date: "2026-10-01", weights: [zero] });
  const updated = await read(16);
  expect(updated).toMatchObject({ holdingsStatus: "available", weights: [zero] });
  for (const [day, weights] of [[24, []], [32, Array(20_001).fill(zero)]] as const) {
    holdings.mockResolvedValueOnce({date:"2026-10-01", weights: [...weights]});
    expect(await read(day)).toEqual({ ...updated, holdingsStatus: "unavailable" });
  }
});

it("keeps existing imports readable until their first versioned edit", async () => {
  const isin = "GB00BD3RZ582";
  const date = "2025-03-31";
  const holding = { name: "Existing holding", weight: 0.9, country: "US", sector: null };
  await db.insert(personalFundHolding).values({ ...holding, userId: ownerId, isin, date, ordinal: 0 });
  const snapshot = { date, holdings: [holding] };
  const legacy = await readPersonalDisclosure(db, ownerId, isin);
  expect(legacy.snapshot).toEqual(snapshot);
  expect(legacy.revision).toMatch(/^[a-f0-9]{64}$/);
  const changed = await replacePersonalDisclosure(db, ownerId, isin, legacy.revision, snapshot);
  expect(changed).not.toBe(legacy.revision);
  await expect(replacePersonalDisclosure(db, ownerId, isin, legacy.revision, null)).rejects.toThrow("changed");
});

it("stores a large personal disclosure privately and preserves the last good snapshot", async () => {
  const isin = "GB00BD3RZ582";
  const date = "2025-04-30";
  const holdings = Array.from({ length: 7291 }, (_, i) => ({
    name: `Company ${i}`,
    weight: 0.00013,
    country: "US",
    sector: null,
  }));
  const file = { date, holdings };
  const save = (previous: string | null, next: typeof file | null) =>
    replacePersonalDisclosure(db, ownerId, isin, previous, next);
  const first = await save(null, file);
  expect(first).toMatch(/^[a-f0-9]{64}$/);
  const empty = { snapshot: null, revision: null };
  expect(await readPersonalDisclosure(db, outsiderId, isin)).toEqual(empty);
  await expect(save(null, null)).rejects.toThrow("changed");
  await expect(save(first, { ...file, date: "2025-01-31" })).rejects.toThrow("date");
  await expect(save(first, { ...file, holdings: [...holdings, ...holdings] })).rejects.toThrow("exceed");
  expect(await readPersonalDisclosure(db, ownerId, isin)).toEqual({ snapshot: file, revision: first });

  const rounded = holdings.slice(0, 100).map((row, index) => ({
    ...row, weight: index === 0 ? 0.01000000108 : 0.00999999998,
  }));
  await expect(save(first, { date, holdings: rounded })).rejects.toThrow("after rounding");
  expect(await readPersonalDisclosure(db, ownerId, isin)).toEqual({ snapshot: file, revision: first });

  const replacement = { date, holdings: holdings.slice(0, 1) };
  const second = await save(first, replacement);
  expect(second).not.toBe(first);
  await expect(save(first, file)).rejects.toThrow("changed");
  await expect(save(first, null)).rejects.toThrow("changed");
  expect(await readPersonalDisclosure(db, ownerId, isin)).toEqual({ snapshot: replacement, revision: second });
  const repeated = await save(second, replacement);
  expect(repeated).not.toBe(second);
  await expect(save(second, null)).rejects.toThrow("changed");
  const cleared = await save(repeated, null);
  expect(cleared).toMatch(/^[a-f0-9]{64}$/);
  expect(await readPersonalDisclosure(db, ownerId, isin)).toEqual({ snapshot: null, revision: cleared });
  await expect(save(null, replacement)).rejects.toThrow("changed");
  const clearedAgain = await save(cleared, null);
  expect(clearedAgain).not.toBe(cleared);
  await expect(save(cleared, replacement)).rejects.toThrow("changed");
  expect(await save(clearedAgain, replacement)).not.toBe(repeated);
  expect(await readPersonalDisclosure(db, outsiderId, isin)).toEqual(empty);
});

it("keeps personal statements private across catalogue edits, outdated clients and stale writes", async () => {
  const link = {
    householdId: crypto.randomUUID(),
    sourceId: "broker",
    isin: "GB00BD3RZ582" as const,
  };
  const empty = { entries: [], allocations: [], revision: 0 };
  const positions = [
    { ...link, date: "2026-01-01", units: 23.4567, cashMinor: 50, closingMinor: 200050 },
  ];
  const input = {
    revision: 0,
    positions,
    allocations: [{ ...link, basisPoints: 10000 }],
    entries: [
      {
        isin: link.isin,
        name: "Tracker",
        category: "Global",
        policy: "accumulation" as const,
        hedging: "unspecified" as const,
        costBps: 15,
        costDate: "2026-01-01",
        reportDate: null,
      },
    ],
  };
  expect(await readPersonalCatalogue(db, ownerId)).toEqual(empty);
  await savePersonalCatalogue(db, ownerId, input);
  expect(await readPersonalCatalogue(db, ownerId)).toEqual({ ...input, revision: 1 });
  await expect(savePersonalCatalogue(db, ownerId, input)).rejects.toThrow("changed");
  expect(await readPersonalCatalogue(db, outsiderId)).toEqual(empty);
  await savePersonalCatalogue(db, ownerId, { ...empty, revision: 1 });
  expect(await readPersonalCatalogue(db, ownerId)).toEqual({ ...empty, revision: 2, positions });
  await savePersonalCatalogue(db, ownerId, { ...empty, revision: 2, positions: [] });
  expect(await readPersonalCatalogue(db, ownerId)).toEqual({ ...empty, revision: 3 });
});

async function restoreFixture() {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  return restoreHousehold(db, householdId, ownerId, backupRestoreCommand());
}

it("links advances to a transfer exactly once and records both sides of property equity", async () => {
  const { householdId, revision } = await restoreFixture();
  const save = (position: Position, expectedRevision = revision) =>
    savePosition(db, householdId, ownerId, {
      operation: "position.save",
      requestSha256: digestA,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision,
      change: { action: "save", position },
    });
  const entry = {
    date: "2025-01-01",
    kind: "advance" as const,
    amountPence: 120000,
    transferKey: "deposit",
  };
  const loan: Position = {
    positionId: crypto.randomUUID(),
    kind: "loan",
    name: "Advance",
    creditor: "primary",
    debtor: "other",
    entries: [
      entry,
      { kind: "repayment", amountPence: 5000, accountKey: "savings", date: "2025-02-01" },
    ],
  };
  const equity: Position = {
    positionId: crypto.randomUUID(),
    kind: "equity",
    name: "Deposit",
    debtor: "primary",
    creditor: "other",
    propertyKey: "flat",
    entries: [{ kind: "balance", amountPence: 250000, date: "2025-01-01" }],
  };
  for (const invalid of [
    { transferKey: "missing" },
    { amountPence: 120001 },
    { date: "2025-01-02" },
  ]) {
    await expect(save({ ...loan, entries: [{ ...entry, ...invalid }] })).rejects.toThrow(
      "unused transfer",
    );
  }
  await expect(save({ ...loan, debtor: "absent" })).rejects.toThrow("member");
  await expect(
    save({
      ...loan,
      entries: [{ kind: "advance", date: "2020-01-01", accountKey: "savings", amountPence: 1 }],
    }),
  ).rejects.toThrow("open GBP");
  await expect(save({ ...equity, propertyKey: "savings" })).rejects.toThrow("GBP property");
  await expect(save({ ...equity, creditor: "primary", debtor: "other" })).rejects.toThrow(
    "GBP property",
  );
  await save(loan);
  await expect(save({ ...loan, positionId: crypto.randomUUID() }, revision + 1)).rejects.toThrow(
    "unused transfer",
  );
  await save({ ...loan, positionId: loan.positionId.toUpperCase() }, revision + 1);
  await save(equity, revision + 2);
  const loaded = await loadHouseholdProjection(db, householdId, ownerId);
  expect(loaded.positions.positions).toEqual(
    expect.arrayContaining([expect.objectContaining(loan), expect.objectContaining(equity)]),
  );
  expect(loaded.revision).toBe(revision + 3);
});

it("restores the property history and switches between recorded and indexed values", async () => {
  const { householdId, revision } = await restoreFixture();
  const date = "2024-01-15";
  const history = PropertyIndexHistoryDefinitionSchema.parse({
    accountId: "flat",
    datasetVersion: "2025-03:aaaaaaaaaaaa",
    valueSelection: { mode: "recorded-value", valuationId: "purchase" },
    input: {
      anchorValuationId: "purchase",
      targetDates: ["2024-02-01", "2024-03-01"],
      seriesHierarchy: [
        {
          geographyCode: "E06000001",
          propertyType: "detached",
          geographyMatch: "exact",
          propertyTypeMatch: "exact",
        },
      ],
      confidencePolicy: {
        assessedAt: "2025-06-01",
        staleAfterDays: 180,
        rangePercent: 0.1,
        rangeRule: "Indicative range of 10%.",
      },
      recordedValuations: [
        {
          id: "purchase",
          date,
          value: 200000,
          currency: "GBP",
          kind: "purchase-price",
          source: {
            kind: "transaction-record",
            name: "Completion statement",
            date,
            dateKind: "recorded",
            geography: { name: "Home", precision: "exact-property" },
          },
          dataStatus: "final",
          uncertainty: { kind: "point", explanation: "Completed transaction." },
          explanation: "Purchase price.",
          freshness: { assessedAt: "2025-06-01", staleAfterDays: 365 },
        },
      ],
    },
  });
  const save = (
    propertyIndexHistories: PropertyIndexHistoryDefinition[],
    expectedRevision = revision,
  ) =>
    saveHouseholdPlanning(db, householdId, ownerId, {
      operation: "planning.save",
      requestSha256: digestB,
      idempotencyKey: crypto.randomUUID(),
      expectedRevision,
      propertyIndexHistories,
    });
  await expect(save([{ ...history, accountId: "savings" }])).rejects.toThrow("GBP property");
  await save([history]);
  expect((await loadHouseholdPlanning(db, householdId, ownerId)).propertyIndexHistories).toEqual([
    history,
  ]);
  const updated = { ...history, valueSelection: { mode: "automatic-index" as const } };
  await save([updated], revision + 1);
  expect((await loadHouseholdPlanning(db, householdId, ownerId)).propertyIndexHistories).toEqual([
    updated,
  ]);
  await save([], revision + 2);
  expect((await loadHouseholdPlanning(db, householdId, ownerId)).propertyIndexHistories).toEqual(
    [],
  );
});

const payrollRecord: SalaryHistoryRecord = {
  acceptedAt: "2026-02-01T00:00:00.000Z",
  effectiveStart: "2026-01-01",
  effectiveEnd: "2026-01-31",
  amountKind: "annualSalary",
  currency: "GBP",
  payFrequency: "annual",
  employmentId: "role",
  person: "Owner",
  employer: "Example",
  jurisdiction: "England",
  id: "jan",
  source: { kind: "file", fileName: "pay.csv", fingerprint: "pay-file", row: 1 },
  grossPay: 42000,
  workFraction: 0.8,
  taxCode: "1257L",
  nationalInsuranceCategory: "A",
  employeePension: {
    amount: 100,
    arrangement: "salarySacrifice",
    basis: "pensionablePay",
    effectiveStart: "2026-01-01",
    effectiveEnd: "2026-01-31",
  },
  employerPensionPolicy: { kind: "explicit-amount", amountPence: 12500 },
};
function appendPay(id: string, expectedRevision: number, ...records: SalaryHistoryRecord[]) {
  return appendSalaryHistory(db, id, ownerId, {
    operation: "salary_history.append",
    batchId: crypto.randomUUID(),
    idempotencyKey: crypto.randomUUID(),
    requestSha256: digestA,
    expectedRevision,
    records,
  });
}

it("allows corrections only to the latest version of a payroll record and keeps its source", async () => {
  const { householdId: id } = await createFounderHousehold(db, ownerId, "Owner");
  const jan = payrollRecord;
  const correction: SalaryHistoryRecord = {
    ...jan,
    id: "revision",
    acceptedAt: "2026-02-03T00:00:00.000Z",
    correctsId: jan.id,
    grossPay: undefined,
    takeHomePay: 2150,
    employerPensionPolicy: { kind: "unknown" },
    employeePension: undefined,
  };
  await appendPay(id, 0, jan);
  for (const [patch, reason] of [
    [{ id: jan.id, correctsId: undefined }, "already exists"],
    [{ correctsId: "missing" }, "not found"],
    [{ acceptedAt: jan.acceptedAt }, "accepted after"],
    [{ employer: "New employer" }, "different identity"],
  ] as const)
    await expect(appendPay(id, 1, { ...correction, ...patch })).rejects.toThrow(reason);
  await appendPay(id, 1, correction);
  const next: SalaryHistoryRecord = {
    ...jan,
    id: "final",
    acceptedAt: "2026-02-04T00:00:00.000Z",
    correctsId: jan.id,
    employerPensionPolicy: { kind: "none" },
    source: { kind: "manual" },
  };
  await expect(appendPay(id, 2, next)).rejects.toThrow("no longer current");
  await appendPay(id, 2, { ...next, correctsId: correction.id });
  const loaded = await loadHouseholdSalaryHistory(db, id, ownerId);
  expect(loaded.revision).toBe(3);
  expect(loaded.records).toMatchObject([
    jan,
    {
      id: "revision",
      takeHomePay: 2150,
      source: jan.source,
      employerPensionPolicy: { kind: "unknown" },
    },
    { id: "final", correctsId: "revision", employerPensionPolicy: { kind: "none" } },
  ]);
});

it("rejects an inconsistent pay import before accepting any row", async () => {
  const { householdId: id } = await createFounderHousehold(db, ownerId, "Owner");
  const tier = { employeeRateUpToBasisPoints: 100, matchRatioBasisPoints: 5000 };
  const matching = { kind: "matching", basis: "pensionable-pay", tiers: [tier] } as const;
  const pension = { arrangement: "salarySacrifice", basis: "pensionablePay" } as const;
  const invalid: Partial<SalaryHistoryRecord>[] = [
    { employer: " " },
    { workFraction: 0 },
    { workFraction: 1.1 },
    { grossPay: 0 },
    { grossPay: undefined },
    { takeHomePay: -1 },
    { effectiveStart: "yesterday" },
    { effectiveEnd: "2026-02-30" },
    { effectiveEnd: "2025-12-31" },
    { acceptedAt: "invalid" },
    { correctsId: "jan" },
    { source: { kind: "file", fileName: "pay.csv", fingerprint: "pay-file", row: 0 } },
    { employeePension: { ...pension, amount: 100, rate: 0.1 } },
    { employeePension: { ...pension, rate: 1.1 } },
    { employeePension: { ...pension, effectiveStart: "2026-02-01", effectiveEnd: "2026-01-01" } },
    { employerPensionPolicy: { kind: "explicit-amount", amountPence: 0.5 } },
    { employerPensionPolicy: { ...matching, tiers: [] } },
    { employerPensionPolicy: { ...matching, tiers: [tier, tier] } },
    { employerPensionPolicy: { ...matching, tiers: [{ ...tier, matchRatioBasisPoints: -1 }] } },
    { employerPensionPolicy: { ...matching, tiers: [tier], maximumRateBasisPoints: 10001 } },
  ];
  for (const patch of invalid) {
    await expect(
      appendPay(id, 0, { ...payrollRecord, ...patch }),
      JSON.stringify(patch),
    ).rejects.toBeInstanceOf(FinanceValidationError);
  }
  await expect(appendPay(id, 0, payrollRecord, payrollRecord)).rejects.toThrow("unique");
  await expect(
    appendPay(id, 0, payrollRecord, { ...payrollRecord, id: "other", person: "Other" }),
  ).rejects.toThrow("one person");
  expect(await loadHouseholdSalaryHistory(db, id, ownerId)).toMatchObject({
    records: [],
    revision: 0,
  });
});

it("preserves source quotes and original assumptions when reconciling a foreign currency payment", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const savedAt = "2026-03-01T00:00:00.000Z";
  const source = {
    provider: "Example",
    url: "https://example.test",
    observedAt: savedAt,
    label: "Daily quote",
  };
  const record: ForeignExchangeDecisionRecord = {
    id: "transfer",
    selectedScenarioId: "now",
    savedAt,
    rationale: "Fixed payment",
    expectedNetProceeds: 110,
    assumptions: {
      amount: 100,
      sourceCurrency: "GBP",
      targetCurrency: "EUR",
      comparedAt: savedAt,
      referenceRate: { rate: 1.2, source },
      providerQuote: { rate: 1.1, source, fixedFee: 0, percentageFee: 0 },
      futureRate: 1.25,
      stressRate: 1,
      stagedNowPercentage: 50,
    },
  };
  const save = (
    expectedRevision: number,
    ...foreignExchangeDecisions: ForeignExchangeDecisionRecord[]
  ) =>
    saveHouseholdPlanning(db, householdId, ownerId, {
      operation: "planning.save",
      expectedRevision,
      idempotencyKey: crypto.randomUUID(),
      requestSha256: digestA,
      foreignExchangeDecisions,
    });
  await save(0, record);
  expect((await loadHouseholdPlanning(db, householdId, ownerId)).foreignExchangeDecisions).toEqual([
    record,
  ]);
  await expect(save(1)).rejects.toThrow("cannot be edited");
  await expect(save(1, { ...record, expectedNetProceeds: 100 })).rejects.toThrow(
    "cannot be edited",
  );
  const reconciliation = {
    completedAt: "2026-03-02T00:00:00.000Z",
    sourceAmount: 100,
    targetAmount: 109,
    sourceFees: 1,
    note: "Received",
  };
  await expect(
    save(1, {
      ...record,
      reconciliation: { ...reconciliation, completedAt: "2026-01-01T00:00:00.000Z" },
    }),
  ).rejects.toThrow("predate");
  await save(1, { ...record, reconciliation });
  expect((await loadHouseholdPlanning(db, householdId, ownerId)).foreignExchangeDecisions).toEqual([
    { ...record, reconciliation },
  ]);
});

it("distinguishes zero tax from missing figures, accepts penny precision and skips repeated observations", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const source = {
    api: "individual-income",
    version: "1.2",
    fingerprint: digestA,
    objectPath: "income",
    importedAt: "2026-01-01T00:00:00.000Z",
  } as const;
  const row: AcceptHmrcImportCommand["rows"][number] = {
    memberId: "primary",
    memberName: "Owner",
    taxYear: "2025-26",
    payeReference: "123/EX",
    observedTaxablePay: 0.29,
    sources: [source],
  };
  const accept = (expectedRevision: number, ...rows: AcceptHmrcImportCommand["rows"]) =>
    acceptHmrcImport(db, householdId, ownerId, {
      rows,
      operation: "hmrc_import.accept",
      batchId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
      expectedRevision,
      requestSha256: digestA,
      labels: {},
    });
  for (const patch of [
    { observedTaxablePay: 0.291 },
    { observedTaxablePay: -1 },
    { observedTaxablePay: undefined },
    { sources: [] },
    { sources: [{ ...source, fingerprint: "bad" }] },
    { memberName: " " },
    { taxYear: "2024-26" },
  ]) {
    await expect(accept(0, { ...row, ...patch })).rejects.toBeInstanceOf(FinanceValidationError);
  }
  await expect(accept(0, row, { ...row, payeReference: "123/ex" })).rejects.toThrow("unique");
  await accept(0, row);
  await accept(1, row);
  const taxOnly = {
    ...row,
    observedTaxablePay: undefined,
    observedIncomeTax: 0,
    sources: [
      {
        ...source,
        api: "individual-tax" as const,
        version: "1.1" as const,
        objectPath: "tax",
      },
    ],
  };
  await accept(2, taxOnly, { ...taxOnly, payeReference: "123/OTHER" });
  const { observations } = await loadHouseholdHmrcEmployment(db, householdId, ownerId);
  const original = observations.filter((r) => r.payeReference === row.payeReference);
  expect(original).toHaveLength(2);
  const first = original.find((r) => !r.correctsId);
  expect(first).not.toHaveProperty("observedIncomeTax");
  expect(original.find((r) => r.correctsId)).toMatchObject({
    observedIncomeTax: 0,
    observedTaxablePay: 0.29,
    correctsId: first?.id,
  });
  expect(observations.find((r) => r.payeReference === "123/OTHER")).not.toHaveProperty(
    "observedTaxablePay",
  );
});

it("links a booking to a partially returned cash receipt and rejects broken dependencies", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  await createAccount(db, householdId, ownerId, accountCommand());
  const dueDate = "2026-05-01";
  const receipt: Commitment = {
    kind: "commitment",
    currency: "GBP",
    labels: [],
    id: "income",
    name: "Reimbursement",
    status: "active",
    refundable: false,
    changeability: "fixed",
    stages: [
      {
        id: "income-1",
        dueDate,
        direction: "receipt",
        toAccountId: "current-account",
        amount: 100,
        actuals: [
          { id: "paid", direction: "receipt", amount: 100, date: dueDate },
          { id: "returned", direction: "return", amount: 5, date: dueDate },
        ],
      },
    ],
  };
  const booking: CashFlowDecision = {
    kind: "decision",
    id: "booking",
    status: "selected",
    reversibility: "reversible",
    name: "Booking",
    labels: [],
    currency: "GBP",
    dependencyIds: [receipt.id],
    alternativeToIds: [],
    stages: [
      {
        id: "booking-1",
        minimumAmount: 95,
        maximumAmount: 95,
        expectedDate: dueDate,
        direction: "payment",
        fromAccountId: "current-account",
        expectedAmount: 95,
        actuals: [],
      },
    ],
  };
  const save = (...futureCashFlows: FutureCashFlow[]) =>
    saveHouseholdPlanning(db, householdId, ownerId, {
      operation: "planning.save",
      expectedRevision: 1,
      idempotencyKey: crypto.randomUUID(),
      requestSha256: digestA,
      cashFlowPlanning: { futureCashFlows, planningCases: [] },
    });
  await expect(save(booking)).rejects.toThrow();
  await expect(save(receipt, { ...booking, dependencyIds: [booking.id] })).rejects.toThrow();
  await expect(save({ ...receipt, currency: "USD" })).rejects.toThrow("currency");
  await expect(save({ ...receipt, planningCaseId: "missing" })).rejects.toThrow();
  await save(receipt, booking);
  const loaded = await loadHouseholdPlanning(db, householdId, ownerId);
  expect(loaded.futureCashFlows).toEqual(
    expect.arrayContaining([expect.objectContaining(receipt), expect.objectContaining(booking)]),
  );
});

it("preserves historical links, settled pennies and mixed primary attribution on restore", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const command = backupRestoreCommand();
  command.replacementId = command.replacementId.toUpperCase();
  const { data } = command;
  data.income.push({ date: "2025-02-01", amount: 1500, memberId: "primary", currency: "GBP" });
  const flat = data.accounts.find(a => a.accountId === "flat");
  if (!flat) throw new Error("Missing property");
  flat.ownership = [{ memberId: "primary", share: 0.5 }, { memberId: "other", share: 0.5 }];
  for (const a of data.accounts) if (["equity", "savings"].includes(a.accountId)) a.closedOn = "2026-10-01";
  data.positions = [{
    positionId: crypto.randomUUID(), kind: "equity", propertyKey: "flat", creditor: "other", debtor: "primary",
    name: "Original deposit", entries: [{ kind: "balance", amountPence: 10000, date: "2025-01-01" }],
  }];
  const dueDate = "2026-05-01";
  const flow: Commitment = {
    kind: "commitment", currency: "GBP", labels: [], id: "bill", name: "Bill",
    status: "active", refundable: false, changeability: "fixed",
    stages: [{ id: "bill-1", direction: "payment", fromAccountId: "savings", dueDate, amount: 0.8,
      actuals: [0.1, 0.7].map((amount, i) => ({ id: String(i), direction: "payment", amount, date: dueDate })) }],
  };
  data.planning.futureCashFlows = [flow];
  const result = await restoreHousehold(db, householdId, ownerId, command);
  expect(await restoreHousehold(db, householdId, ownerId, command)).toEqual(result);
  const id = result.householdId;
  const projection = await loadHouseholdProjection(db, id, ownerId);
  expect(projection.positions.positions).toMatchObject(data.positions);
  expect(projection.planning.fundScenarios).toMatchObject(data.planning.fundScenarios ?? []);
  expect(projection.income.income.find(row => row.amount === 1500)?.memberId).toBe("primary");
  expect(projection.income.income.find(row => row.amount === 1200)?.memberId).toBeUndefined();
  await expect(saveHouseholdPlanning(db, id, ownerId, {
    operation: "planning.save", expectedRevision: result.revision, idempotencyKey: crypto.randomUUID(),
    requestSha256: digestA, cashFlowPlanning: { futureCashFlows: [flow, { ...flow, id: "another" }], planningCases: [] },
  })).rejects.toThrow("Duplicate actual cash flow");
  await updateAccountAssumptions(db, id, ownerId, {
    operation: "account_assumptions.update", expectedRevision: result.revision,
    requestSha256: digestA, idempotencyKey: crypto.randomUUID(), accountId: "flat", expectedAnnualReturn: 0.05,
  });
  expect((await loadHouseholdAccounts(db, id, ownerId)).accounts.find(a => a.accountId === "flat")?.propertyProfile)
    .toEqual(flat.propertyProfile);
});

it("keeps legacy retirement dates separate from optional household choices", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const command = backupRestoreCommand();
  const legacy = command.data.planning.retirementDraft;
  if (!legacy) throw new Error("Missing retirement draft");
  const result = await restoreHousehold(db, householdId, ownerId, command);
  const load = async () => (await loadHouseholdPlanning(db, result.householdId, ownerId)).retirementDraft;
  const save = (expectedRevision: number, retirementDraft: typeof legacy) =>
    saveHouseholdPlanning(db, result.householdId, ownerId, {
      operation: "planning.save", expectedRevision, idempotencyKey: crypto.randomUUID(),
      requestSha256: digestB, retirementDraft,
    });
  expect(await load()).toEqual(legacy);
  const draft = {
    ...legacy, currency: "GBP" as const, housingStrategy: "release-equity" as const,
    housingPropertyId: "flat", pensionAccessOverride: "2048-01-01",
  };
  for (const invalid of [
    { housingPropertyId: "unknown" },
    { housingPropertyId: "savings" },
    { currency: "EUR" as const },
    { currency: undefined },
  ]) {
    await expect(save(result.revision, { ...draft, ...invalid })).rejects.toBeInstanceOf(FinanceValidationError);
  }
  await save(result.revision, draft);
  expect(await load()).toEqual(draft);
  await save(result.revision + 1, legacy);
  expect(await load()).toEqual(legacy);
});

it("protects the selected property until the household is removed", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const retirementDraft = backupRestoreCommand().data.planning.retirementDraft;
  if (!retirementDraft) throw new Error("Missing retirement draft");
  await createAccount(db, householdId, ownerId, accountCommand({
    accountId: "home", assetType: "property", liquidity: "illiquid",
  }));
  await saveHouseholdPlanning(db, householdId, ownerId, {
    operation: "planning.save", expectedRevision: 1, idempotencyKey: crypto.randomUUID(),
    requestSha256: digestB, retirementDraft: {
      ...retirementDraft, exploration: undefined, currency: "GBP", housingPropertyId: "home",
    },
  });
  await expect(db.delete(financialAccount).where(eq(financialAccount.householdId, householdId)))
    .rejects.toMatchObject({ cause: { constraint_name: "retirement_draft_property_fk" } });
  await db.delete(household).where(eq(household.id, householdId));
  expect(await db.select().from(retirementDraftPlan)).toEqual([]);
});

it("reports a missing retirement draft instead of returning partial settings", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const result = await restoreHousehold(db, householdId, ownerId, backupRestoreCommand());
  await db.delete(retirementDraftPlan).where(eq(retirementDraftPlan.householdId, result.householdId));
  await expect(loadHouseholdPlanning(db, result.householdId, ownerId)).rejects.toThrow("Missing saved retirement plan");
});

it("keeps one version when re-saving unchanged drafts and equivalent broker quantities", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const command = backupRestoreCommand();
  const { fundScenarios, growthDraft, retirementDraft } = command.data.planning;
  const fund = fundScenarios?.[0];
  if (!fund || !growthDraft || !retirementDraft) throw new Error("Missing plans");
  retirementDraft.currency = "GBP";
  retirementDraft.housingPropertyId = "flat";
  retirementDraft.pensionAccessOverride = "2048-01-01";
  fund.entries = [
    { kind: "opening", ref: "start", date: "2026-05-02", units: "10.00", amount: 1100012, fees: 0 },
    { kind: "statement", ref: "end", date: "2026-08-02", units: "10.00", amount: 1234567, fees: 0 },
  ];
  const result = await restoreHousehold(db, householdId, ownerId, command);
  const plans = () => db.select({ kind: planRecord.planKind }).from(planRecord)
    .where(eq(planRecord.householdId, result.householdId));
  const before = await plans();
  expect((await loadHouseholdProjection(db, result.householdId, ownerId)).planning.retirementDraft)
    .toEqual(retirementDraft);
  const save = (expectedRevision: number) => saveHouseholdPlanning(db, result.householdId, ownerId, {
    operation: "planning.save", expectedRevision, idempotencyKey: crypto.randomUUID(),
    requestSha256: digestB, growthDraft, retirementDraft, fundScenarios,
  });
  await save(result.revision);
  expect(await plans()).toHaveLength(before.length);
  growthDraft.recurringFlow.amount += 1;
  await save(result.revision + 1);
  expect(await plans()).toHaveLength(before.length + 1);
});

it("joins restored PAYE sources case-insensitively without exceeding the projection limit", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const command = backupRestoreCommand();
  const observation = command.data.hmrcObservations[0];
  const source = observation?.sources[0];
  if (!observation || !source) throw new Error("Missing observation");
  observation.payeReference = "123/test";
  observation.sources = Array.from({ length: 10 }, (_, i) => ({ ...source, objectPath: String(i) }));
  const result = await restoreHousehold(db, householdId, ownerId, command);
  const tax: AcceptHmrcImportCommand = {
    operation: "hmrc_import.accept", expectedRevision: result.revision, idempotencyKey: crypto.randomUUID(),
    batchId: crypto.randomUUID(), labels: {}, requestSha256: digestA,
    rows: [{ memberId: "primary", memberName: "Owner", payeReference: "123/TEST", taxYear: observation.taxYear,
      observedIncomeTax: 50, sources: [{ ...source, api: "individual-tax", version: "1.1" }] }],
  };
  await expect(acceptHmrcImport(db, result.householdId, ownerId, tax)).rejects.toThrow("maximum 10");
  expect((await loadHouseholdProjection(db, result.householdId, ownerId)).hmrc.observations).toHaveLength(1);
});

it("undoes a corrected pay change together and leaves unrelated suffix matches alone", async () => {
  const { householdId } = await createFounderHousehold(db, ownerId, "Owner");
  const prior: SalaryHistoryRecord = { ...payrollRecord, employeePension: undefined, effectiveEnd: undefined,
    source: { kind: "manual" }, id: "prior" };
  const acceptedAt = "2026-03-01T00:00:00.000Z";
  const rate = { ...prior, acceptedAt, id: "rise", grossPay: 50000, effectiveStart: "2026-02-01" };
  const closure = { ...prior, acceptedAt, id: "rise-closed-prior", correctsId: "prior", effectiveEnd: "2026-01-31" };
  const undo = (recordId: string, expectedRevision: number) => voidSalaryHistoryRecord(db, householdId, ownerId, {
    operation: "salary_history.void", batchId: crypto.randomUUID(), expectedRevision, recordId,
    requestSha256: digestB, idempotencyKey: crypto.randomUUID(),
  });
  await appendPay(householdId, 0, prior, { ...prior, id: "rate" }, { ...prior, id: "rate-closed-prior" });
  await undo("rate", 1);
  await appendPay(householdId, 2, closure, rate);
  await appendPay(householdId, 3, { ...rate, acceptedAt: "2026-04-01T00:00:00Z", id: "fix", correctsId: "rise", grossPay: 51000 });
  await undo(closure.id, 4);
  const { records } = await loadHouseholdSalaryHistory(db, householdId, ownerId);
  expect(records.map(r => r.id).sort()).toEqual(["prior", "rate-closed-prior"]);
  await appendPay(householdId, 5, { ...prior, acceptedAt: "2026-05-01T00:00:00Z", id: "correct", correctsId: "prior" });
});

it("prevents expired refreshes from overwriting a newer quote or status", async () => {
  const date = "2026-10-30";
  const read = (prices: () => Promise<{date:string;price:number}[]>, day: number) =>
    loadFundMarket(db, "IE00BFMXXD54", ownerId, { prices }, new Date(Date.UTC(2026, 10, day)));
  const fresh = async () => [{ date, price: 50 }];
  for (const day of [1, 3]) {
    await read(async () => {
      await read(fresh, day + 1);
      if (day === 3) throw new Error("late failure");
      return [{ date, price: 20 }];
    }, day);
    expect(await read(fresh, day + 1)).toMatchObject({ priceStatus: "available", prices: await fresh() });
  }
});

it("seeds a demo household, expires access and purges only its data", async () => {
  const privateHome = await createFounderHousehold(db, ownerId, "Private");
  const demo = await createDemo(db, digestA, digestB);
  if (!demo) throw new Error("Expected a demo allocation");
  expect(await findDemo(db, digestA)).toEqual(demo);
  const projection = await loadHouseholdProjection(db, demo.householdId, demo.actorId);
  expect(projection.capitalFlows.flows.reduce((sum,row)=>sum+row.amount,0)).toBe(382300);
  expect(projection.accounts.accounts).toHaveLength(12);
  expect(projection.salary.records).toHaveLength(9);
  expect(projection.recurringFlows.recurringFlows).toHaveLength(8);
  expect(projection.planning.taxPosition?.profiles).toHaveLength(2);
  expect(projection.planning.decisionRecords).toHaveLength(2);
  expect(projection.balances.balances.length).toBeGreaterThan(0);
  expect(projection.income.income.length).toBeGreaterThan(0);
  expect(await purgeExpiredDemos(db)).toBe(0);

  await db.update(demoSession).set({ expiresAt: new Date(0) }).where(eq(demoSession.tokenHash, digestA));
  expect(await findDemo(db, digestA)).toBeUndefined();
  expect(await purgeExpiredDemos(db)).toBe(1);
  expect(await db.select().from(user).where(eq(user.id, demo.actorId))).toEqual([]);
  expect(await db.select({ id: household.id }).from(household)).toEqual([{ id: privateHome.householdId }]);
});
