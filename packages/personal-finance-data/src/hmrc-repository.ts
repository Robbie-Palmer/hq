import { Decimal } from "finance-money";
import { hmrcSourceSchema, type HouseholdProjection } from "personal-finance-contracts/household-projection";
import { runImportCommand } from "./household-command";
import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { RuntimeDatabase } from "./connection";
import {
  FinanceValidationError,
  HouseholdAccessDeniedError,
  activeRole,
} from "./finance-repository";
import {
  financialEntity,
  hmrcEmploymentLabel,
  hmrcEmploymentObservation,
  hmrcEmploymentObservationSource,
  householdState,
} from "./project-schema";

export type HmrcEmploymentObservationRecord = HouseholdProjection["hmrc"]["observations"][number];
export type HmrcEmploymentLabelRecord = HouseholdProjection["hmrc"]["labels"][number];
export type HmrcImportSource = HmrcEmploymentObservationRecord["sources"][number];

export type AcceptHmrcImportCommand = {
  batchId: string;
  expectedRevision: number;
  idempotencyKey: string;
  labels: Record<string, string>;
  operation: "hmrc_import.accept";
  requestSha256: string;
  rows: Array<{
    memberId: string;
    memberName: string;
    observedIncomeTax?: number;
    observedTaxablePay?: number;
    payeReference: string;
    sources: HmrcImportSource[];
    taxYear: string;
  }>;
};

export type HmrcImportCommandResult = {
  batchId: string;
  replayed: boolean;
  revision: number;
};

type HmrcCommandDatabase = Pick<
  RuntimeDatabase,
  "insert" | "select" | "update"
>;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const TAX_YEAR_PATTERN = /^(\d{4})-(\d{2})$/;

function requiredText(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new FinanceValidationError(`${label} is required`);
  return trimmed;
}

function validateMoney(value: number | undefined, label: string): void {
  if (value == null) return;
  const pence = new Decimal(value).times(100);
  if (value < 0 || !pence.isInteger() || pence.gt(Number.MAX_SAFE_INTEGER)) {
    throw new FinanceValidationError(`${label} must be nonnegative whole pence`);
  }
}

function validateTaxYear(value: string): void {
  const match = TAX_YEAR_PATTERN.exec(value);
  if (
    match == null
    || Number(match[2]) !== (Number(match[1]) + 1) % 100
  ) {
    throw new FinanceValidationError("HMRC tax year is invalid");
  }
}

function validateSource(source: HmrcImportSource): void {
  const parsed = hmrcSourceSchema.safeParse(source);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0] ?? "record";
    throw new FinanceValidationError(`Invalid HMRC source ${String(field)}`);
  }
}

function validateRow(
  row: AcceptHmrcImportCommand["rows"][number],
): string {
  const memberId = requiredText(row.memberId, "Household member ID");
  requiredText(row.memberName, "Household member name");
  validateTaxYear(row.taxYear);
  const payeReference = requiredText(row.payeReference, "PAYE reference").toUpperCase();
  validateMoney(row.observedTaxablePay, "Observed taxable pay");
  validateMoney(row.observedIncomeTax, "Observed Income Tax");
  if (row.observedTaxablePay == null && row.observedIncomeTax == null) {
    throw new FinanceValidationError("An HMRC row needs taxable pay or Income Tax");
  }
  if (row.sources.length === 0) {
    throw new FinanceValidationError("An HMRC row needs source provenance");
  }
  row.sources.forEach(validateSource);
  return `${memberId}\0${row.taxYear}\0${payeReference}`;
}

function validateCommand(command: AcceptHmrcImportCommand): void {
  if (!UUID_PATTERN.test(command.batchId) || !UUID_PATTERN.test(command.idempotencyKey)) {
    throw new FinanceValidationError("HMRC batch and idempotency IDs must be UUIDs");
  }
  if (!SHA256_PATTERN.test(command.requestSha256)) {
    throw new FinanceValidationError("A lowercase SHA-256 digest is required");
  }
  if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) {
    throw new FinanceValidationError("Expected revision must be a nonnegative integer");
  }
  if (command.rows.length === 0) {
    throw new FinanceValidationError("An HMRC import requires at least one row");
  }
  const series = new Set<string>();
  for (const row of command.rows) {
    const key = validateRow(row);
    if (series.has(key)) throw new FinanceValidationError("HMRC rows must be unique");
    series.add(key);
  }
  for (const [reference, label] of Object.entries(command.labels)) {
    requiredText(reference, "PAYE reference");
    if (label.trim().length > 120) throw new FinanceValidationError("HMRC label is too long");
  }
}

function observationSeriesKey(value: {
  memberEntityId: string;
  payeReference: string;
  taxYear: string;
}): string {
  return `${value.memberEntityId}\0${value.taxYear}\0${value.payeReference}`;
}

async function resolveMembers(
  db: HmrcCommandDatabase,
  householdId: string,
  command: AcceptHmrcImportCommand,
): Promise<Map<string, string>> {
  const stored = await db.select({
    externalKey: financialEntity.externalKey,
    id: financialEntity.id,
    kind: financialEntity.kind,
  }).from(financialEntity).where(eq(financialEntity.householdId, householdId));
  const byExternal = new Map(stored.flatMap((entity) =>
    entity.externalKey == null ? [] : [[entity.externalKey, entity] as const]));
  const resolved = new Map<string, string>();
  for (const row of command.rows) {
    if (resolved.has(row.memberId)) continue;
    const prior = byExternal.get(row.memberId);
    if (prior != null) {
      if (prior.kind !== "person") {
        throw new FinanceValidationError("HMRC member identity is not a person");
      }
      resolved.set(row.memberId, prior.id);
      continue;
    }
    const [created] = await db.insert(financialEntity).values({
      externalKey: row.memberId,
      householdId,
      kind: "person",
      name: row.memberName.trim(),
    }).returning({ id: financialEntity.id });
    if (!created) throw new Error("HMRC household member creation failed");
    resolved.set(row.memberId, created.id);
  }
  return resolved;
}

async function loadObservationRows(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
) {
  const correction = alias(hmrcEmploymentObservation, "hmrc_observation_correction");
  return db.select({
    acceptedAt: hmrcEmploymentObservation.acceptedAt,
    correctsExternalKey: correction.externalKey,
    correctsObservationId: hmrcEmploymentObservation.correctsObservationId,
    externalKey: hmrcEmploymentObservation.externalKey,
    id: hmrcEmploymentObservation.id,
    memberEntityId: hmrcEmploymentObservation.memberEntityId,
    memberId: financialEntity.externalKey,
    observedIncomeTax: hmrcEmploymentObservation.observedIncomeTax,
    observedTaxablePay: hmrcEmploymentObservation.observedTaxablePay,
    payeReference: hmrcEmploymentObservation.payeReference,
    taxYear: hmrcEmploymentObservation.taxYear,
  }).from(hmrcEmploymentObservation).innerJoin(financialEntity, and(
    eq(financialEntity.householdId, hmrcEmploymentObservation.householdId),
    eq(financialEntity.id, hmrcEmploymentObservation.memberEntityId),
  )).leftJoin(correction, and(
    eq(correction.householdId, hmrcEmploymentObservation.householdId),
    eq(correction.id, hmrcEmploymentObservation.correctsObservationId),
  )).where(eq(hmrcEmploymentObservation.householdId, householdId));
}

async function loadSources(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
) {
  return db.select().from(hmrcEmploymentObservationSource).where(
    eq(hmrcEmploymentObservationSource.householdId, householdId),
  ).orderBy(
    hmrcEmploymentObservationSource.observationId,
    hmrcEmploymentObservationSource.ordinal,
  );
}

function sourceRecord(source: Awaited<ReturnType<typeof loadSources>>[number]): HmrcImportSource {
  return hmrcSourceSchema.parse({
    ...source,
    importedAt: source.importedAt.toISOString(),
  });
}

async function loadLabelRows(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
) {
  const correction = alias(hmrcEmploymentLabel, "hmrc_label_correction");
  return db.select({
    correctsExternalKey: correction.externalKey,
    correctsLabelId: hmrcEmploymentLabel.correctsLabelId,
    externalKey: hmrcEmploymentLabel.externalKey,
    id: hmrcEmploymentLabel.id,
    label: hmrcEmploymentLabel.label,
    memberEntityId: hmrcEmploymentLabel.memberEntityId,
    memberId: financialEntity.externalKey,
    payeReference: hmrcEmploymentLabel.payeReference,
    recordedAt: hmrcEmploymentLabel.recordedAt,
    taxYear: hmrcEmploymentLabel.taxYear,
  }).from(hmrcEmploymentLabel).innerJoin(financialEntity, and(
    eq(financialEntity.householdId, hmrcEmploymentLabel.householdId),
    eq(financialEntity.id, hmrcEmploymentLabel.memberEntityId),
  )).leftJoin(correction, and(
    eq(correction.householdId, hmrcEmploymentLabel.householdId),
    eq(correction.id, hmrcEmploymentLabel.correctsLabelId),
  )).where(eq(hmrcEmploymentLabel.householdId, householdId));
}

function currentBySeries<T extends {
  correctsId: string | null;
  externalKey: string;
  memberEntityId: string;
  payeReference: string;
  taxYear: string;
}>(rows: T[]): Map<string, T> {
  const corrected = new Set(rows.flatMap((row) => row.correctsId == null ? [] : [row.correctsId]));
  return new Map(rows.filter((row) => !corrected.has(row.externalKey)).map((row) => [
    observationSeriesKey(row),
    row,
  ]));
}

function deduplicateSources(sources: HmrcImportSource[]): HmrcImportSource[] {
  const seen = new Set<string>();
  return sources.filter((source) => {
    const key = `${source.api}\0${source.version}\0${source.fingerprint}\0${source.objectPath}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function acceptHmrcImport(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: AcceptHmrcImportCommand,
): Promise<HmrcImportCommandResult> {
  validateCommand(command);
  const result = await runImportCommand(
    db, householdId, actorUserId, command, "hmrc_import_batch", 201,
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Observation merging, provenance and labels share one transaction.
    async (tx) => {
      const members = await resolveMembers(tx, householdId, command);
      const [storedObservations, storedSources, storedLabels] = await Promise.all([
        loadObservationRows(tx, householdId),
        loadSources(tx, householdId),
        loadLabelRows(tx, householdId),
      ]);
      const sourcesByObservation = new Map<string, HmrcImportSource[]>();
      for (const source of storedSources) {
        const values = sourcesByObservation.get(source.observationId) ?? [];
        values.push(sourceRecord(source));
        sourcesByObservation.set(source.observationId, values);
      }
      const observationRows = storedObservations.map((row) => ({
        ...row,
        correctsId: row.correctsExternalKey,
      }));
      const currentObservations = currentBySeries(observationRows);
      const labelRows = storedLabels.map((row) => ({
        ...row,
        correctsId: row.correctsExternalKey,
      }));
      const currentLabels = currentBySeries(labelRows);
      const acceptedAt = new Date();

      for (const row of command.rows) {
        const memberEntityId = members.get(row.memberId);
        if (memberEntityId == null) throw new Error("HMRC member was not resolved");
        const payeReference = row.payeReference.trim().toUpperCase();
        const key = observationSeriesKey({
          memberEntityId,
          payeReference,
          taxYear: row.taxYear,
        });
        const prior = currentObservations.get(key);
        const priorSources = prior == null
          ? []
          : sourcesByObservation.get(prior.id) ?? [];
        const priorPay = prior?.observedTaxablePay == null ? undefined : Number(prior.observedTaxablePay);
        const priorTax = prior?.observedIncomeTax == null ? undefined : Number(prior.observedIncomeTax);
        const observedTaxablePay = row.observedTaxablePay ?? priorPay;
        const observedIncomeTax = row.observedIncomeTax ?? priorTax;
        const unchanged = prior != null && priorPay === observedTaxablePay && priorTax === observedIncomeTax;
        if (!unchanged) {
          const id = crypto.randomUUID();
          const externalKey = `hmrc-observation-${crypto.randomUUID()}`;
          await tx.insert(hmrcEmploymentObservation).values({
            acceptedAt,
            correctsObservationId: prior?.id,
            createdByUserId: actorUserId,
            externalKey,
            householdId,
            id,
            memberEntityId,
            observedIncomeTax: observedIncomeTax == null ? undefined : String(observedIncomeTax),
            observedTaxablePay: observedTaxablePay == null ? undefined : String(observedTaxablePay),
            payeReference,
            taxYear: row.taxYear,
          });
          const mergedSources = deduplicateSources([
            ...(row.observedTaxablePay == null
              ? priorSources.filter((source) => source.api === "individual-income")
              : []),
            ...(row.observedIncomeTax == null
              ? priorSources.filter((source) => source.api === "individual-tax")
              : []),
            ...row.sources,
          ]);
          await tx.insert(hmrcEmploymentObservationSource).values(
            mergedSources.map((source, ordinal) => ({
              ...source,
              householdId,
              importedAt: new Date(source.importedAt),
              observationId: id,
              ordinal,
            })),
          );
          currentObservations.set(key, {
            acceptedAt,
            correctsExternalKey: prior?.externalKey ?? null,
            correctsId: prior?.externalKey ?? null,
            correctsObservationId: prior?.id ?? null,
            externalKey,
            id,
            memberEntityId,
            memberId: row.memberId,
            observedIncomeTax: observedIncomeTax == null ? null : String(observedIncomeTax),
            observedTaxablePay: observedTaxablePay == null ? null : String(observedTaxablePay),
            payeReference,
            taxYear: row.taxYear,
          });
        }

        const label = command.labels[payeReference]?.trim();
        const priorLabel = currentLabels.get(key);
        if (label && label !== priorLabel?.label) {
          const id = crypto.randomUUID();
          const externalKey = `hmrc-label-${crypto.randomUUID()}`;
          await tx.insert(hmrcEmploymentLabel).values({
            correctsLabelId: priorLabel?.id,
            createdByUserId: actorUserId,
            externalKey,
            householdId,
            id,
            label,
            memberEntityId,
            payeReference,
            recordedAt: acceptedAt,
            taxYear: row.taxYear,
          });
          currentLabels.set(key, {
            correctsExternalKey: priorLabel?.externalKey ?? null,
            correctsId: priorLabel?.externalKey ?? null,
            correctsLabelId: priorLabel?.id ?? null,
            externalKey,
            id,
            label,
            memberEntityId,
            memberId: row.memberId,
            payeReference,
            recordedAt: acceptedAt,
            taxYear: row.taxYear,
          });
        }
      }
    },
  );
  return { batchId: command.batchId, ...result };
}

export async function loadHouseholdHmrcEmployment(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
) {
  const role = await activeRole(db, householdId, actorUserId);
  if (!role) throw new HouseholdAccessDeniedError();
  const [rows, sources, labelRows, state] = await Promise.all([
    loadObservationRows(db, householdId),
    loadSources(db, householdId),
    loadLabelRows(db, householdId),
    db.select({ revision: householdState.revision }).from(householdState)
      .where(eq(householdState.householdId, householdId)).limit(1)
      .then(([value]) => value),
  ]);
  if (!state) throw new Error("Household state is missing");
  const sourceByObservation = new Map<string, HmrcImportSource[]>();
  for (const source of sources) {
    const values = sourceByObservation.get(source.observationId) ?? [];
    values.push(sourceRecord(source));
    sourceByObservation.set(source.observationId, values);
  }
  const observations: HmrcEmploymentObservationRecord[] = rows.map((row) => {
    if (row.memberId == null) throw new Error("Stored HMRC member key is missing");
    return {
      acceptedAt: row.acceptedAt.toISOString(),
      ...(row.correctsExternalKey == null ? {} : { correctsId: row.correctsExternalKey }),
      id: row.externalKey,
      memberId: row.memberId,
      ...(row.observedIncomeTax == null
        ? {}
        : { observedIncomeTax: Number(row.observedIncomeTax) }),
      ...(row.observedTaxablePay == null
        ? {}
        : { observedTaxablePay: Number(row.observedTaxablePay) }),
      payeReference: row.payeReference,
      sources: sourceByObservation.get(row.id) ?? [],
      taxYear: row.taxYear,
    };
  });
  const labels: HmrcEmploymentLabelRecord[] = labelRows.map((row) => {
    if (row.memberId == null) throw new Error("Stored HMRC member key is missing");
    return {
      ...(row.correctsExternalKey == null ? {} : { correctsId: row.correctsExternalKey }),
      id: row.externalKey,
      label: row.label,
      memberId: row.memberId,
      payeReference: row.payeReference,
      recordedAt: row.recordedAt.toISOString(),
      source: "manual",
      taxYear: row.taxYear,
    };
  });
  return { labels, observations, revision: state.revision, role };
}
