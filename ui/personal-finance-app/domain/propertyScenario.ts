import type { HouseholdPlan, RecordedProperty } from "finance-portfolio";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import type { PropertyProfile } from "personal-finance-contracts/property";
import type { AccountDetailView } from "./assetTrackerViews";
import type { Household, Ownership } from "./household";
import { ukProperty } from "./recordedProperties";

type PropertyTracker = {
  accountDetails: readonly AccountDetailView[];
  household: Household;
  householdAccounts: readonly {
    id: string;
    ownership: Ownership;
    linkedAccountId?: string;
  }[];
  baseCurrency: string;
  employmentPayReferences?: readonly {
    id: string;
    annualGrossSalary?: number | null;
    annualRecordedGrossPay?: number | null;
    annualEmployeePension?: number | null;
    pensionMethod?: string | null;
  }[];
};
export function landlordIncome(
  pay:
    | NonNullable<PropertyTracker["employmentPayReferences"]>[number]
    | undefined,
) {
  const gross = pay?.annualGrossSalary ?? pay?.annualRecordedGrossPay ?? 0;
  const deduction =
    pay?.pensionMethod === "salarySacrifice" || pay?.pensionMethod === "netPay"
      ? (pay.annualEmployeePension ?? 0)
      : 0;
  return Math.max(0, gross - deduction);
}
const month = (date: string) => date.slice(0, 7);
function ownership(t: PropertyTracker, id: string) {
  const owner = t.householdAccounts.find((a) => a.id === id)?.ownership;
  const scope = t.household.activeScope;
  if (!owner) throw new Error("Set the owner of this property in Settings.");
  const shares =
    owner.kind === "personal"
      ? [{ memberId: owner.memberId, share: 1 }]
      : owner.shares;
  const selected = shares.filter(
    (o) => scope.kind === "household" || o.memberId === scope.memberId,
  );
  const share = selected.reduce((sum, o) => sum + o.share, 0);
  if (!share) throw new Error("Check the selected property owner.");
  const owners = selected.map((o) => ({
    memberId: o.memberId,
    share: (o.share * 100) / share,
    laterIncome: 0,
    income: landlordIncome(
      t.employmentPayReferences?.find((p) => p.id === o.memberId),
    ),
  }));
  return { share, owners };
}
function mortgageLink(t: PropertyTracker, a: AccountDetailView) {
  return (
    a.linkedAccountId ??
    t.householdAccounts.find((h) => h.id === a.id)?.linkedAccountId
  );
}
export function linkedPropertyMortgages(
  t: PropertyTracker,
  plan: HouseholdPlan,
  id: string,
) {
  return t.accountDetails
    .filter(
      (account) =>
        account.assetType === "mortgage" &&
        account.isOpen &&
        mortgageLink(t, account) === id &&
        plan.accounts.some((candidate) => candidate.id === account.id),
    )
    .map((account) => account.id);
}
function property(
  t: PropertyTracker,
  plan: HouseholdPlan,
  id: string,
  profile: PropertyProfile,
): RecordedProperty {
  const { share, owners } = ownership(t, id);
  const cash = (key?: string) =>
    plan.accounts.find(
      (a) => a.id === key && a.kind === "cash" && a.accessibleFrom,
    )?.id;
  return {
    id,
    share,
    owners,
    history: profile.history,
    basis: (profile.purchasePrice + profile.allowableCosts) * share,
    mortgageIds: linkedPropertyMortgages(t, plan, id),
    receiptId: cash(profile.receiptId),
    expenseId: cash(profile.expenseId),
  };
}
export function linkProperties(
  t: PropertyTracker,
  plan: HouseholdPlan,
  scenario: Pick<HouseholdScenario, "events" | "propertyChanges">,
) {
  const changes = scenario.propertyChanges;
  for (const move of scenario.events ?? [])
    if (move.kind === "move" && !move.retain)
      checkLoans(t, plan, move.propertyId);
  if (t.baseCurrency !== "GBP") return plan;
  const properties = plan.accounts.flatMap((a) => {
    if (a.kind !== "property") return [];
    const profile = t.accountDetails.find(
      (d) => d.id === a.id,
    )?.propertyProfile;
    if (!profile || !ukProperty(profile.country)) return [];
    if (
      plan.periods?.some((period) =>
        period.flows.some(
          (f) => f.housingRelease?.sourcePropertyAccountId === a.id,
        ),
      )
    ) {
      if (changes?.some((c) => c.propertyId === a.id))
        throw new Error(
          "Turn off home equity release before modelling changes of use or a sale on this timeline.",
        );
      return [];
    }
    if (changes?.some((c) => c.propertyId === a.id && c.use === "sell"))
      checkLoans(t, plan, a.id);
    return [property(t, plan, a.id, profile)];
  });
  return properties.length ? { ...plan, properties } : plan;
}
function checkLoans(t: PropertyTracker, plan: HouseholdPlan, id: string) {
  for (const loan of t.accountDetails) {
    if (
      loan.assetType !== "mortgage" ||
      !loan.isOpen ||
      (loan.latestBalance != null && loan.latestBalance >= 0)
    )
      continue;
    const linked = mortgageLink(t, loan);
    if (!linked)
      throw new Error("Link each mortgage to its property before selling.");
    if (linked === id && !plan.accounts.some((a) => a.id === loan.id))
      throw new Error(
        "Add a mortgage balance in the plan currency before selling.",
      );
  }
}
function revisedProperty(p: RecordedProperty, s: HouseholdScenario) {
  const owners = p.owners.map((o) => {
    const person = s.members.find((m) => m.memberId === o.memberId);
    const override = s.rental?.owners.find((m) => m.memberId === o.memberId);
    return {
      ...o,
      income: override?.income ?? o.income,
      laterIncome:
        override?.laterIncome ?? (person?.monthlyLaterIncome ?? 0) * 12,
      laterIncomeDate: override ? undefined : person?.laterIncomeDate,
    };
  });
  const changes =
    s.propertyChanges
      ?.filter((c) => c.propertyId === p.id)
      .sort((a, b) => a.date.localeCompare(b.date)) ?? [];
  const first = changes[0];
  if (!first) return { ...p, owners };
  const history = p.history.filter((h) => month(h.date) < month(first.date));
  for (const c of changes) {
    if (c.use === "sell")
      return {
        ...p,
        history,
        owners,
        sale: { date: c.date, fees: c.saleFees },
      };
    history.push({ ...c, use: c.use });
  }
  return { ...p, history, owners };
}

function validateChanges(plan: HouseholdPlan, s: HouseholdScenario) {
  for (const c of s.propertyChanges ?? []) {
    if (!plan.properties?.some((p) => p.id === c.propertyId))
      throw new Error(
        "Save the UK property’s purchase and use history in Accounts first.",
      );
    if (c.use === "sell" && month(c.date) <= month(plan.startDate))
      throw new Error(
        "Schedule property sales after the opening balances or remove the saved sale.",
      );
    if (
      month(c.date) > month(plan.startDate) &&
      plan.periods &&
      !plan.periods.some((p) => month(p.date) === month(c.date))
    )
      throw new Error(
        "Choose a property change month with a forecast statement.",
      );
  }
}

export function applyPropertyChanges(
  plan: HouseholdPlan,
  s: HouseholdScenario,
): HouseholdPlan {
  validateChanges(plan, s);
  if (!plan.properties?.length) return plan;
  const properties = plan.properties.map((p) => revisedProperty(p, s));
  const sales = new Map<string, string>();
  for (const p of properties) {
    if (!p.sale) continue;
    for (const id of p.mortgageIds) sales.set(id, month(p.sale.date));
  }
  if (!sales.size) return { ...plan, properties };
  function keep(debtId: string | undefined, date: string) {
    const sold = debtId && sales.get(debtId);
    return !sold || month(date) <= sold;
  }
  const flows = plan.flows.filter((f) => keep(f.debtId, f.date));
  const periods = plan.periods?.map((period) => ({
    ...period,
    flows: period.flows.filter((f) => keep(f.debtId, period.date)),
  }));
  return { ...plan, properties, flows, periods };
}
