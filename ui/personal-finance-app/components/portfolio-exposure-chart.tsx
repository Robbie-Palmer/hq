"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import type { AssetType, Currency } from "../domain";
import type { ExposureDimension, portfolioExposure } from "../domain/exposure";
import {
  ACCOUNT_COLORS,
  ASSET_TYPE_COLORS,
  ASSET_TYPE_LABELS,
  formatCurrency,
} from "../lib";

function Sources({
  from,
  currency,
}: {
  from: Map<string, number>;
  currency: Currency;
}) {
  return (
    <ul className="space-y-1 pb-3 pl-5 text-xs text-muted-foreground">
      {Array.from(from, ([source, value]) => (
        <li key={source} className="flex justify-between gap-3">
          <span className="[overflow-wrap:anywhere]">{source}</span>
          <span className="tabular-nums">
            {formatCurrency(value, currency)}
          </span>
        </li>
      ))}
    </ul>
  );
}

type Props = {
  preview?: boolean;
  result: ReturnType<typeof portfolioExposure>;
  currency: Currency;
  dimension: ExposureDimension;
};
function pct(amount: number, total: number) {
  const percent = (100 * amount) / total;
  if (percent > 0 && percent < 0.01) return "<0.01%";
  return `${percent.toFixed(percent > 0 && percent < 1 ? 2 : 1)}%`;
}

function color(name: string, i: number, mix: boolean) {
  return mix
    ? ASSET_TYPE_COLORS[name as AssetType]
    : (ACCOUNT_COLORS[i] ?? "var(--muted-foreground)");
}
function ExposureRow({
  item,
  currency,
  preview,
  max,
  total,
}: {
  item: Props["result"]["groups"][number] & { color: string };
  currency: Currency;
  preview?: boolean;
  max: number;
  total: number;
}) {
  const { name, from, amount, color } = item;
  return (
    <details className="group">
      <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-1.5 py-2 text-sm tabular-nums focus-visible:outline-ring">
        <span className="flex min-w-0 items-center gap-2">
          <ChevronRight
            className="size-3.5 shrink-0 text-muted-foreground group-open:rotate-90"
            aria-hidden="true"
          />
          <span className="break-words [overflow-wrap:anywhere]">{name}</span>
        </span>
        <span className="text-muted-foreground">
          {!preview && formatCurrency(amount, currency)}
        </span>
        <strong className="min-w-14 text-right">{pct(amount, total)}</strong>
        <span
          aria-hidden="true"
          className="col-span-3 ml-5 h-1.5 overflow-hidden rounded-sm bg-muted"
        >
          <span
            className="block h-full rounded-sm"
            style={{
              backgroundColor: color,
              width: `${(100 * amount) / max}%`,
            }}
          />
        </span>
      </summary>
      {preview ? (
        <p className="pb-2 text-xs">{amount.toFixed(4)}% of this fund</p>
      ) : (
        <Sources from={from} currency={currency} />
      )}
    </details>
  );
}

function ExposureSearch({
  count,
  value,
  change,
}: {
  count: number;
  value: string;
  change: (value: string) => void;
}) {
  if (count <= 12 && !value) return null;
  return (
    <Input
      type="search"
      aria-label="Search breakdown"
      placeholder={`Search ${count.toLocaleString("en-GB")} results`}
      value={value}
      onChange={(event) => change(event.target.value)}
    />
  );
}

function displayedGroups(
  groups: Props["result"]["groups"],
  mix: boolean,
  query: string,
) {
  return groups
    .map((group, index) => ({
      ...group,
      color: color(group.name, index, mix),
      name: mix
        ? group.name === "property"
          ? "Property equity"
          : ASSET_TYPE_LABELS[group.name as AssetType]
        : group.name,
    }))
    .filter((group) => group.name.toLowerCase().includes(query));
}

function ExposureList({ result, currency, preview, dimension }: Props) {
  const { total, groups } = result;
  const [limit, setLimit] = useState(12);
  const [search, setSearch] = useState("");
  const mix = dimension === "allocation";
  const query = search.trim().toLowerCase();
  const shown = displayedGroups(groups, mix, query);

  const max = mix ? total : groups[0]?.amount || 1;
  return (
    <>
      <ExposureSearch
        count={groups.length}
        value={search}
        change={(value) => {
          setSearch(value);
          setLimit(12);
        }}
      />
      <div className="divide-y">
        {shown.slice(0, limit).map((item) => (
          <ExposureRow
            key={item.name}
            item={item}
            currency={currency}
            preview={preview}
            max={max}
            total={total}
          />
        ))}
        {!shown.length && (
          <p className="text-muted-foreground">
            {search
              ? "No matching results."
              : "No breakdown available for these balances."}
          </p>
        )}
      </div>
      {shown.length > limit && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setLimit(limit + 30)}
        >
          Show more
        </Button>
      )}
    </>
  );
}
function AllocationBar({ result, dimension }: Props) {
  const { groups, total } = result;
  const mix = dimension === "allocation";
  const leading = groups.slice(0, ACCOUNT_COLORS.length);
  const other = groups
    .slice(leading.length)
    .reduce((sum, g) => sum + g.amount, 0);
  return (
    <>
      {" "}
      <div
        className="flex h-5 overflow-hidden rounded-sm bg-muted"
        aria-hidden="true"
      >
        {leading.map(({ name, amount }, i) => (
          <div
            key={name}
            style={{
              backgroundColor: color(name, i, mix),
              width: `${(100 * amount) / total}%`,
            }}
          />
        ))}
        {other > 0 && (
          <div
            className="bg-muted-foreground"
            style={{ width: `${(100 * other) / total}%` }}
          />
        )}
      </div>
      {groups.length > ACCOUNT_COLORS.length && (
        <p className="text-xs text-muted-foreground">
          Top six shown in colour · {pct(other, total)} other classified
        </p>
      )}
      {!mix && groups.length > 0 && (
        <p className="text-xs text-muted-foreground">
          The top bar shows the full allocation. Rows are scaled to the largest
          value in this view.
        </p>
      )}
    </>
  );
}
export function PortfolioExposureChart(props: Props) {
  const { result, currency, preview } = props;
  const { total, unknown } = result;
  return (
    <figure className="min-w-0 space-y-3">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <strong className="text-xl tabular-nums">
          {preview ? "Fund weights" : formatCurrency(total, currency)}
        </strong>
        <span className="text-xs text-muted-foreground">
          {pct(total - unknown, total)} classified
          {unknown > 0 && (
            <>
              {" "}
              · {preview ? "" : formatCurrency(unknown, currency)} unknown (
              {pct(unknown, total)})
            </>
          )}
        </span>
      </figcaption>
      <AllocationBar {...props} />
      <ExposureList {...props} />
      {!preview && result.unknownFrom && unknown > 0.005 && (
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">
            What’s unclassified?
          </summary>
          <Sources from={result.unknownFrom} currency={currency} />
        </details>
      )}
    </figure>
  );
}
