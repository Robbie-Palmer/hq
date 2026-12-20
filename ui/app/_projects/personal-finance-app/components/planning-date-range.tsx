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
