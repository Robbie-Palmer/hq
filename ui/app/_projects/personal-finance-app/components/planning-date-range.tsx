"use client";

import { format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";

export function planningDateWindow(
  length: number,
  range: readonly [number, number] | null,
  defaultEnd = length - 1,
): [number, number] {
  const end = Math.max(0, Math.min(range?.[1] ?? defaultEnd, length - 1));
  const start = Math.min(range?.[0] ?? 0, Math.max(0, end - 1));
  return [start, end];
}

export type CalendarRange = readonly [string, string] | null;

export function visibleWindow(dates: string[], range: CalendarRange) {
  if (!range || dates.length < 2) return planningDateWindow(dates.length, null);
  // Snap missing endpoints inward, keeping two dates when the window collapses.
  const first = dates.findIndex((date) => date >= range[0]);
  const last = dates.findLastIndex((date) => date <= range[1]);
  const start = first === -1 ? dates.length - 1 : first;
  return planningDateWindow(dates.length, [start, Math.max(1, last)]);
}

export function selectedDates(
  dates: string[],
  indices: [number, number] | null,
): CalendarRange {
  if (!indices || (indices[0] === 0 && indices[1] === dates.length - 1))
    return null;
  const from = dates[indices[0]];
  const to = dates[indices[1]];
  return from && to ? [from, to] : null;
}

export function PlanningDateRange({
  dates,
  range,
  onChange,
  name,
  precision = "month",
  endLabel = `${name} end`,
}: Readonly<{
  dates: readonly string[];
  range: readonly [number, number];
  onChange(range: [number, number] | null): void;
  name: string;
  precision?: "month" | "day";
  endLabel?: string;
}>) {
  const [start, end] = range;
  const first = dates[start];
  const last = dates[end];
  if (dates.length < 2 || first == null || last == null) return null;
  const pattern = precision === "day" ? "d MMM yyyy" : "MMM yyyy";
  const startText = format(parseISO(first), pattern);
  const endText = format(parseISO(last), pattern);
  return (
    <fieldset
      aria-label={`${name} date range`}
      className="min-w-0 space-y-3 rounded-md border bg-muted/30 px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
        <span>
          Showing {startText} to {endText}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onChange([0, dates.length - 1])}
        >
          Full range
        </Button>
      </div>
      <Slider
        min={0}
        max={dates.length - 1}
        step={1}
        minStepsBetweenThumbs={1}
        value={[start, end]}
        thumbLabels={[`${name} start`, endLabel]}
        thumbValueTexts={[startText, endText]}
        onValueChange={([nextStart, nextEnd]) => {
          if (nextStart != null && nextEnd != null)
            onChange([nextStart, nextEnd]);
        }}
      />
    </fieldset>
  );
}
