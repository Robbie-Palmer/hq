"use client";
import { parsePastedHistory } from "finance-imports/history";
import { minorUnits } from "finance-money";
import {
  type Position,
  type PositionEntry,
  PositionSchema,
  runningBalances,
} from "personal-finance-contracts/positions";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { equityAlreadyOwned, positionSign } from "../domain/positions";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";

const selection =
  "h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm";

function entryPence(value: number) {
  // Keep empty or out-of-range drafts invalid until corrected.
  if (!Number.isFinite(value) || Math.abs(value) > 10_000_000_000)
    return Number.NaN;
  const pence = minorUnits(value);
  return pence / 100 === value ? pence : Number.NaN;
}

const money = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
});

const outstanding = (p: Position) =>
  runningBalances(p.entries).at(-1)?.outstanding ?? 0;

interface PartyProps {
  draft: Position;
  update: (change: Partial<Position>) => void;
}

function Parties({ draft: p, update }: Readonly<PartyProps>) {
  const equity = p.kind === "equity";
  const labels = equity
    ? { creditor: "Equity belongs to", debtor: "Recorded owner" }
    : { creditor: "Lender", debtor: "Borrower" };
  const { household } = useAssetTracker();
  function choose(key: "creditor" | "debtor", value: string) {
    const other = key === "creditor" ? p.debtor : p.creditor;
    update({
      [key]: value || undefined,
      outsideParty: value && other ? undefined : p.outsideParty,
    });
  }
  return (
    <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
      <label htmlFor="position-name">
        Name
        <Input
          id="position-name"
          value={p.name}
          onChange={(e) => update({ name: e.target.value })}
          placeholder={equity ? "Home equity" : "e.g. Shared trip"}
        />
      </label>
      {(["creditor", "debtor"] as const).map((key) => (
        <label key={key}>
          {labels[key]}
          <select
            className={selection}
            value={p[key] ?? ""}
            onChange={(e) => choose(key, e.target.value)}
          >
            {household.members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.displayName}
              </option>
            ))}
            {!equity && <option value="">Outside household</option>}
          </select>
        </label>
      ))}
      <PartyDetails draft={p} update={update} />
    </div>
  );
}

function PartyDetails({ draft: p, update }: Readonly<PartyProps>) {
  const { accounts } = useAssetTracker();
  if (p.kind === "equity")
    return (
      <label>
        Property
        <select
          className={selection}
          value={p.propertyKey ?? ""}
          onChange={(e) => update({ propertyKey: e.target.value })}
        >
          <option value="">Choose a property</option>
          {accounts
            .filter((a) => a.assetType === "property" && a.currency === "GBP")
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
        </select>
      </label>
    );
  if (p.creditor && p.debtor) return null;
  return (
    <label htmlFor="position-party">
      Other person
      <Input
        id="position-party"
        value={p.outsideParty ?? ""}
        onChange={(e) => update({ outsideParty: e.target.value })}
      />
    </label>
  );
}

interface EntryProps {
  row: PositionEntry;
  edit: (r: PositionEntry) => void;
}

function PaymentLink({ row, edit }: Readonly<EntryProps>) {
  const { accounts, transfers } = useAssetTracker();
  let key = "";
  if (row.accountKey) key = `a:${row.accountKey}`;
  if (row.transferKey) key = `t:${row.transferKey}`;
  function link(value: string) {
    const id = value.slice(2);
    const transfer = value.startsWith("t:")
      ? transfers.find((t) => t.id === id)
      : undefined;
    edit(
      transfer
        ? {
            kind: row.kind,
            transferKey: transfer.id,
            date: transfer.date,
            amountPence: entryPence(transfer.fromAmount ?? transfer.amount),
          }
        : { ...row, transferKey: undefined, accountKey: id || undefined },
    );
  }
  return (
    <select
      aria-label="Payment reference"
      className={selection}
      value={key}
      onChange={(e) => link(e.target.value)}
    >
      <option value="">No link</option>
      <optgroup label="Account or card">
        {accounts
          .filter((a) => a.currency === "GBP")
          .map((a) => (
            <option key={a.id} value={`a:${a.id}`}>
              {a.name}
            </option>
          ))}
      </optgroup>
      <optgroup label="Recorded transfers">
        {transfers
          .filter(
            (t) =>
              accounts.find((a) => a.id === (t.fromAccountId ?? t.toAccountId))
                ?.currency === "GBP",
          )
          .map((t) => (
            <option key={t.id} value={`t:${t.id}`}>
              {t.date} · {money.format(t.fromAmount ?? t.amount)} ·{" "}
              {t.fromAccountId} → {t.toAccountId}
            </option>
          ))}
      </optgroup>
    </select>
  );
}

function AmountField({ row, edit }: Readonly<EntryProps>) {
  return (
    <Input
      aria-label="Amount in pounds"
      type="number"
      step="0.01"
      min="0"
      disabled={!!row.transferKey}
      key={row.transferKey ?? "manual"}
      defaultValue={
        Number.isFinite(row.amountPence) ? row.amountPence / 100 : ""
      }
      placeholder="£"
      onChange={(e) =>
        edit({
          ...row,
          amountPence: entryPence(e.target.valueAsNumber),
        })
      }
    />
  );
}

function EventRow({
  row,
  edit,
  equity,
  remove,
}: Readonly<EntryProps & { equity: boolean; remove: () => void }>) {
  return (
    <div className="grid min-w-0 grid-cols-2 items-center gap-2 md:grid-cols-[9rem_8rem_7rem_minmax(0,1fr)_auto]">
      <Input
        aria-label="Entry date"
        type="date"
        value={row.date}
        disabled={!!row.transferKey}
        onChange={(e) => edit({ ...row, date: e.target.value })}
      />
      <select
        aria-label="Entry type"
        className={selection}
        value={row.kind}
        disabled={equity}
        onChange={(e) => {
          const kind = e.target.value as PositionEntry["kind"];
          edit(
            kind === "balance"
              ? { date: row.date, amountPence: row.amountPence, kind }
              : { ...row, kind },
          );
        }}
      >
        <option value="balance">Balance</option>
        <option value="advance">Advance</option>
        <option value="repayment">Repayment</option>
      </select>
      <AmountField row={row} edit={edit} />
      {row.kind === "balance" ? (
        <span className="text-xs text-muted-foreground">Outstanding (£)</span>
      ) : (
        <PaymentLink row={row} edit={edit} />
      )}
      <Button type="button" size="sm" variant="ghost" onClick={remove}>
        Remove
      </Button>
    </div>
  );
}

function BalancePaste({
  accept,
}: Readonly<{ accept: (rows: PositionEntry[]) => void }>) {
  const [raw, setRaw] = useState("");
  const [negative, setNegative] = useState(false);
  const result = parsePastedHistory(raw);
  const rows = result.rows.map((r) => ({
    kind: "balance" as const,
    date: r.date,
    amountPence: entryPence(r.value) * (negative ? -1 : 1),
  }));
  const invalid = rows.some((r) => r.amountPence < 0);
  const tooLarge = rows.some((r) => !Number.isFinite(r.amountPence));
  let issue = result.issues[0]?.message;
  if (invalid)
    issue = "Split amounts owed in opposite directions into separate loans.";
  if (tooLarge)
    issue =
      "A balance exceeds the supported amount or includes a fraction of a penny.";
  return (
    <details className="text-sm">
      <summary className="cursor-pointer">
        Paste dated outstanding balances
      </summary>
      <textarea
        aria-label="Balance history"
        className="my-2 w-full rounded-md border bg-transparent p-2"
        placeholder="Date and balance, one pair per line"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
      />
      <label className="block">
        <input
          type="checkbox"
          checked={negative}
          onChange={(e) => setNegative(e.target.checked)}
        />{" "}
        Negative amounts represent money owed by the borrower
      </label>
      <p className="my-1 text-xs text-muted-foreground">
        {issue ?? "Review the dates and amounts before saving."}
      </p>
      <Button
        size="sm"
        variant="outline"
        disabled={!!issue || !rows.length}
        onClick={() => {
          accept(rows);
          setRaw("");
        }}
      >
        Review {rows.length} balances
      </Button>
    </details>
  );
}

function EntryList({ draft, update }: Readonly<PartyProps>) {
  const equity = draft.kind === "equity";
  const entries = draft.entries;
  const [version, remount] = useState(0);
  return (
    <>
      {entries.map((row, i) => (
        <EventRow
          key={`${version}-${i}`}
          row={row}
          equity={equity}
          edit={(next) => update({ entries: entries.with(i, next) })}
          remove={() => {
            remount(version + 1);
            update({ entries: entries.filter((_, j) => j !== i) });
          }}
        />
      ))}
      <div className="flex flex-wrap gap-2">
        {(equity
          ? (["balance"] as const)
          : (["advance", "repayment", "balance"] as const)
        ).map((kind) => (
          <Button
            key={kind}
            size="sm"
            variant="outline"
            onClick={() =>
              update({
                entries: [
                  ...entries,
                  { kind, date: todayIsoDate(), amountPence: Number.NaN },
                ],
              })
            }
          >
            + {kind}
          </Button>
        ))}
      </div>
      {!equity && (
        <BalancePaste
          accept={(rows) => update({ entries: [...entries, ...rows] })}
        />
      )}
    </>
  );
}

function usePositionEditor(initial: Position, cancel: () => void) {
  const { savePosition, localDatasetId } = useAssetTracker();
  const [review] = useState(() => ({
    localDatasetId,
    previous: initial.entries.length ? initial : undefined,
  }));
  const [draft, set] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const equity = draft.kind === "equity";
  const update = (patch: Partial<Position>) => {
    set({ ...draft, ...patch });
    fail("");
  };
  const entries = draft.entries;
  const sorted = entries.toSorted((a, b) => a.date.localeCompare(b.date));
  const parsed = PositionSchema.safeParse({ ...draft, entries: sorted });
  async function save() {
    if (!parsed.success) return;
    setBusy(true);
    try {
      await savePosition({
        ...review,
        change: { action: "save", position: parsed.data },
      });
      cancel();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Could not save. Try again.");
      setBusy(false);
    }
  }
  const label = equity ? "Save allocation" : "Save loan";
  let feedback = "Add a payment or balance.";
  if (parsed.success)
    feedback = `${money.format(outstanding(parsed.data) / 100)} outstanding`;
  else if (entries.some((row) => !Number.isFinite(row.amountPence)))
    feedback = "Enter each amount in pounds with up to two decimal places.";
  else if (entries.length)
    feedback = parsed.error.issues[0]?.message ?? feedback;
  return {
    busy,
    draft,
    update,
    equity,
    error,
    save,
    valid: parsed.success,
    feedback,
    label,
  };
}

function PositionEditor({
  initial,
  cancel,
}: Readonly<{
  initial: Position;
  cancel: () => void;
}>) {
  const { busy, draft, update, equity, error, save, valid, feedback, label } =
    usePositionEditor(initial, cancel);
  return (
    <fieldset
      disabled={busy}
      className="grid min-w-0 gap-3 rounded-lg border bg-card p-4 text-sm"
    >
      <Parties draft={draft} update={update} />
      <p className="text-xs text-muted-foreground">
        {equity
          ? "Enter the cumulative equity attributed to this member. Household net worth stays the same."
          : "Advances increase the debt. Repayments reduce it. A recorded balance sets the amount still owed. Links reference existing payments and leave bank and card balances unchanged."}
      </p>
      <EntryList draft={draft} update={update} />
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={save} disabled={!valid}>
          {busy ? "Saving…" : label}
        </Button>
        <Button variant="ghost" onClick={cancel}>
          Cancel
        </Button>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {feedback}
        </span>
      </div>
    </fieldset>
  );
}

function impactLabel(included: boolean, sign: number) {
  if (included) return "Already included in property ownership";
  if (!sign) return "No change to household total";
  return sign > 0 ? "Included as an asset" : "Deducted from net worth";
}
function PositionCard({
  p,
  editable,
  edit,
  remove,
}: Readonly<{
  p: Position;
  editable: boolean;
  edit: (p: Position) => void;
  remove: (p: Position) => void;
}>) {
  const { household, householdAccounts } = useAssetTracker();
  const members = household.members;
  const person = (id?: string) =>
    members.find((m) => m.id === id)?.displayName ?? p.outsideParty;
  const last = p.entries.at(-1);
  const amount = outstanding(p);
  const included = equityAlreadyOwned(
    p,
    householdAccounts.find((a) => a.id === p.propertyKey)?.ownership,
  );
  const sign = included ? 0 : positionSign(p, household.activeScope);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-sm">
      <div className="mr-auto">
        <strong>{p.name}</strong>
        <p className="text-xs text-muted-foreground">
          {p.kind === "equity"
            ? `Allocated to ${person(p.creditor)}`
            : `${person(p.creditor)} → ${person(p.debtor)}`}{" "}
          · {last?.date} · {impactLabel(included, sign)}
        </p>
      </div>
      <strong className="tabular-nums">
        {amount === 0 && p.kind === "loan"
          ? "Repaid"
          : money.format(amount / 100)}
      </strong>
      {editable && (
        <>
          <Button size="sm" variant="outline" onClick={() => edit(p)}>
            {p.kind === "loan" ? "Payments & history" : "Edit allocation"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => remove(p)}>
            Remove
          </Button>
        </>
      )}
    </div>
  );
}

function usePositionList() {
  const {
    household,
    localDatasetId,
    positions = [],
    savePosition,
  } = useAssetTracker();
  const [editing, edit] = useState<Position | null>(null);
  const [error, fail] = useState("");
  const members = household?.members ?? [];

  function start(kind: Position["kind"]) {
    fail("");
    const primary = members[0]?.id;
    const other = members[1]?.id;
    edit({
      positionId: crypto.randomUUID(),
      kind,
      name: "",
      creditor: kind === "loan" ? primary : other,
      debtor: kind === "loan" ? other : primary,
      entries: [],
    });
  }
  async function remove(p: Position) {
    if (
      !window.confirm(
        `Remove ${p.name} and its history from the household? Linked transactions will stay.`,
      )
    )
      return;
    fail("");
    try {
      await savePosition({
        localDatasetId,
        previous: p,
        change: { action: "remove", positionId: p.positionId },
      });
    } catch (e) {
      fail(e instanceof Error ? e.message : "Could not remove this entry.");
    }
  }
  return {
    household,
    editing,
    edit,
    start,
    remove,
    error,
    positions,
    members,
    savePosition,
  };
}

export function HouseholdPositions() {
  const {
    household,
    editing,
    edit,
    start,
    remove,
    error,
    positions,
    members,
    savePosition,
  } = usePositionList();
  if (!household || !savePosition) return null;
  const full = household.activeScope.kind === "household";
  if (!full && !positions.length) return null;
  return (
    <section className="min-w-0 space-y-2" aria-label="Loans and shared equity">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-semibold">Loans and shared equity</h2>
        {full && !editing && (
          <>
            <Button variant="outline" size="sm" onClick={() => start("loan")}>
              Add loan
            </Button>
            {members.length > 1 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => start("equity")}
              >
                Allocate home equity
              </Button>
            )}
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {full && editing && (
        <PositionEditor initial={editing} cancel={() => edit(null)} />
      )}
      {positions.map((p) => (
        <PositionCard
          key={p.positionId}
          p={p}
          editable={full && !editing}
          edit={edit}
          remove={remove}
        />
      ))}
    </section>
  );
}
