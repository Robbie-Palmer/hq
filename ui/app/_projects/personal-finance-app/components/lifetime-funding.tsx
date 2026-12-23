import { format, parseISO } from "date-fns";
import { Button } from "@/components/ui/button";
import type { Currency } from "../domain";
import type { lifetimeTimeline } from "../domain/lifetime";
import { formatAccountCurrency } from "../lib";

type Timeline = ReturnType<typeof lifetimeTimeline>;
type FundingProps = Readonly<{
  timeline: Timeline;
  currency: Currency;
  jump: (date: string) => void;
}>;

function dateLabel(date: string) {
  return format(parseISO(date), "d MMM yyyy");
}

function FundingFigure({
  label,
  statement,
  gap = false,
  currency,
  jump,
}: Omit<FundingProps, "timeline"> &
  Readonly<{
    label: string;
    statement: Timeline["funding"]["lowest"];
    gap?: boolean;
  }>) {
  return (
    <div className="rounded-md bg-muted/50 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd>
        {statement ? (
          <>
            <strong className={gap ? "text-destructive" : undefined}>
              {formatAccountCurrency(
                gap ? statement.shortfall : statement.balances.accessible,
                currency,
              )}
            </strong>
            <Button
              type="button"
              className="block h-auto px-0 py-1"
              variant="link"
              size="sm"
              aria-label={`Inspect ${label} · ${dateLabel(statement.date)}`}
              onClick={() => jump(statement.date)}
            >
              {dateLabel(statement.date)}
            </Button>
          </>
        ) : (
          "No monthly statement in this period"
        )}
      </dd>
    </div>
  );
}

export function LifetimeFundingOptions({
  timeline: { reserve, unallocated, dates, startDate },
  currency,
}: Pick<FundingProps, "timeline" | "currency">) {
  const money = (n: number) => formatAccountCurrency(n, currency);
  const firstDeposit = dates[1];
  return (
    <>
      {reserve && (
        <div className="space-y-1 rounded-md border p-3">
          <h4 className="font-medium">Covering projected shortfalls</h4>
          <p>
            The estimated reserve is <strong>{money(reserve.cash)}</strong> on{" "}
            {dateLabel(startDate)}
            {reserve.monthly !== null && firstDeposit ? (
              <>
                {" "}
                or <strong>{money(reserve.monthly)} a month</strong> in today’s
                money from {dateLabel(firstDeposit)} through the final
                statement.
              </>
            ) : (
              ". Monthly deposits alone would start too late to cover every bill."
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            The reserve keeps pace with inflation. Any monthly deposits adjust
            for inflation and arrive on statement dates. The reserve pays only
            what other accounts cannot cover, including mortgage payments when
            due.
          </p>
        </div>
      )}
      {unallocated > 0 && (
        <p className="text-muted-foreground">
          Across the forecast, surplus income with no destination totals{" "}
          {money(unallocated)} in today’s money. It cannot cover later bills.
        </p>
      )}
    </>
  );
}

export function LifetimeFunding({ timeline, ...props }: FundingProps) {
  const { beforeStop, nextAccess, bridgeLow, firstGap, lowest } =
    timeline.funding;
  const end = timeline.dates.at(-1);
  const accessInForecast = nextAccess && end && nextAccess <= end;
  return (
    <dl
      aria-label="Funding in today’s money"
      className="grid gap-3 sm:grid-flow-col sm:auto-cols-fr"
    >
      {timeline.stop >= 0 && beforeStop && (
        <FundingFigure
          {...props}
          label={
            timeline.stop === 0
              ? "Available at the start"
              : "Available on the last statement before stopping"
          }
          statement={beforeStop}
        />
      )}
      {timeline.stop >= 0 && (
        <FundingFigure
          {...props}
          label={
            accessInForecast
              ? `Lowest available from the stop date before pension access on ${dateLabel(nextAccess)}`
              : "Lowest available from stopping through the final statement"
          }
          statement={bridgeLow}
        />
      )}
      {(firstGap ||
        accessInForecast ||
        timeline.stop < 0 ||
        lowest?.date !== bridgeLow?.date) && (
        <FundingFigure
          {...props}
          label={
            firstGap
              ? "First monthly shortfall"
              : "Lowest available across all months"
          }
          statement={firstGap ?? lowest}
          gap={Boolean(firstGap)}
        />
      )}
    </dl>
  );
}
