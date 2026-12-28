"use client";
import { Button } from "@hq/ui/button";
import type { BrokerEntry } from "finance-tax-rules/share-ledger";
import type { FundScenario } from "personal-finance-contracts/planner-drafts";
import { useMemo, useState } from "react";
import {
  brokerFile,
  brokerPerformance,
  parseBrokerText,
  reviewImport,
} from "../domain/brokerImport";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { BrokerFolder } from "./broker-folder";
import { gbp, selection } from "./tradeoff-fields";

const fields = selectAssetTrackerFields(
  "fundScenarios",
  "saveFundScenarios",
  "household",
  "accountDetails",
  "localDatasetId",
);
type Tracker = ReturnType<typeof fields>;
const header = "Date,Type,Reference,ISIN,Units,Amount,Fees";

function retainRowsStagedDuringSave(
  current: Record<string, BrokerEntry[]>,
  submitted: Record<string, BrokerEntry[]>,
) {
  return Object.fromEntries(
    Object.entries(current).flatMap(([id, entries]) => {
      const remaining = entries.slice(submitted[id]?.length ?? 0);
      return remaining.length ? [[id, remaining]] : [];
    }),
  );
}

function latestStatement(
  data: ReturnType<typeof reviewImport> | undefined,
  id: string,
) {
  return data?.next
    .find((scenario) => scenario.id === id)
    ?.entries?.findLast((entry) => entry.kind === "statement");
}

export function BrokerImport() {
  const tracker = useAssetTracker(fields);
  const scope = tracker.household?.activeScope;
  const funds = (tracker.fundScenarios ?? []).filter(
    (f) =>
      f.isin &&
      f.accountId &&
      f.fund === "uk-accumulation" &&
      (scope?.kind !== "member" || scope.memberId === f.memberId),
  );
  const [id, select] = useState("");
  const target = funds.find((f) => f.id === id) ?? funds[0];
  return (
    <details className="ph-no-capture rounded-lg border p-4 text-sm">
      <summary className="cursor-pointer font-semibold">
        Broker transactions and acquisition costs
      </summary>
      <p className="my-3 text-muted-foreground">
        UK accumulation funds in taxable accounts only. Link the fund and its
        ISIN in the taxable equity fund comparison first. Imports update the
        forecast cost without changing account balances.
      </p>
      <details className="mb-3">
        <summary className="cursor-pointer">
          Which Vanguard documents do I need?
        </summary>
        <ul className="mt-2 list-disc pl-5 space-y-1">
          <li>
            Use the Regular Statement for trades and closing units. Check trade
            dates, amounts and charges against Contract Notes. Record each trade
            once.
          </li>
          <li>
            Check the General Account Consolidated Tax Certificate for taxable
            distributions. Enter accumulation income and returned equalisation
            separately, only when confirmed. Leave out ISA and pension
            transactions.
          </li>
          <li>
            Copy taxable trades into the template. To check pension balances and
            transfers, paste the text in the Vanguard statements section.
          </li>
        </ul>
      </details>
      {target && (
        <>
          <label className="grid gap-1">
            Investor and fund
            <select
              className={selection}
              value={target.id}
              onChange={(e) => select(e.target.value)}
            >
              {funds
                .filter(
                  (f, i) =>
                    funds.findIndex(
                      (other) =>
                        other.memberId === f.memberId && other.isin === f.isin,
                    ) === i,
                )
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {
                      tracker.household.members.find((m) => m.id === f.memberId)
                        ?.displayName
                    }{" "}
                    · {f.name} · {f.isin}
                  </option>
                ))}
            </select>
          </label>
          <DatasetHistory tracker={tracker} target={target} />
        </>
      )}
    </details>
  );
}

function DatasetHistory(props: { tracker: Tracker; target: FundScenario }) {
  return (
    <History
      key={`${props.tracker.localDatasetId}:${props.target.id}`}
      {...props}
    />
  );
}

function Performance({ entries }: { entries: BrokerEntry[] }) {
  const result = brokerPerformance(entries);
  return result ? (
    <p>
      Fund return after dealing fees · {result.percent}% from {result.from} to{" "}
      {result.through} (Modified Dietz)
    </p>
  ) : null;
}
function History({
  tracker,
  target,
}: {
  tracker: Tracker;
  target: FundScenario;
}) {
  const [batch, stage] = useState<Record<string, BrokerEntry[]>>({});
  const [busy, setBusy] = useState(false);
  const [message, notify] = useState("");
  const all = tracker.fundScenarios;
  const review = useMemo(() => {
    if (!target.entries && Object.keys(batch).length === 0) return {};
    try {
      return { data: reviewImport(all, target, batch) };
    } catch (error) {
      return { error: String(error) };
    }
  }, [all, target, batch]);
  const data = review.data;
  const [approved, approve] = useState<typeof data>();
  const checked = !!data && approved === data;
  const latest = (fund: FundScenario) => latestStatement(data, fund.id);
  async function queue(f: FundScenario, load: () => Promise<BrokerEntry[]>) {
    setBusy(true);
    notify("");
    try {
      const entries = await load();
      if (!entries.length) throw new Error("No entries found.");
      stage((current) => ({
        ...current,
        [f.id]: [...(current[f.id] ?? []), ...entries],
      }));
      notify(
        "Preview updated. Duplicate references with identical values are skipped.",
      );
    } catch (e) {
      notify(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!checked || !data?.added) return;
    const submitted = batch;
    setBusy(true);
    try {
      await tracker.saveFundScenarios({
        localDatasetId: tracker.localDatasetId,
        memberId: target.memberId,
        previous: all.filter(
          (scenario) => scenario.memberId === target.memberId,
        ),
        scenarios: data.next.filter(
          (scenario) => scenario.memberId === target.memberId,
        ),
      });
      stage((current) => retainRowsStagedDuringSave(current, submitted));
      notify("History and pooled costs saved.");
    } catch {
      notify(
        "Could not save. Check the account links and reload if household records have changed.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="mt-3 min-w-0 space-y-3">
      <p>
        Use a trade date, stable reference and positive gross GBP amount before
        fees. Include buys, sells, taxable accumulation income and any returned
        equalisation. Start from the first trade or an opening balance with
        verified units and allowable cost.
      </p>
      <p>
        Finish every account with a statement on the same date. Enter its units
        and optional market value. Two valued statements give a return for that
        period. Check the dates cover the 30 days after a sale.
      </p>
      <a
        className="underline"
        download="broker-history.csv"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(`${header}\n`)}`}
      >
        Download CSV header
      </a>
      {all
        .filter(
          (f) =>
            f.accountId &&
            f.memberId === target.memberId &&
            f.isin === target.isin,
        )
        .map((f) => (
          <div className="space-y-2 rounded-md bg-muted/40 p-3" key={f.id}>
            <strong>
              {tracker.accountDetails.find((a) => a.id === f.accountId)?.name} ·{" "}
              {f.entries?.length ?? 0} saved · {batch[f.id]?.length ?? 0} staged
            </strong>
            <BrokerFolder
              isin={f.isin ?? ""}
              stage={(rows) => void queue(f, async () => rows)}
            />
            <input
              type="file"
              accept=".xlsx,.csv,.tsv"
              multiple
              aria-label={`Broker files for ${f.name}`}
              className="block w-full"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (files.length)
                  void queue(f, async () =>
                    (
                      await Promise.all(
                        files.map((file) => brokerFile(file, f.isin ?? "")),
                      )
                    ).flat(),
                  );
              }}
            />
            <form
              className="space-y-1"
              onSubmit={(e) => {
                e.preventDefault();
                const text = String(new FormData(e.currentTarget).get("rows"));
                void queue(f, async () => parseBrokerText(text, f.isin ?? ""));
              }}
            >
              <textarea
                className="block w-full rounded border bg-background p-2 font-mono text-xs"
                name="rows"
                aria-label="Paste broker records"
                defaultValue={`${header}\n`}
                rows={3}
              />
              <p className="text-xs">
                Types · opening, buy, sell, accumulation, equalisation,
                statement. Use DD/MM/YYYY or YYYY-MM-DD.
              </p>
              <Button type="submit" variant="outline" size="sm">
                Preview pasted rows
              </Button>
            </form>
            {data && (
              <Performance
                entries={data.next.find((h) => h.id === f.id)?.entries ?? []}
              />
            )}
            {latest(f)?.amount ? (
              <p>
                Statement value {gbp((latest(f)?.amount ?? 0) / 100)} · saved
                fund value {gbp(f.amount)}. Check valuation dates before
                comparing.
              </p>
            ) : null}
            {data && (
              <p>
                Allocated cost {gbp(f.pooledCost)} →{" "}
                {gbp((data.report.costs.get(f.id) ?? 0) / 100)}
              </p>
            )}
            <details>
              <summary>Review entries</summary>
              <div className="max-h-56 overflow-auto">
                {(
                  data?.next.find((h) => h.id === f.id)?.entries ?? [
                    ...(f.entries ?? []),
                    ...(batch[f.id] ?? []),
                  ]
                ).map((r, i) => (
                  <p key={`${r.ref}-${i}`}>
                    {r.date} · {r.ref} · {r.kind} · {r.units} units ·{" "}
                    {gbp(r.amount / 100)} · {gbp(r.fees / 100)} fees
                  </p>
                ))}
              </div>
            </details>
          </div>
        ))}
      {review.error && <p role="alert">{review.error}</p>}
      {data && (
        <div className="space-y-2">
          <p>
            {data.report.confirmed} · {data.report.units} units ·{" "}
            <strong>{gbp(data.report.cost / 100)} pooled cost</strong>
          </p>
          {data.report.disposals.map((d) => (
            <p key={d.date}>
              {d.date} · realised gain or loss {gbp(d.gain / 100)}
            </p>
          ))}
          <p className="text-xs">
            Assumes UK residence and complete history across taxable brokers.
            Check tax vouchers separately. Unit counts cannot verify
            distributions. Corporate actions and transfers require review.
          </p>
          {data.added > 0 && (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={checked}
                onChange={(event) =>
                  approve(event.target.checked ? data : undefined)
                }
              />
              I checked the investor, accounts, entries and closing units
              against my documents.
            </label>
          )}
          <Button
            size="sm"
            disabled={!checked || !data.added}
            onClick={() => void save()}
          >
            Save {data.added} new entries
          </Button>
        </div>
      )}
      {Object.keys(batch).length > 0 && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            stage({});
            notify("");
          }}
        >
          Discard staged rows
        </Button>
      )}
      <p role="status">{busy ? "Processing…" : message}</p>
    </fieldset>
  );
}
