"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  type PropertyChange,
  type PropertyPeriod,
  type PropertyProfile,
  PropertyProfileSchema,
  propertyUses,
} from "personal-finance-contracts/property";
import { useId, useState } from "react";
import type { AccountDetailView } from "../domain/assetTrackerViews";
import { ukProperty } from "../domain/recordedProperties";
import { formatCurrency, todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { Amount, selection } from "./tradeoff-fields";

export const useNames = {
  home: "Main home",
  rental: "Let to tenants",
  second: "Second home",
  vacant: "Vacant",
};
export const blankPeriod = (date: string): PropertyPeriod => ({
  date,
  use: "home",
  rent: 0,
  management: 0,
  repairs: 0,
  insurance: 0,
  vacancy: 0,
});
const grid = "grid grid-cols-2 gap-2 items-end";
const field = "grid gap-1 text-xs min-w-0";
const note = "text-xs text-muted-foreground";
export function UseFields<T extends PropertyPeriod | PropertyChange>({
  period: p,
  initial,
  currency,
  change,
}: Readonly<{
  period: T;
  initial?: boolean;
  currency: string;
  change: (next: T) => void;
}>) {
  const dateId = useId();

  return (
    <div className={grid}>
      <label className={field} htmlFor={dateId}>
        {initial ? "Acquired on" : "From"}
        <Input
          id={dateId}
          type="date"
          value={p.date}
          onChange={(e) => change({ ...p, date: e.target.value })}
        />
      </label>
      <label className={field}>
        <span>Property use</span>
        <select
          className={selection}
          value={p.use}
          onChange={(e) => {
            const use = propertyUses.find((u) => u === e.target.value);
            if (use) change({ ...p, use });
            else if ("propertyId" in p && e.target.value === "sell")
              change({ ...p, use: "sell" });
          }}
        >
          {propertyUses.map((u) => (
            <option key={u} value={u}>
              {useNames[u]}
            </option>
          ))}
          {"propertyId" in p && <option value="sell">Sell</option>}
        </select>
      </label>
      {p.use === "sell" && (
        <Amount
          label="Selling fees (GBP)"
          value={p.saleFees}
          onChange={(saleFees) => change({ ...p, saleFees })}
        />
      )}
      {p.use === "rental" && (
        <RentFields period={p} currency={currency} change={change} />
      )}
    </div>
  );
}
function RentFields<T extends PropertyPeriod | PropertyChange>({
  period: p,
  currency,
  change,
}: Readonly<{
  period: T;
  currency: string;
  change: (next: T) => void;
}>) {
  const amounts = (
    key: "rent" | "management" | "insurance" | "repairs" | "vacancy",
    label: string,
    max?: number,
  ) => (
    <Amount
      label={label}
      value={p[key]}
      onChange={(value) => change({ ...p, [key]: value })}
      max={max}
    />
  );
  return (
    <>
      {amounts("rent", `Monthly rent (${currency})`)}
      {amounts("vacancy", "Rent lost to voids (%)", 100)}
      {amounts("management", "Management (%)", 100)}
      {amounts("insurance", `Insurance (${currency}/yr)`)}
      {amounts("repairs", `Repairs (${currency}/yr)`)}
    </>
  );
}
const select = selectAssetTrackerFields(
  "setPropertyProfile",
  "balanceReviewKey",
  "accountDetails",
  "household",
  "householdAccounts",
);
export function PropertyEditor({
  account: a,
}: Readonly<{ account: AccountDetailView }>) {
  const {
    setPropertyProfile,
    balanceReviewKey,
    accountDetails,
    household,
    householdAccounts,
  } = useAssetTracker(select);
  const saved = a.propertyProfile;
  const today = todayIsoDate();
  const current = saved?.history.findLast((h) => h.date <= today);
  const owner = householdAccounts?.find((o) => o.id === a.id)?.ownership;
  const shared =
    owner?.kind === "shared" && household?.activeScope.kind === "member";
  return (
    <details className="group border-y py-3 text-sm">
      <summary className="cursor-pointer font-semibold">
        Property details and use
        {saved && (
          <span className="block text-xs font-normal text-muted-foreground">
            {[current && useNames[current.use], saved.region, saved.country]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
      </summary>
      <div className="space-y-3 pt-3">
        {saved && !shared && (
          <PropertyPerformance account={a} profile={saved} />
        )}
        {shared ? (
          <p>
            Switch to Household to edit the whole property and its payment
            accounts.
          </p>
        ) : (
          <PropertyForm
            account={a}
            cashAccounts={accountDetails.filter(
              (c) =>
                c.isOpen && c.assetType === "cash" && c.currency === a.currency,
            )}
            reviewedAccountKey={balanceReviewKey(a.id)}
            saveProfile={setPropertyProfile}
          />
        )}
      </div>
    </details>
  );
}

type FormProps = Readonly<{
  account: AccountDetailView;
  cashAccounts: AccountDetailView[];
  reviewedAccountKey?: string;
  saveProfile: ReturnType<typeof select>["setPropertyProfile"];
}>;
type PropertyDraft = Omit<PropertyProfile, "history"> & {
  history: (PropertyPeriod & { rowId: string })[];
};

// Saved dates are unique. Keep each initial key fixed while editing its date.
// The profile schema strips the editor-only keys before saving.
function propertyDraft(profile: PropertyProfile): PropertyDraft {
  return {
    ...profile,
    history: profile.history.map((period) => ({
      ...period,
      rowId: period.date,
    })),
  };
}

type DraftProps = Readonly<{
  account: AccountDetailView;
  draft: PropertyDraft;
  patch: (values: Partial<PropertyDraft>) => void;
}>;
function usePropertyDraft({
  account: a,
  reviewedAccountKey,
  saveProfile: setPropertyProfile,
}: FormProps) {
  const saved = a.propertyProfile;
  const [review, setReview] = useState(() => ({
    reviewedAccountKey,
    previous: saved,
  }));
  const blank = (): PropertyProfile => ({
    country: "United Kingdom",
    region: "",
    purchasePrice: 0,
    allowableCosts: 0,
    history: [blankPeriod(a.createdAt)],
  });
  const [draft, setDraft] = useState(() => propertyDraft(saved ?? blank()));

  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const today = todayIsoDate();
  function patch(values: Partial<PropertyDraft>) {
    setDraft({ ...draft, ...values });
    setMessage("");
  }
  async function save(data: PropertyProfile | null) {
    if (!review.reviewedAccountKey) return;
    setBusy(true);
    setMessage("Saving…");
    try {
      await setPropertyProfile({
        accountId: a.id,
        reviewedAccountKey: review.reviewedAccountKey,
        previous: review.previous,
        profile: data,
      });
      setReview({ ...review, previous: data ?? undefined });
      setDraft(
        data ? { ...data, history: draft.history } : propertyDraft(blank()),
      );
      setMessage(data ? "Property saved" : "Details removed");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Could not save property details.",
      );
    } finally {
      setBusy(false);
    }
  }

  return { draft, patch, busy, message, save, today, review };
}

function PropertyForm(props: FormProps) {
  const { account: a, cashAccounts } = props;
  const { draft, patch, busy, message, save, today, review } =
    usePropertyDraft(props);
  const fields = { account: a, draft, patch };
  const routable = ukProperty(draft.country) && a.currency === "GBP";
  const parsed = PropertyProfileSchema.safeParse(
    routable ? draft : { ...draft, receiptId: undefined, expenseId: undefined },
  );
  const future = draft.history.some((h) => h.date > today);
  const invalidRoute =
    routable &&
    [draft.receiptId, draft.expenseId].some(
      (id) => id && !cashAccounts.some((c) => c.id === id),
    );
  let feedback = message;
  if (!parsed.success) feedback = parsed.error.issues[0]?.message ?? "";
  if (future) feedback = "Use today or an earlier date for recorded changes.";
  if (invalidRoute)
    feedback = "Choose an open cash account or use the default.";
  if (message === "Details removed") feedback = message;

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <PurchaseFields {...fields} />
      <PropertyHistoryFields {...fields} today={today} />
      {routable ? (
        <PaymentFields {...fields} cashAccounts={cashAccounts} />
      ) : (
        <p>
          The cash flow map includes rent only for UK property valued in GBP
          when the household currency is GBP.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={
            !parsed.success ||
            future ||
            invalidRoute ||
            !review.reviewedAccountKey
          }
          onClick={() => parsed.success && save(parsed.data)}
        >
          Save property
        </Button>
        {review.previous && (
          <Button size="sm" variant="ghost" onClick={() => save(null)}>
            Remove property details
          </Button>
        )}
      </div>
      <output className={`block ${note}`}>{feedback}</output>
    </fieldset>
  );
}
function PurchaseFields({ account: a, draft, patch }: DraftProps) {
  const countryId = useId(),
    regionId = useId();
  return (
    <>
      <div className={grid}>
        <label className={field} htmlFor={countryId}>
          Country
          <Input
            id={countryId}
            value={draft.country}
            onChange={(e) => patch({ country: e.target.value })}
          />
        </label>
        <label className={field} htmlFor={regionId}>
          Region
          <Input
            id={regionId}
            value={draft.region}
            onChange={(e) => patch({ region: e.target.value })}
          />
        </label>
        <Amount
          label={`Purchase price (${a.currency})`}
          value={draft.purchasePrice}
          onChange={(purchasePrice) => patch({ purchasePrice })}
        />
        <Amount
          label={`Allowable costs (${a.currency})`}
          value={draft.allowableCosts}
          onChange={(allowableCosts) => patch({ allowableCosts })}
        />
      </div>
      <p className={note}>
        Enter whole-property amounts. Ownership comes from Settings. Include
        qualifying purchase costs and improvements only once.
      </p>
    </>
  );
}
function PropertyHistoryFields({
  account: a,
  draft,
  patch,
  today,
}: DraftProps & Readonly<{ today: string }>) {
  const { history } = draft;
  function addPeriod() {
    const previous = history.at(-1) ?? blankPeriod(today);
    const next = { ...previous, date: today, rowId: crypto.randomUUID() };
    patch({ history: [...history, next] });
  }
  function removePeriod(rowId: string) {
    patch({ history: history.filter((p) => p.rowId !== rowId) });
  }
  return (
    <>
      {history.map((period, i) => (
        <fieldset
          className="space-y-1 border-l-2 border-muted pl-3"
          key={period.rowId}
        >
          <UseFields
            period={period}
            initial={!i}
            currency={a.currency}
            change={(next) => {
              patch({
                history: history.map((p) =>
                  p.rowId === period.rowId ? { ...next, rowId: p.rowId } : p,
                ),
              });
            }}
          />
          {i > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => removePeriod(period.rowId)}
            >
              Remove change
            </Button>
          )}
        </fieldset>
      ))}
      <Button size="sm" variant="outline" onClick={addPeriod}>
        Add change of use
      </Button>
      <p className={note}>
        Use Vacant outside the letting business. For gaps between tenants, use
        rent lost to voids. Enter rent here only once. A separate recurring flow
        will also appear on the cash flow map.
      </p>
    </>
  );
}
function PaymentFields({
  draft,
  patch,
  cashAccounts,
}: DraftProps & Pick<FormProps, "cashAccounts">) {
  function route(key: "receiptId" | "expenseId", label: string) {
    return (
      <label className={field}>
        {label}
        <select
          className={selection}
          value={draft[key] ?? ""}
          onChange={(e) => patch({ [key]: e.target.value || undefined })}
        >
          <option value="">Rental cash</option>
          {draft[key] && !cashAccounts.some((c) => c.id === draft[key]) && (
            <option value={draft[key]} disabled>
              Unavailable account
            </option>
          )}
          {cashAccounts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
    );
  }

  return (
    <div className={grid}>
      {route("receiptId", "Rent paid to")}
      {route("expenseId", "Pay costs from")}
    </div>
  );
}
function PropertyPerformance({
  account,
  profile,
}: Readonly<{
  account: AccountDetailView;
  profile: PropertyProfile;
}>) {
  // The selected valuation can supersede every recorded balance.
  const { latestBalance: balance, latestSnapshotDate: date } = account;
  if (balance == null || balance <= 0 || !date) return null;
  const latest = { balance, date };
  const period = profile.history.findLast((h) => h.date <= latest.date);
  if (!period) return null;
  const rent = period.rent * 12;
  const net =
    rent * (1 - period.vacancy / 100) * (1 - period.management / 100) -
    period.repairs -
    period.insurance;
  const invested = profile.purchasePrice + profile.allowableCosts;

  const pct = (v: number) => `${((100 * v) / latest.balance).toFixed(2)}%`;
  return (
    <div className="space-y-1 tabular-nums">
      <p>
        Value change since purchase{" "}
        <strong>
          {formatCurrency(
            latest.balance - profile.purchasePrice,
            account.currency,
          )}
        </strong>
      </p>
      {period.use === "rental" && (
        <p>
          Gross yield <strong>{pct(rent)}</strong> · After running costs{" "}
          <strong>{pct(net)}</strong>
        </p>
      )}
      <p className={note}>
        Based on {latest.date} valuation, before financing and tax.
      </p>
      {profile.history.some(
        (p) => p.use === "rental" && p.date <= latest.date,
      ) && (
        <PropertyReturn invested={invested} account={account} latest={latest} />
      )}
    </div>
  );
}
function PropertyReturn({
  account,
  latest,
  invested,
}: Readonly<{
  account: AccountDetailView;
  latest: AccountDetailView["snapshots"][number];
  invested: number;
}>) {
  const [receipts, setReceipts] = useState("");
  const netId = useId();
  const gain = latest.balance + Number(receipts) - invested;
  return (
    <details className="pt-2">
      <summary className="cursor-pointer">Total return since purchase</summary>
      <label className={field} htmlFor={netId}>
        Cumulative rent after expenses, interest and tax ({account.currency}
        )
        <Input
          id={netId}
          type="number"
          step="any"
          value={receipts}
          onChange={(e) => setReceipts(e.target.value)}
        />
      </label>
      {receipts !== "" && (
        <p>
          Gain including rent{" "}
          <strong>
            {formatCurrency(gain, account.currency)} (
            {((100 * gain) / invested).toFixed(1)}%)
          </strong>
        </p>
      )}
      <p className={note}>
        Enter the actual total through {latest.date} for this calculation only.
        Return uses the full purchase price plus allowable costs. Excludes sale
        costs and any tax on a future sale.
      </p>
    </details>
  );
}
