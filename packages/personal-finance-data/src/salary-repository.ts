import { runImportCommand } from "./household-command";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { RuntimeDatabase, RuntimeWriter } from "./connection";
import {
  factSource,
  financialRecord,
  householdState,
  salaryEmployerPensionMatchingTierFact,
  salaryEmployerPensionPolicyFact,
  salaryEmployment,
  salaryFact,
  salaryPensionContributionFact,
} from "./project-schema";
import {
  FinanceValidationError,
  FinanceResourceNotFoundError,
  HouseholdAccessDeniedError,
  type FinanceCurrency,
  activeRole,
} from "./finance-repository";

export type SalaryPayFrequency = typeof salaryFact.$inferInsert.payFrequency;
export type SalaryAmountKind = typeof salaryFact.$inferInsert.amountKind;
export type SalaryPensionArrangement =
  typeof salaryPensionContributionFact.$inferInsert.arrangement;
export type SalaryPensionBasis =
  typeof salaryPensionContributionFact.$inferInsert.basis;
export type WorkplacePensionBasis =
  NonNullable<typeof salaryEmployerPensionPolicyFact.$inferInsert.basis>;

export type SalaryPensionContribution = {
  amount?: number;
  arrangement: SalaryPensionArrangement;
  basis: SalaryPensionBasis;
  effectiveEnd?: string;
  effectiveStart?: string;
  rate?: number;
};

export type SalaryEmployerPensionPolicy =
  | { kind: "none" }
  | { kind: "unknown" }
  | { amountPence: number; kind: "explicit-amount" }
  | {
    basis: WorkplacePensionBasis;
    kind: "flat-rate";
    maximumAmountPence?: number;
    maximumRateBasisPoints?: number;
    rateBasisPoints: number;
    schemeMinimumRateBasisPoints?: number;
  }
  | {
    basis: WorkplacePensionBasis;
    kind: "matching";
    maximumAmountPence?: number;
    maximumRateBasisPoints?: number;
    schemeMinimumRateBasisPoints?: number;
    tiers: Array<{
      employeeRateUpToBasisPoints: number;
      matchRatioBasisPoints: number;
    }>;
  };

export type SalaryRecordSource =
  | { kind: "manual" }
  | {
    fileName: string;
    fingerprint: string;
    kind: "file";
    row: number;
  };

export type SalaryHistoryRecord = {
  acceptedAt: string;
  amountKind: SalaryAmountKind;
  baseSalary?: number;
  correctsId?: string;
  currency: FinanceCurrency;
  effectiveEnd?: string;
  effectiveStart: string;
  employeePension?: SalaryPensionContribution;
  employer: string;
  employerPension?: SalaryPensionContribution;
  employerPensionPolicy?: SalaryEmployerPensionPolicy;
  employmentId: string;
  grossPay?: number;
  id: string;
  isCompanyDirector?: boolean;
  jurisdiction: string;
  nationalInsuranceCategory?: string;
  observedEmployeeNationalInsurance?: number;
  observedIncomeTax?: number;
  otherDeductions?: number;
  otherTaxableIncome?: number;
  payFrequency: SalaryPayFrequency;
  pensionablePay?: number;
  person: string;
  source: SalaryRecordSource;
  takeHomePay?: number;
  taxCode?: string;
  taxablePay?: number;
  variablePay?: number;
  workFraction?: number;
};

export type AppendSalaryHistoryCommand = {
  batchId: string;
  expectedRevision: number;
  idempotencyKey: string;
  operation: "salary_history.append";
  records: SalaryHistoryRecord[];
  requestSha256: string;
};

export type VoidSalaryHistoryCommand = {
  batchId: string;
  expectedRevision: number;
  idempotencyKey: string;
  operation: "salary_history.void";
  recordId: string;
  requestSha256: string;
};

export type SalaryHistoryCommandResult = {
  batchId: string;
  replayed: boolean;
  revision: number;
};

type SalaryCommandDatabase = Pick<
  RuntimeDatabase,
  "insert" | "select" | "update"
>;

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function requiredText(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new FinanceValidationError(`${label} is required`);
  return trimmed;
}

function assertUuid(value: string, label: string): void {
  if (!UUID_PATTERN.test(value)) {
    throw new FinanceValidationError(`${label} must be a UUID`);
  }
}

function assertIsoDate(value: string, label: string): void {
  if (!ISO_DATE_PATTERN.test(value)) {
    throw new FinanceValidationError(`${label} must be an ISO date`);
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new FinanceValidationError(`${label} must be a valid date`);
  }
}

function assertOptionalNonnegative(value: number | undefined, label: string): void {
  if (value != null && (!Number.isFinite(value) || value < 0)) {
    throw new FinanceValidationError(`${label} cannot be negative`);
  }
}

function validateContribution(
  contribution: SalaryPensionContribution | undefined,
  label: string,
): void {
  if (contribution == null) return;
  assertOptionalNonnegative(contribution.amount, `${label} amount`);
  if (
    contribution.rate != null
    && (!Number.isFinite(contribution.rate)
      || contribution.rate < 0
      || contribution.rate > 1)
  ) {
    throw new FinanceValidationError(`${label} rate must be between 0 and 1`);
  }
  if (contribution.amount != null && contribution.rate != null) {
    throw new FinanceValidationError(`${label} must use an amount or rate, not both`);
  }
  if (contribution.effectiveStart != null) {
    assertIsoDate(contribution.effectiveStart, `${label} effective start`);
  }
  if (contribution.effectiveEnd != null) {
    assertIsoDate(contribution.effectiveEnd, `${label} effective end`);
  }
  if (
    contribution.effectiveStart != null
    && contribution.effectiveEnd != null
    && contribution.effectiveEnd < contribution.effectiveStart
  ) {
    throw new FinanceValidationError(`${label} effective end must not precede its start`);
  }
}

function assertBasisPoints(value: number | undefined, label: string): void {
  if (value != null && (!Number.isInteger(value) || value < 0 || value > 10_000)) {
    throw new FinanceValidationError(`${label} must be an integer from 0 to 10000`);
  }
}

function assertPence(value: number | undefined, label: string): void {
  if (value != null && (!Number.isSafeInteger(value) || value < 0)) {
    throw new FinanceValidationError(`${label} must be nonnegative whole pence`);
  }
}

function validateEmployerPolicy(policy: SalaryEmployerPensionPolicy | undefined): void {
  if (policy == null || policy.kind === "none" || policy.kind === "unknown") return;
  if (policy.kind === "explicit-amount") {
    assertPence(policy.amountPence, "Employer pension amount");
    return;
  }
  assertBasisPoints(
    policy.schemeMinimumRateBasisPoints ?? 0,
    "Employer pension scheme minimum rate",
  );
  assertBasisPoints(policy.maximumRateBasisPoints, "Employer pension maximum rate");
  assertPence(policy.maximumAmountPence, "Employer pension maximum amount");
  if (policy.kind === "flat-rate") {
    assertBasisPoints(policy.rateBasisPoints, "Employer pension rate");
    return;
  }
  if (policy.tiers.length === 0) {
    throw new FinanceValidationError("A matching employer pension policy needs a tier");
  }
  let previousRate = -1;
  for (const tier of policy.tiers) {
    assertBasisPoints(tier.employeeRateUpToBasisPoints, "Matching employee rate");
    if (
      !Number.isInteger(tier.matchRatioBasisPoints)
      || tier.matchRatioBasisPoints < 0
      || tier.matchRatioBasisPoints > 100_000
    ) {
      throw new FinanceValidationError(
        "Employer match ratio must be an integer from 0 to 100000",
      );
    }
    if (tier.employeeRateUpToBasisPoints <= previousRate) {
      throw new FinanceValidationError("Employer pension matching tiers must increase");
    }
    previousRate = tier.employeeRateUpToBasisPoints;
  }
}

function validateSalaryDates(record: SalaryHistoryRecord): void {
  assertIsoDate(record.effectiveStart, "Salary effective start");
  if (record.effectiveEnd != null) {
    assertIsoDate(record.effectiveEnd, "Salary effective end");
    if (record.effectiveEnd < record.effectiveStart) {
      throw new FinanceValidationError("Salary effective end must not precede its start");
    }
  }
  if (Number.isNaN(Date.parse(record.acceptedAt))) {
    throw new FinanceValidationError("Salary acceptedAt must be an ISO date-time");
  }
}

function validateSalaryAmounts(record: SalaryHistoryRecord): void {
  if (record.grossPay == null && record.takeHomePay == null) {
    throw new FinanceValidationError("Salary needs gross pay or take-home pay");
  }
  if (record.grossPay != null && (!Number.isFinite(record.grossPay) || record.grossPay <= 0)) {
    throw new FinanceValidationError("Gross pay must be greater than zero");
  }
  for (const [label, value] of [
    ["Base salary", record.baseSalary],
    ["Variable pay", record.variablePay],
    ["Pensionable pay", record.pensionablePay],
    ["Taxable pay", record.taxablePay],
    ["Take-home pay", record.takeHomePay],
    ["Observed income tax", record.observedIncomeTax],
    ["Observed employee National Insurance", record.observedEmployeeNationalInsurance],
    ["Other deductions", record.otherDeductions],
    ["Other taxable income", record.otherTaxableIncome],
  ] as const) {
    assertOptionalNonnegative(value, label);
  }
  if (
    record.workFraction != null
    && (!Number.isFinite(record.workFraction)
      || record.workFraction <= 0
      || record.workFraction > 1)
  ) {
    throw new FinanceValidationError("Work fraction must be greater than 0 and at most 1");
  }
}

function validateSalaryText(record: SalaryHistoryRecord): void {
  requiredText(record.id, "Salary record ID");
  requiredText(record.employmentId, "Employment ID");
  requiredText(record.person, "Person");
  requiredText(record.employer, "Employer");
  requiredText(record.jurisdiction, "Jurisdiction");
  if (record.taxCode != null) requiredText(record.taxCode, "Tax code");
  if (record.nationalInsuranceCategory != null) {
    requiredText(record.nationalInsuranceCategory, "National Insurance category");
  }
  if (record.correctsId != null) {
    requiredText(record.correctsId, "Corrected salary record ID");
    if (record.correctsId.trim() === record.id.trim()) {
      throw new FinanceValidationError("A salary record cannot correct itself");
    }
  }
}

function validateSalarySource(source: SalaryRecordSource): void {
  if (source.kind !== "file") return;
  requiredText(source.fileName, "Salary source filename");
  requiredText(source.fingerprint, "Salary source fingerprint");
  if (!Number.isInteger(source.row) || source.row <= 0) {
    throw new FinanceValidationError("Salary source row must be a positive integer");
  }
}

function validateSalaryRecord(record: SalaryHistoryRecord): void {
  validateSalaryText(record);
  validateSalaryDates(record);
  validateSalaryAmounts(record);
  validateSalarySource(record.source);
  validateContribution(record.employeePension, "Employee pension");
  validateContribution(record.employerPension, "Employer pension");
  validateEmployerPolicy(record.employerPensionPolicy);
}

function validateCommand(command: AppendSalaryHistoryCommand): void {
  assertUuid(command.batchId, "Salary batch ID");
  assertUuid(command.idempotencyKey, "Idempotency key");
  if (!SHA256_PATTERN.test(command.requestSha256)) {
    throw new FinanceValidationError("A lowercase SHA-256 digest is required");
  }
  if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) {
    throw new FinanceValidationError("Expected revision must be a nonnegative integer");
  }
  if (command.records.length === 0) {
    throw new FinanceValidationError("At least one salary record is required");
  }
  const recordIds = new Set<string>();
  const employmentDefinitions = new Map<string, string>();
  for (const record of command.records) {
    validateSalaryRecord(record);
    const recordId = record.id.trim();
    const employmentId = record.employmentId.trim();
    if (recordIds.has(recordId)) {
      throw new FinanceValidationError("Salary record IDs must be unique in a batch");
    }
    recordIds.add(recordId);
    const definition = JSON.stringify([
      record.person.trim(),
      record.employer.trim(),
      record.jurisdiction.trim(),
    ]);
    const priorDefinition = employmentDefinitions.get(employmentId);
    if (priorDefinition != null && priorDefinition !== definition) {
      throw new FinanceValidationError(
        "An employment ID must identify one person, employer, and jurisdiction",
      );
    }
    employmentDefinitions.set(employmentId, definition);
  }
}

type EmploymentDefinition = {
  employerName: string;
  externalKey: string;
  id: string;
  jurisdiction: string;
  personName: string;
};

async function resolveEmployments(
  db: SalaryCommandDatabase,
  householdId: string,
  records: SalaryHistoryRecord[],
): Promise<Map<string, string>> {
  const stored = await db.select({
    employerName: salaryEmployment.employerName,
    externalKey: salaryEmployment.externalKey,
    id: salaryEmployment.id,
    jurisdiction: salaryEmployment.jurisdiction,
    personName: salaryEmployment.personName,
  }).from(salaryEmployment).where(eq(salaryEmployment.householdId, householdId));
  const byExternalKey = new Map<string, EmploymentDefinition>(
    stored.map((employment) => [employment.externalKey, employment]),
  );
  const requested = new Map<string, EmploymentDefinition>();
  for (const record of records) {
    const externalKey = record.employmentId.trim();
    if (requested.has(externalKey)) continue;
    requested.set(externalKey, {
      employerName: record.employer.trim(),
      externalKey,
      id: crypto.randomUUID(),
      jurisdiction: record.jurisdiction.trim(),
      personName: record.person.trim(),
    });
  }
  const additions: Array<typeof salaryEmployment.$inferInsert> = [];
  for (const definition of requested.values()) {
    const prior = byExternalKey.get(definition.externalKey);
    if (prior != null) {
      if (
        prior.personName !== definition.personName
        || prior.employerName !== definition.employerName
        || prior.jurisdiction !== definition.jurisdiction
      ) {
        throw new FinanceValidationError(
          `Employment ${definition.externalKey} has different identity details`,
        );
      }
      definition.id = prior.id;
    } else {
      additions.push({ householdId, ...definition });
      byExternalKey.set(definition.externalKey, definition);
    }
  }
  if (additions.length > 0) await db.insert(salaryEmployment).values(additions);
  return new Map(
    Array.from(requested.values(), (employment) => [employment.externalKey, employment.id]),
  );
}

async function resolveSources(
  db: SalaryCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: AppendSalaryHistoryCommand,
  revision: number,
): Promise<{ file: Map<string, string>; manualId: string | null }> {
  const needsManual = command.records.some((record) => record.source.kind === "manual");
  const storedFiles = await db.select({
    externalKey: factSource.externalKey,
    id: factSource.id,
    sourceRevision: factSource.sourceRevision,
  }).from(factSource).where(and(
    eq(factSource.householdId, householdId),
    eq(factSource.kind, "file_import"),
  ));
  const files = new Map<string, string>();
  for (const source of storedFiles) {
    if (source.externalKey != null && source.sourceRevision != null) {
      files.set(`${source.externalKey}\0${source.sourceRevision}`, source.id);
    }
  }
  const additions: Array<typeof factSource.$inferInsert> = [];
  for (const record of command.records) {
    if (record.source.kind !== "file") continue;
    const fileName = record.source.fileName.trim();
    const fingerprint = record.source.fingerprint.trim();
    const key = `${fileName}\0${fingerprint}`;
    if (files.has(key)) continue;
    const id = crypto.randomUUID();
    files.set(key, id);
    additions.push({
      createdByUserId: actorUserId,
      externalKey: fileName,
      householdId,
      id,
      kind: "file_import",
      label: fileName,
      sourceRevision: fingerprint,
    });
  }
  const manualId = needsManual ? command.batchId : null;
  if (manualId != null) {
    additions.push({
      contentSha256: command.requestSha256,
      createdByUserId: actorUserId,
      externalKey: command.batchId,
      householdId,
      id: manualId,
      kind: "manual",
      label: "Salary history batch",
      sourceRevision: String(revision),
    });
  }
  if (additions.length > 0) await db.insert(factSource).values(additions);
  return { file: files, manualId };
}

async function storedSalaryCorrectionRows(
  db: SalaryCommandDatabase,
  householdId: string,
) {
  return db.select({
    acceptedAt: financialRecord.acceptedAt,
    correctsRecordId: financialRecord.correctsRecordId,
    externalKey: salaryFact.externalKey,
    recordId: financialRecord.id,
  }).from(financialRecord).innerJoin(salaryFact, and(
    eq(salaryFact.householdId, financialRecord.householdId),
    eq(salaryFact.recordId, financialRecord.id),
  )).where(and(
    eq(financialRecord.householdId, householdId),
    eq(financialRecord.recordKind, "salary"),
  ));
}

type CorrectionNode = { acceptedAt: Date; recordId: string };

function correctionState(
  stored: Awaited<ReturnType<typeof storedSalaryCorrectionRows>>,
): { corrected: Set<string>; ids: Map<string, CorrectionNode> } {
  const recordIdToExternal = new Map(stored.map((row) => [row.recordId, row.externalKey]));
  const ids = new Map<string, CorrectionNode>();
  const corrected = new Set<string>();
  for (const row of stored) {
    ids.set(row.externalKey, { acceptedAt: row.acceptedAt, recordId: row.recordId });
    if (row.correctsRecordId != null) {
      const target = recordIdToExternal.get(row.correctsRecordId);
      if (target != null) corrected.add(target);
    }
  }
  return { corrected, ids };
}

function addCorrectionNode(
  record: SalaryHistoryRecord,
  ids: Map<string, CorrectionNode>,
  corrected: Set<string>,
): void {
  const externalKey = record.id.trim();
  const correctsExternalKey = record.correctsId?.trim();
  if (ids.has(externalKey)) {
    throw new FinanceValidationError(`Salary record ${externalKey} already exists`);
  }
  if (correctsExternalKey != null) {
    const target = ids.get(correctsExternalKey);
    if (target == null) {
      throw new FinanceValidationError(
        `Corrected salary record ${correctsExternalKey} was not found`,
      );
    }
    if (corrected.has(correctsExternalKey)) {
      throw new FinanceValidationError(
        `Corrected salary record ${correctsExternalKey} is no longer current`,
      );
    }
    if (Date.parse(record.acceptedAt) <= target.acceptedAt.valueOf()) {
      throw new FinanceValidationError(
        "A salary correction must be accepted after the record it corrects",
      );
    }
    corrected.add(correctsExternalKey);
  }
  ids.set(externalKey, {
    acceptedAt: new Date(record.acceptedAt),
    recordId: externalKey,
  });
}

async function validateCorrectionGraph(
  db: SalaryCommandDatabase,
  householdId: string,
  records: SalaryHistoryRecord[],
): Promise<Map<string, string>> {
  const stored = await storedSalaryCorrectionRows(db, householdId);
  const { corrected, ids } = correctionState(stored);
  const ordered = records.toSorted(
    (left, right) => Date.parse(left.acceptedAt) - Date.parse(right.acceptedAt),
  );
  for (const record of ordered) {
    addCorrectionNode(record, ids, corrected);
  }
  return new Map(stored.map((row) => [row.externalKey, row.recordId]));
}

function policyInsert(
  householdId: string,
  recordId: string,
  policy: SalaryEmployerPensionPolicy,
): typeof salaryEmployerPensionPolicyFact.$inferInsert {
  if (policy.kind === "none" || policy.kind === "unknown") {
    return { householdId, kind: policy.kind, recordId };
  }
  if (policy.kind === "explicit-amount") {
    return { amountPence: policy.amountPence, householdId, kind: policy.kind, recordId };
  }
  return {
    basis: policy.basis,
    householdId,
    kind: policy.kind,
    maximumAmountPence: policy.maximumAmountPence,
    maximumRateBasisPoints: policy.maximumRateBasisPoints,
    rateBasisPoints: policy.kind === "flat-rate" ? policy.rateBasisPoints : undefined,
    recordId,
    schemeMinimumRateBasisPoints: policy.schemeMinimumRateBasisPoints ?? 0,
  };
}

function contributionInsert(
  householdId: string,
  recordId: string,
  party: "employee" | "employer",
  contribution: SalaryPensionContribution,
): typeof salaryPensionContributionFact.$inferInsert {
  return {
    amount: contribution.amount == null ? undefined : String(contribution.amount),
    arrangement: contribution.arrangement,
    basis: contribution.basis,
    effectiveEnd: contribution.effectiveEnd,
    effectiveStart: contribution.effectiveStart,
    householdId,
    party,
    rate: contribution.rate == null ? undefined : String(contribution.rate),
    recordId,
  };
}

function optionalDecimal(value: number | undefined): string | undefined {
  return value == null ? undefined : String(value);
}

type ResolvedSources = Awaited<ReturnType<typeof resolveSources>>;

function resolvedSourceId(
  record: SalaryHistoryRecord,
  sources: ResolvedSources,
): string | null | undefined {
  if (record.source.kind === "manual") return sources.manualId;
  return sources.file.get(
    `${record.source.fileName.trim()}\0${record.source.fingerprint.trim()}`,
  );
}

function resolvedCorrectionId(
  record: SalaryHistoryRecord,
  recordIds: Map<string, string>,
): string | undefined {
  const externalKey = record.correctsId?.trim();
  if (externalKey == null) return undefined;
  const recordId = recordIds.get(externalKey);
  if (recordId == null) throw new Error("Corrected salary record was not resolved");
  return recordId;
}

async function insertSalaryFactRows(
  db: SalaryCommandDatabase,
  householdId: string,
  actorUserId: string,
  record: SalaryHistoryRecord,
  ids: { recordId: string; employmentId: string; sourceId: string; correctsRecordId?: string },
): Promise<void> {
  const { recordId, employmentId, sourceId, correctsRecordId } = ids;
  await db.insert(financialRecord).values({
    acceptedAt: new Date(record.acceptedAt),
    correctsRecordId,
    createdByUserId: actorUserId,
    householdId,
    id: recordId,
    recordKind: "salary",
    sourceId,
    validFrom: record.effectiveStart,
    validTo: record.effectiveEnd,
  });
  await db.insert(salaryFact).values({
    amountKind: record.amountKind,
    baseSalary: optionalDecimal(record.baseSalary),
    currency: record.currency,
    effectiveEnd: record.effectiveEnd,
    effectiveStart: record.effectiveStart,
    employmentId,
    externalKey: record.id.trim(),
    grossPay: optionalDecimal(record.grossPay),
    householdId,
    isCompanyDirector: record.isCompanyDirector,
    nationalInsuranceCategory: record.nationalInsuranceCategory?.trim(),
    observedEmployeeNationalInsurance:
      optionalDecimal(record.observedEmployeeNationalInsurance),
    observedIncomeTax: optionalDecimal(record.observedIncomeTax),
    otherDeductions: optionalDecimal(record.otherDeductions),
    otherTaxableIncome: optionalDecimal(record.otherTaxableIncome),
    payFrequency: record.payFrequency,
    pensionablePay: optionalDecimal(record.pensionablePay),
    recordId,
    sourceRow: record.source.kind === "file" ? record.source.row : undefined,
    takeHomePay: optionalDecimal(record.takeHomePay),
    taxCode: record.taxCode?.trim(),
    taxablePay: optionalDecimal(record.taxablePay),
    variablePay: optionalDecimal(record.variablePay),
    workFraction: optionalDecimal(record.workFraction),
  });
}

async function insertSalaryPensions(
  db: SalaryCommandDatabase,
  householdId: string,
  recordId: string,
  record: SalaryHistoryRecord,
): Promise<void> {
  const contributions = [
    record.employeePension == null
      ? null
      : contributionInsert(householdId, recordId, "employee", record.employeePension),
    record.employerPension == null
      ? null
      : contributionInsert(householdId, recordId, "employer", record.employerPension),
  ].filter((value): value is typeof salaryPensionContributionFact.$inferInsert => value != null);
  if (contributions.length > 0) {
    await db.insert(salaryPensionContributionFact).values(contributions);
  }
  const policy = record.employerPensionPolicy;
  if (policy == null) return;
  await db.insert(salaryEmployerPensionPolicyFact).values(
    policyInsert(householdId, recordId, policy),
  );
  if (policy.kind !== "matching") return;
  await db.insert(salaryEmployerPensionMatchingTierFact).values(
    policy.tiers.map((tier, ordinal) => ({
      ...tier,
      householdId,
      ordinal,
      recordId,
    })),
  );
}

async function persistSalaryRecord(
  db: SalaryCommandDatabase,
  householdId: string,
  actorUserId: string,
  record: SalaryHistoryRecord,
  employmentIds: Map<string, string>,
  recordIds: Map<string, string>,
  sources: ResolvedSources,
): Promise<void> {
  const sourceId = resolvedSourceId(record, sources);
  const employmentId = employmentIds.get(record.employmentId.trim());
  if (sourceId == null || employmentId == null) {
    throw new Error("Salary history references were not resolved");
  }
  const recordId = crypto.randomUUID();
  await insertSalaryFactRows(
    db,
    householdId,
    actorUserId,
    record,
    { recordId, employmentId, sourceId, correctsRecordId: resolvedCorrectionId(record, recordIds) },
  );
  await insertSalaryPensions(db, householdId, recordId, record);
  recordIds.set(record.id.trim(), recordId);
}

async function persistSalaryHistory(
  db: SalaryCommandDatabase,
  householdId: string,
  actorUserId: string,
  command: AppendSalaryHistoryCommand,
  revision: number,
): Promise<void> {
  const employmentIds = await resolveEmployments(db, householdId, command.records);
  const recordIds = await validateCorrectionGraph(db, householdId, command.records);
  const sources = await resolveSources(
    db,
    householdId,
    actorUserId,
    command,
    revision,
  );
  const ordered = command.records.toSorted(
    (left, right) => Date.parse(left.acceptedAt) - Date.parse(right.acceptedAt),
  );
  for (const record of ordered) {
    await persistSalaryRecord(
      db,
      householdId,
      actorUserId,
      record,
      employmentIds,
      recordIds,
      sources,
    );
  }
}

export async function appendSalaryHistory(
  db: RuntimeWriter,
  householdId: string,
  actorUserId: string,
  command: AppendSalaryHistoryCommand,
): Promise<SalaryHistoryCommandResult> {
  validateCommand(command);
  const result = await runImportCommand(
    db, householdId, actorUserId, command, "salary_history_batch", 201,
    (tx, revision) => persistSalaryHistory(tx, householdId, actorUserId, command, revision),
  );
  return { batchId: command.batchId, ...result };
}

export async function voidSalaryHistoryRecord(
  db: RuntimeDatabase,
  householdId: string,
  actorUserId: string,
  command: VoidSalaryHistoryCommand,
): Promise<SalaryHistoryCommandResult> {
  assertUuid(command.batchId, "Salary deletion batch ID");
  assertUuid(command.idempotencyKey, "Idempotency key");
  requiredText(command.recordId, "Salary record ID");
  if (!SHA256_PATTERN.test(command.requestSha256)) {
    throw new FinanceValidationError("A lowercase SHA-256 digest is required");
  }
  if (!Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) {
    throw new FinanceValidationError("Expected revision must be a nonnegative integer");
  }

  const result = await runImportCommand(
    db, householdId, actorUserId, command, "salary_history_void", 200,
    async (tx, revision) => {
      const closedPriorSuffix = "-closed-prior";
      const changeId = command.recordId.endsWith(closedPriorSuffix)
        ? command.recordId.slice(0, -closedPriorSuffix.length)
        : command.recordId;
      const candidateIds = [changeId, `${changeId}${closedPriorSuffix}`];
      const correction = alias(financialRecord, "salary_void_target_correction");
      const targets = await tx.select({
        externalKey: salaryFact.externalKey,
        recordId: financialRecord.id,
        validFrom: financialRecord.validFrom,
        validTo: financialRecord.validTo,
      }).from(financialRecord).innerJoin(salaryFact, and(
        eq(salaryFact.householdId, financialRecord.householdId),
        eq(salaryFact.recordId, financialRecord.id),
      )).leftJoin(correction, and(
        eq(correction.householdId, financialRecord.householdId),
        eq(correction.correctsRecordId, financialRecord.id),
      )).where(and(
        eq(financialRecord.householdId, householdId),
        eq(financialRecord.recordKind, "salary"),
        eq(financialRecord.isVoid, false),
        inArray(salaryFact.externalKey, candidateIds),
        isNull(correction.id),
      ));
      if (!targets.some((target) => target.externalKey === command.recordId)) {
        throw new FinanceResourceNotFoundError("Salary record");
      }

      await tx.insert(factSource).values({
        contentSha256: command.requestSha256,
        createdByUserId: actorUserId,
        externalKey: command.batchId,
        householdId,
        id: command.batchId,
        kind: "manual",
        label: "Salary history deletion",
        sourceRevision: String(revision),
      });
      await tx.insert(financialRecord).values(targets.map((target) => ({
        correctsRecordId: target.recordId,
        createdByUserId: actorUserId,
        householdId,
        isVoid: true,
        recordKind: "salary" as const,
        sourceId: command.batchId,
        validFrom: target.validFrom,
        validTo: target.validTo,
      })));
    },
  );
  return { batchId: command.batchId, ...result };
}

function optionalNumber(value: string | null): number | undefined {
  return value == null ? undefined : Number(value);
}

function selectSalaryHistoryRows(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
) {
  const correctedSalary = alias(salaryFact, "corrected_salary_fact");
  const voidCorrection = alias(financialRecord, "salary_void_correction");
  return db.select({
    acceptedAt: financialRecord.acceptedAt,
    amountKind: salaryFact.amountKind,
    baseSalary: salaryFact.baseSalary,
    correctedExternalKey: correctedSalary.externalKey,
    currency: salaryFact.currency,
    effectiveEnd: salaryFact.effectiveEnd,
    effectiveStart: salaryFact.effectiveStart,
    employer: salaryEmployment.employerName,
    employmentExternalKey: salaryEmployment.externalKey,
    externalKey: salaryFact.externalKey,
    grossPay: salaryFact.grossPay,
    isCompanyDirector: salaryFact.isCompanyDirector,
    jurisdiction: salaryEmployment.jurisdiction,
    nationalInsuranceCategory: salaryFact.nationalInsuranceCategory,
    observedEmployeeNationalInsurance: salaryFact.observedEmployeeNationalInsurance,
    observedIncomeTax: salaryFact.observedIncomeTax,
    otherDeductions: salaryFact.otherDeductions,
    otherTaxableIncome: salaryFact.otherTaxableIncome,
    payFrequency: salaryFact.payFrequency,
    pensionablePay: salaryFact.pensionablePay,
    person: salaryEmployment.personName,
    recordId: financialRecord.id,
    sourceExternalKey: factSource.externalKey,
    sourceKind: factSource.kind,
    sourceRevision: factSource.sourceRevision,
    sourceRow: salaryFact.sourceRow,
    takeHomePay: salaryFact.takeHomePay,
    taxCode: salaryFact.taxCode,
    taxablePay: salaryFact.taxablePay,
    variablePay: salaryFact.variablePay,
    workFraction: salaryFact.workFraction,
  }).from(financialRecord).innerJoin(salaryFact, and(
    eq(salaryFact.householdId, financialRecord.householdId),
    eq(salaryFact.recordId, financialRecord.id),
  )).innerJoin(salaryEmployment, and(
    eq(salaryEmployment.householdId, salaryFact.householdId),
    eq(salaryEmployment.id, salaryFact.employmentId),
  )).innerJoin(factSource, and(
    eq(factSource.householdId, financialRecord.householdId),
    eq(factSource.id, financialRecord.sourceId),
  )).leftJoin(correctedSalary, and(
    eq(correctedSalary.householdId, financialRecord.householdId),
    eq(correctedSalary.recordId, financialRecord.correctsRecordId),
  )).leftJoin(voidCorrection, and(
    eq(voidCorrection.householdId, financialRecord.householdId),
    eq(voidCorrection.correctsRecordId, financialRecord.id),
    eq(voidCorrection.isVoid, true),
  )).where(and(
    eq(financialRecord.householdId, householdId),
    eq(financialRecord.recordKind, "salary"),
    eq(financialRecord.isVoid, false),
    isNull(voidCorrection.id),
  )).orderBy(financialRecord.acceptedAt);
}

type SalaryHistoryRow = Awaited<ReturnType<typeof selectSalaryHistoryRows>>[number];
type SalaryContributionRow = typeof salaryPensionContributionFact.$inferSelect;
type SalaryPolicyRow = typeof salaryEmployerPensionPolicyFact.$inferSelect;
type SalaryTierRow = typeof salaryEmployerPensionMatchingTierFact.$inferSelect;

function pensionContributionFromRows(
  values: SalaryContributionRow[],
  party: "employee" | "employer",
): SalaryPensionContribution | undefined {
  const value = values.find((candidate) => candidate.party === party);
  if (value == null) return undefined;
  return {
    amount: optionalNumber(value.amount),
    arrangement: value.arrangement,
    basis: value.basis,
    effectiveEnd: value.effectiveEnd ?? undefined,
    effectiveStart: value.effectiveStart ?? undefined,
    rate: optionalNumber(value.rate),
  };
}

function flatRatePolicyFromRow(
  policy: SalaryPolicyRow,
): SalaryEmployerPensionPolicy {
  if (policy.basis == null || policy.rateBasisPoints == null) {
    throw new Error("Stored flat-rate pension policy is incomplete");
  }
  return {
    basis: policy.basis,
    kind: "flat-rate",
    maximumAmountPence: policy.maximumAmountPence ?? undefined,
    maximumRateBasisPoints: policy.maximumRateBasisPoints ?? undefined,
    rateBasisPoints: policy.rateBasisPoints,
    schemeMinimumRateBasisPoints: policy.schemeMinimumRateBasisPoints ?? undefined,
  };
}

function matchingPolicyFromRows(
  policy: SalaryPolicyRow,
  tiers: SalaryTierRow[],
): SalaryEmployerPensionPolicy {
  if (policy.basis == null) throw new Error("Stored matching policy basis is missing");
  return {
    basis: policy.basis,
    kind: "matching",
    maximumAmountPence: policy.maximumAmountPence ?? undefined,
    maximumRateBasisPoints: policy.maximumRateBasisPoints ?? undefined,
    schemeMinimumRateBasisPoints: policy.schemeMinimumRateBasisPoints ?? undefined,
    tiers: tiers.map((tier) => ({
      employeeRateUpToBasisPoints: tier.employeeRateUpToBasisPoints,
      matchRatioBasisPoints: tier.matchRatioBasisPoints,
    })),
  };
}

function employerPolicyFromRows(
  policy: SalaryPolicyRow | undefined,
  tiers: SalaryTierRow[],
): SalaryEmployerPensionPolicy | undefined {
  if (policy?.kind === "none" || policy?.kind === "unknown") {
    return { kind: policy.kind };
  }
  if (policy?.kind === "explicit-amount") {
    if (policy.amountPence == null) throw new Error("Stored pension amount is missing");
    return { amountPence: policy.amountPence, kind: policy.kind };
  }
  if (policy?.kind === "flat-rate") {
    return flatRatePolicyFromRow(policy);
  }
  if (policy?.kind !== "matching") return undefined;
  return matchingPolicyFromRows(policy, tiers);
}

function salarySourceFromRow(row: SalaryHistoryRow): SalaryRecordSource {
  if (row.sourceKind === "manual") return { kind: "manual" };
  if (
    row.sourceKind === "file_import"
    && row.sourceExternalKey != null
    && row.sourceRevision != null
    && row.sourceRow != null
  ) {
    return {
      fileName: row.sourceExternalKey,
      fingerprint: row.sourceRevision,
      kind: "file",
      row: row.sourceRow,
    };
  }
  throw new Error("Stored salary source is invalid");
}

function salaryHistoryRecordFromRow(
  row: SalaryHistoryRow,
  contributions: SalaryContributionRow[],
  policy: SalaryPolicyRow | undefined,
  tiers: SalaryTierRow[],
): SalaryHistoryRecord {
  return {
    acceptedAt: row.acceptedAt.toISOString(),
    amountKind: row.amountKind,
    baseSalary: optionalNumber(row.baseSalary),
    correctsId: row.correctedExternalKey ?? undefined,
    currency: row.currency as FinanceCurrency,
    effectiveEnd: row.effectiveEnd ?? undefined,
    effectiveStart: row.effectiveStart,
    employeePension: pensionContributionFromRows(contributions, "employee"),
    employer: row.employer,
    employerPension: pensionContributionFromRows(contributions, "employer"),
    employerPensionPolicy: employerPolicyFromRows(policy, tiers),
    employmentId: row.employmentExternalKey,
    grossPay: optionalNumber(row.grossPay),
    id: row.externalKey,
    isCompanyDirector: row.isCompanyDirector ?? undefined,
    jurisdiction: row.jurisdiction,
    nationalInsuranceCategory: row.nationalInsuranceCategory ?? undefined,
    observedEmployeeNationalInsurance:
      optionalNumber(row.observedEmployeeNationalInsurance),
    observedIncomeTax: optionalNumber(row.observedIncomeTax),
    otherDeductions: optionalNumber(row.otherDeductions),
    otherTaxableIncome: optionalNumber(row.otherTaxableIncome),
    payFrequency: row.payFrequency,
    pensionablePay: optionalNumber(row.pensionablePay),
    person: row.person,
    source: salarySourceFromRow(row),
    takeHomePay: optionalNumber(row.takeHomePay),
    taxCode: row.taxCode ?? undefined,
    taxablePay: optionalNumber(row.taxablePay),
    variablePay: optionalNumber(row.variablePay),
    workFraction: optionalNumber(row.workFraction),
  };
}

export async function loadHouseholdSalaryHistory(
  db: Pick<RuntimeDatabase, "select">,
  householdId: string,
  actorUserId: string,
) {
  const role = await activeRole(db, householdId, actorUserId);
  if (!role) throw new HouseholdAccessDeniedError();
  const [rows, contributions, policies, tiers, state] = await Promise.all([
    selectSalaryHistoryRows(db, householdId),
    db.select().from(salaryPensionContributionFact)
      .where(eq(salaryPensionContributionFact.householdId, householdId)),
    db.select().from(salaryEmployerPensionPolicyFact)
      .where(eq(salaryEmployerPensionPolicyFact.householdId, householdId)),
    db.select().from(salaryEmployerPensionMatchingTierFact)
      .where(eq(salaryEmployerPensionMatchingTierFact.householdId, householdId))
      .orderBy(salaryEmployerPensionMatchingTierFact.ordinal),
    db.select({ revision: householdState.revision }).from(householdState)
      .where(eq(householdState.householdId, householdId)).limit(1)
      .then(([value]) => value),
  ]);
  if (!state) throw new Error("Household state is missing");
  const contributionByRecord = new Map<string, typeof contributions>();
  for (const contribution of contributions) {
    const values = contributionByRecord.get(contribution.recordId) ?? [];
    values.push(contribution);
    contributionByRecord.set(contribution.recordId, values);
  }
  const policyByRecord = new Map(policies.map((policy) => [policy.recordId, policy]));
  const tiersByRecord = new Map<string, typeof tiers>();
  for (const tier of tiers) {
    const values = tiersByRecord.get(tier.recordId) ?? [];
    values.push(tier);
    tiersByRecord.set(tier.recordId, values);
  }
  const records = rows.map((row) => salaryHistoryRecordFromRow(
    row,
    contributionByRecord.get(row.recordId) ?? [],
    policyByRecord.get(row.recordId),
    tiersByRecord.get(row.recordId) ?? [],
  ));
  return { records, revision: state.revision, role };
}
