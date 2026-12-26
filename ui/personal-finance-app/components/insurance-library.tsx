import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import type { PolicyQuote } from "personal-finance-contracts/planner-drafts";
import { useId } from "react";
import { quoteLabel, quotes, withQuote } from "../domain/insuranceOptions";
import type { Cover } from "../domain/protection";
import { InsuranceImport } from "./insurance-import";
import { Amount, selection } from "./tradeoff-fields";

const definitions = [
  ["occupation", "Incapacity definition", ["Own", "Suited", "Any"]],
  ["premiumBasis", "Premium terms", ["Guaranteed", "Reviewable"]],
  ["indexation", "Benefits", ["Level", "Increasing"]],
] as const;
type Props = Readonly<{
  policy: Cover;
  change: (p: Cover) => void;
  index: number;
  pick: (i: number) => void;
}>;

type ListProps = Readonly<{
  list: PolicyQuote[];
  save: (items: PolicyQuote[]) => void;
}>;

function quoteBenefit(q: PolicyQuote, recurring: boolean) {
  if (q.lump) return `£${q.lump} lump sum`;
  return recurring ? `${q.limit} months max` : "No lump sum";
}
function QuoteList({
  list,
  index,
  pick,
  save,
  recurring,
}: ListProps &
  Pick<Props, "index" | "pick"> &
  Readonly<{ recurring: boolean }>) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">Quotes for this incident</h4>
        {list.length < 3 && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              save([
                ...list,
                { premium: 0, monthly: 0, lump: 0, wait: 0, limit: 12 },
              ]);
              pick(list.length);
            }}
          >
            Add quote
          </Button>
        )}
      </div>
      <div className="divide-y rounded-md border">
        {list.map((q, i) => (
          <button
            type="button"
            key={quoteLabel(q, i)}
            aria-pressed={index === i}
            className="grid w-full grid-cols-[1fr_auto] items-center gap-1 px-3 py-2 text-left text-sm hover:bg-muted aria-pressed:bg-muted sm:grid-cols-[minmax(0,1fr)_1fr_auto]"
            onClick={() => pick(i)}
          >
            <span className="truncate font-semibold">
              {quoteLabel(q, i)}
              {!q.provider && !q.product && " · Unnamed quote"}
            </span>
            <span className="row-start-2 text-xs text-muted-foreground sm:col-start-2 sm:row-start-1">
              {recurring && `£${q.monthly}/mo after ${q.wait} mo · `}
              {quoteBenefit(q, recurring)}
            </span>
            <span className="text-right tabular-nums">£{q.premium}/mo</span>
          </button>
        ))}
      </div>
    </>
  );
}
type ReviewProps = Readonly<{
  chosen: PolicyQuote;
  edit: (patch: Partial<PolicyQuote>) => void;
}>;
function QuoteNames({ chosen, edit }: ReviewProps) {
  const id = useId();
  return (
    <div className="grid grid-cols-2 items-end gap-3">
      {(["provider", "product"] as const).map((key) => (
        <label htmlFor={id + key} key={key} className="grid gap-1 text-xs">
          {key === "provider" ? "Provider" : "Product or quote name"}
          <Input
            id={id + key}
            maxLength={100}
            value={chosen[key] ?? ""}
            onChange={(e) => edit({ [key]: e.target.value || undefined })}
          />
        </label>
      ))}
    </div>
  );
}
function Wording({
  chosen,
  edit,
  list,
}: ReviewProps & Readonly<{ list: PolicyQuote[] }>) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">
        Compare wording and provider checks
      </summary>
      <div className="mt-2 grid gap-3 sm:grid-cols-3">
        {definitions.map(([key, label, values]) => (
          <label key={key} className="grid gap-1 text-xs">
            {label}
            <select
              className={selection}
              value={chosen[key] ?? ""}
              onChange={(e) => edit({ [key]: e.target.value || undefined })}
            >
              <option value="">Check wording</option>
              {values.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <label className="mt-3 grid gap-1 text-xs">
        <span>Review notes for this quote</span>
        <textarea
          rows={2}
          maxLength={1000}
          value={chosen.reviewNotes ?? ""}
          placeholder="Partial return to work, portability, claims service, financial strength, complaints"
          className="rounded border bg-background p-2"
          onChange={(e) => edit({ reviewNotes: e.target.value || undefined })}
        />
      </label>
      <WordingSummary list={list} />
    </details>
  );
}
function WordingSummary({ list }: Readonly<{ list: PolicyQuote[] }>) {
  return (
    <>
      <p className="mt-2 text-xs text-muted-foreground">
        Check permissions in the{" "}
        <a
          className="underline"
          href="https://www.fca.org.uk/consumers/fca-firm-checker"
          target="_blank"
          rel="noreferrer"
        >
          FCA Firm Checker
        </a>
        . Wording is for review. Projections hold entered amounts constant after
        inflation. Adjust them separately to test premium increases or erosion
        of level cover.
      </p>
      {list.map((q, i) => (
        <p key={quoteLabel(q, i)} className="break-words border-b py-2 text-xs">
          <strong>{quoteLabel(q, i)}</strong> ·{" "}
          {q.occupation ?? "Definition unchecked"} ·{" "}
          {q.premiumBasis ?? "Premium unchecked"} ·{" "}
          {q.indexation ?? "Indexation unchecked"} ·{" "}
          {q.exclusions || "Exclusions unchecked"} {q.reviewNotes}
        </p>
      ))}
    </>
  );
}
function ManageQuotes({
  policy: p,
  change,
  pick,
  list,
  index,
  save,
}: Props & ListProps) {
  return (
    <>
      {list.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!p.combine}
              onChange={(e) =>
                change({ ...p, combine: e.target.checked || undefined })
              }
            />
            <span>
              Test combinations too. I’ve checked these benefits can be added
              together.
            </span>
          </label>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              if (window.confirm("Remove this quote from the draft?")) {
                save(list.filter((_, i) => i !== index));
                pick(0);
              }
            }}
          >
            Remove quote
          </Button>
        </div>
      )}
    </>
  );
}
export function InsuranceLibrary({ policy: p, change, index, pick }: Props) {
  const list = quotes(p);
  const chosen = list[index]!;
  const recurring = p.type !== "Life" && p.type !== "Critical illness";
  function save(items: PolicyQuote[]) {
    const [first, ...rest] = items;
    change({
      ...withQuote(p, first!),
      alternatives: rest.length ? rest : undefined,
      combine: undefined,
    });
  }
  function edit(patch: Partial<PolicyQuote>) {
    if (!index) change({ ...p, ...patch });
    else
      change({
        ...p,
        alternatives: list
          .slice(1)
          .map((q, i) => (index === i + 1 ? { ...q, ...patch } : q)),
      });
  }
  return (
    <div className="space-y-3">
      <QuoteList
        list={list}
        index={index}
        pick={pick}
        save={save}
        recurring={recurring}
      />
      <QuoteNames chosen={chosen} edit={edit} />
      <InsuranceImport
        key={`${index}:${p.type}:${list.length}`}
        apply={edit}
        recurring={recurring}
      />
      <Quote policy={withQuote(p, chosen)} update={edit} />
      <Wording chosen={chosen} edit={edit} list={list} />
      <ManageQuotes
        policy={p}
        change={change}
        pick={pick}
        list={list}
        index={index}
        save={save}
      />
    </div>
  );
}

export type Fields = Readonly<{
  policy: Cover;
  update: (patch: Partial<Cover>) => void;
}>;

type NumericKey = {
  [K in keyof Cover]-?: NonNullable<Cover[K]> extends number ? K : never;
}[keyof Cover];
export function amountField({ policy, update }: Fields) {
  return (key: NumericKey, label: string, months = false) => (
    <Amount
      label={label}
      value={policy[key] ?? 0}
      step={months ? 1 : 0.01}
      max={maximumAmount(key, months)}
      onChange={(value) => update({ [key]: value })}
    />
  );
}

function maximumAmount(key: NumericKey, months: boolean) {
  if (months) return 1440;
  return key === "benefitTaxPercent" ? 100 : undefined;
}

export function PolicyMonth({
  label,
  value,
  onChange,
}: Readonly<{
  label: string;
  value?: string;
  onChange: (value: string) => void;
}>) {
  const id = useId();
  return (
    <label htmlFor={id} className="grid min-w-0 gap-1 text-xs">
      {label}
      <Input
        id={id}
        type="month"
        value={value?.slice(0, 7) ?? ""}
        className="min-w-0"
        onChange={(e) => onChange(e.target.value ? `${e.target.value}-01` : "")}
      />
    </label>
  );
}

function QuoteNotes({ recurring }: Readonly<{ recurring: boolean }>) {
  return (
    <p className="text-xs text-muted-foreground">
      All amounts in today’s pounds. Premiums start next month. Leave cover end
      blank to cover through the last working month.
      {recurring &&
        " Enter 0% for an already net benefit. Use the amount after any sick pay offsets. An explicit end date lets income protection or disability payments continue beyond planned retirement until recovery, expiry or the payment limit."}
    </p>
  );
}

function RecurringTerms(props: Fields) {
  const { policy, update } = props;
  const field = amountField(props);
  return (
    <>
      {field("monthly", "Monthly benefit (£)")}
      {field("benefitTaxPercent", "Benefit tax assumption (%)")}
      {field("wait", "Waiting period (months)", true)}
      {field("limit", "Maximum months paid", true)}
      <label className="grid min-w-0 gap-1 text-xs">
        <span>Stop premiums</span>
        <select
          className={selection}
          value={policy.premiumWaiver ?? "incident"}
          onChange={(event) =>
            update({
              premiumWaiver: event.target.value as PolicyQuote["premiumWaiver"],
            })
          }
        >
          <option value="incident">At incident, even if declined</option>
          <option value="claim">At first monthly payout</option>
          <option value="never">At expiry</option>
        </select>
      </label>
    </>
  );
}

function Quote(props: Fields) {
  const { policy: p, update } = props;
  const recurring = p.type !== "Life" && p.type !== "Critical illness";
  const field = amountField(props);
  return (
    <fieldset className="space-y-3 border-t pt-3">
      <legend className="pr-2 font-medium">Policy quote</legend>
      <div className="grid grid-cols-2 items-end gap-3 sm:grid-cols-3">
        {field("premium", "Monthly premium")}
        <PolicyMonth
          label="Last month of cover"
          value={p.coverEnd}
          onChange={(coverEnd) => update({ coverEnd: coverEnd || undefined })}
        />
        {recurring && <RecurringTerms {...props} />}
        {field("lump", "Lump sum after tax (£)")}
        {field("lumpDelay", "Lump sum delay (months)", true)}
        <label
          htmlFor="insurance-exclusions"
          className="col-span-full grid gap-1 text-xs"
        >
          Exclusions to check (optional)
          <Input
            id="insurance-exclusions"
            maxLength={500}
            value={p.exclusions ?? ""}
            placeholder="Policy wording only, omit medical details"
            onChange={(e) =>
              update({ exclusions: e.target.value || undefined })
            }
          />
        </label>
      </div>
      <QuoteNotes recurring={recurring} />
    </fieldset>
  );
}
