"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AssetTrackerCommandError } from "../domain/assetTrackerCommands";
import { vanguardPdf } from "../domain/vanguardPdf";
import { reviewVanguard } from "../domain/vanguardStatement";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";

type Review = ReturnType<typeof reviewVanguard>;
type Report = NonNullable<Review["report"]>;
const fields = selectAssetTrackerFields(
  "recordBalance",
  "accountDetails",
  "balanceReviewKey",
);
const pounds = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
});
const money = (p: number) => pounds.format(p / 100);

type BalanceProps = {
  product: string;
  wrapper: string;
  through: string;
  closing: number;
};

function saveFailure(error: unknown) {
  if (error instanceof AssetTrackerCommandError) {
    switch (error.code) {
      case "SNAPSHOT_ALREADY_EXISTS":
        return "A balance was already recorded for this date. It was preserved. Reload to review it.";
      case "SNAPSHOT_TARGET_CHANGED":
        return "The destination changed. Reload and check the account again.";
      case "SNAPSHOT_LOCK_UNAVAILABLE":
        return "To save a statement safely, use a browser with Web Locks.";
    }
  }
  return "Could not save the valuation. Reload and check your account.";
}

function useBalanceReview({ wrapper, through, closing }: BalanceProps) {
  const { accountDetails, recordBalance, balanceReviewKey } =
    useAssetTracker(fields);
  const [id, setId] = useState("");
  const [confirmed, setConfirmed] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const accounts = accountDetails.filter(
    (a) => a.isOpen && a.currency === "GBP" && a.taxWrapper === wrapper,
  );
  const account = accounts.find((a) => a.id === id);
  const key = account && balanceReviewKey(account.id);
  const checked = !!key && key === confirmed;
  const setChecked = (value: boolean) => setConfirmed(value ? key : undefined);
  const saved = account?.snapshots.find((s) => s.date === through);
  async function save() {
    if (!checked || !account || !key || saved || busy) return;
    setBusy(true);
    try {
      await recordBalance({
        accountId: account.id,
        date: through,
        balance: closing / 100,
        reviewedAccountKey: key,
      });
      setChecked(false);
      setNotice("Balance saved.");
    } catch (err) {
      if (err instanceof AssetTrackerCommandError) setChecked(false);
      setNotice(saveFailure(err));
    } finally {
      setBusy(false);
    }
  }
  function chooseAccount(nextId: string) {
    setId(nextId);
    setChecked(false);
    setNotice("");
  }
  return {
    id,
    accounts,
    account,
    saved,
    checked,
    busy,
    notice,
    chooseAccount,
    setChecked,
    save,
  };
}

function DestinationField({
  product,
  wrapper,
  review,
}: Pick<BalanceProps, "product" | "wrapper"> & {
  review: ReturnType<typeof useBalanceReview>;
}) {
  return (
    <>
      <label className="grid gap-1">
        Destination for {product}
        <select
          className="h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
          value={review.id}
          onChange={(e) => review.chooseAccount(e.target.value)}
        >
          <option value="">Choose an account</option>
          {review.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} · {a.provider}
            </option>
          ))}
        </select>
      </label>
      {review.accounts.length === 0 && (
        <p>
          In Accounts, set the tax wrapper on an open GBP account to{" "}
          {wrapper === "isa" ? "ISA" : "Pension"}.
        </p>
      )}
    </>
  );
}

function BalanceReview(props: Readonly<BalanceProps>) {
  const { product, through, closing } = props;
  const review = useBalanceReview(props);
  const { account, saved, checked } = review;
  return (
    <fieldset
      disabled={review.busy}
      className="space-y-2 min-w-0 border-t pt-3"
    >
      <DestinationField
        product={product}
        wrapper={props.wrapper}
        review={review}
      />
      {saved ? (
        <p>
          Already recorded for {through} · {pounds.format(saved.balance)}.
          Existing balances are preserved.
        </p>
      ) : (
        account && (
          <>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={checked}
                onChange={(e) => review.setChecked(e.target.checked)}
              />
              I checked {money(closing)} on {through} against the original
              statement for {account.name}.
            </label>
            <Button
              type="button"
              size="sm"
              disabled={!checked}
              onClick={() => void review.save()}
            >
              Save {product} balance
            </Button>
          </>
        )
      )}
      <output className="block">{review.notice}</output>
    </fieldset>
  );
}

function CostReview({
  costs,
}: Readonly<{ costs: NonNullable<Report["costs"]> }>) {
  return (
    <div className="rounded-lg border p-3 space-y-2">
      <h3 className="font-semibold">
        Annual charges · {money(costs.total.total)} ({costs.total.rate})
      </h3>
      <p>
        Account fees {money(costs.total.account)} · Fund costs{" "}
        {money(costs.total.fund)}
      </p>
      <div className="grid sm:grid-cols-2 gap-2">
        {costs.parts.map((p) => (
          <div key={p.product} className="p-3 bg-muted/50 rounded-md space-y-1">
            <h4 className="font-medium">
              {p.product} · {money(p.total)} ({p.rate})
            </h4>
            <p>
              Account {money(p.account)} · Fund {money(p.fund)}
            </p>
            <p className="text-xs text-muted-foreground">
              Ongoing {money(p.ongoing)} · Transactions {money(p.trading)} ·
              One-off {money(p.oneOff)} · Incidental {money(p.incidental)}
            </p>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Vanguard’s annual figures cover a different period from the activity
        table. No charges will be deducted again.
      </p>
    </div>
  );
}

function BenefitReview({
  benefit: b,
}: Readonly<{
  benefit: NonNullable<Review["benefit"]>;
}>) {
  const proposal = b.illustration;
  return (
    <section className="rounded-lg border p-3 space-y-2">
      <h3 className="font-semibold">
        Personal pension · {money(b.closing.amount)} on {b.closing.date}
      </h3>
      <p className="text-muted-foreground">
        Issued {b.issued}. Check the dated year-end row. The headline graphic
        can copy incorrectly.
      </p>
      <p>
        Opening value {money(b.opening.amount)} on {b.opening.date}
      </p>
      <p>
        You {money(b.personal)} · Employer {money(b.employer)} · Tax relief{" "}
        {money(b.relief)} · Change after charges {money(b.growth)}
      </p>
      <p>
        Transfers in {money(b.incoming)} · Transfers out {money(b.outgoing)} ·
        Benefits taken {money(b.benefits)}
      </p>
      <div className="rounded-md bg-muted/50 p-3 space-y-1">
        <h4 className="font-semibold">
          Vanguard illustration for {proposal.date}
        </h4>
        <p>
          {money(proposal.pot)} projected pot · {money(proposal.income)}{" "}
          illustrative annual annuity
        </p>
        <p className="text-xs text-muted-foreground">
          {proposal.growth} growth after inflation · {proposal.inflation}{" "}
          inflation. Your plan assumptions stay unchanged.
        </p>
      </div>
      <BalanceReview
        product="personal pension"
        wrapper="pension"
        closing={b.closing.amount}
        through={b.closing.date}
      />
    </section>
  );
}

function StatementReview({ report }: Readonly<{ report: Report }>) {
  return (
    <div className="space-y-3">
      <p>
        {report.from} to {report.through} · Check the holdings and cash in each
        account.
      </p>
      {report.difference !== 0 && (
        <output className="block">
          The printed account total differs by 1p. Each product reconciles
          separately.
        </output>
      )}
      {report.costs && <CostReview costs={report.costs} />}
      {report.parts.map((part) => (
        <section key={part.product} className="rounded-lg border p-3 space-y-2">
          <h3 className="font-semibold">
            {part.product} · {money(part.closing)}
          </h3>
          {part.positions.map((p) => (
            <p key={p.fund}>
              {p.fund} · {p.units} units at £{p.price} · {money(p.value)}
            </p>
          ))}
          <p>Includes {money(part.cash)} cash.</p>
          {part.transfer > 0 && (
            <p>
              Transfer in · {money(part.transfer)}. Check the source pension
              separately before recording this movement.
            </p>
          )}
          <details>
            <summary className="cursor-pointer">
              Check {part.entries.length} cash movements
            </summary>
            {part.entries.map((r, i) => (
              <p key={`${r.date}-${i}`} className="py-1">
                {r.date} · {r.description} · {money(r.amount)}
              </p>
            ))}
          </details>
          <BalanceReview {...part} through={report.through} />
        </section>
      ))}
    </div>
  );
}

function DocumentReview({ result }: Readonly<{ result: Review }>) {
  const { note, posted, report, benefit, transfer, receipt } = result;
  return (
    <div className="space-y-3 tabular-nums">
      {note && (
        <div className="space-y-1">
          <strong>
            {note.product} · {note.fund} · {note.isin}
          </strong>
          <p>
            {note.units} units at £{note.price} · {money(note.amount)}
          </p>
          <p>
            Ordered {note.order} · traded {note.trade}
            {posted && ` · matched cash entry ${posted}`}
          </p>
        </div>
      )}
      {transfer && (
        <section className="rounded-lg border p-3 space-y-1">
          <h3 className="font-semibold">
            {transfer.source} → Vanguard pension · {money(transfer.amount)}
          </h3>
          <p>
            Cash transfer · Accumulation.{" "}
            {receipt
              ? `One matching credit on ${receipt}. Check the source against your pension records.`
              : "Pair with a regular statement to find the receipt date."}
          </p>
          <p className="text-xs text-muted-foreground">
            The confirmation has no sale date. Time out of the market is
            unknown. No transfer or contribution will be added.
          </p>
        </section>
      )}
      {benefit && <BenefitReview benefit={benefit} />}
      {report && <StatementReview report={report} />}
    </div>
  );
}

function DocumentInput({
  name,
  label,
}: Readonly<{ name: string; label: string }>) {
  return (
    <div className="grid min-w-0 gap-1">
      <label className="grid gap-1">
        {label} PDF
        <input
          className="min-w-0 w-full text-sm file:cursor-pointer file:rounded file:border file:px-2 file:py-1"
          data-private="true"
          type="file"
          accept=".pdf,application/pdf"
          name={`${name}Pdf`}
        />
      </label>
      <textarea
        aria-label={label}
        data-private="true"
        autoComplete="off"
        spellCheck={false}
        name={name}
        rows={2}
        className="rounded border bg-background p-2"
        placeholder="Or paste text with headings and figures"
      />
    </div>
  );
}
async function readDocument(data: FormData, name: string) {
  const file = data.get(`${name}Pdf`);
  const pasted = data.get(name);
  const text = typeof pasted === "string" ? pasted.trim() : "";
  if (!file || typeof file === "string" || !file.name) return text;
  if (text)
    throw new Error(
      "Use either a PDF or pasted text for each document. Clear the duplicate and try again.",
    );
  return vanguardPdf(file);
}

function DocumentFields({ reading }: Readonly<{ reading: boolean }>) {
  return (
    <>
      <p>
        Choose a Regular Statement including any annual charges, an Annual
        Benefit Statement, a buy Contract Note or a Transfer Statement. For
        pasted text, replace the policy number with REDACTED.
      </p>
      <p className="text-muted-foreground">
        Documents are read in this tab. Only balances you review and save go to
        your household. Before saving, reload any other open Asset Tracker tabs
        so they also check for conflicting changes.
      </p>
      <fieldset className="grid gap-3 min-w-0" disabled={reading}>
        <DocumentInput name="statement" label="Vanguard document" />
        <DocumentInput
          name="supporting"
          label="Matching buy note or transfer confirmation (optional)"
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="outline">
            {reading ? "Reading documents…" : "Check Vanguard records"}
          </Button>
          <Button type="reset" variant="ghost">
            Clear documents
          </Button>
        </div>
      </fieldset>
    </>
  );
}

export function VanguardStatement() {
  const [error, setError] = useState("");
  const [result, setResult] = useState<Review>();
  const [reading, setReading] = useState(false);
  function clear() {
    setResult(undefined);
    setError("");
  }
  return (
    <details
      className="ph-no-capture rounded-lg border p-4 text-sm"
      data-private="true"
    >
      <summary className="cursor-pointer font-semibold">
        Vanguard statements, charges and pension transfers
      </summary>
      <form
        className="my-3 grid gap-3"
        onChange={clear}
        onReset={clear}
        onSubmit={async (e) => {
          e.preventDefault();
          if (reading) return;
          clear();
          const data = new FormData(e.currentTarget);
          setReading(true);
          try {
            const main = await readDocument(data, "statement");
            const other = await readDocument(data, "supporting");
            setResult(reviewVanguard(main, other));
          } catch (err) {
            setResult(undefined);
            setError(
              err instanceof Error ? err.message : "Check the document format.",
            );
          } finally {
            setReading(false);
          }
        }}
      >
        <DocumentFields reading={reading} />
      </form>
      {error && <p role="alert">{error}</p>}
      {result && <DocumentReview result={result} />}
    </details>
  );
}
