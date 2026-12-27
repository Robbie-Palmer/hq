import {
  calculateHouseholdTaxPosition,
  type HouseholdTaxEstimate,
  type HouseholdTaxRequest,
} from "finance-tax-rules/household-tax";
import { taxTreatmentWrapper } from "personal-finance-contracts/account-wrapper";
import { z } from "zod";
import type { AssetTrackerData } from "./assetTrackerData";
import { memberShare, taxYearPayroll } from "./datedPayroll";
import { flowOccurrenceDates, type RecurringFlow } from "./recurringFlow";
import { type Transfer, transferAmountTo } from "./transfer";

const EvidenceSchema = z.object({
  kind: z.enum(["observed", "assumption"]),
  timing: z.enum(["to-date", "year-end"]).optional(),
  sourceRecordId: z.string().trim().min(1),
  detail: z.string().trim().min(1),
});

export const TaxProfileSchema = z.object({
  memberId: z.string().trim().min(1),
  jurisdiction: z.enum(["england-and-northern-ireland", "scotland", "wales"]),
  residence: z.enum(["full-year-uk", "partial-year", "non-uk"]),
  hasTaxableBenefits: z.boolean(),
  nationalInsuranceCategory: z.string().trim().min(1),
  isCompanyDirector: z.boolean(),
  flexiblyAccessedPension: z.boolean(),
  evidence: EvidenceSchema,
});
export type TaxProfile = z.infer<typeof TaxProfileSchema>;

export const TaxProfileSetupSchema = TaxProfileSchema.omit({ evidence: true });
export type TaxProfileSetup = z.infer<typeof TaxProfileSetupSchema>;

export function defaultTaxProfile(memberId: string): TaxProfileSetup {
  return {
    memberId,
    jurisdiction: "england-and-northern-ireland",
    residence: "full-year-uk",
    hasTaxableBenefits: false,
    nationalInsuranceCategory: "A",
    isCompanyDirector: false,
    flexiblyAccessedPension: false,
  };
}

const TaxIncomeSchema = z
  .object({
    id: z.string().trim().min(1),
    memberId: z.string().trim().min(1),
    date: z.iso.date(),
    accountId: z.string().trim().min(1).optional(),
    employmentId: z.string().trim().min(1).optional(),
    kind: z.enum(["employment", "savings-interest", "dividend"]),
    amountPence: z.number().int().nonnegative(),
    nationalInsurancePayPence: z.number().int().nonnegative().optional(),
    evidence: EvidenceSchema,
    correctsId: z.string().trim().min(1).optional(),
  })
  .refine(
    (row) => row.kind === "employment" || row.nationalInsurancePayPence == null,
    {
      message: "Only employment income can specify National Insurance pay",
    },
  );

const TaxDisposalSchema = z.object({
  id: z.string().trim().min(1),
  memberId: z.string().trim().min(1),
  date: z.iso.date(),
  accountId: z.string().trim().min(1),
  proceedsPence: z.number().int().nonnegative(),
  allowableCostPence: z.number().int().nonnegative(),
  lossesAppliedPence: z.number().int().nonnegative(),
  claimsRelief: z.boolean(),
  evidence: EvidenceSchema,
  correctsId: z.string().trim().min(1).optional(),
});

const TaxContributionSchema = z.object({
  id: z.string().trim().min(1),
  memberId: z.string().trim().min(1),
  date: z.iso.date(),
  accountId: z.string().trim().min(1),
  kind: z.enum(["isa", "pension"]),
  amountPence: z.number().int().nonnegative(),
  pensionMethod: z
    .enum(["salary-sacrifice", "net-pay", "relief-at-source"])
    .optional(),
  employerContribution: z.boolean().optional(),
  evidence: EvidenceSchema,
  correctsId: z.string().trim().min(1).optional(),
});

export const TaxPositionDataSchema = z.object({
  taxYear: z.string().regex(/^\d{4}-\d{2}$/),
  profiles: z.array(TaxProfileSchema),
  income: z.array(TaxIncomeSchema),
  disposals: z.array(TaxDisposalSchema),
  contributions: z.array(TaxContributionSchema),
  unsupportedCases: z.array(
    z.object({
      code: z.string().trim().min(1),
      detail: z.string().trim().min(1),
    }),
  ),
});
export type TaxPositionData = z.infer<typeof TaxPositionDataSchema>;

export const EMPTY_TAX_POSITION: TaxPositionData = {
  taxYear: "2026-27",
  profiles: [],
  income: [],
  disposals: [],
  contributions: [],
  unsupportedCases: [],
};

export function taxYearDates(taxYear: string): { from: string; to: string } {
  const startYear = Number(taxYear.slice(0, 4));
  return { from: `${startYear}-04-06`, to: `${startYear + 1}-04-05` };
}

function inRange(date: string, from: string, to: string): boolean {
  return date >= from && date <= to;
}

export function dateWithinRange(
  date: string,
  from: string,
  to?: string,
): string {
  if (date < from) return from;
  if (to && date > to) return to;
  return date;
}

function currentIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function recurringAmountPence(input: {
  amount: number;
  data: AssetTrackerData;
  flow: RecurringFlow;
  from: string;
  memberId: string;
  to: string;
}): number {
  const dayBeforeFrom = new Date(`${input.from}T00:00:00Z`);
  dayBeforeFrom.setUTCDate(dayBeforeFrom.getUTCDate() - 1);
  const afterDate = dayBeforeFrom.toISOString().slice(0, 10);
  const occurrences = flowOccurrenceDates(input.flow, input.to, afterDate);
  return Math.round(
    occurrences.length *
      input.amount *
      memberShare(input.data, input.memberId, input.flow) *
      100,
  );
}

function isNetPayPension(flow: RecurringFlow) {
  return (
    flow.compensationKind === "employeePension" &&
    flow.projection?.kind === "payroll" &&
    flow.projection.method === "net-pay"
  );
}

function recurringEmploymentPay(
  data: AssetTrackerData,
  memberId: string,
  from: string,
  to: string,
  yearEnd = to,
) {
  const salary = taxYearPayroll(data, memberId, from, yearEnd, to);
  if (salary)
    return {
      taxable: salary.taxable,
      ni: salary.taxable,
      source: "dated gross salary",
    };
  let gross = 0;
  let sacrifice = 0;
  let netPayPension = 0;
  for (const flow of data.recurringFlows) {
    if (flow.currency !== "GBP") continue;
    const period = { data, flow, from, memberId, to };
    if (
      flow.compensationKind === "takeHomeIncome" &&
      flow.grossAmount != null
    ) {
      gross += recurringAmountPence({ ...period, amount: flow.grossAmount });
    } else if (
      flow.compensationKind === "employeePension" &&
      flow.amount != null
    ) {
      const amount = recurringAmountPence({ ...period, amount: flow.amount });
      if (isNetPayPension(flow)) netPayPension += amount;
      else sacrifice += amount;
    }
  }
  const ni = Math.max(gross - sacrifice, 0);
  return {
    taxable: Math.max(ni - netPayPension, 0),
    ni,
    source: "recurring gross pay",
  };
}

export function suggestedAnnualEmploymentIncomePence(
  data: AssetTrackerData,
  memberId: string,
  taxYear: string,
) {
  const { from, to } = taxYearDates(taxYear);
  const pay = recurringEmploymentPay(data, memberId, from, to);
  return pay.ni > 0 ? { taxable: pay.taxable, ni: pay.ni } : null;
}

function inferredEmploymentIncome(
  data: AssetTrackerData,
  taxYear: string,
  memberId: string,
  asOfDate: string,
): TaxPositionData["income"] {
  const { from, to } = taxYearDates(taxYear);
  const throughDate = dateWithinRange(asOfDate, from, to);
  const projected = recurringEmploymentPay(data, memberId, from, to);
  if (!projected.ni) return [];
  const paid = recurringEmploymentPay(data, memberId, from, throughDate, to);
  const remaining = {
    taxable: Math.max(projected.taxable - paid.taxable, 0),
    ni: Math.max(projected.ni - paid.ni, 0),
  };
  function income(pay: typeof remaining, phase: "to-date" | "forecast") {
    if (!pay.taxable && !pay.ni) return [];
    const toDate = phase === "to-date";
    return [
      {
        id: `recurring-flow-employment-${phase}-${memberId}-${taxYear}`,
        memberId,
        employmentId: `recurring-flow-${memberId}`,
        date: toDate ? throughDate : to,
        kind: "employment" as const,
        amountPence: pay.taxable,
        ...(pay.ni !== pay.taxable
          ? { nationalInsurancePayPence: pay.ni }
          : {}),
        evidence: {
          kind: "assumption" as const,
          timing: toDate ? ("to-date" as const) : ("year-end" as const),
          sourceRecordId: `recurring-taxable-pay-${phase}-${memberId}-${taxYear}`,
          detail: toDate
            ? `Estimated from ${projected.source} less pre-tax pension contributions to date.`
            : `Forecast from ${projected.source} less pre-tax pension contributions for the rest of the tax year.`,
        },
      },
    ];
  }
  return [...income(paid, "to-date"), ...income(remaining, "forecast")];
}

function inferredPensionContributions(
  data: AssetTrackerData,
  taxYear: string,
  memberId: string,
  asOfDate: string,
): TaxPositionData["contributions"] {
  const { from, to } = taxYearDates(taxYear);
  const throughDate = dateWithinRange(asOfDate, from, to);
  const salary = taxYearPayroll(data, memberId, from, to, to);
  const paid = salary && taxYearPayroll(data, memberId, from, to, throughDate);
  return data.recurringFlows.flatMap((flow: RecurringFlow) => {
    if (
      (flow.compensationKind !== "employeePension" &&
        flow.compensationKind !== "employerPension") ||
      flow.currency !== "GBP" ||
      flow.amount == null ||
      flow.toAccountId == null
    ) {
      return [];
    }
    const source =
      salary?.employeeId === flow.id
        ? "dated salary and sacrifice rates"
        : `the ${flow.name} recurring flow`;
    const payment = { amount: flow.amount, data, flow, from, memberId };
    function amountThrough(estimate: typeof salary, end: string) {
      return estimate?.employeeId === flow.id
        ? estimate.employee
        : recurringAmountPence({ ...payment, to: end });
    }
    const projectedPence = amountThrough(salary, to);
    const toDatePence = amountThrough(paid, throughDate);
    const remainingPence = Math.max(projectedPence - toDatePence, 0);
    const netPay = isNetPayPension(flow);
    const contribution = {
      memberId,
      accountId: flow.toAccountId,
      kind: "pension" as const,
      pensionMethod: netPay
        ? ("net-pay" as const)
        : ("salary-sacrifice" as const),
      employerContribution: !netPay,
    };
    return [
      ...(toDatePence <= 0
        ? []
        : [
            {
              ...contribution,
              id: `recurring-pension-to-date-${flow.id}-${memberId}-${taxYear}`,
              date: throughDate,
              amountPence: toDatePence,
              evidence: {
                kind: "assumption" as const,
                timing: "to-date" as const,
                sourceRecordId: `recurring-pension-to-date-${flow.id}-${memberId}-${taxYear}`,
                detail: `Estimated from ${source} to date.`,
              },
            },
          ]),
      ...(remainingPence <= 0
        ? []
        : [
            {
              ...contribution,
              id: `recurring-pension-forecast-${flow.id}-${memberId}-${taxYear}`,
              date: to,
              amountPence: remainingPence,
              evidence: {
                kind: "assumption" as const,
                timing: "year-end" as const,
                sourceRecordId: `recurring-pension-forecast-${flow.id}-${memberId}-${taxYear}`,
                detail: `Forecast from ${source} for the rest of the tax year.`,
              },
            },
          ]),
    ];
  });
}

function isaSubscriptionDestination(
  accounts: ReadonlyMap<string, AssetTrackerData["accounts"][number]>,
  transfer: Transfer,
  from: string,
  to: string,
): AssetTrackerData["accounts"][number] | null {
  if (
    transfer.date < from ||
    transfer.date > to ||
    transfer.toAccountId == null
  ) {
    return null;
  }
  const destination = accounts.get(transfer.toAccountId);
  const source =
    transfer.fromAccountId == null
      ? null
      : accounts.get(transfer.fromAccountId);
  return taxTreatmentWrapper(destination?.taxWrapper) === "isa" &&
    destination?.currency === "GBP" &&
    taxTreatmentWrapper(source?.taxWrapper) !== "isa"
    ? destination
    : null;
}

function inferredIsaContributions(
  data: AssetTrackerData,
  taxYear: string,
  memberId: string,
  asOfDate: string,
): TaxPositionData["contributions"] {
  const { from, to } = taxYearDates(taxYear);
  const accounts = new Map(
    data.accounts.map((account) => [account.id, account]),
  );
  const fallbackMemberId = data.household.members[0]?.id ?? "primary";
  return data.transfers.flatMap((transfer) => {
    const destination = isaSubscriptionDestination(
      accounts,
      transfer,
      from,
      to,
    );
    if (destination == null) return [];
    const ownership = data.ownership.accounts[destination.id];
    const ownerId =
      ownership?.kind === "personal" ? ownership.memberId : fallbackMemberId;
    if (ownerId !== memberId) return [];
    const toDate = transfer.date <= asOfDate;
    return [
      {
        id: `transfer-isa-subscription-${transfer.id}`,
        memberId,
        date: transfer.date,
        accountId: destination.id,
        kind: "isa" as const,
        amountPence: Math.round(transferAmountTo(transfer) * 100),
        evidence: {
          kind: toDate ? ("observed" as const) : ("assumption" as const),
          timing: toDate ? ("to-date" as const) : ("year-end" as const),
          sourceRecordId: transfer.id,
          detail: `Recorded transfer into ${destination.name}.`,
        },
      },
    ];
  });
}

export function buildHouseholdTaxRequest(
  data: AssetTrackerData,
  asOfDate = currentIsoDate(),
): HouseholdTaxRequest {
  const taxPosition = data.taxPosition ?? EMPTY_TAX_POSITION;
  const { taxYear } = taxPosition;
  const { from, to } = taxYearDates(taxYear);
  const recordedIncome = taxPosition.income.filter(({ date }) =>
    inRange(date, from, to),
  );
  const selectedDisposals = taxPosition.disposals.filter(({ date }) =>
    inRange(date, from, to),
  );
  const recordedContributions = taxPosition.contributions.filter(({ date }) =>
    inRange(date, from, to),
  );
  const profiles = new Map(
    taxPosition.profiles.map((profile) => [profile.memberId, profile]),
  );
  const unsupportedCases = [...taxPosition.unsupportedCases];
  const people = data.household.members.map(({ id, displayName }) => {
    const profile = profiles.get(id);
    return {
      ...(profile ?? {
        ...defaultTaxProfile(id),
        evidence: {
          kind: "assumption" as const,
          sourceRecordId: `default-tax-profile-${id}-${taxYear}`,
          detail: "Standard UK tax profile supplied by Asset Tracker",
        },
      }),
      displayName,
    };
  });
  const membersWithEmploymentIncome = new Set(
    recordedIncome
      .filter(({ kind }) => kind === "employment")
      .map(({ memberId }) => memberId),
  );
  const selectedIncome = [
    ...recordedIncome,
    ...data.household.members.flatMap(({ id }) =>
      membersWithEmploymentIncome.has(id)
        ? []
        : inferredEmploymentIncome(data, taxYear, id, asOfDate),
    ),
  ];
  const membersWithPensionContributions = new Set(
    recordedContributions
      .filter(({ kind }) => kind === "pension")
      .map(({ memberId }) => memberId),
  );
  const selectedContributions = [
    ...recordedContributions,
    ...data.household.members.flatMap(({ id }) =>
      membersWithPensionContributions.has(id)
        ? []
        : inferredPensionContributions(data, taxYear, id, asOfDate),
    ),
    ...data.household.members.flatMap(({ id }) =>
      recordedContributions.some(
        ({ kind, memberId }) => kind === "isa" && memberId === id,
      )
        ? []
        : inferredIsaContributions(data, taxYear, id, asOfDate),
    ),
  ];
  const inferredPensionAccountIds = new Set(
    data.recurringFlows.flatMap((flow) =>
      (flow.compensationKind === "employeePension" ||
        flow.compensationKind === "employerPension") &&
      flow.toAccountId != null
        ? [flow.toAccountId]
        : [],
    ),
  );
  const accounts = data.accounts.flatMap(({ id, name, taxWrapper }) => {
    const wrapper =
      taxTreatmentWrapper(taxWrapper) ??
      (inferredPensionAccountIds.has(id) ? "pension" : null);
    if (wrapper == null) return [];
    const ownership = data.ownership.accounts[id];
    if (ownership?.kind === "shared") {
      unsupportedCases.push({
        code: "shared-tax-wrapper",
        detail: `${name} is marked as a shared ${wrapper} account. UK tax wrappers and taxable disposals need one owner in this release.`,
      });
      return [];
    }
    const memberId =
      ownership?.kind === "personal"
        ? ownership.memberId
        : (data.household.members[0]?.id ?? "primary");
    return [
      {
        id,
        name,
        memberId,
        wrapper,
        holdingRecordIds: (data.holdingObservations ?? [])
          .filter(({ accountId }) => accountId === id)
          .map(({ id: observationId }) => observationId),
      },
    ];
  });
  const wrappedAccountIds = new Set(accounts.map(({ id }) => id));
  const referencedAccountIds = [
    ...selectedIncome.flatMap(({ accountId }) =>
      accountId == null ? [] : [accountId],
    ),
    ...selectedDisposals.map(({ accountId }) => accountId),
    ...selectedContributions.map(({ accountId }) => accountId),
  ];
  for (const accountId of new Set(referencedAccountIds)) {
    if (!wrappedAccountIds.has(accountId)) {
      unsupportedCases.push({
        code: "missing-account-wrapper",
        detail: `Account ${accountId} is used by a tax record but has no supported tax wrapper and personal owner.`,
      });
    }
  }
  const wrapperByAccount = new Map(
    accounts.map(({ id, wrapper }) => [id, wrapper]),
  );
  for (const contribution of selectedContributions) {
    const expectedWrapper = contribution.kind;
    if (wrapperByAccount.get(contribution.accountId) !== expectedWrapper) {
      unsupportedCases.push({
        code: "contribution-wrapper-mismatch",
        detail: `${contribution.id} is recorded as a ${contribution.kind} contribution but its account has a different wrapper.`,
      });
    }
  }

  return {
    taxYear,
    people,
    accounts,
    incomes: selectedIncome.map(({ date: _date, ...income }) => income),
    disposals: selectedDisposals.map(
      ({ date: _date, ...disposal }) => disposal,
    ),
    contributions: selectedContributions.map(
      ({ date: _date, ...contribution }) => contribution,
    ),
    unsupportedCases,
  };
}

export function getHouseholdTaxEstimate(
  data: AssetTrackerData,
  asOfDate = currentIsoDate(),
): HouseholdTaxEstimate {
  return calculateHouseholdTaxPosition(
    buildHouseholdTaxRequest(data, asOfDate),
  );
}

export function getHouseholdTaxOverview(
  data: AssetTrackerData,
  asOfDate = currentIsoDate(),
) {
  const request = buildHouseholdTaxRequest(data, asOfDate);
  const taxMemberIds = [
    ...new Set(
      [
        ...(data.taxPosition?.profiles ?? []),
        ...request.incomes,
        ...request.disposals,
        ...request.contributions,
      ].map(({ memberId }) => memberId),
    ),
  ];
  return { taxEstimate: calculateHouseholdTaxPosition(request), taxMemberIds };
}
