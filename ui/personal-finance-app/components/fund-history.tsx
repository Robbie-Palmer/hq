"use client";
import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { format, parseISO } from "date-fns";
import { minorUnits } from "finance-money";
import {
  matchedPrices,
  performancePath,
  positionHistory,
  type Quote,
} from "finance-portfolio";
import {
  globalAllCap,
  PersonalPosition,
  sp500Tracker,
} from "personal-finance-contracts/fund-market";
import { useId, useState } from "react";
import type { AccountDetailView } from "../domain";
import { bankRateChecked, bankRates } from "../domain/bankRate";
import { statementPosition } from "../domain/fundPositions";
import { vanguardPdf } from "../domain/vanguardPdf";
import { formatCurrencyAxisTick, todayIsoDate } from "../lib";
import {
  type CatalogueState,
  fundSelect,
  useCatalogue,
} from "./fund-catalogue";
import { useFundMarket } from "./fund-market";
import { PlanningDateRange, planningDateWindow } from "./planning-date-range";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";

const gbp = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
});
const money = (v: number) => gbp.format(v);
const percent = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}%`;
const day = (date: string) => format(parseISO(date), "d MMM yyyy");
const modes = {
  returns: "Growth",
  prices: "Unit price",
  value: "My valuations",
};
type Mode = keyof typeof modes;
const lines = {
  returns: [
    ["fund", "Global All Cap"],
    ["tracker", "S&P 500 · VUAG"],
    ["cash", "Bank Rate"],
  ],
  prices: [["price", "Global All Cap"]],
  value: [
    ["estimate", "Estimated"],
    ["statement", "Vanguard statement"],
    ["balance", "Recorded account"],
  ],
} as const;
function initialWindow(dates: string[], prices: Quote[]): [number, number] {
  const start = prices[0]?.date;
  return [
    start
      ? Math.max(
          0,
          dates.findIndex((d) => d >= start),
        )
      : 0,
    dates.length - 1,
  ];
}
function chartRows(rows: Array<{ date: string; positionDate?: string }>) {
  return rows.map(({ date, positionDate: _, ...values }) => ({
    ...values,
    time: Date.parse(date) / 86400000,
  }));
}
function chartDay(time: number) {
  const date = new Date(time * 86400000).toISOString().slice(0, 10);
  return format(parseISO(date), "d MMM yy");
}
function valuations(
  prices: Quote[],
  positions: PersonalPosition[],
  account: AccountDetailView,
) {
  const movements = [
    ...account.capitalFlows,
    ...(account.transferDates ?? []).map((date) => ({ date, amount: 1 })),
  ];
  return positionHistory(prices, positions, account.snapshots, movements);
}
type HistoryChartProps = Readonly<{
  mode: Mode;
  prices: Quote[];
  tracker: Quote[];
  account?: AccountDetailView;
  positions: PersonalPosition[];
}>;

function useHistoryChart({
  mode,
  prices,
  tracker,
  account,
  positions,
}: HistoryChartProps) {
  const [range, setRange] = useState<[number, number] | null>(null);
  const matched = matchedPrices(prices, tracker);
  const quotes = mode === "returns" && matched.length > 1 ? matched : prices;
  const accountHistory =
    account && mode === "value" ? valuations(prices, positions, account) : [];
  const dates = (mode === "value" ? accountHistory : quotes).map((q) => q.date);
  const [start, end] = planningDateWindow(
    dates.length,
    range ?? initialWindow(dates, prices),
  );
  const selected = quotes.slice(start, end + 1);
  const values = (() => {
    if (mode === "returns") return performancePath(selected, bankRates);
    if (mode === "prices") return selected;
    return accountHistory.slice(start, end + 1);
  })();
  const data: Array<{ time: number } & Record<string, number | undefined>> =
    chartRows(values);
  const series = lines[mode]
    .map(([id, label], i) => ({
      id,
      label,
      color: planningSeriesColor(i),
      dot: id === "balance" || id === "statement",
    }))
    .filter((s) => data.some((row) => row[s.id] !== undefined));
  const print = mode === "returns" ? percent : money;
  return {
    accountHistory,
    change: setRange,
    data,
    dates,
    end,
    latest: accountHistory.at(-1),
    matched,
    mode,
    positions,
    print,
    series,
    start,
    time: chartDay,
  };
}

type HistoryModel = ReturnType<typeof useHistoryChart>;

function HistoryIntro({ model }: Readonly<{ model: HistoryModel }>) {
  if (model.mode === "returns")
    return (
      <p className="text-muted-foreground">
        Growth since the selected start, before account fees and tax. VUAG
        tracks the S&amp;P 500 in sterling. Both funds reinvest dividends.{" "}
        {model.matched.length > 1
          ? "Only shared trading dates are compared."
          : "No matching benchmark history."}
      </p>
    );
  if (model.mode !== "value") return null;
  return (
    <p className="text-muted-foreground">
      Estimates use confirmed units and cash. Gaps mark funding changes or
      unknown trade dates. Statement totals take priority over rounded units.
      Recorded balances cover the entire account, which may include other
      providers.
    </p>
  );
}

function LatestHistoryValues({ model }: Readonly<{ model: HistoryModel }>) {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2">
      {model.series.map((series) => {
        const index = model.data.findLastIndex(
          (row) => row[series.id] !== undefined,
        );
        const item = model.data[index];
        return item ? (
          <div key={series.id}>
            <div>
              <span style={{ color: series.color }}>●</span> {series.label}
            </div>
            <strong className="text-lg tabular-nums">
              {model.print(item[series.id] ?? 0)}
            </strong>{" "}
            <span className="text-xs text-muted-foreground">
              {model.time(item.time)}
            </span>
          </div>
        ) : null;
      })}
    </div>
  );
}

function HistoryPlot({ model }: Readonly<{ model: HistoryModel }>) {
  return (
    <>
      {model.series.length === 0 ? (
        <p>No observations available yet.</p>
      ) : (
        <>
          <LatestHistoryValues model={model} />
          <PlanningSeriesChart
            label={modes[model.mode]}
            series={model.series}
            data={model.data}
            timeLabel={model.time}
            formatValue={
              model.mode === "returns"
                ? (value) => `${Number(value.toFixed(1))}%`
                : (value) => formatCurrencyAxisTick(value, "GBP")
            }
            formatTooltipValue={model.print}
            fitValues
          />
        </>
      )}
      <PlanningDateRange
        name={modes[model.mode]}
        dates={model.dates}
        precision="day"
        range={[model.start, model.end]}
        onChange={model.change}
      />
    </>
  );
}

function HistoryNotes({ model }: Readonly<{ model: HistoryModel }>) {
  if (model.mode === "returns")
    return (
      <p className="text-xs text-muted-foreground">
        Cash compounds daily at the{" "}
        <a
          className="underline"
          href="https://www.bankofengland.co.uk/boeapps/database/Bank-Rate.asp"
        >
          Bank of England Bank Rate
        </a>
        . Actual savings rates vary. Rates checked {day(bankRateChecked)}. Later
        dates use the last known rate.
      </p>
    );
  if (
    model.mode !== "value" ||
    model.positions.length === 0 ||
    model.latest?.positionDate
  )
    return null;
  return (
    <p>
      A later cash movement means you need to confirm the new units and cash to
      resume estimates.
    </p>
  );
}

function HistoryChart(props: HistoryChartProps) {
  const model = useHistoryChart(props);
  return (
    <div className="space-y-3 text-sm">
      <HistoryIntro model={model} />
      <HistoryPlot model={model} />
      <HistoryNotes model={model} />
    </div>
  );
}
type Review = ReturnType<typeof statementPosition>;
type PositionEditorProps = Readonly<{
  account: AccountDetailView;
  householdId: string;
  catalogue: CatalogueState;
  positions: PersonalPosition[];
}>;

function usePositionEditor({
  account,
  householdId,
  catalogue,
  positions,
}: PositionEditorProps) {
  const prefix = useId();
  const [review, setReview] = useState<Review>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const ref = { householdId, sourceId: `account-${account.id}` };
  const wrapper = account.taxWrapper === "isa" ? "isa" : "pension";
  const product = wrapper === "isa" ? "Vanguard ISA" : "Vanguard SIPP";
  const today = todayIsoDate();
  const pending = review?.position;
  const existing = positions.find((p) => p.date === pending?.date);
  async function save() {
    if (!pending) return;
    const kept = (catalogue.data.positions ?? []).filter(
      (p) =>
        p.householdId !== householdId ||
        p.sourceId !== ref.sourceId ||
        p.date !== pending.date,
    );
    if (
      await catalogue.save({ ...catalogue.data, positions: [...kept, pending] })
    )
      setReview(undefined);
  }
  async function read(file: File) {
    setReview(undefined);
    setError("");
    setReading(true);
    try {
      const result = statementPosition(await vanguardPdf(file), ref, wrapper);
      if (result.position.date > today)
        throw new Error("Check the statement date.");
      setReview(result);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not read this statement.",
      );
    } finally {
      setReading(false);
    }
  }
  function reviewManual(form: FormData) {
    setError("");
    const cash = form.get("cash");
    const parsed = PersonalPosition.safeParse({
      ...ref,
      isin: globalAllCap.isin,
      date: form.get("date"),
      units: Number(form.get("units")),
      cashMinor: minorUnits(typeof cash === "string" ? cash : ""),
      closingMinor: null,
    });
    if (parsed.success) setReview({ position: parsed.data, difference: 0 });
    else setError("Check the date, units and cash.");
  }
  return {
    error,
    existing,
    pending,
    prefix,
    product,
    read,
    reading,
    review,
    reviewManual,
    save,
    setReview,
    today,
    wrapper,
  };
}

type PositionModel = ReturnType<typeof usePositionEditor>;

function PositionHistory({
  positions,
}: Readonly<{ positions: PersonalPosition[] }>) {
  return positions.map((position) => (
    <div
      key={position.date}
      className="flex flex-wrap justify-between gap-2 text-xs"
    >
      <span>{day(position.date)}</span>
      <span>
        {position.units} units · {money(position.cashMinor / 100)} cash
      </span>
      <span>
        {position.closingMinor === null
          ? "Entered manually"
          : money(position.closingMinor / 100)}
      </span>
    </div>
  ));
}

function StatementUpload({ model }: Readonly<{ model: PositionModel }>) {
  return (
    <label htmlFor={model.prefix} className="grid max-w-sm gap-1">
      Read {model.product} from PDF
      <Input
        id={model.prefix}
        type="file"
        accept=".pdf"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void model.read(file);
        }}
      />
    </label>
  );
}

function ManualPositionFields({ model }: Readonly<{ model: PositionModel }>) {
  return (
    <>
      <label htmlFor={`${model.prefix}-date`}>
        Date
        <Input
          type="date"
          id={`${model.prefix}-date`}
          name="date"
          max={model.today}
          required
        />
      </label>
      <label htmlFor={`${model.prefix}-units`}>
        Units
        <Input
          type="number"
          id={`${model.prefix}-units`}
          name="units"
          min={0}
          max={1e10}
          step="any"
          required
        />
      </label>
      <label htmlFor={`${model.prefix}-cash`}>
        Cash (£)
        <Input
          type="number"
          id={`${model.prefix}-cash`}
          name="cash"
          min={-1e12}
          max={1e12}
          step="0.01"
          required
        />
      </label>
    </>
  );
}

function ManualPositionForm({ model }: Readonly<{ model: PositionModel }>) {
  return (
    <details>
      <summary className="cursor-pointer">
        Enter units and cash manually
      </summary>
      <form
        className="flex flex-wrap items-end gap-2 py-2"
        onChange={() => model.setReview(undefined)}
        onSubmit={(event) => {
          event.preventDefault();
          model.reviewManual(new FormData(event.currentTarget));
        }}
      >
        <ManualPositionFields model={model} />
        <Button variant="outline" size="sm">
          Review position
        </Button>
      </form>
    </details>
  );
}

function PositionReview({
  account,
  model,
}: Readonly<{
  account: AccountDetailView;
  model: PositionModel;
}>) {
  const { pending, review } = model;
  if (!pending || !review) return null;
  return (
    <div className="space-y-2 rounded-md border p-3">
      <p>
        Check {model.product} in {account.name} on {day(pending.date)} ·{" "}
        {pending.units} units + {money(pending.cashMinor / 100)} cash
        {pending.closingMinor !== null &&
          ` · closing value ${money(pending.closingMinor / 100)}`}
      </p>
      {!!review.difference && (
        <p>
          The overall statement total differs from the sum of its products by
          1p. The product total is shown here.
        </p>
      )}
      {model.existing && (
        <p>
          This replaces {model.existing.units} units and{" "}
          {money(model.existing.cashMinor / 100)} cash on the same date.
        </p>
      )}
      <Button size="sm" onClick={() => void model.save()}>
        Confirm and {model.existing ? "replace" : "save"} position
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => model.setReview(undefined)}
      >
        Cancel
      </Button>
    </div>
  );
}

function PositionEditor(props: PositionEditorProps) {
  const model = usePositionEditor(props);
  return (
    <div className="space-y-3 border-t pt-3 text-sm">
      <h4 className="font-semibold">{model.product} · units and cash</h4>
      {model.wrapper === "pension" && (
        <p>
          Only the Vanguard SIPP is valued here. Other pension providers are
          excluded, even if the full account is linked to this fund in
          Diversification.
        </p>
      )}
      <PositionHistory positions={props.positions} />
      <p className="text-xs text-muted-foreground">
        Add a regular statement or enter units after a trade. Review the figures
        before adding them to the catalogue. Account balances stay unchanged.
      </p>
      <fieldset
        disabled={!props.catalogue.ready || model.reading}
        className="space-y-3"
      >
        <StatementUpload model={model} />
        <ManualPositionForm model={model} />
        <PositionReview account={props.account} model={model} />
      </fieldset>
      <output>
        {model.reading
          ? "Reading statement…"
          : model.error || props.catalogue.message}
      </output>
    </div>
  );
}
function matchingPositions(
  catalogue: CatalogueState,
  householdId: string,
  id?: string,
) {
  return (catalogue.data.positions ?? [])
    .filter(
      (p) =>
        p.householdId === householdId &&
        p.sourceId === `account-${id}` &&
        p.isin === globalAllCap.isin,
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}
function linkedAccounts(
  accounts: AccountDetailView[],
  catalogue: CatalogueState,
  householdId: string,
) {
  return accounts.filter(
    (a) =>
      a.currency === "GBP" &&
      (matchingPositions(catalogue, householdId, a.id).length > 0 ||
        ((a.taxWrapper === "isa" || a.taxWrapper === "pension") &&
          catalogue.data.allocations.some(
            (l) =>
              l.householdId === householdId &&
              l.sourceId === `account-${a.id}` &&
              l.isin === globalAllCap.isin &&
              l.basisPoints > 0,
          ))),
  );
}
type FundHistoryProps = Readonly<{
  accounts: AccountDetailView[];
  householdId: string;
}>;

function useFundHistory({ accounts, householdId }: FundHistoryProps) {
  const market = useFundMarket(true);
  const tracker = useFundMarket(true, sp500Tracker.isin);
  const catalogue = useCatalogue();
  const [mode, setMode] = useState<Mode>("returns");
  const [id, setId] = useState("");
  const eligible = linkedAccounts(accounts, catalogue, householdId);
  const account = eligible.find((item) => item.id === id) ?? eligible[0];
  const positions = matchingPositions(catalogue, householdId, account?.id);
  return {
    account,
    catalogue,
    chooseAccount: setId,
    eligible,
    market,
    mode,
    positions,
    selectMode: setMode,
    tracker,
  };
}

type FundHistoryModel = ReturnType<typeof useFundHistory>;

function FundHistoryModes({ model }: Readonly<{ model: FundHistoryModel }>) {
  return (
    <div className="flex flex-wrap gap-2">
      {(Object.keys(modes) as Mode[]).map((mode) => (
        <Button
          key={mode}
          size="sm"
          onClick={() => model.selectMode(mode)}
          variant={mode === model.mode ? "secondary" : "outline"}
          aria-pressed={mode === model.mode}
        >
          {modes[mode]}
        </Button>
      ))}
    </div>
  );
}

function ValuationAccount({ model }: Readonly<{ model: FundHistoryModel }>) {
  if (model.mode !== "value") return null;
  if (!model.account)
    return (
      <p>
        {model.catalogue.message ||
          "Link a GBP account to 100% Global All Cap under Diversification to value it."}
      </p>
    );
  return (
    <select
      className={fundSelect}
      aria-label="Valuation account"
      value={model.account.id}
      onChange={(event) => model.chooseAccount(event.target.value)}
    >
      {model.eligible.map((account) => (
        <option key={account.id} value={account.id}>
          {account.taxWrapper === "isa" ? "Vanguard ISA" : "Vanguard SIPP"} ·{" "}
          {account.name} ({account.provider})
        </option>
      ))}
    </select>
  );
}

function FundMarketHistory({ model }: Readonly<{ model: FundHistoryModel }>) {
  if (
    model.market === undefined ||
    (model.mode === "returns" && model.tracker === undefined)
  )
    return <output>Loading prices…</output>;
  return (
    <>
      {!model.market?.prices.length ? (
        <p>Daily prices unavailable for this login.</p>
      ) : (
        <p className="text-xs text-muted-foreground">
          EODHD · GBP closes through {model.market.prices.at(-1)?.date}
          {model.market.priceStatus !== "available" && " · using saved prices"}
        </p>
      )}
      {(model.mode !== "value" || model.account) && (
        <HistoryChart
          key={model.mode + model.account?.id}
          mode={model.mode}
          prices={model.market?.prices ?? []}
          tracker={model.tracker?.prices ?? []}
          account={model.account}
          positions={model.positions}
        />
      )}
    </>
  );
}

export function FundHistory(props: FundHistoryProps) {
  const model = useFundHistory(props);
  const { account, catalogue, mode, positions } = model;
  return (
    <section className="min-w-0 space-y-4 rounded-lg border bg-card p-4">
      <h3 className="font-semibold">{globalAllCap.name}</h3>
      <FundHistoryModes model={model} />
      <ValuationAccount model={model} />
      <FundMarketHistory model={model} />
      {mode === "value" && account && (
        <PositionEditor
          key={account.id}
          account={account}
          householdId={props.householdId}
          catalogue={catalogue}
          positions={positions}
        />
      )}
    </section>
  );
}
