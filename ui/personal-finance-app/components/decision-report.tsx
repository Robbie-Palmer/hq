"use client";

import { Button } from "@hq/ui/button";
import type { HouseholdPlan } from "finance-portfolio";
import type { TimelineEvent } from "personal-finance-contracts/planner-drafts";
import { useEffect, useMemo, useState } from "react";
import type { Currency } from "../domain";
import type { Output } from "../domain/comparisonTasks";
import { formatCurrency, todayIsoDate } from "../lib";
import { riskHeadline } from "./insurance-studies";
import { monthLabel } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Report = Output<"fundingOptions">;
type Props = Readonly<{
  plan: HouseholdPlan;
  currency: Currency;
  protection?: {
    result?: Output<"insuranceRisk">;
    open: () => void;
  };
  addReceipt?: (event: TimelineEvent) => void;
}>;

function choicesHeading(problem: NonNullable<Report["problem"]>) {
  if (problem.beforeStop)
    return "An affected statement comes before retirement";
  if (problem.bridgeEnd && problem.date < problem.bridgeEnd)
    return "An affected statement comes before pension access";
  return "The plan has an unfunded statement";
}

type FundingProps = Props & Readonly<{ result: Report }>;

function FundedPlan({ result, plan, currency }: FundingProps) {
  const money = (value: number) => formatCurrency(value, currency);
  return (
    <p>
      Spending stays covered through <strong>{monthLabel(plan.endDate)}</strong>
      .{" "}
      {result.lowest && (
        <>
          Accessible assets reach their lowest retirement balance of{" "}
          <strong>{money(result.lowest.accessible)}</strong> in{" "}
          {monthLabel(result.lowest.date)}.{" "}
        </>
      )}
      {result.stressed
        ? "Run the paired simulations below to test longer downturns."
        : "A 25% investment fall at retirement had no effect on these balances."}
    </p>
  );
}

function Shortfall({ result, currency }: FundingProps) {
  const problem = result.problem;
  if (!problem) return null;
  const money = (value: number) => formatCurrency(value, currency);
  return (
    <>
      <h4 className="text-base font-semibold">{choicesHeading(problem)}</h4>
      <p className="text-sm">
        The first affected statement has a shortfall of{" "}
        <strong>{money(problem.amount)}</strong> in {monthLabel(problem.date)}.{" "}
        {problem.locked > 0 && (
          <>{money(problem.locked)} is still locked in pensions. </>
        )}
        {problem.bridgeEnd && problem.bridgeGap > 0 && (
          <>
            Unfunded spending between retirement and pension access in{" "}
            {monthLabel(problem.bridgeEnd)} totals {money(problem.bridgeGap)}.
          </>
        )}
      </p>
    </>
  );
}

function ExtraIncome({
  start,
  lastPay,
  extra,
  money,
  addReceipt,
}: Readonly<{
  start: string;
  lastPay: string;
  extra: number;
  money: (value: number) => string;
  addReceipt?: NonNullable<Props["addReceipt"]>;
}>) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2">
      <dt>Extra net income through {monthLabel(lastPay)}</dt>
      <dd className="flex flex-wrap items-center gap-3">
        <strong>{money(extra)}/mo</strong>
        {addReceipt && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              addReceipt({
                kind: "receipt",
                id: crypto.randomUUID(),
                label: "Extra net income",
                date: start,
                through: lastPay,
                amount: extra,
              })
            }
          >
            Try in draft
          </Button>
        )}
      </dd>
    </div>
  );
}

function FundingOptions({ result, plan, currency, addReceipt }: FundingProps) {
  const money = (value: number) => formatCurrency(value, currency);
  const { start, extra, lastPay, redirected } = result;
  if (!start)
    return (
      <p>
        Check the opening balances and earlier cash flows. Future changes cannot
        cover a gap that has already occurred.
      </p>
    );
  return (
    <>
      <p className="text-xs font-medium">
        Options from {monthLabel(start)} through {monthLabel(plan.endDate)} at
        your chosen retirement date
      </p>
      <dl className="divide-y border-y text-sm tabular-nums">
        {extra != null && lastPay && (
          <ExtraIncome
            start={start}
            lastPay={lastPay}
            extra={extra}
            money={money}
            addReceipt={addReceipt}
          />
        )}
        <div className="flex flex-wrap justify-between gap-2 py-2">
          <dt>Reduce ongoing spending</dt>
          <dd className="font-semibold">
            {result.reduction == null
              ? "Spending cuts alone did not close the gap"
              : `${money(result.reduction)}/mo`}
          </dd>
        </div>
      </dl>
      {redirected && (
        <p>
          Pausing the extra pension payments in your savings split leaves{" "}
          <strong>{money(redirected.accessible)} more accessible</strong> before
          retirement. Net worth changes by {money(redirected.worth)}.{" "}
          {redirected.firstGap
            ? `The first gap would be in ${monthLabel(redirected.firstGap)}.`
            : "That covers spending through the forecast."}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Each amount shown covers the forecast when tested on its own. Spending
        cuts follow your spending growth assumption and leave mortgage
        instalments and dated bills unchanged. Extra income is after tax and
        adds no pension contributions.
      </p>
    </>
  );
}

function FundingChoices(props: FundingProps) {
  if (!props.result.problem) return <FundedPlan {...props} />;
  return (
    <>
      <Shortfall {...props} />
      <FundingOptions {...props} />
    </>
  );
}

function useCurrentDate() {
  const [today, setToday] = useState(todayIsoDate);
  useEffect(() => {
    const refresh = () => setToday(todayIsoDate());
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      const now = new Date();
      const midnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
      );
      timer = window.setTimeout(
        () => {
          refresh();
          schedule();
        },
        midnight.getTime() - now.getTime() + 100,
      );
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState !== "visible") return;
      refresh();
      schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, []);
  return today;
}

export function DecisionReport(props: Props) {
  const today = useCurrentDate();
  const input = useMemo(
    () => ({ plan: props.plan, today }),
    [props.plan, today],
  );
  const { run, result, status } = useComparison(input, "fundingOptions");
  useEffect(() => {
    const timer = setTimeout(() => void run(input), 250);
    return () => clearTimeout(timer);
  }, [input, run]);
  return (
    <section
      aria-label="Decision report"
      className="space-y-2 rounded-lg border border-l-4 border-l-primary p-4 text-sm"
    >
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        Decision report
        {result &&
          (result.stressed
            ? " · 25% investment fall at retirement"
            : " · Planned returns")}
      </h3>
      {result ? (
        <FundingChoices {...props} result={result} />
      ) : (
        <output className="block" aria-label="Decision report status">
          {status || "Checking your retirement plan…"}
        </output>
      )}
      {props.currency === "GBP" && props.protection && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          <span>
            {props.protection.result
              ? riskHeadline(props.protection.result)
              : "Could savings cover a loss of earnings?"}
          </span>
          <Button variant="outline" size="sm" onClick={props.protection.open}>
            Compare protection
          </Button>
        </div>
      )}
    </section>
  );
}
