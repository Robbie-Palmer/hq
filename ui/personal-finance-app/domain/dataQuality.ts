import { addMonths, format, parseISO } from "date-fns";
import { Decimal, settle } from "finance-money";
import { DEFAULT_WITHDRAWAL_RATE } from "./assetTrackerData";
import type { AssetTrackerRepository } from "./assetTrackerRepository";
import {
  type Household,
  type HouseholdOwnershipIndex,
  incomeOwner,
  ownershipLabel,
  ownershipShare,
} from "./household";
import {
  type FiChange,
  financialIndependenceAccountIds,
  type PortfolioFinancialIndependence,
  projectFiPath,
} from "./portfolioReconciliation";
import type { PortfolioValuation } from "./portfolioValuation";
import { observationAgeDays } from "./valuation";

type Input = {
  repository: AssetTrackerRepository;
  household: Household;
  ownership: HouseholdOwnershipIndex;
  today: string;
  valuation: PortfolioValuation | null;
  fi: PortfolioFinancialIndependence;
};

function incomeCoverage({ today, repository, household, ownership }: Input) {
  const months = Array.from({ length: 12 }, (_, i) =>
    format(addMonths(parseISO(today), i - 12), "yyyy-MM"),
  );
  const scope = household.activeScope;
  return household.members
    .filter((m) => scope.kind === "household" || m.id === scope.memberId)
    .map((member) => {
      const dates = (
        repository.incomeContext?.receipts ?? repository.incomeHistory
      )
        .filter((row) => {
          if (row.date > today) return false;
          return (
            ownershipShare(
              incomeOwner({ household, ownership }, row),
              member.id,
            ) > 0
          );
        })
        .map((r) => r.date)
        .sort((a, b) => a.localeCompare(b));
      const seen = new Set(dates.map((day) => day.slice(0, 7)));
      return {
        id: member.id,
        name: member.displayName,
        last: dates.at(-1),
        missing: months.filter((m) => !seen.has(m)),
        birthMonthMissing: !member.birthMonth,
        pensionMissing: !member.statePension,
      };
    });
}

function balanceChecks({
  today,
  repository,
  household,
  ownership,
  valuation,
}: Input) {
  const included = new Set(
    financialIndependenceAccountIds(repository, valuation?.date ?? today),
  );
  const snapshots = new Map<string, string>();
  for (const row of repository.snapshots) {
    if (valuation && row.date > valuation.date) continue;
    if (row.date > (snapshots.get(row.accountId) ?? ""))
      snapshots.set(row.accountId, row.date);
  }
  const prices = new Map(
    repository.priceObservations.map((row) => [row.id, row.validAt]),
  );
  function observedDate(id: string) {
    const record = valuation?.byAccount.get(id);
    if (!record?.valuedFromHoldings)
      return record?.housingValue?.asOf ?? snapshots.get(id);
    return record.inputObservationIds
      .flatMap((key) => prices.get(key) ?? [])
      .sort((a, b) => a.localeCompare(b))[0];
  }
  return Array.from(repository.accounts.values())
    .filter((a) => !a.closedAt)
    .flatMap((account) => {
      const { id, name } = account;

      const record = valuation?.byAccount.get(id);
      const date = observedDate(id);
      const value = record?.value ?? null;
      const limit = account.assetType === "property" ? 365 : 90;
      const days = date ? observationAgeDays(date, today) : null;
      if (value !== null && days !== null && days >= 0 && days <= limit)
        return [];
      if (record?.valuedFromHoldings && !date && value === 0) return [];
      const owner = ownership.accounts[id];
      return [
        {
          id,
          name,
          owner: owner ? ownershipLabel(owner, household.members) : undefined,
          date,
          value,
          days,
          included: included.has(id),
          issues: [...new Set(record?.issues.map((issue) => issue.kind) ?? [])],
        },
      ];
    });
}

export function forecastReview(input: Input) {
  const { fi, repository, valuation, today } = input;
  const rate = repository.settings.withdrawalRate ?? DEFAULT_WITHDRAWAL_RATE;
  const spending = fi.mortgageCashFlow
    ? fi.annualExpenditureAfterMortgage
    : fi.annualCashFlowWhileMortgage;
  const periods = fi.periods
    .flatMap((p) => {
      const funding = p.propertyFunding ?? 0;
      if (p.currentExpenditure >= 0 && !funding) return [];
      return [
        {
          end: p.endDate,
          spending: p.currentExpenditure,
          funding,
          amount: Math.max(Math.abs(funding), -p.currentExpenditure),
        },
      ];
    })
    .sort((a, b) => b.amount - a.amount);
  const balances = balanceChecks(input);
  const canCompare =
    !!valuation &&
    fi.target != null &&
    fi.fiCapital != null &&
    rate > 0 &&
    !balances.some((b) => b.value == null) &&
    !!fi.projection.length;
  return {
    today,
    balances,
    periods,
    people: incomeCoverage(input),
    rate,
    spending,
    canCompare,
    project(change: FiChange) {
      if (!canCompare || !valuation) return null;
      const path = projectFiPath(repository, valuation.date, fi, change);
      return path.projection.length ? { date: path.projectedFiDate } : null;
    },
  };
}
export type ForecastReview = ReturnType<typeof forecastReview>;

export function rankCorrections(
  review: ForecastReview,
  percent: number,
  monthly: number,
) {
  const rows = review.balances.flatMap((row) => {
    if (!row.included || !row.value) return [];
    const amount = settle(new Decimal(row.value).times(100 + percent).div(100));
    return [
      {
        key: `account-${row.id}`,
        title: row.name,
        detail: [row.owner, row.date].filter(Boolean).join(" · "),
        gap: settle(row.value - amount),
        href: `/assettracker/accounts?account=${encodeURIComponent(row.id)}`,
        change: { kind: "balance" as const, accountId: row.id, amount },
      },
    ];
  });
  const spending = review.spending;
  const budget =
    spending != null &&
    review.rate > 0 &&
    review.rate <= 1 &&
    spending + monthly * 12 > 0
      ? [
          {
            key: "budget",
            title: "Ongoing spending",
            detail: "Per month, before mortgage payments",
            gap: settle((monthly * 12) / review.rate),
            href: "/assettracker/cash-flow#spending",
            change: { kind: "spending" as const, monthly },
          },
        ]
      : [];
  return [...rows, ...budget].sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
}
