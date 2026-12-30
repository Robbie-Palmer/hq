import { minorUnits } from "finance-money";
import { memberAmount } from "finance-portfolio/ledger";
import { HouseholdRelationshipSchema } from "personal-finance-contracts/household-relationships";
import { SavedStatePensionSchema } from "personal-finance-contracts/state-pension";
import { normalizeSlug } from "ts-base/strings";
import { z } from "zod";
import type { AssetTrackerData } from "./assetTrackerData";
import { capitalFlowKind } from "./capitalFlow";
import type { ForecastAssumptionSet } from "./forecastAssumption";
import {
  type CashFlowAmountBreakdown,
  type DecisionStageGroup,
  type FutureCashFlow,
  futureCashFlowStageAccountId,
} from "./futureCashFlow";
import { pairKey } from "./householdRelationship";
import type { Money } from "./money";
import type { MortgageTerms } from "./mortgage";
import { retainKnownAssetTrackerChecklistLinks } from "./planningChecklist";
import { BirthMonthSchema, validBirthMonth } from "./profileAge";
import { depositTransfers, withDepositFlows } from "./propertyFunding";
import type { SalaryHistoryRecord } from "./salaryHistory";
import type { SpendingBaseline } from "./spendingBaseline";

export const DEFAULT_HOUSEHOLD_MEMBER_ID = "primary";

export const HouseholdMemberSchema = z.object({
  defaultCashAccountId: z.string().min(1).optional(),
  birthMonth: BirthMonthSchema.optional(),
  statePension: SavedStatePensionSchema.optional(),
  id: z.string().trim().min(1),
  displayName: z.string().trim().min(1, "Enter a display name"),
});
export type HouseholdMember = z.infer<typeof HouseholdMemberSchema>;

const OwnershipShareSchema = z.object({
  memberId: z.string().trim().min(1),
  share: z.number().positive().max(1),
});

export const OwnershipSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("personal"),
    memberId: z.string().trim().min(1),
  }),
  z
    .object({
      kind: z.literal("shared"),
      shares: z.array(OwnershipShareSchema).min(2),
    })
    .superRefine(({ shares }, context) => {
      if (
        new Set(shares.map(({ memberId }) => memberId)).size !== shares.length
      ) {
        context.addIssue({
          code: "custom",
          message: "Shared ownership must name each member once",
        });
      }
      const total = shares.reduce((sum, { share }) => sum + share, 0);
      if (Math.abs(total - 1) > 1e-6) {
        context.addIssue({
          code: "custom",
          message: "Shared ownership shares must total 100%",
        });
      }
    }),
]);
export type Ownership = z.infer<typeof OwnershipSchema>;

export const HouseholdScopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("household") }),
  z.object({
    kind: z.literal("member"),
    memberId: z.string().trim().min(1),
  }),
]);
export type HouseholdScope = z.infer<typeof HouseholdScopeSchema>;

export const HouseholdSchema = z
  .object({
    id: z.string().trim().min(1).default("household"),
    members: z.array(HouseholdMemberSchema).min(1),
    activeScope: HouseholdScopeSchema,
    relationships: z.array(HouseholdRelationshipSchema).optional(),
  })
  .superRefine(({ members, relationships }, ctx) => {
    const ids = new Set(members.map((m) => m.id));
    const pairs = new Set<string>();
    for (const pair of relationships ?? []) {
      const { memberId, otherMemberId } = pair;
      const key = pairKey(pair);
      if (
        memberId === otherMemberId ||
        !ids.has(memberId) ||
        !ids.has(otherMemberId) ||
        pairs.has(key)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["relationships"],
          message:
            "Relationships must each name a unique pair of household members.",
        });
      }
      pairs.add(key);
    }
  });
export type Household = z.infer<typeof HouseholdSchema>;

export const DEFAULT_HOUSEHOLD: Household = {
  id: "household",
  members: [{ id: DEFAULT_HOUSEHOLD_MEMBER_ID, displayName: "Me" }],
  activeScope: { kind: "household" },
};

const OwnershipRecordSchema = z.record(z.string(), OwnershipSchema);

export const HouseholdOwnershipIndexSchema = z.object({
  accounts: OwnershipRecordSchema.default({}),
  snapshots: OwnershipRecordSchema.default({}),
  capitalFlows: OwnershipRecordSchema.default({}),
  incomeHistory: OwnershipRecordSchema.default({}),
  transfers: OwnershipRecordSchema.default({}),
  recurringFlows: OwnershipRecordSchema.default({}),
  plannedExpenditures: OwnershipRecordSchema.default({}),
  futureCashFlows: OwnershipRecordSchema.default({}),
  holdingObservations: OwnershipRecordSchema.default({}),
});
export type HouseholdOwnershipIndex = z.infer<
  typeof HouseholdOwnershipIndexSchema
>;

export const EMPTY_HOUSEHOLD_OWNERSHIP: HouseholdOwnershipIndex = {
  accounts: {},
  snapshots: {},
  capitalFlows: {},
  incomeHistory: {},
  transfers: {},
  recurringFlows: {},
  plannedExpenditures: {},
  futureCashFlows: {},
  holdingObservations: {},
};

export function defaultHouseholdFields(): Pick<
  AssetTrackerData,
  | "household"
  | "ownership"
  | "financialEntities"
  | "accountOwnerships"
  | "shareOwnershipInterests"
  | "entityObligations"
  | "entityTransfers"
  | "companyEquityValuations"
> {
  return {
    household: {
      id: DEFAULT_HOUSEHOLD.id,
      members: DEFAULT_HOUSEHOLD.members.map((member) => ({ ...member })),
      activeScope: { kind: "household" },
    },
    ownership: {
      accounts: {},
      snapshots: {},
      capitalFlows: {},
      incomeHistory: {},
      transfers: {},
      recurringFlows: {},
      plannedExpenditures: {},
      futureCashFlows: {},
      holdingObservations: {},
    },
    financialEntities: [],
    accountOwnerships: [],
    shareOwnershipInterests: [],
    entityObligations: [],
    entityTransfers: [],
    companyEquityValuations: [],
  };
}

export const AddHouseholdMemberInputSchema = z.object({
  displayName: z.string().trim().min(1, "Enter a display name"),
});
export type AddHouseholdMemberInput = z.infer<
  typeof AddHouseholdMemberInputSchema
>;

export const RenameHouseholdMemberInputSchema = z.object({
  memberId: z.string().trim().min(1),
  displayName: z.string().trim().min(1, "Enter a display name"),
});
export type RenameHouseholdMemberInput = z.infer<
  typeof RenameHouseholdMemberInputSchema
>;

export const SetAccountOwnershipInputSchema = z.object({
  accountId: z.string().trim().min(1),
  ownership: OwnershipSchema,
});
export type SetAccountOwnershipInput = z.infer<
  typeof SetAccountOwnershipInputSchema
>;

export function snapshotOwnershipKey(accountId: string, date: string): string {
  return `${accountId}\0${date}`;
}

export function capitalFlowOwnershipKey(input: {
  accountId: string;
  date: string;
  kind?: "personalSaving" | "debtPrincipal" | "external";
}): string {
  return `${input.accountId}\0${input.date}\0${capitalFlowKind(input)}`;
}

export function personalOwnership(memberId: string): Ownership {
  return { kind: "personal", memberId };
}

export function equalSharedOwnership(
  members: readonly HouseholdMember[],
): Ownership {
  if (members.length < 2)
    return personalOwnership(members[0]?.id ?? DEFAULT_HOUSEHOLD_MEMBER_ID);
  const share = 1 / members.length;
  return {
    kind: "shared",
    shares: members.map(({ id }) => ({ memberId: id, share })),
  };
}

export function ownershipShare(ownership: Ownership, memberId: string): number {
  if (ownership.kind === "personal") {
    return ownership.memberId === memberId ? 1 : 0;
  }
  return (
    ownership.shares.find((share) => share.memberId === memberId)?.share ?? 0
  );
}

export function ownershipLabel(
  ownership: Ownership,
  members: readonly HouseholdMember[],
): string {
  const names = new Map(
    members.map(({ id, displayName }) => [id, displayName]),
  );
  if (ownership.kind === "personal") {
    return names.get(ownership.memberId) ?? "Unknown member";
  }
  return ownership.shares
    .map(
      ({ memberId, share }) =>
        `${names.get(memberId) ?? "Unknown member"} ${Math.round(share * 100)}%`,
    )
    .join(", ");
}

type MigratableData = {
  household: Household;
  ownership: HouseholdOwnershipIndex;
  accounts: Array<{ id: string }>;
  snapshots: Array<{ accountId: string; date: string }>;
  capitalFlows: Array<{
    accountId: string;
    date: string;
    kind?: "personalSaving" | "debtPrincipal" | "external";
  }>;
  incomeHistory: Array<{ date: string; memberId?: string }>;
  transfers: Array<{
    id: string;
    fromAccountId?: string;
    toAccountId?: string;
  }>;
  recurringFlows: Array<{
    id: string;
    fromAccountId?: string;
    toAccountId?: string;
  }>;
  plannedExpenditures: Array<{ id: string; fromAccountId: string }>;
  futureCashFlows: Array<{
    id: string;
    stages: Array<{
      direction?: "payment" | "receipt";
      fromAccountId?: string;
      toAccountId?: string;
    }>;
  }>;
  holdingObservations?: Array<{ id: string; accountId: string }>;
};

function fallbackOwner(data: Pick<MigratableData, "household">): Ownership {
  return personalOwnership(
    data.household.members[0]?.id ?? DEFAULT_HOUSEHOLD_MEMBER_ID,
  );
}

/** Older imports recorded one owner or a shared household total per date. */
export function incomeOwner(
  data: Pick<AssetTrackerData, "ownership" | "household">,
  row: AssetTrackerData["incomeHistory"][number],
): Ownership {
  return row.memberId
    ? personalOwnership(row.memberId)
    : (data.ownership.incomeHistory[row.date] ?? fallbackOwner(data));
}

export function isOriginalIncome(
  data: AssetTrackerData,
  row: AssetTrackerData["incomeHistory"][number],
) {
  const owner = incomeOwner(data, row);
  return (
    owner.kind === "shared" || owner.memberId === data.household.members[0]?.id
  );
}

export function migrateHouseholdOwnership<T extends MigratableData>(
  data: T,
): T {
  const fallback = fallbackOwner(data);
  const accounts = { ...data.ownership.accounts };
  for (const account of data.accounts) accounts[account.id] ??= fallback;
  const ownerFor = (accountId: string | undefined) =>
    accountId == null ? fallback : (accounts[accountId] ?? fallback);
  const snapshots = { ...data.ownership.snapshots };
  for (const row of data.snapshots) {
    snapshots[snapshotOwnershipKey(row.accountId, row.date)] ??= ownerFor(
      row.accountId,
    );
  }
  const capitalFlows = { ...data.ownership.capitalFlows };
  for (const row of data.capitalFlows) {
    capitalFlows[capitalFlowOwnershipKey(row)] ??= ownerFor(row.accountId);
  }
  const incomeHistory = { ...data.ownership.incomeHistory };
  for (const row of data.incomeHistory.filter((entry) => !entry.memberId)) {
    incomeHistory[row.date] ??= fallback;
  }
  const transfers = { ...data.ownership.transfers };
  for (const row of data.transfers) {
    transfers[row.id] ??= ownerFor(row.toAccountId ?? row.fromAccountId);
  }
  const recurringFlows = { ...data.ownership.recurringFlows };
  for (const row of data.recurringFlows) {
    recurringFlows[row.id] ??= ownerFor(row.toAccountId ?? row.fromAccountId);
  }
  const plannedExpenditures = { ...data.ownership.plannedExpenditures };
  for (const row of data.plannedExpenditures) {
    plannedExpenditures[row.id] ??= ownerFor(row.fromAccountId);
  }
  const futureCashFlows = { ...data.ownership.futureCashFlows };
  for (const row of data.futureCashFlows) {
    const firstStage = row.stages[0];
    futureCashFlows[row.id] ??= ownerFor(
      firstStage?.direction === "receipt"
        ? firstStage.toAccountId
        : firstStage?.fromAccountId,
    );
  }
  const holdingObservations = { ...data.ownership.holdingObservations };
  for (const row of data.holdingObservations ?? []) {
    holdingObservations[row.id] ??= ownerFor(row.accountId);
  }
  return {
    ...data,
    ownership: {
      accounts,
      snapshots,
      capitalFlows,
      incomeHistory,
      transfers,
      recurringFlows,
      plannedExpenditures,
      futureCashFlows,
      holdingObservations,
    },
  };
}

function nextMemberId(data: AssetTrackerData, displayName: string): string {
  const base = normalizeSlug(displayName) || "member";
  const taken = new Set(data.household.members.map(({ id }) => id));
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function salaryMemberId(
  record: SalaryHistoryRecord,
  members: readonly HouseholdMember[],
) {
  if (record.householdMemberId !== undefined) return record.householdMemberId;
  if (members.some(({ id }) => id === record.person)) return record.person;
  const matches = members.filter(
    ({ displayName }) =>
      displayName.toLowerCase() === record.person.toLowerCase(),
  );
  return matches.length === 1 ? matches[0]?.id : null;
}

// Resolve legacy labels against the old roster before another member can reuse a name.
function preserveSalaryMembers(data: AssetTrackerData) {
  return {
    ...data,
    salaryHistory: data.salaryHistory.map((record) => ({
      ...record,
      householdMemberId: salaryMemberId(record, data.household.members),
    })),
  };
}

export function applyAddHouseholdMember(
  data: AssetTrackerData,
  input: AddHouseholdMemberInput,
): AssetTrackerData {
  const parsed = AddHouseholdMemberInputSchema.parse(input);
  return {
    ...preserveSalaryMembers(data),
    household: {
      ...data.household,
      members: [
        ...data.household.members,
        {
          id: nextMemberId(data, parsed.displayName),
          displayName: parsed.displayName,
        },
      ],
    },
  };
}

export function applyRenameHouseholdMember(
  data: AssetTrackerData,
  input: RenameHouseholdMemberInput,
): AssetTrackerData {
  const parsed = RenameHouseholdMemberInputSchema.parse(input);
  return updateMember(
    preserveSalaryMembers(data),
    parsed.memberId,
    (member) => ({
      ...member,
      displayName: parsed.displayName,
    }),
  );
}

type Forecast = HouseholdMember["statePension"];
const forecastKeys = SavedStatePensionSchema.keyof().options;

export function sameStatePension(a: Forecast, b: Forecast) {
  return forecastKeys.every((key) => a?.[key] === b?.[key]);
}

const SetStatePensionSchema = z.object({
  memberId: HouseholdMemberSchema.shape.id,
  forecast: SavedStatePensionSchema.nullable(),
  previous: SavedStatePensionSchema.nullable(),
  localDatasetId: z.uuid().optional(),
});
export type SetStatePensionInput = z.infer<typeof SetStatePensionSchema>;

export function applySetStatePension(
  data: AssetTrackerData,
  input: SetStatePensionInput,
  today: string,
) {
  const { memberId, forecast, previous, localDatasetId } =
    SetStatePensionSchema.parse(input);
  if (forecast && forecast.asOfDate > today)
    throw new Error("Use a forecast dated today or earlier.");
  return updateMember(data, memberId, (member) => {
    if (
      localDatasetId !== data.localDatasetId ||
      !sameStatePension(member.statePension, previous ?? undefined)
    ) {
      throw new Error(
        "Profile changed. Reload before editing the State Pension forecast.",
      );
    }
    return { ...member, statePension: forecast ?? undefined };
  });
}

const SetBirthMonthSchema = z.object({
  memberId: HouseholdMemberSchema.shape.id,
  birthMonth: BirthMonthSchema.nullable(),
  expectedBirthMonth: BirthMonthSchema.nullable(),
  localDatasetId: z.uuid().optional(),
});
export type SetBirthMonthInput = z.infer<typeof SetBirthMonthSchema>;

export function applySetBirthMonth(
  data: AssetTrackerData,
  input: SetBirthMonthInput,
  today: string,
) {
  const { memberId, birthMonth, expectedBirthMonth, localDatasetId } =
    SetBirthMonthSchema.parse(input);
  if (!validBirthMonth(birthMonth, today))
    throw new Error("Invalid birth month");
  return updateMember(data, memberId, (member) => {
    if (
      localDatasetId !== data.localDatasetId ||
      (member.birthMonth ?? null) !== expectedBirthMonth
    ) {
      throw new Error(
        "Profile changed. Reload before editing the birth month.",
      );
    }
    return { ...member, birthMonth: birthMonth ?? undefined };
  });
}

function updateMember(
  data: AssetTrackerData,
  memberId: string,
  update: (member: HouseholdMember) => HouseholdMember,
): AssetTrackerData {
  if (!data.household.members.some(({ id }) => id === memberId)) {
    throw new Error(`Unknown household member "${memberId}"`);
  }
  return {
    ...data,
    household: {
      ...data.household,
      members: data.household.members.map((member) =>
        member.id === memberId ? update(member) : member,
      ),
    },
  };
}

export function applySetActiveHouseholdScope(
  data: AssetTrackerData,
  scope: HouseholdScope,
): AssetTrackerData {
  const parsed = HouseholdScopeSchema.parse(scope);
  if (
    parsed.kind === "member" &&
    !data.household.members.some(({ id }) => id === parsed.memberId)
  ) {
    throw new Error(`Unknown household member "${parsed.memberId}"`);
  }
  return { ...data, household: { ...data.household, activeScope: parsed } };
}

export function applySetAccountOwnership(
  data: AssetTrackerData,
  input: SetAccountOwnershipInput,
): AssetTrackerData {
  const parsed = SetAccountOwnershipInputSchema.parse(input);
  if (!data.accounts.some(({ id }) => id === parsed.accountId)) {
    throw new Error(`Unknown account "${parsed.accountId}"`);
  }
  assertOwnershipMembers(data.household, parsed.ownership);
  const ownership = {
    ...data.ownership,
    accounts: {
      ...data.ownership.accounts,
      [parsed.accountId]: parsed.ownership,
    },
    snapshots: { ...data.ownership.snapshots },
    capitalFlows: { ...data.ownership.capitalFlows },
    transfers: { ...data.ownership.transfers },
    recurringFlows: { ...data.ownership.recurringFlows },
    holdingObservations: { ...data.ownership.holdingObservations },
    plannedExpenditures: { ...data.ownership.plannedExpenditures },
    futureCashFlows: { ...data.ownership.futureCashFlows },
  };
  for (const row of data.snapshots.filter(
    ({ accountId }) => accountId === parsed.accountId,
  )) {
    ownership.snapshots[snapshotOwnershipKey(row.accountId, row.date)] =
      parsed.ownership;
  }
  for (const row of data.capitalFlows.filter(
    ({ accountId }) => accountId === parsed.accountId,
  )) {
    ownership.capitalFlows[capitalFlowOwnershipKey(row)] = parsed.ownership;
  }
  for (const row of data.transfers.filter(
    ({ fromAccountId, toAccountId }) =>
      (toAccountId ?? fromAccountId) === parsed.accountId,
  )) {
    ownership.transfers[row.id] = parsed.ownership;
  }
  for (const row of data.recurringFlows.filter(
    ({ fromAccountId, toAccountId }) =>
      (toAccountId ?? fromAccountId) === parsed.accountId,
  )) {
    ownership.recurringFlows[row.id] = parsed.ownership;
  }
  for (const row of (data.holdingObservations ?? []).filter(
    ({ accountId }) => accountId === parsed.accountId,
  )) {
    ownership.holdingObservations[row.id] = parsed.ownership;
  }
  for (const row of data.plannedExpenditures.filter(
    ({ fromAccountId }) => fromAccountId === parsed.accountId,
  )) {
    ownership.plannedExpenditures[row.id] = parsed.ownership;
  }
  for (const row of data.futureCashFlows.filter(
    (record) =>
      record.stages[0] != null &&
      futureCashFlowStageAccountId(record.stages[0]) === parsed.accountId,
  )) {
    ownership.futureCashFlows[row.id] = parsed.ownership;
  }
  return { ...data, ownership };
}

export function assertOwnershipMembers(
  household: Household,
  ownership: Ownership,
): void {
  const memberIds = new Set(household.members.map(({ id }) => id));
  const referenced =
    ownership.kind === "personal"
      ? [ownership.memberId]
      : ownership.shares.map(({ memberId }) => memberId);
  for (const memberId of referenced) {
    if (!memberIds.has(memberId))
      throw new Error(
        `Ownership references unknown household member "${memberId}"`,
      );
  }
}

export function validateHouseholdOwnership(data: AssetTrackerData): void {
  const ids = data.household.members.map(({ id }) => id);
  if (new Set(ids).size !== ids.length)
    throw new Error("Household member IDs must be unique");
  if (data.household.activeScope.kind === "member") {
    assertOwnershipMembers(
      data.household,
      personalOwnership(data.household.activeScope.memberId),
    );
  }
  for (const collection of Object.values(data.ownership)) {
    for (const ownership of Object.values(collection)) {
      assertOwnershipMembers(data.household, ownership);
    }
  }
  for (const assumption of data.forecastAssumptionSets.flatMap(
    ({ assumptions }) => assumptions,
  )) {
    assertOwnershipMembers(data.household, assumption.ownership);
  }
  for (const baseline of data.spendingBaselines ?? []) {
    assertOwnershipMembers(data.household, baseline.ownership);
  }
}

function scale(value: number, share: number): number {
  return Math.round(value * share * 100) / 100;
}

function scaleMoney(money: Money, fraction: number): Money {
  return { ...money, amount: scale(money.amount, fraction) };
}

function scaleCashFlowAmountBreakdown(
  breakdown: CashFlowAmountBreakdown | undefined,
  share: number,
): CashFlowAmountBreakdown | undefined {
  if (breakdown == null) return undefined;
  return {
    ...breakdown,
    grossAmount: scale(breakdown.grossAmount, share),
    taxAmount: scale(breakdown.taxAmount, share),
    feeAmount: scale(breakdown.feeAmount, share),
    netAmount: scale(breakdown.netAmount, share),
    deductions: breakdown.deductions.map((deduction) => ({
      ...deduction,
      amount: scale(deduction.amount, share),
    })),
  };
}

function scaleDecisionGroup(group: DecisionStageGroup, share: number) {
  return {
    ...group,
    unresolvedCosts: group.unresolvedCosts?.map((cost) =>
      cost.amount == null
        ? cost
        : { ...cost, amount: scale(cost.amount, share) },
    ),
  };
}

function memberMortgageTerms(
  terms: MortgageTerms,
  owner: Ownership | undefined,
  memberId: string,
) {
  if (!owner) return terms;
  const allocate = memberAmount(owner, memberId);
  const portion = (entry: { date: string; amount: number }) => ({
    ...entry,
    amount: allocate(entry.amount),
  });
  const allowance = terms.overpaymentAllowance;
  return {
    ...terms,
    fees: terms.fees.map(portion),
    overpayments: terms.overpayments.map(portion),
    recordedPayments: terms.recordedPayments?.map(portion),
    overpaymentAllowance: allowance && {
      ...allowance,
      amount: allocate(allowance.amount),
    },
  };
}

// A shared home can be funded unequally. Its valuation still follows title.
function memberFunding(
  data: AssetTrackerData,
  memberId: string,
  kept: ReadonlySet<string>,
) {
  const accounts = new Map(
    data.accounts.map((account) => [account.id, account]),
  );
  const depositPayers = new Map<string, Ownership>();
  const paidByMember = (payment: {
    fromAccountId: string;
    id: string;
    amount: number;
  }) => {
    const payer = data.ownership.accounts[payment.fromAccountId];
    if (!payer) return 0;
    depositPayers.set(payment.id, payer);
    return minorUnits(memberAmount(payer, memberId)(payment.amount));
  };
  const capitalFlows = withDepositFlows(
    data.capitalFlows,
    data.transfers,
    accounts,
  ).flatMap((row) => {
    if (!kept.has(row.accountId)) return [];
    const payments = depositTransfers(row, data.transfers, accounts);
    if (!payments.length) {
      const owner = data.ownership.capitalFlows[capitalFlowOwnershipKey(row)];
      const fraction = owner ? ownershipShare(owner, memberId) : 0;
      return fraction > 0
        ? [{ ...row, amount: scale(row.amount, fraction) }]
        : [];
    }
    const pennies = payments.reduce(
      (sum, payment) => sum + paidByMember(payment),
      0,
    );
    // A zero share records that someone else funded this member’s equity.
    // Dropping it would make reconciliation infer saving from the new asset.
    return [{ ...row, amount: pennies / 100 }];
  });
  return { capitalFlows, depositPayers };
}

export function memberCashAccounts(data: AssetTrackerData, memberId: string) {
  return data.accounts.filter((account) => {
    const owner = data.ownership.accounts[account.id];
    return (
      !account.closedAt &&
      account.assetType === "cash" &&
      account.currency === "GBP" &&
      owner &&
      ownershipShare(owner, memberId) > 0
    );
  });
}

export function preferredCashAccount(data: AssetTrackerData, memberId: string) {
  const key = data.household.members.find(
    (m) => m.id === memberId,
  )?.defaultCashAccountId;
  return memberCashAccounts(data, memberId).find((a) => a.id === key);
}

export function scopeAssetTrackerData(
  data: AssetTrackerData,
): AssetTrackerData {
  const scope = data.household.activeScope;
  if (scope.kind === "household") return data;
  const share = (ownership: Ownership | undefined) =>
    ownership == null ? 0 : ownershipShare(ownership, scope.memberId);
  const keptAccountIds = new Set(
    data.accounts
      .filter(({ id }) => share(data.ownership.accounts[id]) > 0)
      .map(({ id }) => id),
  );
  const accounts = data.accounts
    .filter(({ id }) => keptAccountIds.has(id))
    .map((account) =>
      account.mortgageTerms
        ? {
            ...account,
            mortgageTerms: memberMortgageTerms(
              account.mortgageTerms,
              data.ownership.accounts[account.id],
              scope.memberId,
            ),
          }
        : account,
    )
    .map((account) =>
      account.linkedAccountId != null &&
      !keptAccountIds.has(account.linkedAccountId)
        ? { ...account, linkedAccountId: undefined }
        : account,
    );
  const snapshots = data.snapshots.flatMap((row) => {
    if (!keptAccountIds.has(row.accountId)) return [];
    const fraction = share(
      data.ownership.snapshots[snapshotOwnershipKey(row.accountId, row.date)],
    );
    return fraction > 0
      ? [{ ...row, balance: scale(row.balance, fraction) }]
      : [];
  });
  const { capitalFlows, depositPayers } = memberFunding(
    data,
    scope.memberId,
    keptAccountIds,
  );
  const incomeHistory = data.incomeHistory.flatMap((row) => {
    const fraction = share(incomeOwner(data, row));
    return fraction > 0
      ? [{ ...row, amount: scale(row.amount, fraction) }]
      : [];
  });
  const keepsBothAccounts = (row: {
    fromAccountId?: string;
    toAccountId?: string;
  }) =>
    (row.fromAccountId == null || keptAccountIds.has(row.fromAccountId)) &&
    (row.toAccountId == null || keptAccountIds.has(row.toAccountId));
  const transfers = data.transfers.flatMap((row) => {
    const payer = depositPayers.get(row.id);
    const fraction = share(payer ?? data.ownership.transfers[row.id]);
    if (!keepsBothAccounts(row) || fraction <= 0) return [];
    const amount = payer
      ? memberAmount(payer, scope.memberId)(row.amount)
      : scale(row.amount, fraction);
    if (amount === 0) return [];
    return [
      {
        ...row,
        amount,
        ...(row.fromAmount == null
          ? {}
          : { fromAmount: scale(row.fromAmount, fraction) }),
        ...(row.toAmount == null
          ? {}
          : { toAmount: scale(row.toAmount, fraction) }),
        ...(row.feeAmount == null
          ? {}
          : { feeAmount: scale(row.feeAmount, fraction) }),
      },
    ];
  });
  const recurringFlows = data.recurringFlows.flatMap((row) => {
    const fraction = share(data.ownership.recurringFlows[row.id]);
    if (!keepsBothAccounts(row) || fraction <= 0) return [];
    const { conversion } = row;
    return [
      {
        ...row,
        ...(row.amount == null ? {} : { amount: scale(row.amount, fraction) }),
        ...(row.grossAmount == null
          ? {}
          : { grossAmount: scale(row.grossAmount, fraction) }),
        ...(conversion && {
          conversion: {
            ...conversion,
            received: scaleMoney(conversion.received, fraction),
            ...(conversion.fee && {
              fee: scaleMoney(conversion.fee, fraction),
            }),
          },
        }),
      },
    ];
  });
  const keptRecurringFlowIds = new Set(recurringFlows.map(({ id }) => id));
  const jobMoveScenarios = (data.jobMoveScenarios ?? []).flatMap((scenario) => {
    if (
      scenario.householdMemberId != null &&
      scenario.householdMemberId !== scope.memberId
    ) {
      return [];
    }
    const referencesKeptAccounts =
      (scenario.destinationAccountId == null ||
        keptAccountIds.has(scenario.destinationAccountId)) &&
      (scenario.pensionAccountId == null ||
        keptAccountIds.has(scenario.pensionAccountId));
    const replacedRecurringFlowIds = scenario.replacedRecurringFlowIds.filter(
      (id) => keptRecurringFlowIds.has(id),
    );
    return referencesKeptAccounts && replacedRecurringFlowIds.length > 0
      ? [{ ...scenario, replacedRecurringFlowIds }]
      : [];
  });
  const plannedExpenditures = data.plannedExpenditures.flatMap((row) => {
    if (!keptAccountIds.has(row.fromAccountId)) return [];
    const fraction = share(data.ownership.plannedExpenditures[row.id]);
    return fraction > 0
      ? [{ ...row, amount: scale(row.amount, fraction) }]
      : [];
  });
  const scopedFutureCashFlows = data.futureCashFlows.flatMap(
    (record): FutureCashFlow[] => {
      const stages = record.stages.filter((stage) =>
        keptAccountIds.has(futureCashFlowStageAccountId(stage)),
      );
      const fraction = share(data.ownership.futureCashFlows[record.id]);
      if (stages.length === 0 || fraction <= 0) return [];
      if (record.kind === "commitment") {
        return [
          {
            ...record,
            stages: record.stages
              .filter((stage) =>
                keptAccountIds.has(futureCashFlowStageAccountId(stage)),
              )
              .map((stage) => ({
                ...stage,
                amount: scale(stage.amount, fraction),
                amountBreakdown: scaleCashFlowAmountBreakdown(
                  stage.amountBreakdown,
                  fraction,
                ),
                actuals: stage.actuals.map((actual) => ({
                  ...actual,
                  amount: scale(actual.amount, fraction),
                })),
              })),
          },
        ];
      }
      return [
        {
          ...record,
          groups: record.groups?.map((group) =>
            scaleDecisionGroup(group, fraction),
          ),
          stages: record.stages
            .filter((stage) =>
              keptAccountIds.has(futureCashFlowStageAccountId(stage)),
            )
            .map((stage) => ({
              ...stage,
              minimumAmount: scale(stage.minimumAmount, fraction),
              expectedAmount: scale(stage.expectedAmount, fraction),
              maximumAmount: scale(stage.maximumAmount, fraction),
              amountBreakdown: scaleCashFlowAmountBreakdown(
                stage.amountBreakdown,
                fraction,
              ),
              actuals: stage.actuals.map((actual) => ({
                ...actual,
                amount: scale(actual.amount, fraction),
              })),
            })),
        },
      ];
    },
  );
  const keptFutureCashFlowIds = new Set(
    scopedFutureCashFlows.map(({ id }) => id),
  );
  const futureCashFlows = scopedFutureCashFlows.map((record) =>
    record.kind === "decision"
      ? {
          ...record,
          dependencyIds: record.dependencyIds.filter((id) =>
            keptFutureCashFlowIds.has(id),
          ),
          alternativeToIds: record.alternativeToIds.filter((id) =>
            keptFutureCashFlowIds.has(id),
          ),
        }
      : record,
  );
  const forecastAssumptionSets = data.forecastAssumptionSets.map(
    (set): ForecastAssumptionSet => ({
      ...set,
      assumptions: set.assumptions.flatMap((assumption) => {
        if (
          assumption.accountId != null &&
          !keptAccountIds.has(assumption.accountId)
        ) {
          return [];
        }
        const fraction = share(assumption.ownership);
        if (fraction <= 0) return [];
        return [
          {
            ...assumption,
            monthlyChange: {
              minimum: scale(assumption.monthlyChange.minimum, fraction),
              expected: scale(assumption.monthlyChange.expected, fraction),
              maximum: scale(assumption.monthlyChange.maximum, fraction),
            },
            ownership: personalOwnership(scope.memberId),
          },
        ];
      }),
    }),
  );
  const spendingBaselines = (data.spendingBaselines ?? []).flatMap(
    (baseline): SpendingBaseline[] => {
      const fraction = share(baseline.ownership);
      if (fraction <= 0) return [];
      return [
        {
          ...baseline,
          annualEssentialSpending: scale(
            baseline.annualEssentialSpending,
            fraction,
          ),
          annualDiscretionarySpending: scale(
            baseline.annualDiscretionarySpending,
            fraction,
          ),
          annualDebtCashFlow: scale(baseline.annualDebtCashFlow, fraction),
          ownership: personalOwnership(scope.memberId),
        },
      ];
    },
  );
  const emergencyFundPlans = (data.emergencyFundPlans ?? []).map((plan) => ({
    ...plan,
    accountPolicies: plan.accountPolicies.filter(({ accountId }) =>
      keptAccountIds.has(accountId),
    ),
  }));
  const mortgageScenarios = (data.mortgageScenarios ?? []).filter(
    ({ source }) =>
      (source.mortgageAccountId == null ||
        keptAccountIds.has(source.mortgageAccountId)) &&
      (source.propertyAccountId == null ||
        keptAccountIds.has(source.propertyAccountId)),
  );
  const keptScenarioIds = new Set(
    mortgageScenarios.map((scenario) => scenario.id),
  );
  const decisionRecords = (data.decisionRecords ?? []).filter(
    (decision) =>
      decision.kind !== "adopted-forecast" &&
      (decision.kind !== "mortgage" ||
        keptScenarioIds.has(decision.scenarioId)),
  );
  const planningCases = retainKnownAssetTrackerChecklistLinks(
    data.planningCases,
    futureCashFlows,
    decisionRecords,
  );
  const holdingObservations = (data.holdingObservations ?? []).flatMap(
    (row) => {
      if (!keptAccountIds.has(row.accountId)) return [];
      const fraction = share(data.ownership.holdingObservations[row.id]);
      return fraction > 0
        ? [{ ...row, quantity: row.quantity * fraction }]
        : [];
    },
  );
  const propertyIndexHistories = (data.propertyIndexHistories ?? []).flatMap(
    (history) => {
      if (!keptAccountIds.has(history.accountId)) return [];
      const fraction = share(data.ownership.accounts[history.accountId]);
      if (fraction <= 0) return [];
      return [
        {
          ...history,
          input: {
            ...history.input,
            recordedValuations: history.input.recordedValuations.map(
              (valuation) => ({
                ...valuation,
                value: scale(valuation.value, fraction),
              }),
            ),
          },
        },
      ];
    },
  );
  const propertyComparableSearches = (
    data.propertyComparableSearches ?? []
  ).filter(({ accountId }) => keptAccountIds.has(accountId));
  const accountOwnerships = data.accountOwnerships.filter(({ accountId }) =>
    keptAccountIds.has(accountId),
  );
  const entityTransfers = data.entityTransfers.filter((transfer) =>
    transfer.legs.every(
      ({ accountId }) => accountId == null || keptAccountIds.has(accountId),
    ),
  );
  const companyEquityValuations = data.companyEquityValuations.filter(
    (valuation) =>
      (valuation.inputs?.accountIds ?? []).every((accountId) =>
        keptAccountIds.has(accountId),
      ),
  );
  return {
    ...data,
    accounts,
    snapshots,
    capitalFlows,
    incomeHistory,
    transfers,
    recurringFlows,
    householdScenarios: data.householdScenarios?.filter(
      (s) => s.scopeMemberId === scope.memberId,
    ),
    savingScenarios: data.savingScenarios?.filter(
      (s) => s.memberId === scope.memberId,
    ),
    fundScenarios: data.fundScenarios?.filter(
      (s) => s.memberId === scope.memberId,
    ),
    retirementDraft: undefined,
    jobMoveScenarios,
    plannedExpenditures,
    planningCases,
    futureCashFlows,
    forecastAssumptionSets,
    spendingBaselines,
    emergencyFundPlans,
    mortgageScenarios,
    decisionRecords,
    holdingObservations,
    propertyComparableSearches,
    propertyIndexHistories,
    accountOwnerships,
    entityTransfers,
    companyEquityValuations,
  };
}
