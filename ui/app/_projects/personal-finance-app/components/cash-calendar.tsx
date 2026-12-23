"use client";
import { format, parseISO } from "date-fns";
import { useId, useMemo, useState } from "react";
import { projectCashCalendar } from "../domain/cashCalendar";
import {
  formatAccountCurrency,
  formatCurrencyAxisTick,
  todayIsoDate,
} from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { PlanningSeriesChart } from "./planning-series-chart";

const select = selectAssetTrackerFields(
  "cashSchedule",
  "baseCurrency",
  "emergencyFundAnalysis",
  "financialIndependence",
);
function useCashCalendar() {
  const {
    cashSchedule,
    baseCurrency,
    emergencyFundAnalysis: policy,
    financialIndependence: fi,
  } = useAssetTracker(select);
  const [months, setMonths] = useState(6);
  const [reserveMonths, setReserveMonths] = useState<number>();
  const [optional, setOptional] = useState(false);
  const today = todayIsoDate();
  const schedule = useMemo(
    () => cashSchedule(today, months),
    [cashSchedule, today, months],
  );
  if (!schedule) return null;
  const { accounts, start, end, events, pending, paid } = schedule;
  const name = (id: string) => accounts.find((a) => a.id === id)?.name;
  const sameDay = schedule.sameDay.map(
    ({ accountId, detail }) => `${name(accountId) ?? accountId} · ${detail}`,
  );
  const coverage = reserveMonths ?? policy?.policyTargets[0]?.months ?? 3;
  const need =
    policy?.monthlyEssentialNeed ??
    (fi.representativeAnnualCurrentExpenditure ?? 0) / 12;
  const reserve = coverage * need;
  const hasOptional = events.some((e) => e.kind === "Optional");
  const committed = projectCashCalendar(
    { ...schedule, events: events.filter((e) => e.kind !== "Optional") },
    reserve,
    today,
    policy?.sources,
  );
  const all = hasOptional
    ? projectCashCalendar(schedule, reserve, today, policy?.sources)
    : committed;
  if (!committed || !all)
    return { unavailable: true, pending, paid, sameDay } as const;
  const result = optional ? all : committed;
  const money = (n: number) => formatAccountCurrency(n, baseCurrency);
  const date = (s: string) => format(parseISO(s), "d MMM yyyy");
  return {
    unavailable: false,
    months,
    setMonths,
    coverage,
    setReserveMonths,
    optional,
    setOptional,
    hasOptional,
    money,
    date,
    start,
    end,
    reserve,
    policy,
    result,
    committed,
    all,
    baseCurrency,
    name,
    pending,
    paid,
    sameDay,
  } as const;
}
type Calendar = Extract<
  NonNullable<ReturnType<typeof useCashCalendar>>,
  { unavailable: false }
>;
function CalendarControls({ calendar }: Readonly<{ calendar: Calendar }>) {
  const id = useId();
  const {
    months,
    setMonths,
    coverage,
    setReserveMonths,
    optional,
    setOptional,
    hasOptional,
  } = calendar;
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <h2 className="text-xl font-semibold">Cash calendar</h2>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label htmlFor={`${id}-months`} className="grid gap-1">
          Next {months} months
          <input
            id={`${id}-months`}
            type="range"
            min={1}
            max={24}
            value={months}
            onChange={(e) => setMonths(Number(e.target.value))}
          />
        </label>
        <label htmlFor={`${id}-reserve`} className="grid gap-1">
          Reserve · {coverage} months
          <input
            id={`${id}-reserve`}
            type="range"
            min={0}
            max={Math.max(12, coverage)}
            value={coverage}
            onChange={(e) => setReserveMonths(Number(e.target.value))}
          />
        </label>
        {hasOptional && (
          <label htmlFor={`${id}-optional`} className="flex items-center gap-2">
            <input
              id={`${id}-optional`}
              type="checkbox"
              checked={optional}
              onChange={(e) => setOptional(e.target.checked)}
            />
            <span>Include optional costs</span>
          </label>
        )}
      </div>
    </div>
  );
}
function CalendarSummary({ calendar }: Readonly<{ calendar: Calendar }>) {
  const {
    result,
    money,
    date,
    reserve,
    policy,
    start,
    end,
    hasOptional,
    all,
    committed,
  } = calendar;
  return (
    <>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          ["Available after reserve", money(result.available)],
          ["Reserve", money(reserve)],
          [
            `Lowest cash · ${date(result.cashLow.date)}`,
            money(result.cashLow.cash),
          ],
          [
            `Lowest headroom · ${date(result.low.date)}`,
            money(result.low.headroom),
          ],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="text-xl font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-sm text-muted-foreground">
        From balances at {date(start)} through {date(end)}. Income, transfers,
        routine spending and growth settle monthly. Overdue bills count at
        opening. Missing prices and undated costs are excluded.{" "}
        {policy
          ? "Only eligible cash counts towards the reserve."
          : "Reserve uses current spending."}{" "}
        {hasOptional &&
          "Optional costs change available cash by " +
            money(all.available - committed.available) +
            "."}
      </p>
      {result.firstBreach && (
        <p className="text-sm font-medium">
          First funding gap · {date(result.firstBreach.date)} ·{" "}
          {result.firstBreach.items
            .filter((e) => e.amount < 0)
            .map((e) => e.name)
            .join(", ") || "Cash or reserve shortfall"}
        </p>
      )}
    </>
  );
}
function AccountHeadroom({ calendar }: Readonly<{ calendar: Calendar }>) {
  const { result, money, date, name, baseCurrency } = calendar;
  return (
    <>
      <PlanningSeriesChart
        data={result.days.map((day) => ({
          time: parseISO(day.date).getTime(),
          headroom: day.headroom,
        }))}
        series={[
          {
            id: "headroom",
            label: "After reserve",
            color: "var(--chart-1)",
            step: true,
          },
        ]}
        label="Cash after reserve"
        timeLabel={(time) => format(new Date(time), "d MMM yy")}
        formatValue={(v) => formatCurrencyAxisTick(v, baseCurrency)}
        formatTooltipValue={money}
      />
      <div className="divide-y text-sm">
        {result.accounts.map((a) => (
          <div key={a.id} className="flex flex-wrap justify-between gap-2 py-2">
            <strong>{name(a.id)}</strong>
            <span>
              Low {money(a.balance)} · {date(a.date)}
            </span>
            <span>{money(result.firstBreach ? 0 : a.available)} available</span>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Account limits share one reserve. Estimates without a funding account
        reduce household cash only.
      </p>
    </>
  );
}
function DailyChanges({ calendar }: Readonly<{ calendar: Calendar }>) {
  const { result, money, date, name, start } = calendar;
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">
        Daily changes · {result.days.length} dates
      </summary>
      <div className="divide-y text-sm">
        {result.days.map((day) => (
          <details key={day.date} className="py-2">
            <summary className="cursor-pointer">
              {date(day.date)} · {day.items.length}{" "}
              {day.items.length === 1 ? "change" : "changes"} ·{" "}
              {money(day.headroom)} after reserve
            </summary>
            {day.items.map((e, i) => (
              <div
                key={e.name + i}
                className="flex flex-wrap justify-between gap-2 py-1 pl-4"
              >
                <span>
                  {e.kind} · {e.name} ·{" "}
                  {e.accountId ? name(e.accountId) : "Unassigned"}
                  {e.unfunded && " · Unfunded, account locked"}
                  {e.date < start &&
                    ` · ${e.kind === "Actual" ? "recorded" : "due"} ${date(e.date)}`}
                </span>
                <span>{money(e.amount)}</span>
              </div>
            ))}
          </details>
        ))}
      </div>
    </details>
  );
}
export function CashCalendar() {
  const calendar = useCashCalendar();
  if (!calendar) return null;
  const { pending, paid, sameDay } = calendar;
  const notes = [
    ["Outside calendar", pending],
    ["Recorded before the account balance", paid],
  ] as const;
  return (
    <section
      aria-label="Cash calendar"
      className="space-y-4 rounded-xl border p-4 sm:p-6"
    >
      {sameDay.length > 0 && (
        <div className="space-y-1 text-sm">
          <p className="font-medium">Check same-day payments and receipts</p>
          <p>
            The forecast assumes these are included in the balance recorded on
            the same day. Update the balance if it was recorded first.
          </p>
          {sameDay.map((item, i) => (
            <p key={item + i}>{item}</p>
          ))}
        </div>
      )}
      {calendar.unavailable ? (
        <p>
          Check balances, exchange rates and spending history to project
          available cash.
        </p>
      ) : (
        <>
          <CalendarControls calendar={calendar} />
          <CalendarSummary calendar={calendar} />
          <AccountHeadroom calendar={calendar} />
          <DailyChanges calendar={calendar} />
        </>
      )}
      {notes.map(([title, items]) =>
        items.length > 0 ? (
          <details key={title}>
            <summary className="cursor-pointer text-sm font-medium">
              {title} · {items.length}
            </summary>
            {items.map((item, i) => (
              <p key={item + i} className="py-1 text-sm text-muted-foreground">
                {item}
              </p>
            ))}
          </details>
        ) : null,
      )}
    </section>
  );
}
