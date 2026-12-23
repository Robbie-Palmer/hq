import { format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import type { RetirementStopSearchInput } from "../domain/retirementProjectionRange";
import { useComparison } from "./use-comparison";

function displayDate(date: string) {
  return format(parseISO(date), "d MMM yyyy");
}

export function RetirementStopSearch({
  input,
  onStop,
}: Readonly<{
  input: RetirementStopSearchInput;
  onStop: (date: string) => void;
}>) {
  const { result, run, reset, pending, status } = useComparison(input, "stop");
  const date = result?.date;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-muted-foreground">
        {input.assumption.name} · Find the first day you can stop work and cover
        every payment through {displayDate(input.endDate)}. Only statements
        before that day include pay and pension contributions.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => (pending ? reset() : void run(input))}
        >
          {pending ? "Cancel" : "Find earliest funded stop"}
        </Button>
        <output aria-label="Earliest funded stop">
          {status}
          {date === null && "No funded stop within this horizon."}
          {date && <strong>{displayDate(date)}</strong>}
        </output>
        {date && (
          <Button
            type="button"
            variant="link"
            size="sm"
            onClick={() => onStop(date)}
          >
            Inspect this date
          </Button>
        )}
      </div>
    </div>
  );
}
