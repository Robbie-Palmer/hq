import { parseDelimitedText } from "finance-imports";
import type { Currency } from "./currency";
import {
  type PensionContribution,
  type SalaryAmountKind,
  type SalaryHistoryRecord,
  SalaryHistoryRecordSchema,
  type SalaryPayFrequency,
} from "./salaryHistory";

export const SALARY_IMPORT_FIELDS = [
  "person",
  "employer",
  "employmentId",
  "currency",
  "jurisdiction",
  "effectiveStart",
  "effectiveEnd",
  "payFrequency",
  "amountKind",
  "workFraction",
  "grossPay",
  "baseSalary",
  "variablePay",
  "pensionablePay",
  "taxablePay",
  "takeHomePay",
  "observedIncomeTax",
  "observedEmployeeNationalInsurance",
  "otherDeductions",
  "otherTaxableIncome",
  "taxCode",
  "nationalInsuranceCategory",
  "isCompanyDirector",
  "employeePensionType",
  "employeePensionAmount",
  "employeePensionRate",
  "employeePensionBasis",
  "employerPensionType",
  "employerPensionAmount",
  "employerPensionRate",
  "employerPensionBasis",
] as const;
export type SalaryImportField = (typeof SALARY_IMPORT_FIELDS)[number];
export type SalaryColumnMapping = Partial<Record<SalaryImportField, number>>;

export const SALARY_IMPORT_FIELD_LABELS: Record<SalaryImportField, string> = {
  person: "Person",
  employer: "Employer",
  employmentId: "Employment ID",
  currency: "Currency",
  jurisdiction: "Jurisdiction",
  effectiveStart: "Effective start",
  effectiveEnd: "Effective end",
  payFrequency: "Pay frequency",
  amountKind: "Amount type",
  workFraction: "Work fraction",
  grossPay: "Gross pay before pension",
  baseSalary: "Base salary",
  variablePay: "Variable pay or bonus",
  pensionablePay: "Pensionable pay",
  taxablePay: "Taxable pay",
  takeHomePay: "Take-home pay",
  observedIncomeTax: "Observed Income Tax",
  observedEmployeeNationalInsurance: "Observed employee National Insurance",
  otherDeductions: "Other deductions",
  otherTaxableIncome: "Other annual taxable income",
  taxCode: "Observed tax code",
  nationalInsuranceCategory: "National Insurance category",
  isCompanyDirector: "Company director",
  employeePensionType: "Employee pension type",
  employeePensionAmount: "Employee pension amount",
  employeePensionRate: "Employee pension rate",
  employeePensionBasis: "Employee pension basis",
  employerPensionType: "Employer pension type",
  employerPensionAmount: "Employer pension amount",
  employerPensionRate: "Employer pension rate",
  employerPensionBasis: "Employer pension basis",
};

export const REQUIRED_SALARY_IMPORT_FIELDS: readonly SalaryImportField[] = [
  "person",
  "employer",
  "employmentId",
  "currency",
  "jurisdiction",
  "effectiveStart",
  "payFrequency",
  "amountKind",
  "grossPay",
];

export type SalaryImportDiagnostic = {
  severity: "error" | "warning";
  message: string;
  row?: number;
};

export type SalaryImportSheet = {
  fileName: string;
  fingerprint: string;
  headers: string[];
  headerRow?: number;
  rows: unknown[][];
};

export type SalaryImportResult = {
  records: SalaryHistoryRecord[];
  diagnostics: SalaryImportDiagnostic[];
};

const HEADER_ALIASES: Record<SalaryImportField, readonly string[]> = {
  person: ["person", "employee", "employee name", "name"],
  employer: ["employer", "company", "organisation", "organization"],
  employmentId: ["employment id", "employment", "job id", "role id"],
  currency: ["currency", "currency code"],
  jurisdiction: ["jurisdiction", "tax jurisdiction", "country"],
  effectiveStart: [
    "effective start",
    "effective date",
    "start date",
    "period start",
    "from",
    "date",
  ],
  effectiveEnd: ["effective end", "end date", "period end", "to"],
  payFrequency: ["pay frequency", "frequency", "pay period"],
  amountKind: ["amount type", "amount kind", "salary or period pay"],
  workFraction: [
    "work fraction",
    "fte",
    "full time equivalent",
    "work percentage",
  ],
  grossPay: [
    "gross pay before pension",
    "gross before pension",
    "pre pension gross pay",
    "gross pay",
    "gross salary",
    "annual salary",
    "salary",
  ],
  baseSalary: ["base salary", "base pay"],
  variablePay: ["variable pay", "bonus", "commission"],
  pensionablePay: ["pensionable pay", "scheme pensionable pay"],
  taxablePay: ["taxable pay", "taxable salary"],
  takeHomePay: ["take home pay", "take home", "net pay", "net salary"],
  observedIncomeTax: ["observed income tax", "income tax", "paye tax"],
  observedEmployeeNationalInsurance: [
    "observed employee national insurance",
    "employee national insurance",
    "employee ni",
    "national insurance",
  ],
  otherDeductions: ["other deductions", "other payroll deductions"],
  otherTaxableIncome: ["other annual taxable income", "other taxable income"],
  taxCode: ["observed tax code", "tax code"],
  nationalInsuranceCategory: [
    "national insurance category",
    "ni category",
    "ni letter",
  ],
  isCompanyDirector: ["company director", "is company director", "director"],
  employeePensionType: ["employee pension type", "pension type"],
  employeePensionAmount: ["employee pension amount", "pension amount"],
  employeePensionRate: ["employee pension rate", "pension rate"],
  employeePensionBasis: ["employee pension basis", "pension basis"],
  employerPensionType: ["employer pension type"],
  employerPensionAmount: ["employer pension amount"],
  employerPensionRate: ["employer pension rate"],
  employerPensionBasis: ["employer pension basis"],
};

function normaliseHeader(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("en-GB")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

export function suggestSalaryColumnMapping(
  headers: readonly string[],
): SalaryColumnMapping {
  const normalised = headers.map(normaliseHeader);
  const mapping: SalaryColumnMapping = {};
  for (const field of SALARY_IMPORT_FIELDS) {
    const index = HEADER_ALIASES[field]
      .map((alias) => normalised.indexOf(alias))
      .find((i) => i >= 0);
    if (index != null) mapping[field] = index;
  }
  return mapping;
}

function fingerprint(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export async function readSalaryImportFile(
  file: File,
): Promise<SalaryImportSheet> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let matrix: unknown[][];
  let skippedLines = 0;
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import("read-excel-file/browser");
    matrix = await readSheet(file);
  } else if (/\.(csv|tsv)$/i.test(file.name)) {
    // Delimiter detection needs the header, even when a TSV starts with blank lines.
    const text = new TextDecoder().decode(bytes);
    const start = text.lastIndexOf("\n", text.search(/\S/)) + 1;
    skippedLines = text.slice(0, start).split("\n").length - 1;
    matrix = parseDelimitedText(text.slice(start));
  } else {
    throw new Error("Choose a CSV, TSV, or Excel .xlsx file");
  }
  const headerIndex = matrix.findIndex((row) => !row.every(isBlankCell));
  const headerRow = matrix[headerIndex] ?? [];
  const headers = headerRow.map((value) => textValue(value) ?? "");
  if (headers.every((header) => header === "")) {
    throw new Error("The file needs a header row");
  }
  return {
    fileName: file.name,
    fingerprint: fingerprint(bytes),
    headers,
    headerRow: skippedLines + headerIndex + 1,
    rows: matrix.slice(headerIndex + 1),
  };
}

function cell(
  row: readonly unknown[],
  mapping: SalaryColumnMapping,
  field: SalaryImportField,
): unknown {
  const index = mapping[field];
  return index == null ? undefined : row[index];
}

function textValue(value: unknown): string | undefined {
  if (value == null) return undefined;
  let text: string;
  if (typeof value === "string") text = value.trim();
  else if (typeof value === "number" || typeof value === "boolean") {
    text = String(value);
  } else return undefined;
  return text === "" ? undefined : text;
}

function numberValue(value: unknown): number | undefined {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : undefined;
  const text = textValue(value);
  if (text == null) return undefined;
  const parenthesised = text.startsWith("(") && text.endsWith(")");
  const parsed = Number(
    text.replace(/^\((.*)\)$/, "$1").replace(/[\p{Sc}\s,]/gu, ""),
  );
  if (!Number.isFinite(parsed)) return undefined;
  return parenthesised ? -parsed : parsed;
}

function rateValue(value: unknown): number | undefined {
  const text = textValue(value);
  const parsed = numberValue(text?.replace("%", "") ?? value);
  if (parsed == null) return undefined;
  return text?.includes("%") || parsed > 1 ? parsed / 100 : parsed;
}

function isoDate(value: unknown): string | undefined {
  if (value instanceof Date && !Number.isNaN(value.valueOf())) {
    return value.toISOString().slice(0, 10);
  }
  const text = textValue(value);
  if (text == null) return undefined;
  const yearFirst = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
  const dayFirst = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(text);
  const match = yearFirst ?? dayFirst;
  if (match == null) return undefined;
  const [, first, second, third] = match;
  const year = yearFirst ? first : third;
  const month = second;
  const day = yearFirst ? third : first;
  if (year == null || month == null || day == null) return undefined;
  const canonical = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const date = new Date(`${canonical}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) &&
    date.toISOString().slice(0, 10) === canonical
    ? canonical
    : undefined;
}

const FREQUENCIES: Record<string, SalaryPayFrequency> = {
  weekly: "weekly",
  week: "weekly",
  fortnightly: "fortnightly",
  biweekly: "fortnightly",
  "every two weeks": "fortnightly",
  "four weekly": "fourWeekly",
  "4 weekly": "fourWeekly",
  monthly: "monthly",
  month: "monthly",
  quarterly: "quarterly",
  quarter: "quarterly",
  annual: "annual",
  annually: "annual",
  yearly: "annual",
  irregular: "irregular",
};

const AMOUNT_KINDS: Record<string, SalaryAmountKind> = {
  "annual salary": "annualSalary",
  annual: "annualSalary",
  salary: "annualSalary",
  "annual rate": "annualSalary",
  "period pay": "periodPay",
  period: "periodPay",
  actual: "periodPay",
  payslip: "periodPay",
};

type PensionArrangement = PensionContribution["arrangement"];
type PensionBasis = PensionContribution["basis"];

const PENSION_TYPES: Record<string, PensionArrangement> = {
  "salary sacrifice": "salarySacrifice",
  sacrifice: "salarySacrifice",
  "net pay": "netPay",
  "relief at source": "reliefAtSource",
  none: "none",
  "no contribution": "none",
  other: "other",
  unknown: "unknown",
};

function booleanValue(value: unknown): boolean | undefined {
  const text = textValue(value)?.toLocaleLowerCase("en-GB");
  if (text == null) return undefined;
  if (["true", "yes", "y", "1"].includes(text)) return true;
  if (["false", "no", "n", "0"].includes(text)) return false;
  return undefined;
}

const PENSION_BASES: Record<string, PensionBasis> = {
  "gross pay": "grossPay",
  gross: "grossPay",
  "qualifying earnings": "qualifyingEarnings",
  "pensionable pay": "pensionablePay",
  unknown: "unknown",
};

function enumValue<T>(
  value: unknown,
  values: Record<string, T>,
): T | undefined {
  const text = textValue(value)?.toLocaleLowerCase("en-GB");
  return text == null ? undefined : values[text];
}

function pensionValue(
  row: readonly unknown[],
  mapping: SalaryColumnMapping,
  prefix: "employee" | "employer",
): PensionContribution | undefined {
  const typeField = `${prefix}PensionType` as SalaryImportField;
  const amountField = `${prefix}PensionAmount` as SalaryImportField;
  const rateField = `${prefix}PensionRate` as SalaryImportField;
  const basisField = `${prefix}PensionBasis` as SalaryImportField;
  const arrangement = enumValue(cell(row, mapping, typeField), PENSION_TYPES);
  const amount = numberValue(cell(row, mapping, amountField));
  const rate = rateValue(cell(row, mapping, rateField));
  const basis = enumValue(cell(row, mapping, basisField), PENSION_BASES);
  if (arrangement == null && amount == null && rate == null && basis == null) {
    return undefined;
  }
  return {
    arrangement: arrangement ?? "unknown",
    basis: basis ?? "unknown",
    amount,
    rate,
  };
}

function pensionWithDates(
  pension: PensionContribution | undefined,
  effectiveStart: string | undefined,
  effectiveEnd: string | undefined,
): PensionContribution | undefined {
  if (pension == null) return undefined;
  return { ...pension, effectiveStart, effectiveEnd };
}

function mappedHeader(
  sheet: SalaryImportSheet,
  mapping: SalaryColumnMapping,
  field: SalaryImportField,
): string {
  const index = mapping[field];
  return index == null ? "" : (sheet.headers[index] ?? "");
}

function duplicateDiagnostics(
  records: readonly SalaryHistoryRecord[],
): SalaryImportDiagnostic[] {
  const diagnostics: SalaryImportDiagnostic[] = [];
  const duplicateKeys = new Set<string>();
  const seen = new Set<string>();
  for (const record of records) {
    const key = [
      record.person,
      record.employmentId,
      record.effectiveStart,
      record.effectiveEnd ?? "",
      record.amountKind,
      record.grossPay,
    ].join("\0");
    if (seen.has(key) && !duplicateKeys.has(key)) {
      diagnostics.push({
        severity: "error",
        message: `Duplicate salary fact for ${record.person}, ${record.employmentId}, starting ${record.effectiveStart}`,
      });
      duplicateKeys.add(key);
    }
    seen.add(key);
  }
  return diagnostics;
}

function groupByEmployment(
  records: readonly SalaryHistoryRecord[],
): Map<string, SalaryHistoryRecord[]> {
  const groups = new Map<string, SalaryHistoryRecord[]>();
  for (const record of records) {
    const key = `${record.person}\0${record.employmentId}`;
    const group = groups.get(key) ?? [];
    group.push(record);
    groups.set(key, group);
  }
  return groups;
}

function sourceRow(record: SalaryHistoryRecord): number | undefined {
  return record.source.kind === "file" ? record.source.row : undefined;
}

function adjacentPeriodDiagnostic(
  previous: SalaryHistoryRecord,
  current: SalaryHistoryRecord,
): SalaryImportDiagnostic | undefined {
  if (
    previous.effectiveEnd == null ||
    current.effectiveStart <= previous.effectiveEnd
  ) {
    return {
      severity: "warning",
      row: sourceRow(current),
      message: `${current.person}'s ${current.employmentId} rows overlap. Confirm a job change or mid-year raise does not cover the same dates twice.`,
    };
  }
  const previousEnd = new Date(`${previous.effectiveEnd}T00:00:00Z`);
  const currentStart = new Date(`${current.effectiveStart}T00:00:00Z`);
  const gapDays = Math.round(
    (currentStart.valueOf() - previousEnd.valueOf()) / 86_400_000,
  );
  if (gapDays <= 32) return undefined;
  return {
    severity: "warning",
    row: sourceRow(current),
    message: `${gapDays - 1} uncovered days precede this ${current.employmentId} row. Keep the gap if no salary applied.`,
  };
}

function periodDiagnostics(
  records: readonly SalaryHistoryRecord[],
): SalaryImportDiagnostic[] {
  const diagnostics: SalaryImportDiagnostic[] = [];
  const groups = groupByEmployment(records);
  for (const group of groups.values()) {
    const ordered = group.toSorted((a, b) =>
      a.effectiveStart.localeCompare(b.effectiveStart),
    );
    for (let index = 1; index < ordered.length; index++) {
      const previous = ordered[index - 1];
      const current = ordered[index];
      if (previous == null || current == null) continue;
      const diagnostic = adjacentPeriodDiagnostic(previous, current);
      if (diagnostic != null) diagnostics.push(diagnostic);
    }
  }
  return diagnostics;
}

function structuralDiagnostics(
  records: readonly SalaryHistoryRecord[],
): SalaryImportDiagnostic[] {
  return [...duplicateDiagnostics(records), ...periodDiagnostics(records)];
}

function mappingDiagnostics(
  sheet: SalaryImportSheet,
  mapping: SalaryColumnMapping,
  requiredFields: readonly SalaryImportField[],
): SalaryImportDiagnostic[] {
  const diagnostics: SalaryImportDiagnostic[] = [];
  for (const field of requiredFields) {
    if (mapping[field] == null) {
      diagnostics.push({
        severity: "error",
        message: `Map the ${SALARY_IMPORT_FIELD_LABELS[field]} column`,
      });
    }
  }
  const grossHeader = normaliseHeader(mappedHeader(sheet, mapping, "grossPay"));
  if (/net|take home|taxable/.test(grossHeader)) {
    diagnostics.push({
      severity: "error",
      message:
        "The gross-pay mapping looks like net or taxable pay. Map pay before tax, pension deductions, and salary sacrifice.",
    });
  }
  return diagnostics;
}

function amountDiagnostics(
  record: SalaryHistoryRecord,
  row: number,
): SalaryImportDiagnostic[] {
  const diagnostics: SalaryImportDiagnostic[] = [];
  if (
    record.baseSalary != null &&
    record.variablePay != null &&
    record.grossPay != null &&
    record.baseSalary + record.variablePay > record.grossPay
  ) {
    diagnostics.push({
      severity: "warning",
      row,
      message:
        "Base salary plus variable pay exceeds gross pay. Check whether the amounts use the same annual or pay-period basis.",
    });
  }
  if (
    record.taxablePay != null &&
    record.grossPay != null &&
    record.taxablePay > record.grossPay
  ) {
    diagnostics.push({
      severity: "warning",
      row,
      message:
        "Taxable pay exceeds gross pay before pension. Check the mapped columns and period basis.",
    });
  }
  return diagnostics;
}

function ambiguousPensionRateDiagnostics(
  row: readonly unknown[],
  mapping: SalaryColumnMapping,
  rowNumber: number,
): SalaryImportDiagnostic[] {
  const diagnostics: SalaryImportDiagnostic[] = [];
  const fields: readonly SalaryImportField[] = [
    "employeePensionRate",
    "employerPensionRate",
  ];
  for (const field of fields) {
    const value = textValue(cell(row, mapping, field));
    if (value != null && !value.includes("%") && numberValue(value) === 1) {
      diagnostics.push({
        severity: "warning",
        row: rowNumber,
        message: `${SALARY_IMPORT_FIELD_LABELS[field]} of 1 is interpreted as 100%. Use 1% for one percent.`,
      });
    }
  }
  return diagnostics;
}

function isBlankCell(value: unknown) {
  return !(value instanceof Date) && textValue(value) == null;
}

function rateError(
  row: readonly unknown[],
  mapping: SalaryColumnMapping,
  headers: string[],
) {
  if (row.slice(headers.length).some((value) => !isBlankCell(value)))
    return "Extra cells after the last column. Quote salaries containing commas.";
  const raw = cell(row, mapping, "grossPay");
  const text = textValue(raw);
  if (!text || !/^£?\s*(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text))
    return "Enter an annual gross salary in GBP.";
}

function parseSalaryRow(
  sheet: SalaryImportSheet,
  mapping: SalaryColumnMapping,
  row: readonly unknown[],
  rowNumber: number,
  acceptedAt: string,
  job?: JobDefaults,
): { record?: SalaryHistoryRecord; diagnostics: SalaryImportDiagnostic[] } {
  if (row.every(isBlankCell)) {
    return { diagnostics: [] };
  }
  const invalidRate = job && rateError(row, mapping, sheet.headers);
  if (invalidRate)
    return {
      diagnostics: [
        { severity: "error", row: rowNumber, message: invalidRate },
      ],
    };
  const effectiveStart = isoDate(cell(row, mapping, "effectiveStart"));
  const endCell = cell(row, mapping, "effectiveEnd");
  const effectiveEnd = isoDate(endCell);
  if (
    effectiveEnd == null &&
    (endCell instanceof Date || textValue(endCell) != null)
  ) {
    return {
      diagnostics: [
        {
          severity: "error",
          row: rowNumber,
          message: "Enter a valid end date or leave it blank.",
        },
      ],
    };
  }
  const parsed = SalaryHistoryRecordSchema.safeParse({
    id: `salary-${sheet.fingerprint}-${rowNumber}`,
    person: textValue(cell(row, mapping, "person")),
    employer: textValue(cell(row, mapping, "employer")),
    employmentId: textValue(cell(row, mapping, "employmentId")),
    currency: textValue(cell(row, mapping, "currency"))?.toUpperCase() as
      | Currency
      | undefined,
    jurisdiction: textValue(cell(row, mapping, "jurisdiction")),
    effectiveStart,
    effectiveEnd,
    payFrequency: enumValue(cell(row, mapping, "payFrequency"), FREQUENCIES),
    amountKind: enumValue(cell(row, mapping, "amountKind"), AMOUNT_KINDS),
    ...job,
    workFraction: rateValue(cell(row, mapping, "workFraction")),
    grossPay: numberValue(cell(row, mapping, "grossPay")),
    baseSalary: numberValue(cell(row, mapping, "baseSalary")),
    variablePay: numberValue(cell(row, mapping, "variablePay")),
    pensionablePay: numberValue(cell(row, mapping, "pensionablePay")),
    taxablePay: numberValue(cell(row, mapping, "taxablePay")),
    takeHomePay: numberValue(cell(row, mapping, "takeHomePay")),
    observedIncomeTax: numberValue(cell(row, mapping, "observedIncomeTax")),
    observedEmployeeNationalInsurance: numberValue(
      cell(row, mapping, "observedEmployeeNationalInsurance"),
    ),
    otherDeductions: numberValue(cell(row, mapping, "otherDeductions")),
    otherTaxableIncome: numberValue(cell(row, mapping, "otherTaxableIncome")),
    taxCode: textValue(cell(row, mapping, "taxCode")),
    nationalInsuranceCategory: textValue(
      cell(row, mapping, "nationalInsuranceCategory"),
    ),
    isCompanyDirector: booleanValue(cell(row, mapping, "isCompanyDirector")),
    employeePension: pensionWithDates(
      pensionValue(row, mapping, "employee"),
      effectiveStart,
      effectiveEnd,
    ),
    employerPension: pensionWithDates(
      pensionValue(row, mapping, "employer"),
      effectiveStart,
      effectiveEnd,
    ),
    source: {
      kind: "file" as const,
      fileName: sheet.fileName,
      fingerprint: sheet.fingerprint,
      row: rowNumber,
    },
    acceptedAt,
  });
  if (!parsed.success) {
    return {
      diagnostics: parsed.error.issues.map((issue) => ({
        severity: "error" as const,
        row: rowNumber,
        message: `${issue.path.join(".") || "Row"}: ${issue.message}`,
      })),
    };
  }
  return {
    record: parsed.data,
    diagnostics: [
      ...amountDiagnostics(parsed.data, rowNumber),
      ...ambiguousPensionRateDiagnostics(row, mapping, rowNumber),
    ],
  };
}

export type SalaryJob = {
  person: string;
  employer: string;
  jurisdiction: string;
};

const JOB_FIELDS = [
  "person",
  "employer",
  "employmentId",
  "currency",
  "jurisdiction",
  "amountKind",
  "payFrequency",
] as const;

type JobDefaults = Record<(typeof JOB_FIELDS)[number], string>;

const jobFields = new Set<SalaryImportField>(JOB_FIELDS);
const REQUIRED_SALARY_RATE_FIELDS = REQUIRED_SALARY_IMPORT_FIELDS.filter(
  (field) => !jobFields.has(field),
);

export function requiredSalaryFields(job: SalaryJob | null | undefined) {
  return job ? REQUIRED_SALARY_RATE_FIELDS : REQUIRED_SALARY_IMPORT_FIELDS;
}

/** Apply one job to all dated rows before the usual record validation. */
export function parseSalaryRates(
  sheet: SalaryImportSheet,
  mapping: SalaryColumnMapping,
  job: SalaryJob,
  acceptedAt: string,
): SalaryImportResult {
  const person = job.person.trim();
  const employer = job.employer.trim();
  const jurisdiction = job.jurisdiction.trim();
  if (!person || !employer || !jurisdiction) {
    return {
      records: [],
      diagnostics: [
        {
          severity: "error",
          message:
            "Choose a person and tax jurisdiction and enter an employer.",
        },
      ],
    };
  }
  const defaults = {
    person,
    employer,
    jurisdiction,
    employmentId: JSON.stringify([person, employer, jurisdiction]),
    currency: "GBP",
    amountKind: "annualSalary",
    payFrequency: "monthly",
  };
  const conflict = JOB_FIELDS.find((field) =>
    sheet.rows.some((row) => {
      const raw = cell(row, mapping, field);
      const supplied = textValue(raw);
      if (supplied == null) return false;
      if (field === "payFrequency")
        return enumValue(raw, FREQUENCIES) !== defaults.payFrequency;
      if (
        field === "amountKind" &&
        enumValue(raw, AMOUNT_KINDS) === defaults.amountKind
      )
        return false;
      return supplied.toLowerCase() !== defaults[field].toLowerCase();
    }),
  );
  if (conflict) {
    return {
      records: [],
      diagnostics: [
        {
          severity: "error",
          message: `The ${SALARY_IMPORT_FIELD_LABELS[conflict]} column conflicts with the selected job. Use full column mapping to keep the file values.`,
        },
      ],
    };
  }
  const result = parseSalaryRows(sheet, mapping, acceptedAt, defaults);
  const ordered = result.records.toSorted((a, b) =>
    a.effectiveStart.localeCompare(b.effectiveStart),
  );
  const key = fingerprint(
    new TextEncoder().encode(
      JSON.stringify([
        person,
        employer,
        jurisdiction,
        mapping.effectiveStart,
        mapping.grossPay,
      ]),
    ),
  );
  closeSalaryRates(ordered, key, result.diagnostics);
  if (!result.diagnostics.some((entry) => entry.severity === "error"))
    result.diagnostics.push(...periodDiagnostics(ordered));
  return result;
}

function closeSalaryRates(
  ordered: SalaryHistoryRecord[],
  key: string,
  diagnostics: SalaryImportDiagnostic[],
) {
  for (const [i, record] of ordered.entries()) {
    record.id += `-${key}`;
    const next = ordered[i + 1];
    if (!next) continue;
    if ((record.effectiveEnd ?? record.effectiveStart) >= next.effectiveStart) {
      diagnostics.push({
        severity: "error",
        row: sourceRow(record),
        message: "Annual salary rates for one job must not overlap.",
      });
      continue;
    }
    if (record.effectiveEnd) continue;
    const end = new Date(next.effectiveStart);
    end.setUTCDate(end.getUTCDate() - 1);
    record.effectiveEnd = end.toISOString().slice(0, 10);
    for (const pension of [record.employeePension, record.employerPension])
      if (pension) pension.effectiveEnd = record.effectiveEnd;
  }
}

export function parseSalaryImport(
  sheet: SalaryImportSheet,
  mapping: SalaryColumnMapping,
  acceptedAt = new Date().toISOString(),
): SalaryImportResult {
  const result = parseSalaryRows(sheet, mapping, acceptedAt);
  result.diagnostics.push(...structuralDiagnostics(result.records));
  return result;
}

function parseSalaryRows(
  sheet: SalaryImportSheet,
  mapping: SalaryColumnMapping,
  acceptedAt: string,
  job?: JobDefaults,
): SalaryImportResult {
  const diagnostics = mappingDiagnostics(
    sheet,
    mapping,
    requiredSalaryFields(job),
  );
  if (diagnostics.length > 0) {
    return { records: [], diagnostics };
  }

  const records: SalaryHistoryRecord[] = [];
  for (const [index, row] of sheet.rows.entries()) {
    const rowNumber = (sheet.headerRow ?? 1) + index + 1;
    const result = parseSalaryRow(
      sheet,
      mapping,
      row,
      rowNumber,
      acceptedAt,
      job,
    );
    diagnostics.push(...result.diagnostics);
    if (result.record != null) records.push(result.record);
  }
  return { records, diagnostics };
}

export const SALARY_HISTORY_TEMPLATE_CSV = `person,employer,employment_id,currency,jurisdiction,effective_start,effective_end,pay_frequency,amount_type,work_fraction,gross_pay_before_pension,base_salary,variable_pay,pensionable_pay,taxable_pay,take_home_pay,observed_income_tax,observed_employee_national_insurance,other_deductions,other_annual_taxable_income,observed_tax_code,national_insurance_category,company_director,employee_pension_type,employee_pension_rate,employee_pension_basis,employer_pension_type,employer_pension_rate,employer_pension_basis
Alex Example,Northstar Ltd,northstar-engineer,GBP,England,2022-04-01,2022-09-30,monthly,annual salary,100%,48000,48000,0,48000,45600,35200,8300,4300,200,0,1257L,A,no,salary sacrifice,5%,gross pay,other,4%,gross pay
Alex Example,Northstar Ltd,northstar-engineer,GBP,England,2022-10-01,2023-03-31,monthly,annual salary,100%,54000,52000,2000,52000,51300,38900,10400,4900,200,0,1257L,A,no,salary sacrifice,5%,gross pay,other,4%,gross pay
`;
