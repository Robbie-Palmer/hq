"use client";

import { useMachine } from "@xstate/react";
import type { HistoryReview } from "finance-imports";
import { FileSpreadsheetIcon } from "lucide-react";
import { type ChangeEvent, type SubmitEvent, useMemo, useState } from "react";
import {
  type CapitalFlowKind,
  type ContributionHistoryFormat,
  equalSharedOwnership,
  formatAssetTrackerError,
  type HouseholdMember,
  type Ownership,
  ownershipLabel,
  type PastedHistoryResult,
  personalOwnership,
  toCapitalFlowRows,
} from "@/app/_projects/personal-finance-app/domain";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import { BalanceMapping } from "./account-columns";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { HistoryLayoutFields } from "./history-layout-fields";
import {
  createSpreadsheetImportTrace,
  createSubmitSpreadsheetImportActor,
  type SpreadsheetImportEvent,
  type SpreadsheetImportRequest,
  type SpreadsheetImportTraceEntry,
  spreadsheetImportMachine,
} from "./spreadsheet-import-machine";

type SpreadsheetImportKind = "matrix" | "balances" | "capitalFlows" | "income";

const EMPTY_RESULT: PastedHistoryResult = { rows: [], issues: [] };
function ownerSelectionFor(
  ownership: Ownership | undefined,
  fallbackMemberId: string,
): string {
  if (ownership?.kind === "shared") return "shared";
  return `member:${ownership?.memberId ?? fallbackMemberId}`;
}

function ownershipForSelection(
  selection: string,
  members: readonly HouseholdMember[],
): Ownership {
  return selection === "shared"
    ? equalSharedOwnership(members)
    : personalOwnership(selection.slice(7));
}

function spreadsheetImportRequest(input: {
  accountId: string;
  capitalKind: CapitalFlowKind;
  contributionFormat: ContributionHistoryFormat;
  kind: Exclude<SpreadsheetImportKind, "matrix">;
  ownership: Ownership;
  rows: PastedHistoryResult["rows"];
}): SpreadsheetImportRequest {
  if (input.kind === "income") {
    return {
      kind: input.kind,
      ownership: input.ownership,
      rows: input.rows,
    };
  }
  if (input.kind === "balances") {
    return {
      kind: input.kind,
      accountId: input.accountId,
      ownership: input.ownership,
      rows: input.rows,
    };
  }
  return {
    kind: input.kind,
    accountId: input.accountId,
    capitalKind: input.capitalKind,
    contributionFormat: input.contributionFormat,
    ownership: input.ownership,
    rows: input.rows,
  };
}

function reportSpreadsheetImportTrace(entry: SpreadsheetImportTraceEntry) {
  if (process.env.NODE_ENV !== "development") return;
  if (entry.kind === "transition") {
    console.debug(
      `[SpreadsheetImport] ${entry.event} -> ${entry.state ?? "unknown"}`,
    );
  }
}

function drawerVisibilityEvent(open: boolean): { type: "OPEN" | "CLOSE" } {
  return { type: open ? "OPEN" : "CLOSE" };
}

async function runSpreadsheetImport(
  request: Exclude<SpreadsheetImportRequest, { kind: "matrix" }>,
  importAccountHistory: ReturnType<
    typeof useAssetTracker
  >["importAccountHistory"],
  importIncomeHistory: ReturnType<
    typeof useAssetTracker
  >["importIncomeHistory"],
) {
  if (request.kind === "income") {
    await importIncomeHistory({
      income: request.rows.map(({ date, value }) => ({ date, amount: value })),
      ownership: request.ownership,
    });
    return;
  }

  if (request.kind === "balances") {
    await importAccountHistory({
      accountId: request.accountId,
      balances: request.rows,
      capitalFlows: [],
      capitalFlowKind: "personalSaving",
      replaceCapitalFlows: false,
      ownership: request.ownership,
    });
    return;
  }

  await importAccountHistory({
    accountId: request.accountId,
    balances: [],
    capitalFlows: toCapitalFlowRows(request.rows, request.contributionFormat),
    capitalFlowKind: request.capitalKind,
    replaceCapitalFlows: request.contributionFormat === "cumulative",
    ownership: request.ownership,
  });
}

function chooseSpreadsheetFile(
  event: ChangeEvent<HTMLInputElement>,
  send: (event: SpreadsheetImportEvent) => void,
) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (file) send({ type: "FILE.CHOSEN", file });
}

function pastedCells(source: string): SpreadsheetImportEvent {
  return {
    type: "FILE.CHOSEN",
    file: {
      name: "Clipboard.tsv",
      size: new Blob([source]).size,
      text: async () => source,
    },
  };
}

type SourceControls = Readonly<{
  send: (event: SpreadsheetImportEvent) => void;
  submitting: boolean;
}>;

function PasteCells({ send, submitting }: SourceControls) {
  return (
    <label className="block text-sm font-medium">
      <span>Or paste cells</span>
      <textarea
        className="mt-1 block w-full rounded-md border bg-transparent p-2 text-xs"
        rows={2}
        onChange={(event) => {
          event.currentTarget.value = "";
        }}
        disabled={submitting}
        placeholder="Paste a range from Excel or Google Sheets"
        onPaste={(e) => {
          e.preventDefault();
          send(pastedCells(e.clipboardData.getData("text/plain")));
        }}
      />
    </label>
  );
}

function ReuseSheet({
  previous,
  send,
}: Readonly<{ previous: HistoryReview; send: SourceControls["send"] }>) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => send({ type: "FILE.REUSED", review: previous })}
    >
      Reuse {previous.fileName}
    </Button>
  );
}
function SpreadsheetSource({
  review,
  previous,
  multiple,
  send,
  submitting,
}: SourceControls &
  Readonly<{
    review: HistoryReview | null;
    previous?: HistoryReview;
    multiple: boolean;
  }>) {
  return (
    <div className="space-y-1.5">
      <label htmlFor="spreadsheet-import-file" className="text-sm font-medium">
        CSV, TSV or Excel file
      </label>
      <Input
        id="spreadsheet-import-file"
        type="file"
        accept=".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disabled={submitting}
        onChange={(event) => chooseSpreadsheetFile(event, send)}
      />
      <PasteCells send={send} submitting={submitting} />
      {previous && <ReuseSheet previous={previous} send={send} />}
      {review && (
        <p className="text-xs text-muted-foreground">
          Reviewing {review.fileName}
        </p>
      )}
      {review?.layout && (
        <fieldset disabled={submitting}>
          <HistoryLayoutFields
            multiple={multiple}
            layout={review.layout}
            change={(layout) => send({ type: "LAYOUT.CHANGED", layout })}
          />
          {!multiple &&
            review.result.rows.length === 0 &&
            review.result.issues.length === 0 && (
              <output className="mt-2 block text-sm">
                No rows selected. Choose distinct dates and values, then check
                the filter and range.
              </output>
            )}
        </fieldset>
      )}
    </div>
  );
}

function spreadsheetImportButtonLabel(rowCount: number) {
  if (rowCount === 1) return "Import 1 row";
  return rowCount > 0 ? `Import ${rowCount} rows` : "Import reviewed rows";
}

function incomeImportIssue(owner: Ownership, result: PastedHistoryResult) {
  if (owner.kind === "shared") return "Select one person for income.";
  if (result.rows.some((row) => row.value < 0))
    return "Income cannot be negative.";
  return null;
}

function incomeReplacementCopy(kind: SpreadsheetImportKind, rowCount: number) {
  return kind === "income" && rowCount > 0
    ? " Only matching dates for this person are updated. Other dates and people are kept."
    : "";
}

function importConfirmation(
  kind: SpreadsheetImportKind,
  format: ContributionHistoryFormat,
  review: HistoryReview | null,
) {
  const layout = review?.layout;
  const warnings: string[] = [];
  if (layout?.sheets[layout.sheet]?.groupedAmounts) {
    warnings.push("Treat commas as thousands separators in a single amount.");
  }
  if (kind === "capitalFlows" && format === "cumulative") {
    warnings.push(
      "Replace all contributions for the selected account and capital source, including dates outside this review. The first total is measured from zero.",
    );
  }
  return warnings.join(" ");
}

function ImportConsent({
  message,
  checked,
  disabled,
  onConfirm,
}: Readonly<{
  message: string;
  checked: boolean;
  disabled: boolean;
  onConfirm: (checked: boolean) => void;
}>) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        required
        disabled={disabled}
        checked={checked}
        onChange={(event) => onConfirm(event.target.checked)}
      />
      <span>{message}</span>
    </label>
  );
}

function SpreadsheetReview({
  result,
}: Readonly<{ result: PastedHistoryResult }>) {
  if (result.issues.length > 0) {
    return (
      <div className="space-y-2" aria-live="polite">
        <p className="text-sm font-medium text-destructive">
          {`Fix ${result.issues.length} invalid ${result.issues.length === 1 ? "row" : "rows"} in the spreadsheet, then choose the corrected file or paste the cells again.`}
        </p>
        <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-destructive/30 p-2 text-xs">
          {result.issues.map((issue) => (
            <li key={`${issue.line}-${issue.message}`}>
              <span className="font-medium text-destructive">
                Line {issue.line}: {issue.message}
              </span>
              {issue.source != null && (
                <code className="mt-0.5 block whitespace-pre-wrap break-all text-muted-foreground">
                  {issue.source}
                </code>
              )}
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (result.rows.length === 0) return null;

  const previewRows = result.rows.slice(0, 5);
  return (
    <div className="space-y-2" aria-live="polite">
      <p className="text-sm font-medium">
        Review {result.rows.length} {result.rows.length === 1 ? "row" : "rows"}
      </p>
      <div className="overflow-hidden rounded-md border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                Date
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                Value
              </th>
            </tr>
          </thead>
          <tbody>
            {previewRows.map((row) => (
              <tr key={row.date} className="border-t">
                <td className="px-3 py-2 font-mono text-xs">{row.date}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {row.value.toLocaleString("en-GB")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {result.rows.length > previewRows.length && (
        <p className="text-xs text-muted-foreground">
          Showing the first {previewRows.length} rows. All {result.rows.length}
          rows will be imported.
        </p>
      )}
    </div>
  );
}

const selectSpreadsheetImportDrawer = selectAssetTrackerFields(
  "household",
  "householdAccounts",
  "mergeAccountBalances",
  "importAccountHistory",
  "importIncomeHistory",
);

function ImportFooter({
  multiple,
  error,
  kind,
  result,
  confirmation,
  confirmed,
  setConfirmed,
  submitting,
  canImport,
}: Readonly<{
  multiple: boolean;
  error: string | null;
  kind: SpreadsheetImportKind;
  result: PastedHistoryResult;
  confirmation: string;
  confirmed: boolean;
  setConfirmed: (checked: boolean) => void;
  submitting: boolean;
  canImport: boolean;
}>) {
  return (
    <div className="shrink-0 space-y-2 border-t bg-background p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {error && <p className="text-sm text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">
        Nothing changes until you confirm this review.
        {incomeReplacementCopy(kind, result.rows.length)}
      </p>
      {!multiple &&
        confirmation.length > 0 &&
        result.rows.length > 0 &&
        result.issues.length === 0 && (
          <ImportConsent
            message={confirmation}
            checked={confirmed}
            disabled={submitting}
            onConfirm={setConfirmed}
          />
        )}
      <div className="flex gap-2">
        {!multiple && (
          <Button type="submit" disabled={submitting || !canImport}>
            {spreadsheetImportButtonLabel(result.rows.length)}
          </Button>
        )}
        <DrawerClose asChild>
          <Button type="button" variant="outline" disabled={submitting}>
            Cancel
          </Button>
        </DrawerClose>
      </div>
    </div>
  );
}

function ImportOwner({
  ownerSelection,
  setOwnerSelection,
  household,
  multiple,
  income,
  selectedOwnership,
  submitting,
}: Readonly<{
  ownerSelection: string;
  setOwnerSelection: (owner: string) => void;
  household: ReturnType<typeof useAssetTracker>["household"];
  multiple: boolean;
  income: boolean;
  selectedOwnership: Ownership;
  submitting: boolean;
}>) {
  return (
    <div className="space-y-1.5">
      <label htmlFor="spreadsheet-import-owner" className="text-sm font-medium">
        Owned by
      </label>
      <select
        id="spreadsheet-import-owner"
        disabled={submitting}
        value={ownerSelection}
        onChange={(event) => setOwnerSelection(event.target.value)}
        className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-11 w-full rounded-md border px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
      >
        {household.members.map((member) => (
          <option key={member.id} value={`member:${member.id}`}>
            {member.displayName}
          </option>
        ))}
        {household.members.length > 1 && (
          <option value="shared" disabled={income}>
            {multiple ? "Shared accounts" : "Shared equally"}
          </option>
        )}
      </select>
      {income && (
        <p className="text-xs text-muted-foreground">
          Use net pay for matching period ends. Exclude pay already in a
          household total.
        </p>
      )}
      {!(income && ownerSelection === "shared") && (
        <p className="text-xs text-muted-foreground">
          The review and imported rows will use{" "}
          {multiple && ownerSelection === "shared"
            ? "the saved ownership split"
            : ownershipLabel(selectedOwnership, household.members)}
          .
        </p>
      )}
    </div>
  );
}

export function SpreadsheetImportDrawer() {
  const {
    household,
    householdAccounts,
    mergeAccountBalances,
    importAccountHistory,
    importIncomeHistory,
  } = useAssetTracker(selectSpreadsheetImportDrawer);
  const [kind, setKind] = useState<SpreadsheetImportKind>("balances");
  const [accountId, setAccountId] = useState(householdAccounts[0]?.id ?? "");
  const initialOwnership = householdAccounts[0]?.ownership;
  const [ownerSelection, setOwnerSelection] = useState(
    ownerSelectionFor(initialOwnership, household.members[0]?.id ?? ""),
  );
  const [contributionFormat, setContributionFormat] =
    useState<ContributionHistoryFormat>("cumulative");
  const [capitalKind, setCapitalKind] =
    useState<CapitalFlowKind>("personalSaving");
  const [confirmed, setConfirmed] = useState(false);
  const [previous, setPrevious] = useState<HistoryReview>();
  const multiple = kind === "matrix";
  const needsAccount = !multiple && kind !== "income";
  const selectedOwnership = ownershipForSelection(
    ownerSelection,
    household.members,
  );
  const machine = useMemo(
    () =>
      spreadsheetImportMachine.provide({
        actors: {
          submitSpreadsheetImport: createSubmitSpreadsheetImportActor(
            (request) =>
              request.kind === "matrix"
                ? mergeAccountBalances(request.batch)
                : runSpreadsheetImport(
                    request,
                    importAccountHistory,
                    importIncomeHistory,
                  ),
            formatAssetTrackerError,
          ),
        },
      }),
    [importAccountHistory, importIncomeHistory, mergeAccountBalances],
  );
  const trace = useMemo(
    () => createSpreadsheetImportTrace(reportSpreadsheetImportTrace),
    [],
  );
  const [snapshot, send] = useMachine(machine, { inspect: trace.inspect });
  const open = snapshot.matches("open");
  const layout = snapshot.context.review?.layout;
  const result = snapshot.context.review?.result ?? EMPTY_RESULT;
  const error = snapshot.context.error;
  const submitting = snapshot.matches({ open: "submitting" });
  const confirmation = importConfirmation(
    kind,
    contributionFormat,
    snapshot.context.review,
  );
  const incomeIssue =
    kind === "income" ? incomeImportIssue(selectedOwnership, result) : null;
  const canImport =
    !incomeIssue &&
    (!confirmation || confirmed) &&
    result.rows.length > 0 &&
    result.issues.length === 0 &&
    (!needsAccount || accountId !== "");

  function submit(request: SpreadsheetImportRequest) {
    if (layout && snapshot.context.review) {
      const next = { ...layout, value: -1, match: "" };
      setPrevious({
        fileName: snapshot.context.review.fileName,
        layout: next,
        result: EMPTY_RESULT,
      });
    }
    setConfirmed(false);
    send({ type: "SUBMIT.REQUESTED", request });
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (multiple || !canImport) return;

    const request = spreadsheetImportRequest({
      accountId,
      capitalKind,
      contributionFormat,
      kind,
      ownership: selectedOwnership,
      rows: result.rows,
    });
    submit(request);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (submitting && !nextOpen) return;
    setConfirmed(false);
    send(drawerVisibilityEvent(nextOpen));
  }

  return (
    <Drawer open={open} onOpenChange={handleOpenChange}>
      <DrawerTrigger asChild>
        <Button variant="outline">
          <FileSpreadsheetIcon />
          Import spreadsheet
        </Button>
      </DrawerTrigger>
      <DrawerContent className="h-[92dvh] max-h-[92dvh] overflow-hidden">
        <DrawerHeader className="mx-auto w-full max-w-2xl shrink-0">
          <DrawerTitle>Import spreadsheet history</DrawerTitle>
          <DrawerDescription>
            Choose a file or paste cells, then select the dates and values to
            import.
          </DrawerDescription>
        </DrawerHeader>
        <form
          aria-label="Import spreadsheet history"
          onSubmit={handleSubmit}
          className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col overflow-hidden"
        >
          <div
            className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain p-4"
            onChangeCapture={() => setConfirmed(false)}
            onPasteCapture={() => setConfirmed(false)}
          >
            <div className="rounded-md border bg-muted/30 p-3">
              <p className="text-sm font-medium">Your file stays private</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Asset Tracker reads it in this browser. It is not uploaded or
                sent to a server.
              </p>
            </div>

            <ImportOwner
              {...{
                ownerSelection,
                setOwnerSelection,
                household,
                multiple,
                income: kind === "income",
                selectedOwnership,
                submitting,
              }}
            />
            <div className="space-y-1.5">
              <label
                htmlFor="spreadsheet-import-kind"
                className="text-sm font-medium"
              >
                Import as
              </label>
              <select
                id="spreadsheet-import-kind"
                disabled={submitting}
                value={kind}
                onChange={(event) =>
                  setKind(event.target.value as SpreadsheetImportKind)
                }
                className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
              >
                <option value="balances">Account market values</option>
                <option value="matrix">Multiple account balances</option>
                <option value="capitalFlows">
                  Account contributed capital
                </option>
                <option value="income">Income by person</option>
              </select>
            </div>

            <SpreadsheetSource
              review={snapshot.context.review}
              previous={
                snapshot.matches({ open: "awaitingFile" })
                  ? previous
                  : undefined
              }
              multiple={multiple}
              send={send}
              submitting={submitting}
            />
            {multiple && layout && (
              <BalanceMapping
                key={JSON.stringify([
                  ownerSelection,
                  layout.sheet,
                  layout.across,
                  layout.start,
                  layout.header,
                  layout.date,
                  layout.group,
                  layout.match,
                ])}
                layout={layout}
                owner={ownerSelection}
                disabled={submitting}
                submit={(batch) => submit({ kind: "matrix", batch })}
              />
            )}
            {needsAccount && (
              <div className="space-y-1.5">
                <label
                  htmlFor="spreadsheet-import-account"
                  className="text-sm font-medium"
                >
                  Account
                </label>
                <select
                  id="spreadsheet-import-account"
                  value={accountId}
                  onChange={(event) => {
                    const nextAccountId = event.target.value;
                    setAccountId(nextAccountId);
                    const account = householdAccounts.find(
                      ({ id }) => id === nextAccountId,
                    );
                    setOwnerSelection(
                      ownerSelectionFor(
                        account?.ownership,
                        household.members[0]?.id ?? "",
                      ),
                    );
                  }}
                  className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
                  required
                >
                  {householdAccounts.length === 0 && (
                    <option value="">Create an account before importing</option>
                  )}
                  {householdAccounts.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name} · {account.provider}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {kind === "capitalFlows" && (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label
                    htmlFor="spreadsheet-contribution-format"
                    className="text-sm font-medium"
                  >
                    Spreadsheet values
                  </label>
                  <select
                    id="spreadsheet-contribution-format"
                    value={contributionFormat}
                    onChange={(event) =>
                      setContributionFormat(
                        event.target.value as ContributionHistoryFormat,
                      )
                    }
                    className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
                  >
                    <option value="cumulative">
                      Total contributed to date
                    </option>
                    <option value="changes">
                      Deposit or withdrawal per row
                    </option>
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label
                    htmlFor="spreadsheet-capital-kind"
                    className="text-sm font-medium"
                  >
                    Capital source
                  </label>
                  <select
                    id="spreadsheet-capital-kind"
                    value={capitalKind}
                    onChange={(event) =>
                      setCapitalKind(event.target.value as CapitalFlowKind)
                    }
                    className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-9 w-full rounded-md border px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
                  >
                    <option value="personalSaving">
                      Entered income or cash
                    </option>
                    <option value="debtPrincipal">Debt principal</option>
                    <option value="external">Outside entered income</option>
                  </select>
                </div>
              </div>
            )}

            {!multiple && <SpreadsheetReview result={result} />}
          </div>

          <ImportFooter
            {...{
              multiple,
              error: incomeIssue ?? error,
              kind,
              result,
              confirmation,
              confirmed,
              setConfirmed,
              submitting,
              canImport,
            }}
          />
        </form>
      </DrawerContent>
    </Drawer>
  );
}
