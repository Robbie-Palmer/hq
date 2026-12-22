import { format, parseISO } from "date-fns";
import type {
  Currency,
  RetirementCapitalForecast,
  RetirementCapitalForecastPoint,
} from "../domain";
import { formatAccountCurrency } from "../lib";

type StatementProps = Readonly<{
  forecast: RetirementCapitalForecast;
  index: number;
  point: RetirementCapitalForecastPoint;
  currency: Currency;
}>;

function statementTotals(point: RetirementCapitalForecastPoint) {
  return [
    ["Net income", point.retirementIncome.netAmount],
    ["Spending required", point.spendingRequired],
    ["Gross withdrawals", point.grossWithdrawal],
    ["Withdrawal tax", point.tax],
    ["Withdrawal fees", point.fees],
    ["Unfunded spending", point.spendingShortfall],
  ] as const;
}

function StatementActivity({
  point,
  money,
}: Readonly<{
  point: RetirementCapitalForecastPoint;
  money: (amount: number) => string;
}>) {
  const { statement } = point;
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {statementTotals(point).map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{money(value)}</dd>
          </div>
        ))}
      </dl>
      {statement.unallocated > 0 && (
        <p>
          Surplus without a destination · {money(statement.unallocated)}{" "}
          excluded from balances
        </p>
      )}
      {statement.movements.length > 0 && (
        <>
          <p className="text-xs text-muted-foreground">
            Dated entries include pension contributions and one-off receipts
            separately from net income. Bills and instalments are included in
            spending required.
          </p>
          <ul className="divide-y">
            {statement.movements.map((entry, i) => (
              <li
                className="flex justify-between gap-3 py-1"
                key={`${entry.date}-${entry.label}-${i}`}
              >
                <span>
                  {format(parseISO(entry.date), "d MMM yyyy")} ·{" "}
                  {entry.kind === "release"
                    ? "Home equity released"
                    : entry.label}
                </span>
                <span className="tabular-nums">{money(entry.amount)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function LifetimeStatement({
  forecast,
  index,
  point,
  currency,
}: StatementProps) {
  const { statement } = point;
  const previous = forecast.points[index - 1]?.statement.balances;
  const money = (amount: number) => formatAccountCurrency(amount, currency);
  const date = format(parseISO(point.date), "d MMM yyyy");
  return (
    <details className="rounded-md border p-3">
      <summary className="cursor-pointer font-medium">
        {point.openingSnapshot
          ? "Opening balances"
          : "How the month was funded"}{" "}
        · {date}
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-muted-foreground">
          Statement amounts use projected prices. Withdrawals include tax and
          fees. Debt balances are negative.
        </p>
        {!point.openingSnapshot && (
          <StatementActivity point={point} money={money} />
        )}
        <AccountTable
          forecast={forecast}
          previous={previous}
          statement={statement}
          money={money}
          date={date}
        />
      </div>
    </details>
  );
}

const columns = [
  "Opening",
  "Deposits",
  "Return",
  "Transfers",
  "Principal repaid",
  "Withdrawals",
  "Closing",
];

function AccountTable({
  forecast,
  previous,
  statement,
  money,
  date,
}: Readonly<{
  forecast: RetirementCapitalForecast;
  previous: Record<string, number> | undefined;
  statement: RetirementCapitalForecastPoint["statement"];
  money: (amount: number) => string;
  date: string;
}>) {
  function balanceText(amount: number | undefined) {
    return amount == null ? "Unavailable" : money(amount);
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-right text-sm tabular-nums">
        <caption className="sr-only">
          Account balances on {date} at projected prices
        </caption>
        <thead className="bg-muted/50">
          <tr>
            <th className="p-2 text-left" scope="col">
              Account
            </th>
            {columns.map((name) => (
              <th className="p-2" key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {forecast.accounts.map(({ id, name, balance }) => (
            <tr key={id}>
              <th className="p-2 text-left font-medium" scope="row">
                {name}
              </th>
              <td className="p-2">
                {balanceText(previous ? previous[id] : balance)}
              </td>
              <td className="p-2">{money(statement.deposits[id] ?? 0)}</td>
              <td className="p-2">{money(statement.returns[id] ?? 0)}</td>
              <td className="p-2">{money(statement.transfers[id] ?? 0)}</td>
              <td className="p-2">{money(statement.principal[id] ?? 0)}</td>
              <td className="p-2">{money(statement.withdrawals[id] ?? 0)}</td>
              <td className="p-2 font-medium">
                {balanceText(statement.balances[id])}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
