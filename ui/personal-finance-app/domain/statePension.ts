import { Decimal, minorUnits } from "finance-money";
import {
  type MemberStatePension,
  statePensionEstimate,
} from "finance-portfolio";
import {
  type HouseholdTaxPerson,
  incrementalIncomeTaxPence,
} from "finance-tax-rules/household-tax";
import type { Household, HouseholdMember } from "./household";
import type { PensionEvidence } from "./pensionEvidence";

// Constant purchasing power, no assumed future uprating above inflation.
// https://www.gov.uk/new-state-pension/what-youll-get
export const pensionRates = { year: "2026-27", weekly: 241.3 };
export function provisionalForecast(
  evidence: PensionEvidence,
  jurisdiction: HouseholdTaxPerson["jurisdiction"],
  otherIncome: number,
  paymentPercent = 100,
) {
  const otherPence = minorUnits(otherIncome);
  function atYears(n: number) {
    const gross =
      n < 10
        ? 0
        : Math.round((pensionRates.weekly * 52 * paymentPercent * n) / 35);
    const tax = incrementalIncomeTaxPence(
      pensionRates.year,
      jurisdiction,
      otherPence,
      gross,
    );
    return { gross: gross / 100, net: (gross - tax) / 100 };
  }
  const full = atYears(35);
  return {
    startDate: evidence.startDate,
    asOfDate: evidence.asOfDate,
    qualifyingYears: evidence.qualifyingYears,
    source: "Provisional estimate",
    annualNet: full.net,
    rateTable: [
      ...Array.from({ length: 35 }, (_, years) => atYears(years)),
      full,
    ],
  };
}

export function planningMembers(household: Household) {
  const scope = household.activeScope;
  return household.members.filter(
    (m) => scope.kind !== "member" || m.id === scope.memberId,
  );
}

export type PensionStress = {
  // A later eligibility age, without any deferral enhancement.
  age: 70 | 72 | null;
  paymentPercent: number;
};
export const currentPension: PensionStress = { age: null, paymentPercent: 100 };

function scaledNet(amount: number, percent: number) {
  return minorUnits(new Decimal(amount).times(percent).div(100)) / 100;
}

// Personal forecasts are already net. Scale both the full rate and any
// accrued rights. Inferred forecasts are reduced before the tax calculation.
function personalForecast(
  saved: HouseholdMember["statePension"],
  percent: number,
) {
  if (!saved || percent === 100) return saved;
  return {
    ...saved,
    annualNet: scaledNet(saved.annualNet, percent),
    accruedNet:
      saved.accruedNet == null
        ? undefined
        : scaledNet(saved.accruedNet, percent),
  };
}

export function profilePensions(
  household: Household,
  pay: readonly {
    id: string;
    annualTakeHome: number | null;
    jurisdiction?: HouseholdTaxPerson["jurisdiction"] | null;
  }[] = [],
  evidence: readonly PensionEvidence[] = [],
  otherIncome: Record<string, number> = {},
  stress: PensionStress = currentPension,
): MemberStatePension[] {
  const { age, paymentPercent } = stress;
  if (paymentPercent === 0) return [];
  return planningMembers(household).flatMap((m) => {
    const person = pay.find((p) => p.id === m.id);
    const inferred = evidence.find((e) => e.memberId === m.id);
    const record =
      personalForecast(m.statePension, paymentPercent) ??
      (inferred &&
        provisionalForecast(
          inferred,
          person?.jurisdiction ?? "england-and-northern-ireland",
          Number.isFinite(otherIncome[m.id]) ? Number(otherIncome[m.id]) : 0,
          paymentPercent,
        ));
    if (!record) return [];
    const working = (person?.annualTakeHome ?? 0) > 0;
    const earliest =
      age && m.birthMonth
        ? `${Number(m.birthMonth.slice(0, 4)) + age}-${m.birthMonth.slice(5)}-01`
        : record.startDate;
    return [
      {
        ...record,
        startDate: earliest > record.startDate ? earliest : record.startDate,
        memberId: m.id,
        name: m.displayName,
        working,
      },
    ];
  });
}

// Hold the work end date fixed when testing a later payment date. Moving
// eligibility alone must not grant extra qualifying years.
export function pensionTrial(
  record: MemberStatePension,
  today: string,
  usualStart: string,
  projectWork: boolean,
) {
  const result = statePensionEstimate(
    {
      startDate: today,
      retirementDate: usualStart,
      statePension: {
        ...record,
        startDate: usualStart,
        // Protected rights can survive rounding even when the full rate is zero.
        // Keep the estimator's qualifying-year check in force for that amount.
        annualNet: Math.max(record.annualNet, record.accruedNet ?? 0),
      },
      work: [
        {
          startDate: today,
          annualNetPay: 0,
          annualPension: 0,
          countsForStatePension: projectWork && record.working,
        },
      ],
    },
    "exact-date",
  );
  return {
    ...result,
    annualNet: result?.annualNet ?? 0,
    startDate: record.startDate,
  };
}
