"use client";

import { Button } from "@hq/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@hq/ui/card";
import { Input } from "@hq/ui/input";
import type {
  HouseholdTaxEstimate,
  PersonTaxEstimate,
} from "finance-tax-rules/household-tax";
import { DownloadIcon } from "lucide-react";
import type { HouseholdRelationship } from "personal-finance-contracts/household-relationships";
import { useState } from "react";
import { formatMinorCurrency } from "ts-base/money";
import {
  annualisedGrossPay,
  DEFAULT_HOUSEHOLD_MEMBER_ID,
  defaultTaxProfile,
  formatAssetTrackerError,
  type Household,
  type SalaryHistoryRecord,
  type TaxProfileSetup,
} from "@/personal-finance-app/domain";
import {
  type AssetTrackerContextValue,
  useAssetTracker,
} from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { householdRelationshipLabels } from "./household-relationships";
import { PropertyForecast } from "./property-forecast";
import { PropertyTax } from "./property-tax";
import { RelationshipForecast } from "./relationship-forecast";
import { SoleTraderScenarios } from "./sole-trader-scenarios";
import {
  AnnualAllowanceUsageChart,
  TaxBandConsumptionChart,
} from "./tax-band-consumption-chart";

const componentLabels = {
  incomeTax: "Income Tax",
  savingsTax: "Savings interest tax",
  dividendTax: "Dividend tax",
  nationalInsurance: "Employee National Insurance",
  capitalGainsTax: "Capital Gains Tax",
} as const;

const selectTaxPositionRoute = selectAssetTrackerFields(
  "localDatasetId",
  "exportTaxEstimate",
  "household",
  "taxEstimate",
  "estimatedPayIds",
  "taxMemberIds",
);

type TaxSetupRow = TaxProfileSetup & {
  annualTaxableIncome: string;
  nationalInsurancePay: string;
};
function selectTaxSetupTracker(tracker: AssetTrackerContextValue) {
  const {
    currentSalaryHistory,
    localDatasetId,
    household,
    saveTaxSetup,
    taxEstimate,
    taxPosition,
    taxSetupIncomeSuggestions,
  } = tracker;
  return {
    currentSalaryHistory,
    localDatasetId,
    household,
    saveTaxSetup,
    taxEstimate,
    taxPosition,
    taxSetupIncomeSuggestions,
  };
}

type AssetTracker = ReturnType<typeof selectTaxSetupTracker>;
type TaxSetupUpdate = <K extends keyof TaxSetupRow>(
  memberId: string,
  key: K,
  value: TaxSetupRow[K],
) => void;

function suggestedIncome(
  member: Household["members"][number],
  members: Household["members"],
  salaryHistory: SalaryHistoryRecord[],
  recurringIncomePence: number | null,
): string {
  if (recurringIncomePence != null) {
    return String(recurringIncomePence / 100);
  }
  const named = salaryHistory.filter(
    ({ person }) => person.toLowerCase() === member.displayName.toLowerCase(),
  );
  const candidates = (
    named.length > 0 || members.length > 1 ? named : salaryHistory
  )
    .filter(({ effectiveEnd }) => effectiveEnd == null)
    .toReversed();
  const annual = candidates
    .map(annualisedGrossPay)
    .find((amount) => amount != null);
  return annual == null ? "" : String(Math.round(annual));
}

function TaxSetupSelectors({
  row,
  update,
}: Readonly<{ row: TaxSetupRow; update: TaxSetupUpdate }>) {
  return (
    <>
      <label className="space-y-1.5 text-xs font-medium">
        <span>Tax jurisdiction</span>
        <select
          className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          value={row.jurisdiction}
          onChange={(event) =>
            update(
              row.memberId,
              "jurisdiction",
              event.target.value as TaxSetupRow["jurisdiction"],
            )
          }
        >
          <option value="england-and-northern-ireland">
            England or Northern Ireland
          </option>
          <option value="scotland">Scotland</option>
          <option value="wales">Wales</option>
        </select>
      </label>
      <label className="space-y-1.5 text-xs font-medium">
        <span>UK residence</span>
        <select
          className="h-9 w-full rounded-md border bg-background px-3 text-sm"
          value={row.residence}
          onChange={(event) =>
            update(
              row.memberId,
              "residence",
              event.target.value as TaxSetupRow["residence"],
            )
          }
        >
          <option value="full-year-uk">Full tax year</option>
          <option value="partial-year">Part of the tax year</option>
          <option value="non-uk">Not UK resident</option>
        </select>
      </label>
    </>
  );
}

function NationalInsurancePay({
  row,
  update,
}: Readonly<{ row: TaxSetupRow; update: TaxSetupUpdate }>) {
  const id = `tax-ni-pay-${row.memberId}`;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium">
        Projected annual pay for National Insurance (£)
      </label>
      <Input
        id={id}
        type="number"
        min="0"
        step="0.01"
        value={row.nationalInsurancePay}
        aria-describedby={`${id}-hint`}
        onChange={(event) =>
          update(row.memberId, "nationalInsurancePay", event.target.value)
        }
      />
      <span
        id={`${id}-hint`}
        className="block text-xs font-normal text-muted-foreground"
      >
        Use pay after salary sacrifice but before net pay pension deductions.
        Leave blank if it matches taxable pay.
      </span>
    </div>
  );
}

function TaxSetupIncomeFields({
  row,
  update,
}: Readonly<{ row: TaxSetupRow; update: TaxSetupUpdate }>) {
  return (
    <>
      <label
        className="space-y-1.5 text-xs font-medium"
        htmlFor={`tax-ni-category-${row.memberId}`}
      >
        NI category
        <Input
          id={`tax-ni-category-${row.memberId}`}
          value={row.nationalInsuranceCategory}
          onChange={(event) =>
            update(
              row.memberId,
              "nationalInsuranceCategory",
              event.target.value,
            )
          }
        />
      </label>
      <div className="space-y-1.5">
        <label
          className="block text-xs font-medium"
          htmlFor={`tax-income-${row.memberId}`}
        >
          Projected taxable employment income (£)
        </label>
        <Input
          id={`tax-income-${row.memberId}`}
          type="number"
          min="0"
          step="0.01"
          required
          value={row.annualTaxableIncome}
          onChange={(event) =>
            update(row.memberId, "annualTaxableIncome", event.target.value)
          }
        />
        <span className="block text-xs font-normal text-muted-foreground">
          Uses recurring pay after salary sacrifice and net pay pension
          deductions, or an open-ended salary record if recurring pay is
          unavailable.
        </span>
      </div>
    </>
  );
}

const taxSetupOptions = [
  ["hasTaxableBenefits", "Taxable benefits"],
  ["isCompanyDirector", "Company director"],
  ["flexiblyAccessedPension", "Flexibly accessed pension"],
] as const;

function TaxSetupOptions({
  row,
  update,
}: Readonly<{ row: TaxSetupRow; update: TaxSetupUpdate }>) {
  return (
    <div className="flex flex-wrap gap-4 text-sm">
      {taxSetupOptions.map(([key, label]) => (
        <label key={key} className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={row[key]}
            onChange={(event) =>
              update(row.memberId, key, event.target.checked)
            }
          />
          {label}
        </label>
      ))}
    </div>
  );
}

function TaxSetupMember({
  displayName,
  row,
  update,
}: Readonly<{
  displayName: string;
  row: TaxSetupRow;
  update: TaxSetupUpdate;
}>) {
  return (
    <fieldset className="space-y-4 rounded-lg border p-4">
      <legend className="px-1 text-sm font-medium">{displayName}</legend>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <TaxSetupSelectors row={row} update={update} />
        <TaxSetupIncomeFields row={row} update={update} />
        <NationalInsurancePay row={row} update={update} />
      </div>
      <TaxSetupOptions row={row} update={update} />
    </fieldset>
  );
}

function useTaxSetupForm({
  tracker,
  member,
}: Readonly<{
  tracker: AssetTracker;
  member: Household["members"][number];
}>) {
  const taxYear = tracker.taxEstimate.taxYear;
  const pay = tracker.taxSetupIncomeSuggestions?.[member.id];
  const [row, setRow] = useState<TaxSetupRow>(() => ({
    ...defaultTaxProfile(member.id),
    annualTaxableIncome: suggestedIncome(
      member,
      tracker.household.members,
      tracker.currentSalaryHistory ?? [],
      pay?.taxable ?? null,
    ),
    nationalInsurancePay:
      pay && pay.ni !== pay.taxable ? String(pay.ni / 100) : "",
  }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update: TaxSetupUpdate = (_, key, value) =>
    setRow((current) => ({ ...current, [key]: value }));

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const { annualTaxableIncome, nationalInsurancePay, ...profile } = row;
      await tracker.saveTaxSetup({
        initialSetup: { localDatasetId: tracker.localDatasetId },
        taxYear,
        people: [
          {
            ...profile,
            nationalInsurancePayPence:
              nationalInsurancePay === ""
                ? undefined
                : Math.round(Number(nationalInsurancePay) * 100),
            annualTaxableIncomePence: Math.round(
              Number(annualTaxableIncome) * 100,
            ),
          },
        ],
      });
    } catch (cause) {
      setError(formatAssetTrackerError(cause));
    } finally {
      setSaving(false);
    }
  }

  return { row, saving, error, save, update, taxYear };
}

function TaxSetupFormFields({
  tracker,
  member,
}: Readonly<{ tracker: AssetTracker; member: Household["members"][number] }>) {
  const { row, saving, error, save, update, taxYear } = useTaxSetupForm({
    tracker,
    member,
  });
  const amounts = [row.annualTaxableIncome, row.nationalInsurancePay].map(
    Number,
  );
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Review the assumptions for {taxYear}. Enter zero if this person expects
        no employment income.
      </p>
      <TaxSetupMember
        displayName={member.displayName}
        row={row}
        update={update}
      />
      <Button
        type="button"
        disabled={
          saving ||
          row.annualTaxableIncome === "" ||
          amounts.some((amount) => !Number.isFinite(amount) || amount < 0)
        }
        onClick={() => void save()}
      >
        {saving ? "Saving…" : "Save tax assumptions"}
      </Button>
      {error != null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function TaxSetupForm({
  householdMemberIds,
  memberIds,
  selfMemberId,
}: Readonly<{
  householdMemberIds: readonly string[];
  memberIds?: readonly string[];
  selfMemberId?: string;
}>) {
  const tracker = useAssetTracker(selectTaxSetupTracker);
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const members = tracker.household.members;
  const configured = new Set(
    tracker.taxPosition?.profiles.map(({ memberId }) => memberId) ?? [],
  );
  const missingMembers = members.filter(
    ({ id }) =>
      !configured.has(id) && (memberIds ?? householdMemberIds).includes(id),
  );
  const member =
    missingMembers.find(
      ({ id }) => id === (selectedMemberId ?? selfMemberId),
    ) ?? missingMembers[0];
  if (!member) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Review tax assumptions</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {missingMembers.length > 1 && (
          <label className="grid w-full max-w-xs gap-1 text-xs font-medium">
            <span>Person to set up</span>
            <select
              value={member.id}
              onChange={(event) => setSelectedMemberId(event.target.value)}
              className="h-9 rounded-md border bg-background px-3 text-sm"
            >
              {missingMembers.map(({ id, displayName }) => (
                <option key={id} value={id}>
                  {displayName}
                </option>
              ))}
            </select>
          </label>
        )}
        <TaxSetupFormFields
          key={JSON.stringify([member.id, tracker.taxEstimate.taxYear])}
          tracker={tracker}
          member={member}
        />
      </CardContent>
    </Card>
  );
}

function UnsupportedNotice({
  cases,
}: Readonly<{ cases: PersonTaxEstimate["unsupported"] }>) {
  return (
    <section
      aria-labelledby="tax-position-blocked"
      className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-5"
    >
      <h2 id="tax-position-blocked" className="font-semibold">
        No total shown
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        These cases need a rule or input that this release does not have.
      </p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm">
        {cases.map(({ code, detail }, index) => (
          <li key={`${code}-${index}`}>{detail}</li>
        ))}
      </ul>
    </section>
  );
}

function SummaryCard({
  label,
  value,
}: Readonly<{ label: string; value: string | number }>) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle>{value}</CardTitle>
      </CardHeader>
    </Card>
  );
}

function TaxSummary({
  estimate,
  estimateLabel,
  totalPence,
  householdView,
}: Readonly<{
  estimate: HouseholdTaxEstimate;
  estimateLabel: string;
  totalPence: number | null;
  householdView: boolean;
}>) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <SummaryCard
        label="Tax year"
        value={estimate.taxYear.replace("-", "/")}
      />
      <SummaryCard
        label={estimateLabel}
        value={
          totalPence == null ? "Unavailable" : formatMinorCurrency(totalPence)
        }
      />
      {householdView && (
        <SummaryCard
          label="Imported records"
          value={estimate.lineage.observedRecordIds.length}
        />
      )}
    </div>
  );
}

function TaxComponentGrid({
  person,
  showExplanations,
}: Readonly<{
  person: PersonTaxEstimate;
  showExplanations: boolean;
}>) {
  return (
    <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
      {Object.entries(componentLabels).map(([key, label]) => {
        const component = person[key as keyof typeof componentLabels];
        return (
          <div key={key} className="rounded-lg border p-4">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">
              {person.available
                ? formatMinorCurrency(component.amountPence)
                : "Unavailable"}
            </dd>
            {showExplanations && (
              <dd className="mt-2 text-xs text-muted-foreground">
                {component.explanation}
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}

function allowanceItems(person: PersonTaxEstimate) {
  const { allowances } = person;
  return [
    ["Personal Allowance used", allowances.personalAllowancePence],
    ["Starting-rate savings used", allowances.startingRateForSavingsPence],
    ["Personal Savings Allowance", allowances.personalSavingsAllowancePence],
    ["Dividend Allowance", allowances.dividendAllowancePence],
    ["Capital gains exemption", allowances.capitalGainsAnnualExemptAmountPence],
    [
      "ISA subscriptions",
      `${formatMinorCurrency(allowances.isaContributionsPence)} of ${formatMinorCurrency(allowances.isaAllowancePence)}`,
    ],
    [
      "Pension input amount",
      `${formatMinorCurrency(allowances.pensionContributionsPence)} of ${formatMinorCurrency(allowances.pensionAllowancePence)}`,
    ],
    [
      "Tax-free wrapper records excluded",
      person.excludedWrapperRecordIds.length,
    ],
  ] as const;
}

function AllowanceSummary({ person }: Readonly<{ person: PersonTaxEstimate }>) {
  return (
    <div>
      <h3 className="font-semibold">Allowances and wrappers</h3>
      <dl className="mt-3 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
        {allowanceItems(person).map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 border-b pb-2">
            <dt>{label}</dt>
            <dd className="tabular-nums">
              {typeof value === "number" &&
              label !== "Tax-free wrapper records excluded"
                ? formatMinorCurrency(value)
                : value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function PersonTaxCard({
  person,
  showExplanations,
}: Readonly<{
  person: PersonTaxEstimate;
  showExplanations: boolean;
}>) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>{person.displayName}</h2>
        </CardTitle>
        <CardDescription>
          {person.totalTaxPence == null
            ? "Estimate blocked by unsupported inputs"
            : `${formatMinorCurrency(person.totalTaxPence)} estimated tax and employee NI`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <TaxComponentGrid person={person} showExplanations={showExplanations} />
        <TaxBandConsumptionChart
          displayName={person.displayName}
          observed={person.bandConsumption.observed}
          projected={person.bandConsumption.projected}
          showExplanations={showExplanations}
        />
        <AnnualAllowanceUsageChart
          allowances={person.allowances}
          showExplanations={showExplanations}
        />
        <AllowanceSummary person={person} />
      </CardContent>
    </Card>
  );
}

function CalculationLineage({
  estimate,
}: Readonly<{ estimate: HouseholdTaxEstimate }>) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Calculation lineage</CardTitle>
        <CardDescription>
          Rule data {estimate.lineage.ruleDatasetVersion}, calculation version{" "}
          {estimate.calculationVersion}. {estimate.lineage.rounding}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-sm">
          Rules: {estimate.lineage.ruleIds.join(", ") || "none resolved"}
        </p>
        <ul className="mt-3 space-y-2 text-sm">
          {estimate.lineage.sources.map(({ id, title, url }) => (
            <li key={id}>
              <a
                href={url}
                className="text-primary underline underline-offset-4"
                target="_blank"
                rel="noreferrer"
              >
                {title}
              </a>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function TaxPositionHeader({
  onExport,
  onToggleExplanations,
  showExplanations,
}: Readonly<{
  onExport?: () => void;
  onToggleExplanations: () => void;
  showExplanations: boolean;
}>) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="mb-2 text-3xl font-bold sm:text-4xl">UK tax position</h1>
        <p className="max-w-3xl text-lg text-muted-foreground">
          Compare annual UK tax estimates for the household, a person or a
          recorded couple. These estimates are not a tax return or professional
          advice.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          aria-pressed={showExplanations}
          onClick={onToggleExplanations}
        >
          {showExplanations ? "Hide explanations" : "Show explanations"}
        </Button>
        {onExport && (
          <Button type="button" variant="outline" onClick={onExport}>
            <DownloadIcon aria-hidden="true" />
            Export calculation
          </Button>
        )}
      </div>
    </div>
  );
}

type TaxView = {
  id: string;
  label: string;
  memberIds?: readonly string[];
  relationship?: HouseholdRelationship;
};

const householdTaxView: TaxView = { id: "household", label: "Whole household" };

function coupleTaxViews(household: Household): TaxView[] {
  const names = new Map(
    household.members.map(({ id, displayName }) => [id, displayName]),
  );
  return (household.relationships ?? []).flatMap((relationship) => {
    const { memberId, otherMemberId } = relationship;
    const first = names.get(memberId);
    const second = names.get(otherMemberId);
    if (!first || !second) return [];
    return [
      {
        id: JSON.stringify([memberId, otherMemberId]),
        label: `${first} and ${second}`,
        memberIds: [memberId, otherMemberId],
        relationship,
      },
    ];
  });
}

function taxViews(household: Household, taxMemberIds: readonly string[]) {
  const { activeScope, members } = household;
  const self =
    members.find(({ id }) => id === DEFAULT_HOUSEHOLD_MEMBER_ID) ?? members[0];
  const couples = coupleTaxViews(household);
  const participants = new Set([
    self?.id,
    ...taxMemberIds,
    ...couples.flatMap(({ memberIds }) => memberIds ?? []),
  ]);
  const householdMemberIds = members
    .filter(({ id }) => participants.has(id))
    .map(({ id }) => id);
  const activeMember =
    activeScope.kind === "member"
      ? members.find(({ id }) => id === activeScope.memberId)
      : undefined;
  const views = [householdTaxView];
  if (self)
    views.push({
      id: `person:${self.id}`,
      label: "Self",
      memberIds: [self.id],
    });
  for (const member of members.filter(
    (m) =>
      m.id !== self?.id &&
      (taxMemberIds.includes(m.id) || activeMember?.id === m.id),
  )) {
    views.push({
      id: `person:${member.id}`,
      label: member.displayName,
      memberIds: [member.id],
    });
  }
  return {
    views: [...views, ...couples],
    householdMemberIds,
    selfMemberId: self?.id,
    activeViewId: activeMember
      ? `person:${activeMember.id}`
      : householdTaxView.id,
  };
}

function CoupleTaxContext({
  relationship,
}: Readonly<{ relationship: HouseholdRelationship }>) {
  const { kind } = relationship;
  return (
    <section
      aria-label="Relationship and UK tax"
      className="space-y-2 rounded-lg border p-4 text-sm"
    >
      <p className="font-medium">{householdRelationshipLabels[kind]}</p>
      <p className="text-muted-foreground">
        The combined estimate adds each person's tax. Check these rules
        separately if they apply.
      </p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {kind !== "cohabiting" && (
          <li>
            <a
              className="underline underline-offset-4"
              href="https://www.gov.uk/marriage-allowance"
            >
              Marriage Allowance eligibility
            </a>
          </li>
        )}
        <li>
          <a
            className="underline underline-offset-4"
            href="https://www.gov.uk/child-benefit-tax-charge"
          >
            Child Benefit tax charge
          </a>
        </li>
      </ul>
      {relationship.plannedChange && (
        <RelationshipForecast
          relationship={relationship}
          change={relationship.plannedChange}
        />
      )}
    </section>
  );
}

function taxViewResult(
  taxEstimate: HouseholdTaxEstimate,
  taxMemberIds: readonly string[] | undefined,
  memberIds: TaxView["memberIds"],
) {
  const hasTaxData = new Set(
    taxMemberIds ?? taxEstimate.people.map(({ memberId }) => memberId),
  );
  const visiblePeople = taxEstimate.people.filter(
    ({ memberId }) =>
      hasTaxData.has(memberId) &&
      (memberIds == null || memberIds.includes(memberId)),
  );
  const householdView = memberIds == null;
  const scopedUnsupported = householdView
    ? taxEstimate.unsupported
    : visiblePeople.flatMap(({ unsupported }) => unsupported);
  let scopedTotalPence: number | null = null;
  if (householdView && visiblePeople.length > 0) {
    scopedTotalPence = taxEstimate.totalTaxPence;
  } else if (
    visiblePeople.length === memberIds?.length &&
    visiblePeople.every(
      ({ available, totalTaxPence }) => available && totalTaxPence != null,
    )
  ) {
    scopedTotalPence = visiblePeople.reduce(
      (sum, person) => sum + (person.totalTaxPence ?? 0),
      0,
    );
  }

  return { householdView, visiblePeople, scopedUnsupported, scopedTotalPence };
}

function estimateLabel(view: TaxView, showSelector: boolean) {
  if (!showSelector || view.label === "Self") return "Projected tax estimate";
  return view.memberIds == null
    ? "Projected household estimate"
    : `${view.label} projected estimate`;
}

export function TaxPositionRoute() {
  const tracker = useAssetTracker(selectTaxPositionRoute);
  return (
    <TaxPosition
      key={JSON.stringify([
        tracker.household.activeScope,
        tracker.localDatasetId,
      ])}
      {...tracker}
    />
  );
}

function useTaxView({
  household,
  taxMemberIds,
  taxEstimate,
}: ReturnType<typeof selectTaxPositionRoute>) {
  const [selection, setSelection] = useState<string>();
  const { views, householdMemberIds, selfMemberId, activeViewId } = taxViews(
    household,
    taxMemberIds ?? taxEstimate.people.map(({ memberId }) => memberId),
  );
  const showSelector = views.length > 2;
  const initial =
    views.find(({ id }) => id === activeViewId) ?? householdTaxView;
  const view = views.find(({ id }) => id === selection) ?? initial;
  return {
    view,
    views,
    showSelector,
    selfMemberId,
    householdMemberIds,
    setSelection,
  };
}

function PropertyTaxForecast({
  members,
  memberIds,
}: Readonly<{
  members: ReturnType<typeof selectTaxPositionRoute>["household"]["members"];
  memberIds?: readonly string[];
}>) {
  return (
    <PropertyForecast>
      {(periods) => (
        <PropertyTax
          periods={periods}
          members={members}
          memberIds={memberIds}
        />
      )}
    </PropertyForecast>
  );
}

function PersonTaxCards({
  people,
  showExplanations,
}: Readonly<{
  people: ReturnType<typeof taxViewResult>["visiblePeople"];
  showExplanations: boolean;
}>) {
  return (
    <div className="space-y-6">
      {people.map((person) => (
        <PersonTaxCard
          key={person.memberId}
          person={person}
          showExplanations={showExplanations}
        />
      ))}
    </div>
  );
}

function TaxPosition(
  props: Readonly<ReturnType<typeof selectTaxPositionRoute>>,
) {
  const { exportTaxEstimate, taxEstimate, taxMemberIds } = props;
  const [showExplanations, setShowExplanations] = useState(false);
  const picker = useTaxView(props);
  const { view, showSelector, householdMemberIds, selfMemberId } = picker;
  const { memberIds } = view;
  const { householdView, visiblePeople, scopedUnsupported, scopedTotalPence } =
    taxViewResult(taxEstimate, taxMemberIds, memberIds);

  return (
    <div className="space-y-8">
      <TaxPositionHeader
        onExport={householdView ? exportTaxEstimate : undefined}
        onToggleExplanations={() => setShowExplanations((current) => !current)}
        showExplanations={showExplanations}
      />
      {showSelector && (
        <TaxViewPicker
          views={picker.views}
          view={view}
          setSelection={picker.setSelection}
        />
      )}
      {scopedUnsupported.length > 0 && (
        <UnsupportedNotice cases={scopedUnsupported} />
      )}
      <TaxSummary
        estimate={taxEstimate}
        estimateLabel={estimateLabel(view, showSelector)}
        totalPence={scopedTotalPence}
        householdView={householdView}
      />
      <TaxContext
        view={view}
        count={visiblePeople.length}
        estimatedPayIds={props.estimatedPayIds}
      />
      <PropertyTaxForecast
        members={props.household.members}
        memberIds={memberIds}
      />
      <TaxSetupForm
        key={view.id}
        householdMemberIds={householdMemberIds}
        memberIds={memberIds}
        selfMemberId={selfMemberId}
      />
      <SoleTraderScenarios key={`sole:${view.id}`} memberIds={memberIds} />
      <PersonTaxCards
        people={visiblePeople}
        showExplanations={showExplanations}
      />
      {householdView && <CalculationLineage estimate={taxEstimate} />}
    </div>
  );
}

function TaxViewPicker({
  views,
  view,
  setSelection,
}: Readonly<{
  views: TaxView[];
  view: TaxView;
  setSelection: (value: string) => void;
}>) {
  return (
    <label className="grid w-full max-w-xs gap-1 text-xs font-medium">
      <span>Tax view</span>
      <select
        aria-label="Tax view"
        value={view.id}
        onChange={(event) => setSelection(event.target.value)}
        className="h-9 rounded-md border bg-background px-3 text-sm"
      >
        {views.map(({ id, label }) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

function TaxContext({
  view,
  count,
  estimatedPayIds,
}: Readonly<{ view: TaxView; count: number; estimatedPayIds: string[] }>) {
  const { memberIds } = view;
  return (
    <>
      {estimatedPayIds?.some((id) => !memberIds || memberIds.includes(id)) && (
        <p className="text-sm text-muted-foreground">
          Salary history supplies estimated payroll where tax records are
          missing. Check the pay and pension assumptions against your payslips.
        </p>
      )}
      {view.relationship && (
        <CoupleTaxContext
          key={JSON.stringify(view.relationship)}
          relationship={view.relationship}
        />
      )}
      {memberIds && count < memberIds.length && (
        <p className="text-sm text-muted-foreground">
          {view.relationship
            ? "Add tax inputs for both people to see a combined estimate."
            : "Add tax inputs to see this person's estimate."}
        </p>
      )}
    </>
  );
}
