"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useMemo } from "react";
import { ownershipLabel } from "@/app/_projects/personal-finance-app/domain";
import { AccountDetailSheet } from "./account-detail-sheet";
import { AccountHistoryImportDrawer } from "./account-history-import-drawer";
import { AccountsTable } from "./accounts-table";
import { AddAccountDrawer } from "./add-account-drawer";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { InvestmentPerformance } from "./investment-performance";
import { LogBalanceDrawer } from "./log-balance-drawer";
import { RecordTransferDrawer } from "./record-transfer-drawer";

const ACCOUNTS_PATH = "/assettracker/accounts";
const select = selectAssetTrackerFields(
  "accountDetails",
  "baseCurrency",
  "investmentPerformance",
  "household",
  "householdAccounts",
);

export function AccountsRoute() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    accountDetails,
    household,
    householdAccounts,
    investmentPerformance,
    baseCurrency,
  } = useAssetTracker(select);
  const performance = useMemo(
    () => investmentPerformance(),
    [investmentPerformance],
  );
  const ownerLabels = Object.fromEntries(
    householdAccounts.map((account) => [
      account.id,
      ownershipLabel(account.ownership, household.members),
    ]),
  );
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
      {requestedUnknownAccount && (
        <UnknownAccount onDismiss={closeAccountDetail} />
      )}

      {accountDetails.length === 0 ? (
        <EmptyAccounts />
      ) : (
        <AccountsTable
          accounts={accountDetails}
          ownerLabels={ownerLabels}
          initialShowClosed={selectedAccount?.isOpen === false}
        />
      )}

      <InvestmentPerformance series={performance} currency={baseCurrency} />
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
