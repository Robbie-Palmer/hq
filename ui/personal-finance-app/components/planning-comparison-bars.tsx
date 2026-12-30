"use client";

import { Button } from "@hq/ui/button";
import { useState } from "react";
import { planningSeriesColor } from "./planning-series-chart";

type ComparisonProps<Item> = Readonly<{
  label: string;
  items: readonly Item[];
  identify(item: Item): string;
  describe(item: Item): string;
  metrics: readonly {
    label: string;
    value(item: Item): number | null;
    format(value: number): string;
  }[];
  selectedId?: string;
  missingValue?(item: Item, metricLabel: string): string;
  description?: string;
}>;

export function PlanningComparisonBars<Item>(props: ComparisonProps<Item>) {
  const { label, metrics, items, description } = props;
  const [metricLabel, setMetricLabel] = useState<string | null>(null);
  const metric =
    metrics.find((option) => option.label === metricLabel) ?? metrics[0];
  if (metric == null || items.length === 0) return null;

  return (
    <section aria-label={label} className="space-y-3">
      <h3 className="font-medium">{label}</h3>
      {description && (
        <p className="text-sm text-muted-foreground">{description}</p>
      )}
      {metrics.length > 1 && (
        <fieldset
          className="flex flex-wrap gap-1"
          aria-label={`${label} measure`}
        >
          {metrics.map(({ label: option }) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant={option === metric.label ? "secondary" : "ghost"}
              aria-pressed={option === metric.label}
              onClick={() => setMetricLabel(option)}
            >
              {option}
            </Button>
          ))}
        </fieldset>
      )}

      <ComparisonValues {...props} metric={metric} />
    </section>
  );
}

function ComparisonValues<Item>({
  items,
  identify,
  describe,
  selectedId,
  missingValue,
  metric,
}: ComparisonProps<Item> &
  Readonly<{ metric: ComparisonProps<Item>["metrics"][number] }>) {
  const values = items.map((item) => ({ item, value: metric.value(item) }));
  const amounts = values.flatMap(({ value }) => (value == null ? [] : [value]));
  const min = Math.min(0, ...amounts);
  const max = Math.max(0, ...amounts);
  const span = max - min || 1;
  const position = (value: number) => ((value - min) / span) * 100;

  return (
    <ul aria-label={metric.label} className="space-y-3">
      {values.map(({ item, value }, index) => {
        const id = identify(item);
        const selected = id === selectedId;
        return (
          <li key={id}>
            <div className="flex justify-between gap-3 text-sm">
              <span className={selected ? "font-semibold" : undefined}>
                {describe(item)}
                {selected && (
                  <span className="text-xs font-normal text-muted-foreground">
                    {" "}
                    (selected)
                  </span>
                )}
              </span>
              {value == null ? (
                <span className="text-right text-muted-foreground">
                  {missingValue?.(item, metric.label) ?? "Unavailable"}
                </span>
              ) : (
                <span className="tabular-nums">{metric.format(value)}</span>
              )}
            </div>

            {value != null && (
              <ComparisonBar {...{ value, index, span, min, max, position }} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ComparisonBar({
  value,
  index,
  span,
  min,
  max,
  position,
}: Readonly<{
  value: number;
  index: number;
  span: number;
  min: number;
  max: number;
  position(value: number): number;
}>) {
  return (
    <div
      aria-hidden="true"
      className="relative mt-1 h-2 overflow-hidden rounded-sm bg-muted"
    >
      <div
        className="absolute inset-y-0 start-0"
        style={{
          backgroundColor: planningSeriesColor(index),
          insetInlineStart: `${position(Math.min(value, 0))}%`,
          width: `${(Math.abs(value) / span) * 100}%`,
        }}
      />
      {min < 0 && max > 0 && (
        <div
          className="absolute inset-y-0 w-px bg-foreground/50"
          style={{ insetInlineStart: `${position(0)}%` }}
        />
      )}
    </div>
  );
}
