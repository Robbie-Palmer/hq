"use client";

import { Button } from "@hq/ui/button";
import type { HouseholdMonth, RentalMonth } from "finance-portfolio";
import type { PropertyChange } from "personal-finance-contracts/property";
import type { AccountDetailView } from "../domain/assetTrackerViews";
import { ukProperty } from "../domain/recordedProperties";
import { monthAt } from "../domain/workSpending";
import { todayIsoDate } from "../lib";
import { blankPeriod, UseFields, useNames } from "./property-profile";
import { RentalBreakdown } from "./rental-breakdown";
import { planningStart } from "./scenario-plan";
import { gbp, monthLabel } from "./tradeoff-fields";

// Keep the input mounted when its date changes. The scenario schema drops this UI key on save.
type Change = PropertyChange & { rowId?: string };
type Props = Readonly<{
  accounts: AccountDetailView[];
  baseCurrency: string;
  people: readonly { id: string; displayName: string }[];
  start: string;
  changes?: Change[];
  rows?: HouseholdMonth[];
  edit: (next?: Change[]) => void;
}>;

function schedule(a: AccountDetailView, { changes = [], start, edit }: Props) {
  const previous = changes
    .filter((c) => c.propertyId === a.id)
    .sort((a, b) => a.date.localeCompare(b.date))
    .at(-1);
  const earliest = planningStart(start);
  const date = monthAt(
    previous && previous.date > earliest ? previous.date : earliest,
    1,
  );
  const prior =
    previous ?? a.propertyProfile?.history.findLast((p) => p.date <= date);
  edit([
    ...changes,
    {
      ...blankPeriod(date),
      ...prior,
      date,
      propertyId: a.id,
      rowId: crypto.randomUUID(),
      saleFees: 0,
      use: "rental",
    },
  ]);
}

function rowKey(c: Change) {
  return c.rowId ?? `${c.propertyId}-${c.date}`;
}
function remove(c: Change, { changes = [], edit }: Props) {
  edit(changes.length === 1 ? undefined : changes.filter((old) => old !== c));
}

export function RecordedProperties(props: Props) {
  const { accounts, changes = [] } = props;
  const homes = accounts.filter((a) => a.isOpen && a.assetType === "property");
  if (!homes.length && !changes.length) return null;
  return (
    <section className="min-w-0 space-y-3 text-sm">
      <h4 className="font-semibold">Recorded properties</h4>
      <p className="text-xs text-muted-foreground">
        Keep the recorded valuation, mortgage and owners. Changes here replace
        saved uses from the first selected month in this scenario only. Enter
        amounts for the whole property. Leave rent and landlord costs out of
        other income and spending. Sales use the forecast value after that
        month’s mortgage payment.
      </p>
      {homes.map((a) => (
        <PropertyCard key={a.id} account={a} {...props} />
      ))}
      {changes
        .filter((c) => !homes.some((a) => a.id === c.propertyId))
        .map((c) => (
          <Button key={rowKey(c)} onClick={() => remove(c, props)}>
            Remove unavailable property change
          </Button>
        ))}
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">
          How property tax is estimated
        </summary>
        <p>
          The forecast pools UK rents and costs by owner. It uses recorded pay
          while working and extra income after work, with England and Northern
          Ireland income tax rates. Main-home periods and the final nine months
          of a qualifying home reduce the gain on sale. It excludes special
          absences and shared occupancy.{" "}
          <a
            className="underline"
            href="https://www.gov.uk/tax-sell-home/let-out-part-of-home"
          >
            Private Residence Relief
          </a>
        </p>
      </details>
    </section>
  );
}

function PropertyCard(props: Props & Readonly<{ account: AccountDetailView }>) {
  const { account: a, changes = [], rows, people, accounts, edit } = props;
  const own = changes.filter((c) => c.propertyId === a.id);
  const months =
    rows?.flatMap(
      (m) => m.propertyMonths?.filter((r) => r.property?.id === a.id) ?? [],
    ) ?? [];
  return (
    <section className="space-y-3 rounded-lg border bg-card p-3">
      <PropertyHeader
        account={a}
        baseCurrency={props.baseCurrency}
        sold={own.some((c) => c.use === "sell")}
        add={() => schedule(a, props)}
      />
      {own.map((c) => (
        <div className="space-y-2 border-l-2 pl-3" key={rowKey(c)}>
          <UseFields
            period={c}
            currency={a.currency}
            change={(next) =>
              edit(
                changes.map((old) =>
                  old === c ? { ...next, rowId: rowKey(c) } : old,
                ),
              )
            }
          />
          <Button size="sm" variant="ghost" onClick={() => remove(c, props)}>
            Remove change
          </Button>
        </div>
      ))}
      <PropertyResult months={months} people={people} accounts={accounts} />
    </section>
  );
}

function PropertyHeader({
  account: a,
  baseCurrency,
  sold,
  add,
}: Readonly<{
  account: AccountDetailView;
  baseCurrency: string;
  sold: boolean;
  add: () => void;
}>) {
  const p = a.propertyProfile;
  const history = p?.history.findLast((h) => h.date <= todayIsoDate());
  const supported =
    baseCurrency === "GBP" &&
    p &&
    ukProperty(p.country) &&
    a.currency === "GBP";
  return (
    <div className="flex flex-wrap justify-between items-center gap-2">
      <div>
        <h5 className="font-medium">{a.name}</h5>
        <p className="text-xs text-muted-foreground">
          {[history && useNames[history.use], p?.region, p?.country]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {supported && !sold && (
        <Button size="sm" variant="outline" onClick={add}>
          Change use or sell
        </Button>
      )}
      {!p && (
        <p>
          Open this property in Accounts and save its purchase and use history
          first.
        </p>
      )}
      {p && !supported && (
        <p>Letting forecasts require a GBP workspace and UK property in GBP.</p>
      )}
    </div>
  );
}

function PropertyResult({
  months,
  people,
  accounts,
}: Readonly<{ months: RentalMonth[] }> & Pick<Props, "people" | "accounts">) {
  const first = months.find((m) => m.use === "rental");
  const sale = months.find((m) => m.sale);
  const active = first ?? sale;
  const p = active?.property;
  if (!active || !p) return null;
  const owners = p.owners
    .map(
      (o) =>
        (people.find((m) => m.id === o.memberId)?.displayName ?? "Owner") +
        " " +
        Number((o.share * p.share).toFixed(2)) +
        "%",
    )
    .join(", ");
  const loans = accounts
    .filter((a) => p.mortgageIds.includes(a.id))
    .map((a) => a.name);
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {owners} · {loans.join(", ") || "No linked mortgage"}
        <br />
        Other taxable income, working / retired{" "}
        {p.owners
          .map((o) => `${gbp(o.income)} / ${gbp(o.laterIncome)}`)
          .join(" · ")}{" "}
        per year
      </p>
      <div className="flex flex-wrap gap-4 tabular-nums">
        {first && (
          <p>
            After costs, tax and mortgage in {monthLabel(first.date)}{" "}
            <strong>{gbp(first.netRent)}</strong>
          </p>
        )}
        {sale && (
          <p>
            {sale.proceeds < 0 ? "Cash needed for sale" : "Net sale proceeds"}{" "}
            in {monthLabel(sale.date)}{" "}
            <strong>{gbp(Math.abs(sale.proceeds))}</strong> after{" "}
            {gbp(sale.cgt)} CGT ·{" "}
            {Number(((sale.relief ?? 0) * 100).toFixed(1))}% residence relief
          </p>
        )}
      </div>
      <RentalBreakdown months={months} key={active.date} />
    </>
  );
}
