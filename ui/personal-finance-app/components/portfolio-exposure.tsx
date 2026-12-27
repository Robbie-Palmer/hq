"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import {
  type FundMarket,
  globalAllCap,
  type PersonalDisclosure,
} from "personal-finance-contracts/fund-market";
import { useCallback, useMemo, useState } from "react";
import type { Currency, getDiversification } from "../domain";
import {
  distinctSources,
  type ExposureDimension,
  type ExposureScope,
  exposureTemplate,
  isInvestment,
  portfolioExposure,
  type SourceWeights,
} from "../domain/exposure";
import { defaultFund, fundLinks } from "../domain/fundCatalogue";
import { disclosureWeights } from "../domain/vanguardHoldings";
import { CataloguePicker, fundSelect, useCatalogue } from "./fund-catalogue";
import { FundHoldingsSummary, useFundMarket } from "./fund-market";
import { HoldingsImport } from "./holdings-import";
import { PortfolioExposureChart } from "./portfolio-exposure-chart";
import { TransferComparison } from "./transfer-comparison";

type Data = NonNullable<ReturnType<typeof getDiversification>>;
type Catalogue = ReturnType<typeof useCatalogue>;
type ExposureBarsProps = {
  data: Data;
  automatic: SourceWeights[];
  accountKey?: string;
  preview: boolean;
  text: string;
  dimension: ExposureDimension;
  currency: Currency;
  scope: ExposureScope;
};
const dimensions = [
  ["allocation", "Asset mix"],
  ["holding", "Holdings"],
  ["country", "Geography"],
  ["region", "Property regions"],
  ["sector", "Sector"],
  ["currency", "Currency"],
] as const;
const scopes = [
  ["all", "Whole portfolio"],
  ["financial", "Financial assets"],
  ["investments", "Investments only"],
  ["cash", "Cash only"],
  ["fund", "Individual fund"],
] as const;

function exposureResult({
  automatic,
  accountKey,
  preview,
  data,
  text,
  dimension,
  scope,
}: Omit<ExposureBarsProps, "currency">) {
  try {
    if (preview)
      return portfolioExposure(
        [{ id: "preview", name: "Fund", amount: 100 }],
        "",
        dimension,
        { ids: new Set(["preview"]), weights: automatic[0]?.weights ?? [] },
        "fund",
      );
    return portfolioExposure(
      data.sources,
      text,
      dimension,
      automatic,
      scope,
      accountKey,
    );
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Check the file.",
    };
  }
}

function ExposureBars(props: ExposureBarsProps) {
  const { dimension, scope, preview } = props;
  const result = exposureResult(props);
  if ("error" in result)
    return (
      <p role="alert" className="text-destructive">
        {result.error}
      </p>
    );
  if (!result.total)
    return (
      <p>
        {scope === "fund"
          ? "No valued balance for this fund."
          : "No valued balances in this selection."}
      </p>
    );
  return (
    <PortfolioExposureChart
      result={result}
      preview={preview}
      currency={props.currency}
      dimension={dimension}
    />
  );
}

type AllocationProps = {
  catalogue: Catalogue;
  source: Data["sources"][number];
  current?: Map<string, number>;
  locked: Set<string>;
  householdId: string;
  selected: typeof defaultFund;
};

function otherFundBasisPoints(props: AllocationProps) {
  const { catalogue, source, householdId, selected } = props;
  return catalogue.data.allocations.reduce(
    (total, link) =>
      link.sourceId === source.id &&
      link.householdId === householdId &&
      link.isin !== selected.isin
        ? total + link.basisPoints
        : total,
    0,
  );
}

async function saveAllocation(props: AllocationProps, basisPoints: number) {
  const { catalogue, source, householdId, selected } = props;
  const allocations = catalogue.data.allocations.filter(
    (link) =>
      link.householdId !== householdId ||
      link.sourceId !== source.id ||
      link.isin !== selected.isin,
  );
  if (basisPoints)
    allocations.push({
      householdId,
      sourceId: source.id,
      isin: selected.isin,
      basisPoints,
    });
  const entries = new Map(
    catalogue.data.entries.map((fund) => [fund.isin, fund]),
  );
  entries.set(selected.isin, selected);
  await catalogue.save({
    ...catalogue.data,
    entries: [...entries.values()],
    allocations,
  });
}

function AllocationRow(props: AllocationProps) {
  const { catalogue, source, current, locked, selected } = props;
  const share = Math.round((current?.get(source.id) ?? 0) * 10000);
  const other = otherFundBasisPoints(props);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t py-2">
      <span>
        {source.name}
        {source.instrument ? " · all accounts holding this instrument" : ""}
      </span>
      {locked.has(source.id) ? (
        <span>Linked · {share / 100}%</span>
      ) : (
        <form
          key={selected.isin + share}
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const value = Number(
              new FormData(event.currentTarget).get("share"),
            );
            void saveAllocation(props, Math.round(value * 100));
          }}
        >
          {other > 0 && <span>Up to {(10000 - other) / 100}%</span>}
          <Input
            name="share"
            type="number"
            required
            min={0}
            max={(10000 - other) / 100}
            step="0.01"
            defaultValue={share / 100}
            className="w-24"
            aria-label={`Share of ${source.name} (%)`}
          />
          %
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={!catalogue.ready}
          >
            Save share
          </Button>
        </form>
      )}
    </div>
  );
}

function Allocations({
  choices,
  ...props
}: Omit<AllocationProps, "source"> & {
  choices: Data["sources"];
}) {
  return (
    <details className="rounded-md border p-3 text-xs">
      <summary className="cursor-pointer font-medium">
        Allocate {props.selected.name} to accounts
      </summary>
      <p className="my-2 text-muted-foreground">
        Set the share of each balance invested in this fund. Enter 0 to unlink
        it. These private weights only change diversification. Existing
        instrument and taxable links take priority.
      </p>
      {choices.map((source) => (
        <AllocationRow key={source.id} source={source} {...props} />
      ))}
    </details>
  );
}

function investmentChoices(
  sources: Data["sources"],
  scope: ExposureScope,
  account: string,
) {
  const investments = sources.filter(isInvestment);
  const accounts = new Map(
    investments.map((s) => [s.accountKey ?? s.id, s.accountName ?? s.name]),
  );
  const accountKey =
    (scope === "investments" || scope === "fund") && accounts.has(account)
      ? account
      : undefined;
  const choices = distinctSources(
    investments.filter(
      (s) => !accountKey || (s.accountKey ?? s.id) === accountKey,
    ),
  );
  return { accountKey, accounts, choices };
}

type FundBreakdownProps = {
  drillDown: () => void;
  data: Data;
  text: string;
  currency: Currency;
  dimension: ExposureDimension;
  scope: ExposureScope;
  householdId: string;
};

function fundWeights(
  isin: string,
  saved: PersonalDisclosure | null | undefined,
  market: FundMarket | null | undefined,
) {
  if (saved === undefined) return [];
  if (saved) return disclosureWeights(saved);
  return isin === globalAllCap.isin ? (market?.weights ?? []) : [];
}

function useFundBreakdownModel({
  data,
  scope,
  householdId,
}: FundBreakdownProps) {
  const catalogue = useCatalogue();
  const [selectedId, select] = useState<string>(globalAllCap.isin);
  const [account, setAccount] = useState("");
  const [snapshots, setSnapshots] = useState<
    Record<string, PersonalDisclosure | null>
  >({});
  const onSave = useCallback(
    (isin: string, snapshot: PersonalDisclosure | null) => {
      setSnapshots((old) => ({ ...old, [isin]: snapshot }));
    },
    [],
  );
  const byFund = useMemo(
    () => fundLinks(data.sources, householdId, catalogue.data),
    [data.sources, householdId, catalogue.data],
  );
  const { entries, links, locked } = byFund;
  const selected = entries.get(selectedId) ?? defaultFund;
  const { accountKey, accounts, choices } = investmentChoices(
    data.sources,
    scope,
    account,
  );
  const showFeed =
    selected.isin === globalAllCap.isin &&
    (scope === "fund" || links.has(globalAllCap.isin));
  const market = useFundMarket(links.has(globalAllCap.isin) || showFeed);
  const weights = useMemo(() => {
    const sets = new Map<string, SourceWeights>();
    for (const isin of new Set([...links.keys(), selected.isin])) {
      const fractions = links.get(isin) ?? new Map<string, number>();
      const saved = snapshots[isin];
      sets.set(isin, {
        ids: new Set(fractions.keys()),
        fractions,
        weights: fundWeights(isin, saved, market),
      });
    }
    return sets;
  }, [links, snapshots, market, selected.isin]);
  const automatic = useMemo(
    () =>
      [...weights]
        .filter(([isin]) =>
          scope === "fund" ? isin === selected.isin : links.has(isin),
        )
        .map(([, item]) => item),
    [weights, links, scope, selected.isin],
  );
  const current = links.get(selected.isin);
  const held = choices.some((s) => current?.has(s.id));
  const preview = scope === "fund" && !held;
  const tracked = [...weights.keys()].flatMap((id) => entries.get(id) ?? []);
  return {
    accountKey,
    accounts,
    automatic,
    catalogue,
    choices,
    current,
    entries,
    links,
    locked,
    market,
    onSave,
    preview,
    selected,
    select,
    setAccount,
    showFeed,
    snapshots,
    scope,
    tracked,
  };
}

type FundModel = ReturnType<typeof useFundBreakdownModel>;

function AccountSelect({
  scope,
  accountKey,
  accounts,
  setAccount,
}: {
  scope: ExposureScope;
  accountKey?: string;
  accounts: Map<string, string>;
  setAccount: (value: string) => void;
}) {
  if (scope !== "investments" && scope !== "fund") return null;
  return (
    <label className="block text-xs">
      Investment account
      <select
        className={fundSelect}
        value={accountKey ?? ""}
        onChange={(event) => setAccount(event.target.value)}
      >
        <option value="">All investment accounts</option>
        {[...accounts].map(([id, name]) => (
          <option value={id} key={id}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}

function LinkedFundButtons({
  model,
  drillDown,
}: {
  model: FundModel;
  drillDown: () => void;
}) {
  if (model.scope === "cash") return null;
  return (
    <div className="flex flex-wrap gap-1">
      {[...model.links].map(([isin, shares]) => {
        const name = model.entries.get(isin)?.name;
        if (!name || !model.choices.some((source) => shares.has(source.id)))
          return null;
        return (
          <Button
            type="button"
            variant={isin === model.selected.isin ? "secondary" : "outline"}
            size="sm"
            key={isin}
            className="h-auto max-w-full whitespace-normal text-left"
            onClick={() => {
              model.select(isin);
              drillDown();
            }}
          >
            {name}
          </Button>
        );
      })}
    </div>
  );
}

function FundDisclosureTools({
  model,
  householdId,
}: {
  model: FundModel;
  householdId: string;
}) {
  const { choices, catalogue, current, locked, selected } = model;
  return (
    <div hidden={model.scope === "cash"} className="space-y-3">
      {choices.length > 0 && (
        <Allocations
          catalogue={catalogue}
          choices={choices}
          current={current}
          locked={locked}
          householdId={householdId}
          selected={selected}
        />
      )}
      {model.showFeed && model.snapshots[selected.isin] === null && (
        <FundHoldingsSummary data={model.market} />
      )}
      {model.tracked.map((fund) => (
        <HoldingsImport
          key={fund.isin}
          fund={fund}
          hidden={fund.isin !== selected.isin}
          saved={model.snapshots[fund.isin]}
          onSave={model.onSave}
          providerDate={
            fund.isin === globalAllCap.isin
              ? model.market?.holdingsDate
              : undefined
          }
        />
      ))}
      {model.scope !== "fund" && (
        <p className="text-xs text-muted-foreground">
          The chart combines all linked funds. Choose Individual fund to inspect
          just the selected share class. Unreported weights remain unknown.
        </p>
      )}
      <TransferComparison fund={selected} />
    </div>
  );
}

function FundBreakdown(props: FundBreakdownProps) {
  const model = useFundBreakdownModel(props);
  return (
    <>
      <AccountSelect
        scope={props.scope}
        accountKey={model.accountKey}
        accounts={model.accounts}
        setAccount={model.setAccount}
      />
      {props.scope !== "cash" && (
        <CataloguePicker
          state={model.catalogue}
          entries={model.entries}
          selected={model.selected}
          choose={(isin) => {
            model.select(isin);
            props.drillDown();
          }}
        />
      )}
      <LinkedFundButtons model={model} drillDown={props.drillDown} />
      {model.preview && (
        <p className="text-xs">
          Fund preview · No balance allocated in this selection. Weights only.
        </p>
      )}
      <ExposureBars
        key={
          props.scope +
          props.dimension +
          model.accountKey +
          (props.scope === "fund" ? model.selected.isin : "")
        }
        scope={props.scope}
        data={props.data}
        text={props.text}
        dimension={props.dimension}
        currency={props.currency}
        automatic={model.automatic}
        accountKey={model.accountKey}
        preview={model.preview}
      />
      <FundDisclosureTools model={model} householdId={props.householdId} />
    </>
  );
}

export function PortfolioExposure({
  householdId = "",
  data,
  currency,
}: {
  householdId?: string;
  data: Data | null | undefined;
  currency: Currency;
}) {
  const [scope, setScope] = useState<ExposureScope>("all");
  const [dimension, setDimension] = useState<ExposureDimension>("allocation");
  const [text, setText] = useState("");
  if (!data?.sources.length)
    return <p>No positive assets could be valued for this view.</p>;
  function choose(next: ExposureScope) {
    setScope(next);
    if (dimension === "region" && next !== "all")
      setDimension(next === "fund" ? "holding" : "allocation");
    if (next === "cash") setDimension("currency");
    if (
      next === "fund" &&
      (dimension === "allocation" || dimension === "currency")
    )
      setDimension("holding");
  }
  return (
    <section className="min-w-0 space-y-4 rounded-lg border bg-card p-4 text-sm sm:p-6">
      <ExposureHeader data={data} scope={scope} choose={choose} />
      <DimensionButtons
        data={data}
        scope={scope}
        dimension={dimension}
        choose={setDimension}
      />
      <ExposureNotes
        data={data}
        scope={scope}
        currency={currency}
        dimension={dimension}
      />
      <FundBreakdown
        drillDown={() => choose("fund")}
        householdId={householdId}
        key={householdId}
        scope={scope}
        data={data}
        text={text}
        dimension={dimension}
        currency={currency}
      />
      {scope !== "cash" && scope !== "fund" && (
        <SourceOverrides data={data} text={text} setText={setText} />
      )}
    </section>
  );
}

function DimensionButtons({
  data,
  scope,
  dimension,
  choose,
}: {
  data: Data;
  scope: ExposureScope;
  dimension: ExposureDimension;
  choose: (dimension: ExposureDimension) => void;
}) {
  if (scope === "cash") return null;
  const hasProperty = data.sources.some(
    (source) => source.assetType === "property",
  );
  return (
    <div className="flex flex-wrap gap-1">
      {dimensions.map(([key, name]) => {
        if (key === "region" && (scope !== "all" || !hasProperty)) return null;
        if (scope === "fund" && (key === "allocation" || key === "currency"))
          return null;
        return (
          <Button
            key={key}
            size="sm"
            variant={dimension === key ? "secondary" : "outline"}
            aria-pressed={dimension === key}
            onClick={() => choose(key)}
          >
            {name}
          </Button>
        );
      })}
    </div>
  );
}
function ExposureHeader({
  data,
  scope,
  choose,
}: {
  data: Data;
  scope: ExposureScope;
  choose: (scope: ExposureScope) => void;
}) {
  const cash = data.sources.some((s) => s.cashCurrency);
  const stocks = data.sources.some(isInvestment);
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 className="font-semibold">Portfolio diversification</h3>
        <p className="text-xs text-muted-foreground">
          Latest balances · {data.date}
        </p>
      </div>
      <select
        aria-label="Portfolio scope"
        className="max-w-full rounded-md border bg-background p-2"
        value={scope}
        onChange={(e) => choose(e.target.value as ExposureScope)}
      >
        {scopes.map(([id, name]) => (
          <option
            key={id}
            value={id}
            disabled={
              (id === "cash" && !cash) ||
              (id === "investments" && !stocks) ||
              (id === "financial" &&
                !data.sources.some((s) => s.assetType !== "property"))
            }
          >
            {name}
          </option>
        ))}
      </select>
    </header>
  );
}
function ExposureNotes({
  data,
  scope,
  currency,
  dimension,
}: {
  data: Data;
  scope: ExposureScope;
  currency: Currency;
  dimension: ExposureDimension;
}) {
  const hasHome = data.sources.some((s) => s.assetType === "property");
  const notes = [
    scope === "all"
      ? `Positive assets only. ${hasHome ? "Property equity deducts linked mortgages. " : ""}Standalone debts are excluded.`
      : undefined,
    scope === "cash"
      ? `Cash by account currency, valued in ${currency}.`
      : undefined,
    dimension === "currency" && scope !== "cash"
      ? `Cash uses account currency${scope === "all" && hasHome ? ", property uses valuation currency" : ""}. A fund's quoted currency doesn't tell us its underlying exposure.`
      : undefined,
    dimension === "region"
      ? "Shares of property equity only, after linked mortgages. Set the region in Accounts."
      : undefined,
    dimension === "country" && scope === "all" && hasHome
      ? "Property equity uses the country saved in Accounts. A CSV can override it."
      : undefined,
    dimension === "sector" && scope !== "fund"
      ? "Cash and direct property are shown separately from industry sectors."
      : undefined,
    data.missing.length > 0
      ? `Excluded from the portfolio due to missing valuations · ${data.missing.join(", ")}`
      : undefined,
  ].filter((note): note is string => note !== undefined);
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}
function SourceOverrides({
  data,
  text,
  setText,
}: {
  data: Data;
  text: string;
  setText: (text: string) => void;
}) {
  const [error, setError] = useState("");
  const template = exposureTemplate(data.sources);
  return (
    <details>
      <summary className="cursor-pointer">
        Add underlying holdings from a CSV
      </summary>
      <p className="my-2 text-xs">
        Repeat a source row for each holding. Enter its share of that source as
        a percentage, country and currency code. Matching holding names combine
        across sources. Leave unknowns blank. The file stays in this tab and
        clears on reload.
      </p>
      <a
        className="underline"
        download="portfolio-weights.csv"
        href={`data:text/csv;charset=utf-8,${encodeURIComponent(template)}`}
      >
        Download template
      </a>
      <Input
        className="mt-2"
        type="file"
        accept=".csv,text/csv"
        aria-label="Underlying holdings CSV"
        onChange={async (e) => {
          const file = e.currentTarget.files?.[0];
          if (!file) return;
          e.currentTarget.value = "";
          setError("");
          try {
            setText(await file.text());
          } catch {
            setError("Unable to read the file.");
          }
        }}
      />
      {error && <p role="alert">{error}</p>}
      {text && (
        <Button size="sm" variant="outline" onClick={() => setText("")}>
          Clear weights
        </Button>
      )}
    </details>
  );
}
