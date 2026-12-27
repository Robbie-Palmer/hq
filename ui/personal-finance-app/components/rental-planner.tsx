"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import type { HouseholdPlan, RentalMonth } from "finance-portfolio";
import type {
  HouseholdScenario,
  RentalProperty,
} from "personal-finance-contracts/planner-drafts";
import { useId } from "react";
import { landlordIncome } from "../domain/propertyScenario";
import { monthAt } from "../domain/workSpending";
import { todayIsoDate } from "../lib";
import type { AssetTrackerContextValue } from "./asset-tracker-provider";
import { RentalResults } from "./rental-results";
import { Amount, monthLabel, selection } from "./tradeoff-fields";

type Props = Readonly<{
  scenario: HouseholdScenario;
  plan?: HouseholdPlan;
  start: string;
  people: readonly { id: string; displayName: string }[];
  pay: AssetTrackerContextValue["employmentPayReferences"];
  change: (next?: RentalProperty) => void;
}>;
type Owner = RentalProperty["owners"][number];
type Fields = Readonly<{
  rental: RentalProperty;
  edit: (patch: Partial<RentalProperty>) => void;
}>;
const grid = "grid grid-cols-2 gap-3 items-end md:grid-cols-3 xl:grid-cols-4";
const small = "text-xs text-muted-foreground";
const panel = "rounded-lg border p-3 space-y-3";

function owner(props: Props, memberId: string, share: number): Owner {
  const pay = props.pay.find((candidate) => candidate.id === memberId);
  const later =
    props.scenario.members.find((member) => member.memberId === memberId)
      ?.monthlyLaterIncome ?? 0;
  return {
    memberId,
    share,
    income: landlordIncome(pay),
    laterIncome: later * 12,
  };
}

function example(props: Props, existing: boolean): RentalProperty {
  const opening = props.plan?.startDate ?? props.start;
  const today = todayIsoDate();
  const firstPurchaseMonth = opening > today ? opening : today;
  const start = existing ? opening : monthAt(firstPurchaseMonth, 1);
  const first = props.scenario.members[0];
  return {
    existing,
    start,
    value: 200_000,
    costBasis: 200_000,
    purchaseFees: 1500,
    region: "england-ni",
    additional: true,
    rent: 1100,
    vacancy: 5,
    repairs: 1200,
    management: 10,
    insurance: 300,
    growth: 1,
    loan: 140_000,
    interestOnly: true,
    rate: 5,
    years: 25,
    resetFee: 999,
    resetRate: 6,
    saleFees: 3000,
    benchmarkRate: 4,
    owners: first ? [owner(props, first.memberId, 100)] : [],
  };
}

function Landlords({ rental, edit, props }: Fields & { props: Props }) {
  const targets = props.scenario.members;
  const unsupported = props.pay.some(
    (pay) =>
      pay.jurisdiction &&
      pay.jurisdiction !== "england-and-northern-ireland" &&
      rental.owners.some((candidate) => candidate.memberId === pay.id),
  );
  function update(memberId: string, patch: Partial<Owner>) {
    edit({
      owners: rental.owners.map((candidate) =>
        candidate.memberId === memberId
          ? { ...candidate, ...patch }
          : candidate,
      ),
    });
  }
  return (
    <details className={panel} open={targets.length > 1}>
      <summary className="cursor-pointer font-medium">
        Ownership and tax
      </summary>
      <p className={small}>
        Shares apply from {monthLabel(rental.start)} until sale and must total
        100%. Check each owner&apos;s annual taxable income before personal
        allowance, excluding rent. These amounts only set tax bands.
      </p>
      {unsupported && (
        <p role="alert">
          One or more owners pay tax outside England and Northern Ireland. This
          illustration uses England and Northern Ireland income tax rates for
          everyone.
        </p>
      )}
      {targets.length === 2 && (
        <Button
          size="sm"
          type="button"
          variant="outline"
          onClick={() =>
            edit({
              owners: targets.map((member) => ({
                ...(rental.owners.find(
                  (candidate) => candidate.memberId === member.memberId,
                ) ?? owner(props, member.memberId, 50)),
                share: 50,
              })),
            })
          }
        >
          Split equally
        </Button>
      )}
      {targets.map(({ memberId }) => {
        const selected = rental.owners.find(
          (candidate) => candidate.memberId === memberId,
        );
        const label =
          props.people.find((person) => person.id === memberId)?.displayName ??
          memberId;
        return (
          <fieldset
            key={memberId}
            className="grid grid-cols-2 gap-2 items-end lg:grid-cols-4"
          >
            <label className="flex items-center gap-2 min-h-9">
              <input
                type="checkbox"
                checked={!!selected}
                disabled={targets.length === 1}
                onChange={() =>
                  edit({
                    owners: selected
                      ? rental.owners.filter(
                          (candidate) => candidate !== selected,
                        )
                      : [...rental.owners, owner(props, memberId, 100)],
                  })
                }
              />
              {label}
            </label>
            {selected && (
              <>
                <Amount
                  label="Share (%)"
                  value={selected.share}
                  max={100}
                  onChange={(share) => update(memberId, { share })}
                />
                <Amount
                  label="While working (£/yr)"
                  value={selected.income}
                  onChange={(income) => update(memberId, { income })}
                />
                <Amount
                  label="After stopping (£/yr)"
                  value={selected.laterIncome}
                  onChange={(laterIncome) => update(memberId, { laterIncome })}
                />
              </>
            )}
          </fieldset>
        );
      })}
    </details>
  );
}

function Month({
  label,
  value,
  change,
}: Readonly<{
  label: string;
  value?: string;
  change: (value?: string) => void;
}>) {
  const id = useId();
  return (
    <label htmlFor={id} className="grid gap-1 text-xs min-w-0">
      {label}
      <Input
        id={id}
        type="month"
        value={value?.slice(0, 7) ?? ""}
        onChange={(event) =>
          change(event.target.value ? `${event.target.value}-01` : undefined)
        }
      />
    </label>
  );
}

function RentalFields({ rental, edit }: Fields) {
  const amount = (
    key: {
      [K in keyof RentalProperty]: RentalProperty[K] extends number ? K : never;
    }[keyof RentalProperty] &
      string,
    label: string,
  ) => (
    <Amount
      label={label}
      value={rental[key]}
      onChange={(value) => edit({ [key]: value })}
    />
  );
  const base = useId();
  const rate = (key: "growth" | "benchmarkRate", label: string) => (
    <label htmlFor={`${base}${key}`} className="grid gap-1 text-xs">
      {label}
      <Input
        id={`${base}${key}`}
        type="number"
        min={-20}
        max={20}
        step="any"
        value={rental[key]}
        onChange={(event) => edit({ [key]: Number(event.target.value) })}
      />
    </label>
  );
  return (
    <>
      <div className={grid}>
        {amount(
          "value",
          rental.existing ? "Current value (£)" : "Purchase price (£)",
        )}
        {amount("rent", "Monthly rent (£)")}
        {amount("loan", rental.existing ? "Balance owed (£)" : "Mortgage (£)")}
        {amount("rate", "Mortgage rate (%)")}
      </div>
      <details className={panel} open>
        <summary className="cursor-pointer font-medium">
          Purchase, letting and sale
        </summary>
        <div className={grid}>
          {rental.existing ? (
            amount("costBasis", "Original cost incl. fees and tax (£)")
          ) : (
            <>
              <Month
                label="Purchase month"
                value={rental.start}
                change={(value) => value && edit({ start: value })}
              />
              <label className="grid gap-1 text-xs">
                <span>Property location</span>
                <select
                  className={selection}
                  value={rental.region}
                  onChange={(event) =>
                    edit({
                      region: event.target.value as RentalProperty["region"],
                    })
                  }
                >
                  <option value="england-ni">England or NI</option>
                  <option value="scotland">Scotland</option>
                  <option value="wales">Wales</option>
                </select>
              </label>
              {amount("purchaseFees", "Legal and buying fees (£)")}
              <label className="flex items-center gap-2 min-h-9 text-xs">
                <input
                  type="checkbox"
                  checked={rental.additional}
                  onChange={(event) =>
                    edit({ additional: event.target.checked })
                  }
                />
                <span>Additional dwelling rates</span>
              </label>
            </>
          )}
          {amount("vacancy", "Rent lost to voids (%)")}
          {amount("management", "Management (% collected)")}
          {amount("repairs", "Repairs (£/yr)")}
          {amount("insurance", "Insurance (£/yr)")}
          {rate("growth", "Real price growth (%/yr)")}
          <Month
            label="Sale month · blank to hold"
            value={rental.saleDate}
            change={(saleDate) => edit({ saleDate })}
          />
          {amount("saleFees", "Selling fees (£)")}
          {rate("benchmarkRate", "Real investment return after tax (%)")}
        </div>
      </details>
      {rental.loan > 0 && (
        <details className={panel}>
          <summary className="cursor-pointer font-medium">
            {rental.interestOnly ? "Interest only" : "Repayment"} ·{" "}
            {rental.years} years
            {rental.resetDate && ` · reset ${monthLabel(rental.resetDate)}`}
          </summary>
          <div className={grid}>
            <label className="grid gap-1 text-xs">
              <span>Loan type</span>
              <select
                className={selection}
                value={rental.interestOnly ? "interest" : "repay"}
                onChange={(event) =>
                  edit({ interestOnly: event.target.value === "interest" })
                }
              >
                <option value="interest">Interest only</option>
                <option value="repay">Repayment</option>
              </select>
            </label>
            {amount("years", "Years remaining")}
            <Month
              label="Refinance month (optional)"
              value={rental.resetDate}
              change={(resetDate) => edit({ resetDate })}
            />
            {rental.resetDate && (
              <>
                {amount("resetRate", "New rate (%)")}
                {amount("resetFee", "Product fee (£)")}
              </>
            )}
          </div>
          <p className={small}>
            Refinancing keeps the remaining term. Interest is paid in arrears,
            so the new rate applies to the following month&apos;s interest. Any
            balance falls due on sale or at the end of the term.
          </p>
        </details>
      )}
    </>
  );
}

export function RentalPlanner(
  props: Props & Readonly<{ months?: RentalMonth[] }>,
) {
  const { scenario, plan, change, months } = props;
  const rental = scenario.rental;
  if (!rental)
    return (
      <section className={panel}>
        <h4 className="font-semibold">Rental property</h4>
        <p>
          Compare a residential let with investing the same cash. Start with
          editable example figures.
        </p>
        <div className="flex gap-2 flex-wrap">
          <Button
            type="button"
            size="sm"
            onClick={() => change(example(props, false))}
          >
            Try buying
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => change(example(props, true))}
          >
            Model an existing let
          </Button>
        </div>
        <p className={small}>
          For a property already in Accounts, use Recorded properties above.
          This example adds a separate property, mortgage and rent.
        </p>
      </section>
    );
  function edit(patch: Partial<RentalProperty>) {
    const current = scenario.rental;
    if (!current) return;
    change({
      ...current,
      ...patch,
      ...(patch.loan === 0 ? { resetDate: undefined } : {}),
    });
  }
  return (
    <section className="min-w-0 space-y-3 text-sm">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <h4 className="font-semibold">
          {rental.existing ? "Existing let" : "Buy to let"} ·{" "}
          {monthLabel(rental.start)}
        </h4>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => change(undefined)}
        >
          Remove from plan
        </Button>
      </div>
      {rental.existing && (
        <p className={small}>
          Opening balances include this property and loan separately. Check they
          are absent from Accounts.
        </p>
      )}
      <RentalFields rental={rental} edit={edit} />
      <Landlords props={props} rental={rental} edit={edit} />
      {plan && months && (
        <RentalResults plan={plan} rental={rental} months={months} />
      )}
      <details className={panel}>
        <summary className="cursor-pointer font-medium">
          Tax assumptions and sources
        </summary>
        <p>
          UK residential letting by individuals taxed in England or Northern
          Ireland. No companies, relief for a former home, other gains or shared
          allowances with taxable funds. Check the income assumptions after
          changing jobs or pension contributions.
        </p>
        <p>
          Rent and operating costs stay level after inflation. Mortgage payments
          are nominal. The model groups rent by tax year using mid-month dates,
          carries forward rental losses and unused interest, and spreads
          estimated income tax across let months. Sale tax uses the nominal
          gain.
        </p>
        <p>
          Current purchase bands and the last reviewed income bands stay fixed.
          The model uses enacted property rates from April 2027, excluding
          proposed further rises.
        </p>
        <div className="flex flex-wrap gap-3 underline">
          <a href="https://www.gov.uk/stamp-duty-land-tax/residential-property-rates">
            SDLT
          </a>
          <a href="https://revenue.scot/taxes/land-buildings-transaction-tax/residential-property">
            LBTT
          </a>
          <a href="https://www.gov.wales/land-transaction-tax-rates-and-bands">
            LTT
          </a>
          <a href="https://www.gov.uk/guidance/changes-to-tax-relief-for-residential-landlords-how-its-worked-out-including-case-studies">
            Interest relief
          </a>
          <a href="https://www.legislation.gov.uk/ukpga/2026/11/section/7/enacted">
            Property rates
          </a>
          <a href="https://www.gov.uk/tax-sell-property/work-out-your-gain">
            Disposal
          </a>
        </div>
      </details>
    </section>
  );
}
