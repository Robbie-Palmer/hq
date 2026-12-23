import { Decimal, scaleAmount } from "finance-money";
import { workplacePensionEmployerPolicySchema } from "finance-tax-rules/workplace-pension";
import { z } from "zod";
import { AssetTrackerDataError } from "./assetTrackerError";
import { CurrencySchema } from "./currency";

export const SalaryPayFrequencySchema = z.enum([
  "weekly",
  "fortnightly",
  "fourWeekly",
  "monthly",
  "quarterly",
  "annual",
  "irregular",
]);
export type SalaryPayFrequency = z.infer<typeof SalaryPayFrequencySchema>;

export const SalaryAmountKindSchema = z.enum(["annualSalary", "periodPay"]);
export type SalaryAmountKind = z.infer<typeof SalaryAmountKindSchema>;

export const PensionContributionSchema = z
  .object({
    arrangement: z.enum([
      "salarySacrifice",
      "netPay",
      "reliefAtSource",
      "none",
      "other",
      "unknown",
    ]),
    amount: z.number().nonnegative().optional(),
    rate: z.number().min(0).max(1).optional(),
    basis: z.enum([
      "grossPay",
      "qualifyingEarnings",
      "pensionablePay",
      "unknown",
    ]),
    effectiveStart: z.iso.date().optional(),
    effectiveEnd: z.iso.date().optional(),
  })
  .refine(
    (contribution) => contribution.amount == null || contribution.rate == null,
    { message: "Enter a pension amount or rate, not both" },
  )
  .refine(
    (contribution) =>
      contribution.effectiveStart == null ||
      contribution.effectiveEnd == null ||
      contribution.effectiveEnd >= contribution.effectiveStart,
    {
      message: "Pension effective end must be on or after the start date",
      path: ["effectiveEnd"],
    },
  );
export type PensionContribution = z.infer<typeof PensionContributionSchema>;

export const SalaryRecordSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("manual") }),
  z.object({
    kind: z.literal("file"),
    fileName: z.string().min(1),
    fingerprint: z.string().min(1),
    row: z.number().int().positive(),
  }),
]);

const SalaryRecordFactsObjectSchema = z.object({
  person: z.string().trim().min(1, "Person is required"),
  employer: z.string().trim().min(1, "Employer is required"),
  employmentId: z.string().trim().min(1, "Employment ID is required"),
  currency: CurrencySchema,
  jurisdiction: z.string().trim().min(1, "Jurisdiction is required"),
  effectiveStart: z.iso.date(),
  effectiveEnd: z.iso.date().optional(),
  payFrequency: SalaryPayFrequencySchema,
  amountKind: SalaryAmountKindSchema,
  /** 1 is full-time, 0.5 is half-time. Unknown stays absent. */
  workFraction: z.number().positive().max(1).optional(),
  /** Gross pay before employee pension deductions or salary sacrifice. */
  grossPay: z
    .number()
    .positive("Gross pay must be greater than zero")
    .optional(),
  baseSalary: z.number().nonnegative().optional(),
  variablePay: z.number().nonnegative().optional(),
  /** Pay covered by this pension scheme when it differs from gross pay. */
  pensionablePay: z.number().nonnegative().optional(),
  taxablePay: z.number().nonnegative().optional(),
  takeHomePay: z.number().nonnegative().optional(),
  observedIncomeTax: z.number().nonnegative().optional(),
  observedEmployeeNationalInsurance: z.number().nonnegative().optional(),
  otherDeductions: z.number().nonnegative().optional(),
  otherTaxableIncome: z.number().nonnegative().optional(),
  taxCode: z.string().trim().min(1).optional(),
  nationalInsuranceCategory: z.string().trim().min(1).optional(),
  isCompanyDirector: z.boolean().optional(),
  employeePension: PensionContributionSchema.optional(),
  employerPension: PensionContributionSchema.optional(),
  employerPensionPolicy: workplacePensionEmployerPolicySchema.optional(),
});

function hasValidEffectiveDates(record: {
  effectiveStart: string;
  effectiveEnd?: string;
}): boolean {
  return (
    record.effectiveEnd == null || record.effectiveEnd >= record.effectiveStart
  );
}

const EFFECTIVE_DATE_ERROR = {
  message: "Effective end must be on or after the start date",
  path: ["effectiveEnd"] as PropertyKey[],
};

export const SalaryRecordFactsSchema = SalaryRecordFactsObjectSchema.refine(
  hasValidEffectiveDates,
  EFFECTIVE_DATE_ERROR,
).refine((record) => record.grossPay != null || record.takeHomePay != null, {
  message: "Enter gross pay or take-home pay",
  path: ["grossPay"],
});
export type SalaryRecordFacts = z.infer<typeof SalaryRecordFactsSchema>;

export const SalaryHistoryRecordSchema = z
  .object({
    ...SalaryRecordFactsObjectSchema.shape,
    // Preserve the original person label for audit and import deduplication.
    // Null means the label could not be linked before a roster change.
    householdMemberId: z.string().min(1).nullable().optional(),
    id: z.string().min(1),
    source: SalaryRecordSourceSchema,
    acceptedAt: z.iso.datetime(),
    correctsId: z.string().min(1).optional(),
  })
  .refine(hasValidEffectiveDates, EFFECTIVE_DATE_ERROR)
  .refine((record) => record.grossPay != null || record.takeHomePay != null, {
    message: "Enter gross pay or take-home pay",
    path: ["grossPay"],
  });
export type SalaryHistoryRecord = z.infer<typeof SalaryHistoryRecordSchema>;

export const ImportSalaryHistoryInputSchema = z.object({
  records: z.array(SalaryHistoryRecordSchema).min(1),
});
export type ImportSalaryHistoryInput = z.infer<
  typeof ImportSalaryHistoryInputSchema
>;

export const SaveSalaryRecordInputSchema = z.object({
  facts: SalaryRecordFactsSchema,
  correctsId: z.string().min(1).optional(),
  replacesRateId: z.string().min(1).optional(),
});
export type SaveSalaryRecordInput = z.infer<typeof SaveSalaryRecordInputSchema>;

export const DeleteSalaryRecordInputSchema = z.object({
  id: z.string().min(1),
});
export type DeleteSalaryRecordInput = z.infer<
  typeof DeleteSalaryRecordInputSchema
>;

const PERIODS_PER_YEAR = {
  weekly: 52,
  fortnightly: 26,
  fourWeekly: 13,
  monthly: 12,
  quarterly: 4,
  annual: 1,
  irregular: null,
} satisfies Record<SalaryPayFrequency, number | null>;

export function annualHourlyPay(
  rate: number,
  weeklyHours: number,
  unpaidHours = 0,
  overtimePay = 0,
) {
  const paidHours = new Decimal(weeklyHours)
    .times(PERIODS_PER_YEAR.weekly)
    .minus(unpaidHours);
  if (
    rate <= 0 ||
    weeklyHours <= 0 ||
    weeklyHours > 168 ||
    unpaidHours < 0 ||
    paidHours.lt(0) ||
    overtimePay < 0
  )
    return null;
  const gross = paidHours
    .times(rate)
    .plus(overtimePay)
    .times(100)
    .round()
    .toNumber();
  return Number.isSafeInteger(gross) && gross > 0 ? gross / 100 : null;
}

export function annualisedGrossPay(record: SalaryHistoryRecord): number | null {
  if (record.grossPay == null) return null;
  if (record.amountKind === "annualSalary") return record.grossPay;
  const periods = PERIODS_PER_YEAR[record.payFrequency];
  return periods == null ? null : scaleAmount(record.grossPay, periods);
}

export function compareAcceptedAt(left: string, right: string): number {
  return Date.parse(left) - Date.parse(right);
}

/** Returns accepted facts that have not been superseded by a correction. */
export function currentSalaryHistory(
  records: readonly SalaryHistoryRecord[],
): SalaryHistoryRecord[] {
  const correctedIds = new Set(
    records.flatMap((record) =>
      record.correctsId == null ? [] : [record.correctsId],
    ),
  );
  return records
    .filter((record) => !correctedIds.has(record.id))
    .toSorted((a, b) =>
      a.effectiveStart === b.effectiveStart
        ? compareAcceptedAt(a.acceptedAt, b.acceptedAt)
        : a.effectiveStart.localeCompare(b.effectiveStart),
    );
}

function salarySourceKey(record: SalaryHistoryRecord) {
  const { source, person, employer } = record;
  // A wide spreadsheet can have columns for more than one person or employer.
  if (source.kind !== "file") return null;
  return JSON.stringify([
    source.fingerprint,
    source.row,
    person.toLowerCase(),
    employer.toLowerCase(),
  ]);
}

function salaryFactKey(record: SalaryHistoryRecord) {
  return JSON.stringify(SalaryRecordFactsSchema.parse(record));
}

export function applyImportSalaryHistory(
  records: readonly SalaryHistoryRecord[],
  input: ImportSalaryHistoryInput,
): SalaryHistoryRecord[] {
  const parsed = ImportSalaryHistoryInputSchema.parse(input);
  const byId = new Map(records.map((record) => [record.id, record]));
  const factKeys = new Set(records.map(salaryFactKey));
  const sources = new Set(records.map(salarySourceKey));
  for (const record of parsed.records) {
    const factKey = salaryFactKey(record);
    if (factKeys.has(factKey)) continue;
    const source = salarySourceKey(record);
    if (byId.has(record.id) || (source !== null && sources.has(source))) {
      const label =
        record.source.kind === "file"
          ? `Row ${record.source.row}`
          : "This salary";
      throw new AssetTrackerDataError(
        `${label} was already imported with different details. No rows were saved. Use Correct to update the saved salary record.`,
      );
    }
    byId.set(record.id, record);
    factKeys.add(factKey);
    sources.add(source);
  }
  return Array.from(byId.values());
}

function priorSalaryRecord(
  records: readonly SalaryHistoryRecord[],
  input: SaveSalaryRecordInput,
) {
  const { correctsId, replacesRateId } = input;
  if (correctsId != null && replacesRateId != null) {
    throw new AssetTrackerDataError(
      "A salary record cannot be a correction and a pay change",
    );
  }
  const priorId = correctsId ?? replacesRateId;
  if (priorId == null) return undefined;
  const prior = currentSalaryHistory(records).find(({ id }) => id === priorId);
  if (prior == null) {
    throw new AssetTrackerDataError(
      correctsId != null
        ? "The salary record being corrected is no longer current"
        : "The previous salary rate is no longer current",
    );
  }
  return prior;
}

export function applySaveSalaryRecord(
  records: readonly SalaryHistoryRecord[],
  input: SaveSalaryRecordInput,
  id: string,
  acceptedAt: string,
): SalaryHistoryRecord[] {
  const parsed = SaveSalaryRecordInputSchema.parse(input);
  const previous = priorSalaryRecord(records, parsed);
  const nextRecords = [...records];
  if (parsed.replacesRateId != null && previous != null) {
    if (
      previous.person !== parsed.facts.person ||
      previous.employer !== parsed.facts.employer
    ) {
      throw new AssetTrackerDataError(
        "A pay change must continue the same employment",
      );
    }
    const previousEnd = new Date(`${parsed.facts.effectiveStart}T00:00:00Z`);
    previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
    const effectiveEnd = previousEnd.toISOString().slice(0, 10);
    if (effectiveEnd < previous.effectiveStart) {
      throw new AssetTrackerDataError(
        "The new salary rate must start after the previous one",
      );
    }
    if (
      previous.effectiveEnd == null ||
      previous.effectiveEnd >= parsed.facts.effectiveStart
    ) {
      const closeContribution = (
        contribution: PensionContribution | undefined,
      ): PensionContribution | undefined =>
        contribution == null ? undefined : { ...contribution, effectiveEnd };
      const closedPrevious = SalaryHistoryRecordSchema.parse({
        ...SalaryRecordFactsSchema.parse(previous),
        householdMemberId: previous.householdMemberId,
        employmentId: parsed.facts.employmentId,
        effectiveEnd,
        employeePension: closeContribution(previous.employeePension),
        employerPension: closeContribution(previous.employerPension),
        id: `${id}-closed-prior`,
        source: { kind: "manual" },
        acceptedAt,
        correctsId: previous.id,
      });
      nextRecords.push(closedPrevious);
    }
  }
  const next = SalaryHistoryRecordSchema.parse({
    ...parsed.facts,
    householdMemberId:
      previous?.person === parsed.facts.person
        ? previous.householdMemberId
        : undefined,
    id,
    source: { kind: "manual" },
    acceptedAt,
    correctsId: parsed.correctsId,
  });
  return [...nextRecords, next];
}

/**
 * Removes one manually accepted salary change. Pay rises can create a paired
 * `-closed-prior` fact that closes the previous rate; deleting either visible
 * row removes that pair so the earlier rate is restored as it was.
 */
export function applyDeleteSalaryRecord(
  records: readonly SalaryHistoryRecord[],
  input: DeleteSalaryRecordInput,
): SalaryHistoryRecord[] {
  const { id } = DeleteSalaryRecordInputSchema.parse(input);
  if (!records.some((record) => record.id === id)) {
    throw new AssetTrackerDataError("The salary record no longer exists");
  }

  const closedPriorSuffix = "-closed-prior";
  const changeId = id.endsWith(closedPriorSuffix)
    ? id.slice(0, -closedPriorSuffix.length)
    : id;
  const pairedClosedPriorId = `${changeId}${closedPriorSuffix}`;

  return records.filter(
    (record) => record.id !== changeId && record.id !== pairedClosedPriorId,
  );
}

export function jobIdentifier(person: string, employer: string): string {
  const slug = `${person}-${employer}`
    .toLocaleLowerCase("en-GB")
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-|-$/g, "");
  return slug || "employment";
}
