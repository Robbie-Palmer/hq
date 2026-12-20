import {
  amendCell,
  type BalanceImport,
  type BalanceShare,
  balanceColumns,
  checkSheetTotals,
  type HistoryLayout,
  pastedPaydays,
  previewPaydays,
  reviewBalances,
  suggestAccounts,
  suggestLayout,
  wholeBalance,
} from "finance-imports";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type {
  balanceImportSource,
  ReviewedBalances,
} from "../domain/balanceImport";
import type { Household } from "../domain/household";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { selection } from "./history-layout-fields";

const decimal = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
function PaydayRows({
  rows,
}: Readonly<{ rows: NonNullable<ReturnType<typeof previewPaydays>> }>) {
  return (
    <div className="mt-2 max-h-52 space-y-2 overflow-y-auto" aria-live="polite">
      {rows.map((r) => (
        <div key={r.date} className="border-t pt-2 text-xs tabular-nums">
          <div>
            {r.date} · Net pay {decimal.format(r.value)} · Spending{" "}
            {r.expenditure == null ? "—" : decimal.format(r.expenditure)}
          </div>
          {r.delta == null ? (
            <span className="text-muted-foreground">Missing observations</span>
          ) : (
            <span
              className={
                r.matched
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-amber-700 dark:text-amber-400"
              }
            >
              {r.matched ? "Matches" : "Check"} · {r.from} to {r.to} · Cash drop{" "}
              {decimal.format(r.delta)}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
function PayCheck({ layout }: Readonly<{ layout: HistoryLayout }>) {
  const [source, setSource] = useState("");
  const [sheet, setSheet] = useState(-1);
  const rows = useMemo(() => {
    try {
      const pay =
        sheet < 0 ? pastedPaydays(source) : suggestLayout(layout.sheets, sheet);
      return previewPaydays(layout, pay);
    } catch {
      return;
    }
  }, [layout, source, sheet]);
  return (
    <details className="rounded-md border p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Check spending between paydays
      </summary>
      <p className="my-2 text-xs text-muted-foreground">
        Compare spending with the last two Total Cash entries before each
        payday. Transfers can affect the result. This check saves no data.
      </p>
      {layout.sheets.length > 1 && (
        <select
          aria-label="Pay worksheet"
          className={selection}
          value={sheet}
          onChange={(e) => setSheet(Number(e.target.value))}
        >
          <option value={-1}>Paste pay history</option>
          {layout.sheets.map((s, i) => (
            <option key={s.sheet} value={i}>
              {s.sheet}
            </option>
          ))}
        </select>
      )}
      {sheet < 0 && (
        <textarea
          className="mt-2 block w-full rounded-md border bg-background p-2 text-xs"
          aria-label="Pay history for comparison"
          placeholder="Paste Date, Net pay and Expenditure with headings"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        />
      )}
      {(source || sheet >= 0) && !rows && (
        <p role="alert">
          Check the dates, numbers and headings. Use Total Cash on the balance
          sheet and Date, Net pay and Expenditure on the pay sheet.
        </p>
      )}
      {rows && <PaydayRows rows={rows} />}
    </details>
  );
}

type SharedSource = {
  household: Household;
  memberShare: ReturnType<typeof balanceImportSource>["memberShare"];
};

function balanceShares(
  shared: SharedSource | undefined,
  source: string,
): BalanceShare | undefined {
  if (!shared) return;
  if (source === "full") return () => 1;
  const memberId = source.slice("member:".length);
  return (id, date) =>
    memberId ? shared.memberShare(id, date, memberId) : undefined;
}

function SharedFields({
  shared,
  source,
  change,
}: Readonly<{
  shared: SharedSource;
  source: string;
  change: (value: string) => void;
}>) {
  return (
    <label className="grid gap-1 text-sm">
      <span>Shared values in this sheet</span>
      <select
        className={selection}
        aria-label="Shared values in this sheet"
        value={source}
        onChange={(e) => change(e.target.value)}
      >
        <option value="">Choose the balance type</option>
        <option value="full">Whole account balance</option>
        {shared.household.members.map((m) => (
          <option value={`member:${m.id}`} key={m.id}>
            {m.displayName}’s share only
          </option>
        ))}
      </select>
      <span className="text-xs text-muted-foreground">
        Each recorded date uses its saved ownership split. New dates use the
        current account split. Import a joint account once.
      </span>
    </label>
  );
}

function WholeAmount({
  share,
  value,
}: Readonly<{ share?: number; value?: number }>) {
  if (!share || share === 1 || value == null) return null;
  return (
    <span className="block font-medium">
      {decimal.format(share * 100)}% share · Whole balance{" "}
      {decimal.format(wholeBalance(value, share))}
    </span>
  );
}
function SheetChecks({
  result,
  correct,
}: Readonly<{
  result: ReturnType<typeof checkSheetTotals>;
  correct: (row: number, column: number, value: number) => void;
}>) {
  if (!result) return null;
  if (result.ambiguous)
    return (
      <p className="text-muted-foreground text-xs">
        Total unchecked. It may include values from the adjacent table.
      </p>
    );
  return (
    <div className="rounded-md border p-3 text-xs">
      <strong>Source totals</strong> · {result.matched} match ·{" "}
      {result.differences.length} to check · {result.skipped} incomplete
      <p className="text-muted-foreground">
        Checks all account columns before mapping or adjusting shares.
      </p>
      {result.differences.slice(0, 10).map((d) => (
        <div key={d.date} className="mt-2 flex flex-wrap items-center gap-2">
          {d.date} ·{" "}
          {d.raw ? (
            <>
              {d.column} contains “{d.raw}”
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (d.row != null && d.index != null)
                    correct(d.row, d.index, d.difference);
                }}
              >
                Use {decimal.format(d.difference)} from total
              </Button>
            </>
          ) : (
            <>Difference {decimal.format(d.difference)}</>
          )}
        </div>
      ))}
    </div>
  );
}

type AccountList = ReturnType<typeof balanceImportSource>["accounts"];
type Column = ReturnType<typeof balanceColumns>[number];

function ColumnSummary({
  column,
  share,
}: Readonly<{ column: Column; share?: number }>) {
  const { label, rows, issues } = column;
  const latest = rows.at(-1);
  return (
    <span className="min-w-0 break-words">
      <strong>{label}</strong>
      <span className="block text-muted-foreground">
        {rows.length} balances {rows[0] && `from ${rows[0].date}`}
        {latest && (
          <span className="block">Latest {decimal.format(latest.value)}</span>
        )}
      </span>
      <WholeAmount share={share} value={latest?.value} />
      {issues[0] && (
        <span className="text-destructive">
          Line {issues[0].line} · {issues[0].message}
        </span>
      )}
    </span>
  );
}

function ColumnChoices({
  columns,
  choices,
  shares,
  accounts,
  change,
}: Readonly<{
  columns: Column[];
  choices: Record<number, string>;
  shares?: BalanceShare;
  accounts: AccountList;
  change: (index: number, id: string) => void;
}>) {
  return (
    <>
      {!columns.length && (
        <output>
          No account columns to map. Check the header and date selection, or
          select a range with up to 256 columns.
        </output>
      )}
      <div className="divide-y">
        {columns.map((column) => {
          const { index, label, rows, issues } = column;
          const latest = rows.at(-1);
          const id = choices[index];
          return (
            <label
              key={index}
              className="grid grid-cols-2 items-center gap-2 py-2 text-xs"
            >
              <ColumnSummary
                column={column}
                share={id && latest ? shares?.(id, latest.date) : undefined}
              />
              <select
                aria-label={`Account for ${label}`}
                className={`${selection} w-full min-w-0`}
                value={choices[index] ?? ""}
                disabled={!rows.length || !!issues.length}
                onChange={(e) => change(index, e.target.value)}
              >
                <option value="">Skip</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} · {a.provider} · {a.currency}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
      </div>
    </>
  );
}

function BalanceSave({
  review,
  allowUpdates,
  setAllowUpdates,
  submit,
}: Readonly<{
  review: ReturnType<typeof reviewBalances>;
  allowUpdates: boolean;
  setAllowUpdates: (allow: boolean) => void;
  submit: (rows: BalanceImport) => void;
}>) {
  const blocked =
    !!review.errors.length ||
    !review.balances.length ||
    (review.corrections > 0 && !allowUpdates);
  return (
    <>
      {Array.from(new Set(review.errors)).map((e) => (
        <p role="alert" key={e} className="text-sm text-destructive">
          {e}
        </p>
      ))}
      {review.corrections > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={allowUpdates}
            onChange={(e) => setAllowUpdates(e.target.checked)}
          />
          Update {review.corrections} existing{" "}
          {review.corrections === 1 ? "balance" : "balances"} on matching dates
        </label>
      )}
      <Button
        type="button"
        disabled={blocked}
        onClick={() => submit(review.balances)}
      >
        Save {review.balances.length}{" "}
        {review.balances.length === 1 ? "balance" : "balances"} ·{" "}
        {review.accounts} {review.accounts === 1 ? "account" : "accounts"}
      </Button>
    </>
  );
}

function useBalanceMapping(
  layout: HistoryLayout,
  accounts: AccountList,
  shared?: SharedSource,
) {
  const [amended, setAmended] = useState<HistoryLayout>();
  const current = amended ?? layout;
  const columns = useMemo(() => balanceColumns(current), [current]);
  const checks = useMemo(() => {
    try {
      return checkSheetTotals(current, columns);
    } catch (error) {
      if (error instanceof RangeError) return null;
      throw error;
    }
  }, [current, columns]);
  function correct(index: number, column: number, value: number) {
    setAmended(amendCell(current, index, column, value));
    setAllowUpdates(false);
  }
  const [choices, setChoices] = useState<Record<number, string>>(() =>
    shared ? {} : suggestAccounts(columns, accounts),
  );
  const [allowUpdates, setAllowUpdates] = useState(false);
  const [source, setSource] = useState("");
  const shares = balanceShares(shared, source);
  const review = reviewBalances(columns, choices, accounts, shares);
  if (
    checks === null ||
    review.balances.some(
      ({ balance }) => !Number.isSafeInteger(Math.round(balance * 100)),
    )
  ) {
    review.errors.push(
      "An amount is too large to check safely. Review the values and totals before saving.",
    );
  }

  function change(index: number, id: string) {
    setChoices({ ...choices, [index]: id });
    setAllowUpdates(false);
  }
  function chooseSource(next: string) {
    setSource(next);
    setAllowUpdates(false);
  }
  function undo() {
    const restored = { ...choices };
    for (const column of balanceColumns(layout)) {
      if (column.issues.length) delete restored[column.index];
    }
    setChoices(restored);
    setAmended(undefined);
    setAllowUpdates(false);
  }
  return {
    amended,
    current,
    columns,
    checks: checks ?? undefined,
    choices,
    allowUpdates,
    setAllowUpdates,
    source,
    shares,
    review,
    correct,
    change,
    chooseSource,
    undo,
  };
}

function AccountColumns({
  layout,
  accounts,
  submit,
  disabled,
  shared,
}: Readonly<{
  layout: HistoryLayout;
  accounts: AccountList;
  shared?: SharedSource;
  submit: (rows: BalanceImport) => void;
  disabled: boolean;
}>) {
  const mapping = useBalanceMapping(layout, accounts, shared);
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <legend className="text-sm font-semibold">
        Match balances to accounts
      </legend>
      <p className="text-xs text-muted-foreground">
        Only exact personal account names are preselected. Skip calculated
        columns. Check each currency and opening date before saving.
      </p>

      {shared && (
        <SharedFields
          shared={shared}
          source={mapping.source}
          change={mapping.chooseSource}
        />
      )}
      <SheetChecks result={mapping.checks} correct={mapping.correct} />
      {mapping.amended && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={mapping.undo}
        >
          Undo suggested corrections
        </Button>
      )}
      <ColumnChoices
        accounts={accounts}
        columns={mapping.columns}
        choices={mapping.choices}
        shares={mapping.shares}
        change={mapping.change}
      />
      <PayCheck layout={mapping.current} />
      <BalanceSave
        review={mapping.review}
        allowUpdates={mapping.allowUpdates}
        setAllowUpdates={mapping.setAllowUpdates}
        submit={submit}
      />
    </fieldset>
  );
}

const selectDestinations = selectAssetTrackerFields(
  "getBalanceImportSource",
  "householdAccounts",
  "household",
);

export function BalanceMapping({
  layout,
  owner,
  disabled,
  submit,
}: Readonly<{
  layout: HistoryLayout;
  owner: string;
  disabled: boolean;
  submit: (batch: ReviewedBalances) => void;
}>) {
  const { getBalanceImportSource, householdAccounts, household } =
    useAssetTracker(selectDestinations);
  const [source] = useState(getBalanceImportSource);
  const scope = household.activeScope;
  const eligible = householdAccounts.filter(({ ownership }) =>
    ownership.kind === "shared"
      ? owner === "shared"
      : owner === `member:${ownership.memberId}` &&
        (scope.kind === "household" || scope.memberId === ownership.memberId),
  );
  const accounts = source.accounts.filter((a) =>
    eligible.some((e) => e.id === a.id),
  );
  if (layout.sheets[layout.sheet]?.groupedAmounts)
    return (
      <p role="alert">
        Choose separate columns under CSV layout to map multiple accounts.
      </p>
    );
  if (owner === "shared" && scope.kind === "member")
    return (
      <p role="alert">
        Switch to the household view to import full shared balances.
      </p>
    );
  if (!accounts.length)
    return (
      <p role="alert">
        No accounts for this owner in the current view. Choose another owner or
        create an account first.
      </p>
    );
  return (
    <AccountColumns
      layout={layout}
      disabled={disabled}
      accounts={accounts}
      shared={
        owner === "shared"
          ? { memberShare: source.memberShare, household }
          : undefined
      }
      submit={(balances) => submit({ balances, reviewKey: source.reviewKey })}
    />
  );
}
