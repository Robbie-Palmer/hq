"use client";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@hq/ui/tabs";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { ownershipLabel } from "@/personal-finance-app/domain";
import { formatTotalBalances } from "../lib";
import { AccountBalanceChart } from "./account-balance-chart";
import { AccountDetailSheet } from "./account-detail-sheet";
import { AccountHistoryImportDrawer } from "./account-history-import-drawer";
import { AccountsTable } from "./accounts-table";
import { AddAccountDrawer } from "./add-account-drawer";
import { AssetAllocationHistoryChart } from "./asset-allocation-history-chart";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { FundHistory } from "./fund-history";
import { HouseholdPositions } from "./household-positions";
import { InvestmentPerformance } from "./investment-performance";
import { LogBalanceDrawer } from "./log-balance-drawer";
import { PortfolioContributionChart } from "./portfolio-contribution-chart";
import { PortfolioExposure } from "./portfolio-exposure";
import { RecordTransferDrawer } from "./record-transfer-drawer";

const ACCOUNTS_PATH = "/assettracker/accounts";
const select = selectAssetTrackerFields(
  "accountDetails",
  "household",
  "householdAccounts",
  "positions",
);

type AccountsView = ReturnType<typeof select>;
const selectAnalysis = selectAssetTrackerFields(
  "baseCurrency",
  "contributionData",
  "investmentPerformance",
  "assetAllocationHistory",
  "diversification",
  "household",
);

function InvestmentReturns() {
  const { investmentPerformance, baseCurrency } =
    useAssetTracker(selectAnalysis);
  const series = useMemo(
    () => investmentPerformance(),
    [investmentPerformance],
  );
  return series.length ? (
    <InvestmentPerformance series={series} currency={baseCurrency} />
  ) : (
    <p className="text-sm text-muted-foreground">
      Record balances and cash flows to compare investment returns.
    </p>
  );
}

function AccountAnalysis({
  accounts,
}: Readonly<{ accounts: AccountsView["accountDetails"] }>) {
  const {
    baseCurrency,
    contributionData,
    assetAllocationHistory,
    diversification,
    household,
  } = useAssetTracker(selectAnalysis);
  return (
    <section
      aria-labelledby="account-analysis-heading"
      className="min-w-0 space-y-3"
    >
      <h2 id="account-analysis-heading" className="text-2xl font-semibold">
        Portfolio analysis
      </h2>
      <Tabs defaultValue="contributions" className="min-w-0 space-y-3">
        <TabsList aria-label="Portfolio charts" className="h-auto flex-wrap">
          <TabsTrigger value="contributions">Contributions</TabsTrigger>
          <TabsTrigger value="balances">Balances and allocation</TabsTrigger>
          <TabsTrigger value="returns">Investment returns</TabsTrigger>
          <TabsTrigger value="fund-history">Fund history</TabsTrigger>
          <TabsTrigger value="exposure">Diversification</TabsTrigger>
        </TabsList>
        <TabsContent value="contributions">
          <PortfolioContributionChart
            data={contributionData}
            currency={baseCurrency}
          />
        </TabsContent>
        <TabsContent value="balances" className="space-y-4">
          <AccountBalanceChart accounts={accounts} />
          <AssetAllocationHistoryChart data={assetAllocationHistory} />
        </TabsContent>
        <TabsContent value="returns">
          <InvestmentReturns />
        </TabsContent>
        <TabsContent value="fund-history">
          <FundHistory
            key={household.id}
            accounts={accounts}
            householdId={household.id}
          />
        </TabsContent>
        <TabsContent value="exposure">
          <PortfolioExposure
            householdId={household.id}
            data={diversification}
            currency={baseCurrency}
          />
        </TabsContent>
      </Tabs>
    </section>
  );
}

function ownerGroups({
  household,
  accountDetails,
  householdAccounts,
}: AccountsView) {
  const groups = new Map<string, AccountsView["accountDetails"]>();
  if (
    household.activeScope.kind !== "household" ||
    household.members.length < 2
  )
    return groups;
  const owners = new Map(
    householdAccounts.map(({ id, ownership }) => [id, ownership]),
  );
  for (const account of accountDetails) {
    const owner = owners.get(account.id);
    const key = owner?.kind === "personal" ? owner.memberId : "";
    const rows = groups.get(key) ?? [];
    rows.push(account);
    groups.set(key, rows);
  }
  return groups;
}

function AccountTables({
  view,
  selectedClosedId,
}: Readonly<{
  view: AccountsView;
  selectedClosedId?: string;
}>) {
  const { accountDetails, household, householdAccounts } = view;
  const ownerLabels = Object.fromEntries(
    householdAccounts.map((account) => [
      account.id,
      ownershipLabel(account.ownership, household.members),
    ]),
  );
  const groups = ownerGroups(view);
  if (groups.size < 2)
    return (
      <AccountsTable
        accounts={accountDetails}
        ownerLabels={ownerLabels}
        grouped={Boolean(view.positions?.length)}
        initialShowClosed={selectedClosedId !== undefined}
      />
    );
  return (
    <>
      {Array.from(groups, ([id, rows]) => {
        const member = household.members.find((m) => m.id === id);
        const heading = id
          ? (member?.displayName ?? "Unknown member")
          : "Shared accounts";
        return (
          <section key={id} className="space-y-2" aria-label={heading}>
            <h2 className="text-lg font-semibold">{heading}</h2>
            <AccountsTable
              accounts={rows}
              ownerLabels={ownerLabels}
              initialShowClosed={rows.some(
                (row) => row.id === selectedClosedId,
              )}
              grouped
            />
          </section>
        );
      })}
      <p className="flex flex-wrap justify-between gap-2 font-semibold">
        <span>
          {view.positions?.length
            ? "Open accounts subtotal"
            : "Household net worth"}
        </span>
        <span className="font-mono">
          {formatTotalBalances(accountDetails.filter((row) => row.isOpen))}
        </span>
      </p>
    </>
  );
}

export function AccountsRoute() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const view = useAssetTracker(select);
  const { accountDetails } = view;
  const requestedAccountId = searchParams.get("account");
  const selectedAccount =
    accountDetails.find((account) => account.id === requestedAccountId) ?? null;
  const requestedUnknownAccount =
    requestedAccountId !== null && selectedAccount === null;
  function closeAccountDetail() {
    router.replace(ACCOUNTS_PATH, { scroll: false });
  }

  return (
    <div className="space-y-8">
      <AccountsHeader />
      <HouseholdPositions />
      {requestedUnknownAccount && (
        <UnknownAccount onDismiss={closeAccountDetail} />
      )}

      {accountDetails.length === 0 ? (
        <EmptyAccounts />
      ) : (
        <>
          <AccountTables
            view={view}
            selectedClosedId={
              selectedAccount?.isOpen === false ? selectedAccount.id : undefined
            }
          />
          <AccountAnalysis accounts={accountDetails} />
        </>
      )}

      <AccountDetailSheet
        accountId={selectedAccount?.id ?? null}
        onClose={closeAccountDetail}
      />
    </div>
  );
}

function AccountsHeader() {
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div>
        <h1 className="mb-2 text-3xl font-bold sm:text-4xl">Accounts</h1>
        <p className="text-lg text-muted-foreground">
          Review assets and liabilities, record balances, and maintain each
          account's history and expected flows.
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <AccountHistoryImportDrawer />
        <LogBalanceDrawer />
        <RecordTransferDrawer />
        <AddAccountDrawer />
      </div>
    </div>
  );
}
function UnknownAccount({ onDismiss }: Readonly<{ onDismiss(): void }>) {
  return (
    <div
      role="alert"
      className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm"
    >
      <p className="font-medium">Account not found</p>
      <p className="mt-1 text-muted-foreground">
        The account in this URL is not available in the current browser.
      </p>
      <button
        type="button"
        className="mt-2 font-medium underline underline-offset-4"
        onClick={onDismiss}
      >
        Show all accounts
      </button>
    </div>
  );
}

function EmptyAccounts() {
  return (
    <div className="rounded-lg border border-dashed px-6 py-12 text-center">
      <h2 className="text-lg font-semibold">No accounts yet</h2>
      <p className="mt-2 text-sm text-muted-foreground">
        Add an account to start recording balances and money movement.
      </p>
      <div className="mt-4 flex justify-center">
        <AddAccountDrawer />
      </div>
    </div>
  );
}
