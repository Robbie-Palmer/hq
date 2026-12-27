"use client";

import { useEffect, useMemo, useState } from "react";
import type { RetirementStopSearchInput } from "../domain/retirementProjectionRange";
import { type SavingPlan, savingPlan } from "../domain/savingPlan";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { MonthlySaving } from "./monthly-saving";
import { SavingOptions } from "./saving-options";
import { TaxableFunds } from "./taxable-funds";
import { selection, type TradeoffProps } from "./tradeoff-fields";

export type SavingProps = Readonly<{
  plan: SavingPlan;
  pay: NonNullable<TradeoffProps["pay"]>;
}>;

const selectPay = selectAssetTrackerFields(
  "employmentPayReferences",
  "householdAccounts",
  "localDatasetId",
);
function useMemberPlan(
  input: RetirementStopSearchInput,
  person: string,
  open: boolean,
) {
  const {
    employmentPayReferences: people = [],
    householdAccounts,
    localDatasetId,
  } = useAssetTracker(selectPay);
  const pay = people.find((p) => p.id === person) ?? people[0];
  const plan = useMemo(() => {
    if (!open || !pay) return undefined;
    const personal = householdAccounts.filter(
      ({ ownership }) =>
        ownership.kind === "personal" && ownership.memberId === pay.id,
    );
    return savingPlan(input, new Set(personal.map((a) => a.id)));
  }, [open, input, householdAccounts, pay]);
  return { people, pay, plan, localDatasetId };
}

export function SavingPanel({
  input,
}: Readonly<{ input: RetirementStopSearchInput }>) {
  const [open, setOpen] = useState(false);
  const [person, setPerson] = useState("");
  const { people, pay, plan, localDatasetId } = useMemberPlan(
    input,
    person,
    open,
  );
  useSavingLink(open, setOpen);
  return (
    <details
      id="monthly-saving"
      className="min-w-0 space-y-3 text-sm"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        Compare monthly savings and one-off deposits
      </summary>
      {open &&
        (!pay || !plan ? (
          <p>Add current pay details to compare savings.</p>
        ) : (
          <div
            key={JSON.stringify([pay, localDatasetId])}
            className="space-y-4"
          >
            {people.length > 1 && (
              <select
                aria-label="Whose pay to change"
                className={selection}
                value={pay.id}
                onChange={(e) => setPerson(e.target.value)}
              >
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            )}
            <MonthlySaving pay={pay} plan={plan} />
            <details className="space-y-3">
              <summary className="cursor-pointer font-medium">
                Compare a one-off deposit from available cash
              </summary>
              <SavingOptions pay={pay} plan={plan} />
            </details>
            <details id="taxable-funds" className="space-y-3">
              <summary className="cursor-pointer font-medium">
                Compare a taxable fund with ISA withdrawals
              </summary>
              <TaxableFunds pay={pay} plan={plan} />
            </details>
          </div>
        ))}
    </details>
  );
}

function useSavingLink(open: boolean, setOpen: (value: boolean) => void) {
  const [pendingLink, setPendingLink] = useState<string | null>(null);
  useEffect(() => {
    function follow() {
      if (!["#monthly-saving", "#taxable-funds"].includes(location.hash))
        return;
      setPendingLink(location.hash);
      setOpen(true);
    }
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [setOpen]);
  useEffect(() => {
    if (!open || pendingLink == null) return;
    const section = document.getElementById(pendingLink.slice(1));
    if (
      pendingLink === "#taxable-funds" &&
      section instanceof HTMLDetailsElement
    )
      section.open = true;
    section?.scrollIntoView?.();
    setPendingLink(null);
  }, [open, pendingLink]);
}
