import {
  createHouseholdContract,
  type HouseholdProjection,
  householdCommandResultSchema,
  householdListSchema,
  revisionResultSchema,
  uuidSchema,
} from "personal-finance-contracts/household-projection";
import { type ZodType, z } from "zod";
import {
  type AssetTrackerData,
  AssetTrackerDataSchema,
  applyAcceptHmrcImport,
  applyAddCashFlowDecision,
  applyAddCommitment,
  applyAddDecisionInterpretation,
  applyAddForecastAssumption,
  applyAddHouseholdMember,
  applyAddPlanningChecklistItem,
  applyAddRecurringFlow,
  applyAdoptDecisionForecast,
  applyClearAccountHistory,
  applyCloseAccount,
  applyCreateAccount,
  applyCreateDecisionRecord,
  applyCreateForecastAssumptionSet,
  applyCreatePlanningCase,
  applyDeleteCapitalFlow,
  applyDeleteForecastAssumption,
  applyDeleteFutureCashFlow,
  applyDeleteJobMoveScenario,
  applyDeleteRecurringFlow,
  applyDeleteSalaryRecord,
  applyDeleteSnapshot,
  applyDuplicateJobMoveScenario,
  applyImportSalaryHistory,
  applyMaterializeFlow,
  applyRecordActualCashFlow,
  applyRecordBalance,
  applyRecordDecisionObservation,
  applyRecordTransfer,
  applyRenameHouseholdMember,
  applyRevisitAdoptedDecision,
  applySaveConsultancyComparison,
  applySaveEmergencyFundPlan,
  applySaveJobMoveScenario,
  applySaveMortgageScenario,
  applySaveSalaryRecord,
  applySaveSpendingBaseline,
  applySaveTaxSetup,
  applySetAccountLiquidity,
  applySetAccountOwnership,
  applySetActiveHouseholdScope,
  applySetBaseCurrency,
  applySetBirthMonth,
  applySetCashFlowDecisionStatus,
  applySetCommitmentStatus,
  applySetExpectedReturn,
  applySetInflation,
  applySetMortgageTerms,
  applySetNetWorthTarget,
  applySetPlanningChecklistItemStatus,
  applySetPropertyValueSelection,
  applySetStatePension,
  applySetWithdrawalRate,
  applyUpdateCashFlowDecision,
  applyVersionForecastAssumptionSet,
  buildRepository,
  EMPTY_HOUSEHOLD_OWNERSHIP,
  getEmptyData,
  ImportIncomeHistoryInputSchema,
  type Ownership,
} from "../domain";
import { DemoReferenceSchema } from "../domain/assetTrackerData";
import { applyBalanceImport } from "../domain/balanceImport";
import { saveFundScenarios } from "../domain/fundScenario";
import { applyCashAccount } from "../domain/householdCash";
import { applyRelationship } from "../domain/householdRelationship";
import { saveHouseholdScenario } from "../domain/householdScenarioEdit";
import { applyPositionEdit } from "../domain/positionEdits";
import { savePropertyProfile } from "../domain/recordedProperties";
import { saveRetirementPlan } from "../domain/retirementPlan";
import { saveSavingScenario } from "../domain/savingScenario";
import { ExchangeRateObservationSchema } from "../domain/valuation";
import { todayIsoDate } from "../lib/date";
import type { AssetTrackerApi, AssetTrackerLoadResult } from "./assettracker";

function ownershipShares(
  ownership: Ownership | undefined,
): Array<{ memberId: string; share: number }> | undefined {
  if (ownership == null) return undefined;
  return ownership.kind === "personal"
    ? [{ memberId: ownership.memberId, share: 1 }]
    : ownership.shares;
}

type Fetcher = typeof globalThis.fetch;

const { householdProjectionSchema } = createHouseholdContract();

function parseResponse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const path = parsed.error.issues[0]?.path.join(".") || "response";
  throw new AssetTrackerDurabilityError(
    `Invalid household data at ${path}. Reload to try again.`,
  );
}

function verifyScenarios<T extends { id: string }>(
  requested: T[],
  stored?: T[],
) {
  const confirmed = new Map(stored?.map((item) => [item.id, item]));
  if (
    confirmed.size !== requested.length ||
    requested.some(
      (item) => JSON.stringify(confirmed.get(item.id)) !== JSON.stringify(item),
    )
  )
    throw new AssetTrackerDurabilityError("Could not verify saved scenarios.");
}

function projectOwnership(
  accounts: HouseholdProjection["accounts"]["accounts"],
): Record<string, Ownership> {
  const ownership: Record<string, Ownership> = Object.create(null);
  for (const { accountId, ownership: shares } of accounts) {
    const first = shares?.[0];
    if (first == null || shares == null) continue;
    ownership[accountId] =
      shares.length === 1
        ? { kind: "personal", memberId: first.memberId }
        : { kind: "shared", shares };
  }
  return ownership;
}

export class AssetTrackerDurabilityError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "AssetTrackerDurabilityError";
  }
}

function responseError(
  status: number,
  body: unknown,
): AssetTrackerDurabilityError {
  const message =
    typeof body === "object" &&
    body !== null &&
    "error" in body &&
    typeof body.error === "object" &&
    body.error !== null &&
    "message" in body.error &&
    typeof body.error.message === "string"
      ? body.error.message
      : `The Personal Finance service returned HTTP ${status}`;
  return new AssetTrackerDurabilityError(message);
}

function transferProjection(
  transfer: HouseholdProjection["transfers"]["transfers"][number],
): AssetTrackerData["transfers"][number] {
  return {
    flowId: transfer.flowId ?? undefined,
    amount: transfer.amount,
    ...(transfer.conversionProvider == null
      ? {}
      : { conversionProvider: transfer.conversionProvider }),
    date: transfer.date,
    ...(transfer.feeAmount === 0 ? {} : { feeAmount: transfer.feeAmount }),
    ...(transfer.fromAccountId == null
      ? {}
      : { fromAccountId: transfer.fromAccountId }),
    id: transfer.transferId,
    ...(transfer.receivedAmount == null
      ? {}
      : { fromAmount: transfer.amount, toAmount: transfer.receivedAmount }),
    ...(transfer.toAccountId == null
      ? {}
      : { toAccountId: transfer.toAccountId }),
  };
}

export function createDurableAssetTrackerApi(
  mode: "demo" | "private",
  fetcher: Fetcher = globalThis.fetch.bind(globalThis),
): AssetTrackerApi {
  let householdId: string | null = null;
  let projection: AssetTrackerData | null = null;
  let demoReference: z.infer<typeof DemoReferenceSchema> | undefined;
  let demoRates: AssetTrackerData["exchangeRateObservations"];
  let revision = 0;

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    const response = await fetcher(`/api/v1${path}`, {
      ...init,
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        ...(mode === "demo" && householdId
          ? { "x-finance-demo": householdId }
          : {}),
        ...(init?.body == null ? {} : { "content-type": "application/json" }),
        ...init?.headers,
      },
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) throw responseError(response.status, body);
    return body;
  }

  type WriteMethod = "DELETE" | "PATCH" | "POST" | "PUT";

  function command(
    path: string,
    method: WriteMethod,
    body: unknown,
  ): Promise<unknown> {
    return request(path, {
      body: JSON.stringify(body),
      headers: { "idempotency-key": crypto.randomUUID() },
      method,
    });
  }

  async function startDemo(restart = false) {
    const session = z
      .object({
        householdId: uuidSchema,
        demoReference: DemoReferenceSchema.optional(),
        exchangeRateObservations: z
          .array(ExchangeRateObservationSchema)
          .optional(),
      })
      .parse(
        await request(restart ? "/demo-session?restart=1" : "/demo-session", {
          method: "POST",
        }),
      );
    householdId = session.householdId;
    demoRates = session.exchangeRateObservations;
    demoReference = session.demoReference;
    projection = null;
    return session.householdId;
  }

  async function ensureHousehold(): Promise<string> {
    if (householdId) return householdId;
    if (mode === "demo") {
      return startDemo();
    }
    const { households } = parseResponse(
      householdListSchema,
      await request("/households"),
    );
    const active =
      households[0] ??
      parseResponse(
        householdCommandResultSchema,
        await command("/households", "POST", {
          householdId: crypto.randomUUID(),
          name: "My household",
        }),
      );
    householdId = active.householdId;
    revision = active.revision;
    return householdId;
  }

  async function loadDurableProjection(
    createdData?: AssetTrackerData,
  ): Promise<AssetTrackerLoadResult> {
    const activeHousehold = await ensureHousehold();
    const responses = parseResponse(
      householdProjectionSchema,
      await request(householdPath("/projection")),
    );
    const overlay = createdData ??
      projection ?? { ...getEmptyData(), ...demoReference };
    const priorAccounts = new Map(
      overlay.accounts.map((account) => [account.id, account]),
    );
    const loadedRevision = responses.revision;
    const settings = responses.settings.settings;
    const members = responses.accounts.members ?? overlay.household.members;
    const scope = overlay.household.activeScope;
    const activeScope =
      scope.kind === "member" &&
      !members.some(({ id }) => id === scope.memberId)
        ? { kind: "household" as const }
        : scope;
    const data = AssetTrackerDataSchema.parse({
      ...overlay,
      ...(demoRates && { exchangeRateObservations: demoRates }),
      localDatasetId: activeHousehold,
      accounts: responses.accounts.accounts.map((account) => {
        const {
          closedAt: _closedAt,
          expectedAnnualReturn: _expectedAnnualReturn,
          expectedReturnChanges: _expectedReturnChanges,
          ...draft
        } = priorAccounts.get(account.accountId) ?? {};
        return {
          ...draft,
          assetType: account.assetType,
          ...(account.closedOn == null ? {} : { closedAt: account.closedOn }),
          createdAt: account.openedOn,
          currency: account.currency,
          expectedAnnualReturn: account.expectedAnnualReturn ?? 0,
          expectedReturnChanges: account.expectedReturnChanges,
          id: account.accountId,
          linkedAccountId: account.linkedAccountId ?? undefined,
          taxWrapper: account.taxWrapper ?? undefined,
          liquidity: account.liquidity,
          propertyProfile: account.propertyProfile ?? undefined,
          mortgageTerms: account.mortgageTerms,
          name: account.name,
          provider: account.provider,
        };
      }),
      capitalFlows: responses.capitalFlows.flows,
      household: {
        activeScope,
        id: activeHousehold,
        members,
        relationships: responses.accounts.relationships,
      },
      ownership: {
        ...EMPTY_HOUSEHOLD_OWNERSHIP,
        accounts: projectOwnership(responses.accounts.accounts),
      },
      financialEntities: overlay.financialEntities.filter(
        ({ recordId }) => !recordId.startsWith("legacy-entity:"),
      ),
      accountOwnerships: overlay.accountOwnerships.filter(
        ({ recordId }) => !recordId.startsWith("legacy-account-ownership:"),
      ),
      hmrcEmploymentLabels: responses.hmrc.labels,
      hmrcEmploymentObservations: responses.hmrc.observations,
      incomeHistory: responses.income.income,
      futureCashFlows: responses.planning.futureCashFlows,
      planningCases: responses.planning.planningCases,
      emergencyFundPlans: responses.planning.emergencyFundPlans,
      decisionRecords: responses.planning.decisionRecords,
      mortgageScenarios: responses.planning.mortgageScenarios,
      taxPosition: responses.planning.taxPosition,
      retirementDraft: responses.planning.retirementDraft,
      savingScenarios: responses.planning.savingScenarios,
      fundScenarios: responses.planning.fundScenarios,
      householdScenarios: responses.planning.householdScenarios,
      propertyIndexHistories: responses.planning.propertyIndexHistories,
      forecastAssumptionSets: responses.planning.forecastAssumptionSets,
      spendingBaselines: responses.planning.spendingBaselines,
      jobMoveScenarios: responses.planning.jobMoveScenarios,
      recurringFlows: responses.recurringFlows.recurringFlows.map((flow) => ({
        ...flow,
        id: flow.flowId,
      })),
      positions: responses.positions?.positions,
      salaryHistory: responses.salary.records,
      settings: {
        baseCurrency: settings.baseCurrency,
        expectedAnnualInflation: settings.expectedAnnualInflation,
        targetNetWorth:
          settings.targetNetWorth == null
            ? undefined
            : {
                amount: settings.targetNetWorth,
                currency: settings.baseCurrency,
              },
        targetNetWorthIsReal: settings.targetIsReal,
        valuationMaxAgeDays: settings.valuationMaxAgeDays,
        withdrawalRate: settings.withdrawalRate,
      },
      snapshots: responses.balances.balances.map(
        ({ accountId, balance, date }) => ({
          accountId,
          balance,
          date,
        }),
      ),
      transfers: responses.transfers.transfers.map(transferProjection),
    });
    setProjection(data);
    revision = loadedRevision;
    return { data, persisted: mode === "private" };
  }

  async function currentProjection(): Promise<AssetTrackerData> {
    return projection ?? (await loadDurableProjection()).data;
  }

  function householdPath(suffix: string): string {
    if (!householdId) throw new Error("Durable household is not initialized");
    return `/households/${encodeURIComponent(householdId)}${suffix}`;
  }

  async function refreshAfterWrite(
    createdData?: AssetTrackerData,
  ): Promise<AssetTrackerData> {
    try {
      return (await loadDurableProjection(createdData)).data;
    } catch (cause) {
      throw new AssetTrackerDurabilityError(
        "The server accepted the change, but the updated household could not be loaded. Reload before editing again.",
        { cause },
      );
    }
  }

  function setProjection(data: AssetTrackerData): AssetTrackerData {
    buildRepository(data);
    projection = data;
    return data;
  }

  async function writeAndRefresh(
    suffix: string,
    method: WriteMethod,
    body: object,
    createdData?: AssetTrackerData,
  ) {
    // The next edit must use the revision of the data actually loaded. If
    // the refresh fails, a retry against the old data must still conflict.
    await command(householdPath(suffix), method, {
      ...body,
      expectedRevision: revision,
    });
    return refreshAfterWrite(createdData);
  }

  async function savePlanning(change: {
    retirementDraft?: AssetTrackerData["retirementDraft"];
    savingScenarios?: AssetTrackerData["savingScenarios"];
    fundScenarios?: AssetTrackerData["fundScenarios"];
    householdScenarios?: AssetTrackerData["householdScenarios"];
    propertyIndexHistories?: AssetTrackerData["propertyIndexHistories"];
    jobMoveScenarios?: NonNullable<AssetTrackerData["jobMoveScenarios"]>;
    taxPosition?: NonNullable<AssetTrackerData["taxPosition"]>;
    cashFlowPlanning?: Pick<
      AssetTrackerData,
      "futureCashFlows" | "planningCases"
    >;
    reserveVersions?: NonNullable<AssetTrackerData["emergencyFundPlans"]>;
    decisionLedger?: {
      decisionRecords: NonNullable<AssetTrackerData["decisionRecords"]>;
      mortgageScenarios: NonNullable<AssetTrackerData["mortgageScenarios"]>;
    };
    forecastAssumptionSets?: AssetTrackerData["forecastAssumptionSets"];
    spendingBaseline?: NonNullable<
      AssetTrackerData["spendingBaselines"]
    >[number];
  }): Promise<AssetTrackerData> {
    return writeAndRefresh("/planning", "PUT", change);
  }

  async function saveFutureCashFlowChange(
    apply: (data: AssetTrackerData) => AssetTrackerData,
  ): Promise<AssetTrackerData> {
    const current = await currentProjection();
    const { futureCashFlows, planningCases, jobMoveScenarios } = apply(current);
    return savePlanning({
      cashFlowPlanning: { futureCashFlows, planningCases },
      ...(jobMoveScenarios !== current.jobMoveScenarios
        ? { jobMoveScenarios }
        : {}),
    });
  }

  async function saveForecastAssumptionChange(
    apply: (data: AssetTrackerData) => AssetTrackerData,
  ): Promise<AssetTrackerData> {
    const { forecastAssumptionSets } = apply(await currentProjection());
    return savePlanning({ forecastAssumptionSets });
  }

  async function saveDecisionChange(
    apply: (data: AssetTrackerData) => AssetTrackerData,
  ) {
    const { decisionRecords = [], mortgageScenarios = [] } = apply(
      await currentProjection(),
    );
    return savePlanning({
      decisionLedger: { decisionRecords, mortgageScenarios },
    });
  }

  async function saveJobMoveChange(
    apply: (data: AssetTrackerData) => AssetTrackerData,
  ) {
    const { jobMoveScenarios = [] } = apply(await currentProjection());
    return savePlanning({ jobMoveScenarios });
  }

  async function replaceSettings(
    data: AssetTrackerData,
  ): Promise<AssetTrackerData> {
    const settings = data.settings;
    return writeAndRefresh("/settings", "PUT", {
      baseCurrency: settings.baseCurrency,
      expectedAnnualInflation: settings.expectedAnnualInflation,
      targetIsReal: settings.targetNetWorthIsReal ?? false,
      targetNetWorth: settings.targetNetWorth?.amount ?? null,
      valuationMaxAgeDays: settings.valuationMaxAgeDays,
      withdrawalRate: settings.withdrawalRate,
    });
  }

  async function replaceCapitalFlows(
    desired: AssetTrackerData,
  ): Promise<AssetTrackerData> {
    return writeAndRefresh("/capital-flow-history", "PUT", {
      flows: desired.capitalFlows.map((flow) => ({
        ...flow,
        kind: flow.kind ?? ("personalSaving" as const),
        recordId: crypto.randomUUID(),
      })),
      importId: crypto.randomUUID(),
    });
  }

  function updateMember(data: AssetTrackerData, memberId: string) {
    const member = data.household.members.find((m) => m.id === memberId);
    if (!member)
      throw new AssetTrackerDurabilityError("Household member not found.");
    return writeAndRefresh(
      `/planning-members/${encodeURIComponent(memberId)}`,
      "PUT",
      {
        action: "rename",
        displayName: member.displayName,
        birthMonth: member.birthMonth ?? null,
        defaultCashAccountId: member.defaultCashAccountId ?? null,
        statePension: member.statePension ?? null,
      },
    );
  }

  async function rejectReplacement(): Promise<never> {
    throw new AssetTrackerDurabilityError(
      "Browser backups and demo resets cannot replace a signed-in household.",
    );
  }

  // Strict Mode can remount effects while the first household is being created.
  let pendingLoad: Promise<AssetTrackerLoadResult> | undefined;
  return {
    load: () =>
      (pendingLoad ??= loadDurableProjection().finally(() => {
        pendingLoad = undefined;
      })),
    async setPropertyValueSelection(input) {
      const { propertyIndexHistories } = applySetPropertyValueSelection(
        await currentProjection(),
        input,
      );
      return savePlanning({ propertyIndexHistories });
    },
    async setActiveHouseholdScope(scope) {
      return setProjection(
        applySetActiveHouseholdScope(await currentProjection(), scope),
      );
    },
    async saveRetirementDraft(edit) {
      const { retirementDraft } = saveRetirementPlan(
        await currentProjection(),
        edit,
      );
      return savePlanning({ retirementDraft });
    },
    async saveSavingScenario(edit) {
      const { savingScenarios = [] } = saveSavingScenario(
        await currentProjection(),
        edit,
      );
      const updated = await savePlanning({ savingScenarios });
      verifyScenarios(savingScenarios, updated.savingScenarios);
      return updated;
    },
    async saveFundScenarios(edit) {
      const { fundScenarios = [] } = saveFundScenarios(
        await currentProjection(),
        edit,
      );
      const updated = await savePlanning({ fundScenarios });
      verifyScenarios(fundScenarios, updated.fundScenarios);
      return updated;
    },
    async saveHouseholdScenario(edit) {
      const { householdScenarios = [] } = saveHouseholdScenario(
        await currentProjection(),
        edit,
      );
      const updated = await savePlanning({ householdScenarios });
      verifyScenarios(householdScenarios, updated.householdScenarios);
      return updated;
    },
    saveConsultancyComparison: (input) =>
      saveJobMoveChange((data) =>
        applySaveConsultancyComparison(data, input, new Date().toISOString()),
      ),
    async reset() {
      if (mode !== "demo" || !householdId) return rejectReplacement();
      await startDemo(true);
      return (await loadDurableProjection()).data;
    },
    async saveTaxSetup(input) {
      const { taxPosition } = applySaveTaxSetup(
        await currentProjection(),
        input,
      );
      return savePlanning({ taxPosition });
    },
    saveJobMoveScenario: (input) =>
      saveJobMoveChange((data) =>
        applySaveJobMoveScenario(data, input, new Date().toISOString()),
      ),
    duplicateJobMoveScenario: (input) =>
      saveJobMoveChange((data) =>
        applyDuplicateJobMoveScenario(data, input, new Date().toISOString()),
      ),
    deleteJobMoveScenario: (input) =>
      saveJobMoveChange((data) => applyDeleteJobMoveScenario(data, input)),
    saveMortgageScenario: (input) =>
      saveDecisionChange((data) =>
        applySaveMortgageScenario(data, input, todayIsoDate()),
      ),
    createDecisionRecord: (input) =>
      saveDecisionChange((data) =>
        applyCreateDecisionRecord(data, input, new Date().toISOString()),
      ),
    adoptDecisionForecast: (input) =>
      saveDecisionChange((data) =>
        applyAdoptDecisionForecast(data, input, new Date().toISOString()),
      ),
    revisitAdoptedDecision: (input) =>
      saveDecisionChange((data) =>
        applyRevisitAdoptedDecision(data, input, new Date().toISOString()),
      ),
    recordDecisionObservation: (input) =>
      saveDecisionChange((data) =>
        applyRecordDecisionObservation(data, input, new Date().toISOString()),
      ),
    addDecisionInterpretation: (input) =>
      saveDecisionChange((data) =>
        applyAddDecisionInterpretation(data, input, new Date().toISOString()),
      ),
    createForecastAssumptionSet: (input) =>
      saveForecastAssumptionChange((data) =>
        applyCreateForecastAssumptionSet(data, input, new Date().toISOString()),
      ),
    addForecastAssumption: (input) =>
      saveForecastAssumptionChange((data) =>
        applyAddForecastAssumption(data, input),
      ),
    versionForecastAssumptionSet: (input) =>
      saveForecastAssumptionChange((data) =>
        applyVersionForecastAssumptionSet(
          data,
          input,
          new Date().toISOString(),
        ),
      ),
    deleteForecastAssumption: (input) =>
      saveForecastAssumptionChange((data) =>
        applyDeleteForecastAssumption(data, input),
      ),
    async saveSpendingBaseline(input) {
      const next = applySaveSpendingBaseline(
        await currentProjection(),
        input,
        new Date().toISOString(),
      );
      const spendingBaseline = next.spendingBaselines?.at(-1);
      if (spendingBaseline == null)
        throw new AssetTrackerDurabilityError(
          "The spending baseline could not be prepared.",
        );
      return savePlanning({ spendingBaseline });
    },
    createPlanningCase: (input) =>
      saveFutureCashFlowChange((data) => applyCreatePlanningCase(data, input)),
    addPlanningChecklistItem: (input) =>
      saveFutureCashFlowChange((data) =>
        applyAddPlanningChecklistItem(data, input, new Date().toISOString()),
      ),
    setPlanningChecklistItemStatus: (input) =>
      saveFutureCashFlowChange((data) =>
        applySetPlanningChecklistItemStatus(
          data,
          input,
          new Date().toISOString(),
        ),
      ),
    addCommitment: (input) =>
      saveFutureCashFlowChange((data) =>
        applyAddCommitment(data, input, todayIsoDate()),
      ),
    addCashFlowDecision: (input) =>
      saveFutureCashFlowChange((data) =>
        applyAddCashFlowDecision(data, input, todayIsoDate()),
      ),
    updateCashFlowDecision: (input) =>
      saveFutureCashFlowChange((data) =>
        applyUpdateCashFlowDecision(data, input, todayIsoDate()),
      ),
    setCashFlowDecisionStatus: (input) =>
      saveFutureCashFlowChange((data) =>
        applySetCashFlowDecisionStatus(data, input),
      ),
    setCommitmentStatus: (input) =>
      saveFutureCashFlowChange((data) => applySetCommitmentStatus(data, input)),
    recordActualCashFlow: (input) =>
      saveFutureCashFlowChange((data) =>
        applyRecordActualCashFlow(data, input, todayIsoDate()),
      ),
    addPlannedExpenditure: (input) =>
      saveFutureCashFlowChange((data) => {
        const account = data.accounts.find(
          ({ id }) => id === input.fromAccountId,
        );
        if (!account) throw new Error("The source account was not found");
        return applyAddCommitment(
          data,
          {
            name: input.name,
            currency: account.currency,
            changeability: "variable",
            stages: [
              {
                direction: "payment",
                fromAccountId: input.fromAccountId,
                amount: input.amount,
                dueDate: input.date,
              },
            ],
          },
          todayIsoDate(),
        );
      }),
    deletePlannedExpenditure: (input) =>
      saveFutureCashFlowChange((data) =>
        applyDeleteFutureCashFlow(data, input),
      ),
    deleteFutureCashFlow: (input) =>
      saveFutureCashFlowChange((data) =>
        applyDeleteFutureCashFlow(data, input),
      ),
    async saveEmergencyFundPlan(input) {
      const next = applySaveEmergencyFundPlan(
        await currentProjection(),
        input,
        new Date().toISOString(),
      );
      const plan = next.emergencyFundPlans?.at(-1);
      if (plan == null)
        throw new AssetTrackerDurabilityError(
          "The reserve plan could not be prepared.",
        );
      return savePlanning({ reserveVersions: [plan] });
    },
    async createAccount(input) {
      const current = await currentProjection();
      const created = applyCreateAccount(current, input, todayIsoDate());
      const account = created.account;
      const { openingBalance } = input;
      const path =
        openingBalance == null ? "/accounts" : "/accounts/with-opening-balance";
      return writeAndRefresh(
        path,
        "POST",
        {
          accountId: account.id,
          assetType: account.assetType,
          currency: account.currency,
          expectedAnnualReturn: account.expectedAnnualReturn,
          linkedAccountId: account.linkedAccountId,
          taxWrapper: account.taxWrapper,
          liquidity: account.liquidity ?? "liquid",
          propertyProfile: account.propertyProfile ?? undefined,
          mortgageTerms: account.mortgageTerms,
          name: account.name,
          openedOn: account.createdAt,
          openingBalance,
          ownership: ownershipShares(input.ownership),
          provider: account.provider,
        },
        created.data,
      );
    },
    async setExpectedReturn(input) {
      applySetExpectedReturn(await currentProjection(), input);
      const { accountId, effectiveFrom, rate } = input;
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(accountId)}/assumptions`,
        "PATCH",
        { returnChange: { effectiveFrom, rate } },
      );
    },
    async setPropertyProfile(edit) {
      savePropertyProfile(await currentProjection(), edit, todayIsoDate());
      const { accountId, profile: propertyProfile } = edit;
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(accountId)}/assumptions`,
        "PATCH",
        { propertyProfile },
      );
    },
    async setAccountWrapper({ accountId, taxWrapper }) {
      await currentProjection();
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(accountId)}/assumptions`,
        "PATCH",
        { taxWrapper },
      );
    },
    async setAccountLiquidity(input) {
      applySetAccountLiquidity(await currentProjection(), input);
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(input.accountId)}/assumptions`,
        "PATCH",
        { liquidity: input.liquidity },
      );
    },
    async addHouseholdMember(input) {
      const desired = applyAddHouseholdMember(await currentProjection(), input);
      const person = desired.household.members.at(-1);
      if (!person) throw new Error("No household person was created");
      return writeAndRefresh(
        `/planning-members/${encodeURIComponent(person.id)}`,
        "PUT",
        {
          action: "create",
          displayName: person.displayName,
        },
      );
    },
    async renameHouseholdMember(input) {
      return updateMember(
        applyRenameHouseholdMember(await currentProjection(), input),
        input.memberId,
      );
    },
    async setDefaultCashAccount(input) {
      return updateMember(
        applyCashAccount(await currentProjection(), input),
        input.memberId,
      );
    },
    async setBirthMonth(input) {
      return updateMember(
        applySetBirthMonth(await currentProjection(), input, todayIsoDate()),
        input.memberId,
      );
    },
    async setStatePension(input) {
      return updateMember(
        applySetStatePension(await currentProjection(), input, todayIsoDate()),
        input.memberId,
      );
    },
    async setHouseholdRelationship(input) {
      applyRelationship(await currentProjection(), input);
      return writeAndRefresh("/relationships", "PUT", input.relationship);
    },
    async setAccountOwnership(input) {
      applySetAccountOwnership(await currentProjection(), input);
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(input.accountId)}/assumptions`,
        "PATCH",
        {
          ownership: ownershipShares(input.ownership),
        },
      );
    },
    async setMortgageTerms(input) {
      const desired = applySetMortgageTerms(await currentProjection(), input);
      const mortgageTerms = desired.accounts.find(
        ({ id }) => id === input.accountId,
      )?.mortgageTerms;
      const { accountId, annualInterestRate, interestRateEffectiveFrom } =
        input;
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(accountId)}/assumptions`,
        "PATCH",
        {
          mortgageTerms,
          returnChange:
            annualInterestRate == null
              ? undefined
              : {
                  effectiveFrom: interestRateEffectiveFrom,
                  rate: annualInterestRate,
                },
        },
      );
    },
    async recordBalance(input) {
      applyRecordBalance(await currentProjection(), input);
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(input.accountId)}/balances/${input.date}`,
        "PUT",
        {
          balance: input.balance,
          recordId: crypto.randomUUID(),
        },
      );
    },
    async recordTransfer(input) {
      const current = await currentProjection();
      const desired = applyRecordTransfer(current, input);
      const transfer = desired.transfers.at(-1);
      if (!transfer)
        throw new Error("Transfer creation did not produce a record");
      return writeAndRefresh("/transfers", "POST", {
        amount: input.amount,
        conversionProvider: input.conversionProvider,
        date: input.date,
        feeAmount: input.feeAmount ?? 0,
        fromAccountId: input.fromAccountId,
        receivedAmount: input.receivedAmount,
        toAccountId: input.toAccountId,
        transferId: transfer.id,
      });
    },
    async savePosition(input) {
      applyPositionEdit(await currentProjection(), input);
      const { change } = input;
      return writeAndRefresh("/positions", "PUT", { change });
    },
    async mergeAccountBalances(input) {
      applyBalanceImport(await currentProjection(), input);
      return writeAndRefresh("/balance-history", "PATCH", {
        importId: crypto.randomUUID(),
        balances: input.balances.map((row) => ({
          ...row,
          recordId: crypto.randomUUID(),
        })),
      });
    },
    async importAccountHistory(input) {
      await ensureHousehold();
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(input.accountId)}/history`,
        "PUT",
        {
          balances: input.balances.map(({ date, value }) => ({
            date,
            balance: value,
          })),
          capitalFlows: input.capitalFlows.map(({ date, value }) => ({
            date,
            amount: value,
          })),
          capitalFlowKind: input.capitalFlowKind ?? "personalSaving",
          replaceCapitalFlows: input.replaceCapitalFlows ?? false,
        },
      );
    },
    async addRecurringFlow(input) {
      const current = await currentProjection();
      const desired = applyAddRecurringFlow(current, input, todayIsoDate());
      const flow = desired.recurringFlows.at(-1);
      if (!flow)
        throw new Error("Recurring-flow creation did not produce a record");
      return writeAndRefresh("/recurring-flows", "POST", {
        amount: flow.amount,
        compensationKind: flow.compensationKind,
        conversion: flow.conversion,
        currency: flow.currency,
        endDate: flow.endDate,
        flowId: flow.id,
        formula: flow.formula,
        frequency: flow.frequency,
        fromAccountId: flow.fromAccountId,
        grossAmount: flow.grossAmount,
        name: flow.name,
        startDate: flow.startDate,
        toAccountId: flow.toAccountId,
      });
    },
    async deleteRecurringFlow(input) {
      applyDeleteRecurringFlow(await currentProjection(), input);
      return writeAndRefresh(
        `/recurring-flows/${encodeURIComponent(input.id)}`,
        "DELETE",
        {},
      );
    },
    async importIncomeHistory(input) {
      const current = await currentProjection();
      const { income, ownership } = ImportIncomeHistoryInputSchema.parse(input);
      if (ownership?.kind === "shared")
        throw new AssetTrackerDurabilityError(
          "Select a single person for income.",
        );
      const memberId = ownership?.memberId;
      const currency = current.settings.baseCurrency;
      const saved = await writeAndRefresh("/income-history", "PUT", {
        importId: crypto.randomUUID(),
        ...(memberId ? { memberId, mode: "merge" } : {}),
        income: income.map((record) => ({
          ...record,
          currency,
          recordId: crypto.randomUUID(),
        })),
      });
      const confirmed = new Map(
        saved.incomeHistory
          .filter(
            (row) => (row.memberId ?? "primary") === (memberId ?? "primary"),
          )
          .map((row) => [row.date, row]),
      );
      if (
        income.some(
          (row) =>
            confirmed.get(row.date)?.amount !== row.amount ||
            confirmed.get(row.date)?.currency !== currency,
        )
      )
        throw new AssetTrackerDurabilityError(
          "Could not verify the saved income for this person. Reload before retrying.",
        );
      return saved;
    },
    async clearIncomeHistory() {
      return writeAndRefresh("/income-history", "PUT", {
        importId: crypto.randomUUID(),
        income: [],
      });
    },
    async importSalaryHistory(input) {
      const current = await currentProjection();
      const desired = applyImportSalaryHistory(current.salaryHistory, input);
      const existing = new Set(
        current.salaryHistory.map((record) => record.id),
      );
      const records = desired.filter((record) => !existing.has(record.id));
      if (records.length === 0) return current;
      return writeAndRefresh("/salary-history", "POST", {
        batchId: crypto.randomUUID(),
        records,
      });
    },
    async saveSalaryRecord(input) {
      const current = await currentProjection();
      const desired = applySaveSalaryRecord(
        current.salaryHistory,
        input,
        `salary-${crypto.randomUUID()}`,
        new Date().toISOString(),
      );
      const existing = new Set(
        current.salaryHistory.map((record) => record.id),
      );
      const records = desired.filter((record) => !existing.has(record.id));
      return writeAndRefresh("/salary-history", "POST", {
        batchId: crypto.randomUUID(),
        records,
      });
    },
    setBaseCurrency: async (input) =>
      replaceSettings(applySetBaseCurrency(await currentProjection(), input)),
    setInflation: async (input) =>
      replaceSettings(applySetInflation(await currentProjection(), input)),
    setNetWorthTarget: async (input) =>
      replaceSettings(applySetNetWorthTarget(await currentProjection(), input)),
    setWithdrawalRate: async (input) =>
      replaceSettings(applySetWithdrawalRate(await currentProjection(), input)),
    async closeAccount(input) {
      applyCloseAccount(await currentProjection(), input);
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(input.accountId)}/close`,
        "POST",
        {
          closedOn: input.closedAt,
          transferId: `account-close-${crypto.randomUUID()}`,
          transferToAccountId: input.transferToAccountId,
        },
      );
    },
    async clearAccountHistory(input) {
      const desired = applyClearAccountHistory(
        await currentProjection(),
        input,
      );
      if (input.kind === "capitalFlows") {
        return replaceCapitalFlows(desired);
      }
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(input.accountId)}/balances`,
        "DELETE",
        { recordId: crypto.randomUUID() },
      );
    },
    async deleteSnapshot(input) {
      applyDeleteSnapshot(await currentProjection(), input);
      return writeAndRefresh(
        `/accounts/${encodeURIComponent(input.accountId)}/balances/${input.date}`,
        "DELETE",
        { recordId: crypto.randomUUID() },
      );
    },
    async deleteCapitalFlow(input) {
      const desired = applyDeleteCapitalFlow(await currentProjection(), input);
      return replaceCapitalFlows(desired);
    },
    async deleteSalaryRecord(input) {
      applyDeleteSalaryRecord((await currentProjection()).salaryHistory, input);
      return writeAndRefresh(
        `/salary-records/${encodeURIComponent(input.id)}`,
        "DELETE",
        { batchId: crypto.randomUUID() },
      );
    },
    async acceptHmrcImport(input) {
      const current = await currentProjection();
      applyAcceptHmrcImport(
        current.hmrcEmploymentObservations ?? [],
        current.hmrcEmploymentLabels ?? [],
        input,
        () => crypto.randomUUID(),
        new Date().toISOString(),
      );
      const memberNames = new Map(
        current.household.members.map((member) => [
          member.id,
          member.displayName,
        ]),
      );
      return writeAndRefresh("/hmrc-imports", "POST", {
        batchId: crypto.randomUUID(),
        labels: input.labels,
        rows: input.rows.map((row) => ({
          ...row,
          memberName: memberNames.get(row.memberId) ?? row.memberId,
        })),
      });
    },
    async materializeFlow(input) {
      const current = await currentProjection();
      const desired = applyMaterializeFlow(current, input);
      const transfers = desired.transfers.slice(current.transfers.length);
      if (transfers.length === 0) return current;
      let batchRevision = revision;
      for (let offset = 0; offset < transfers.length; offset += 1000) {
        const response = await command(
          householdPath("/transfer-batches"),
          "POST",
          {
            flowId: input.flowId,
            expectedRevision: batchRevision,
            transfers: transfers
              .slice(offset, offset + 1000)
              .map((transfer) => ({
                transferId: transfer.id,
                amount: transfer.amount,
                conversionProvider: transfer.conversionProvider,
                date: transfer.date,
                feeAmount: transfer.feeAmount ?? 0,
                fromAccountId: transfer.fromAccountId,
                toAccountId: transfer.toAccountId,
                receivedAmount: transfer.toAmount,
              })),
          },
        );
        batchRevision = parseResponse(revisionResultSchema, response).revision;
      }
      return refreshAfterWrite();
    },
    importData: rejectReplacement,
    restoreBackup: rejectReplacement,
    clear: rejectReplacement,
  };
}
