"use client";

import { addMonths, format, parseISO } from "date-fns";
import {
  inheritanceSources,
  inheritanceTax,
} from "finance-tax-rules/inheritance-tax";
import {
  type HouseholdRelationship,
  projectedRelationship,
  type RelationshipChange,
} from "personal-finance-contracts/household-relationships";
import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import {
  changeLabel,
  householdRelationshipLabels,
} from "./household-relationships";
import { Amount, gbp } from "./tradeoff-fields";

const estateLimit = 1_000_000_000;

export function RelationshipForecast({
  relationship,
  change,
}: Readonly<{
  relationship: HouseholdRelationship;
  change: RelationshipChange;
}>) {
  const dateId = useId();
  const [date, setDate] = useState(() =>
    change.when.length === 10
      ? change.when
      : format(addMonths(parseISO(change.when), 1), "yyyy-MM-dd"),
  );
  const [estate, setEstate] = useState(0);
  return (
    <div className="space-y-3 border-t pt-3">
      <h3 className="font-medium">{changeLabel(change)}</h3>
      <p className="text-xs text-muted-foreground">
        If one person leaves their entire estate to the other, how much
        Inheritance Tax might be due? This trial leaves your income tax estimate
        unchanged.
      </p>
      <div className="grid items-end gap-3 sm:grid-cols-2">
        <label htmlFor={dateId} className="grid gap-1 text-xs">
          Test inheritance on
          <Input
            id={dateId}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <Amount
          label="One person’s net estate on that date (£)"
          value={estate}
          onChange={setEstate}
          max={estateLimit}
        />
      </div>
      {estate < 0 || estate > estateLimit ? (
        <p role="alert">Enter an estate between £0 and £1 billion.</p>
      ) : (
        date.length === 10 && (
          <InheritanceOutcomes
            relationship={relationship}
            change={change}
            date={date}
            estate={estate}
          />
        )
      )}
      <InheritanceAssumptions />
    </div>
  );
}

function InheritanceOutcomes({
  relationship,
  change,
  date,
  estate,
}: Readonly<{
  relationship: HouseholdRelationship;
  change: RelationshipChange;
  date: string;
  estate: number;
}>) {
  const status = projectedRelationship(relationship, date);
  const estimate = (kind: HouseholdRelationship["kind"]) =>
    inheritanceTax({
      openingDate: date,
      deathDate: date,
      annualInflation: 0,
      netWealth: estate,
      homeEquity: 0,
      pensionPots: 0,
      scenario: kind === "cohabiting" ? "standard" : "exempt",
    }).tax;
  return (
    <div aria-live="polite" className="space-y-2">
      {!status && (
        <p>The exact day is unknown. Both outcomes are possible this month.</p>
      )}
      {[
        { label: "No change", kind: relationship.kind },
        { label: "With plan", kind: status ?? change.kind },
      ].map(({ label, kind }) => (
        <div key={label} className="flex flex-wrap justify-between gap-2">
          <span>
            {label} · {householdRelationshipLabels[kind]}
          </span>
          {estate > 0 && <strong>{gbp(estimate(kind))} IHT</strong>}
        </div>
      ))}
      {status === "married" || status === "civil-partnership" ? (
        <a
          className="block text-xs underline"
          href="https://www.gov.uk/marriage-allowance"
        >
          Check Marriage Allowance eligibility under this plan
        </a>
      ) : null}
    </div>
  );
}

function InheritanceAssumptions() {
  return (
    <p className="text-xs text-muted-foreground">
      Use the estate after debts, including any taxable pension funds. Assumes
      current UK rates, the full spouse or civil partner exemption where
      applicable, no earlier gifts and no transferred allowances.{" "}
      <a className="underline" href={inheritanceSources.overview}>
        Check IHT rules
      </a>
    </p>
  );
}
