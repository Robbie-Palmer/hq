"use client";
import type { HouseholdScenario } from "personal-finance-contracts/planner-drafts";
import { useId } from "react";
import type { availablePensions } from "./scenario-plan";
import { Amount, selection } from "./tradeoff-fields";

type Person = HouseholdScenario["members"][number];
const defaultTerms = {
  intervalMonths: 12,
  transferAmount: 0,
  fee: 0,
  cashMonth: false,
  workplaceFee: 0,
  sippFee: 0,
};
type Sipp = NonNullable<Person["sipp"]>;
type Terms = Readonly<{ s: Sipp; change: (patch: Partial<Sipp>) => void }>;
type SippProps = Readonly<{
  person: Person;
  accounts: ReturnType<typeof availablePensions>;
  update: (patch: Partial<Person>) => void;
}>;
export function SippFields({ person, accounts, update }: SippProps) {
  const id = useId();
  const options = accounts.filter(
    (a) => a.id !== person.pensionAccountId && a.taxWrapper === "pension",
  );
  const s = person.sipp;
  if (!person.pensionAccountId || (!options.length && !s)) return null;

  return (
    <details className="col-span-2 rounded-md border p-3 text-xs">
      <summary className="cursor-pointer font-medium">
        Compare a SIPP{" "}
        {s &&
          "· " +
            (options.find((a) => a.id === s.accountId)?.name ??
              "Check account")}
      </summary>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label htmlFor={id} className="col-span-2 grid gap-1">
          <span>Personal pension for monthly savings</span>
          <select
            id={id}
            className={selection}
            value={s?.accountId ?? ""}
            onChange={(e) =>
              update({
                sipp: e.target.value
                  ? { ...defaultTerms, ...s, accountId: e.target.value }
                  : undefined,
              })
            }
          >
            <option value="">Skip SIPP comparison</option>
            {s && !options.some((a) => a.id === s.accountId) && (
              <option value={s.accountId}>Unavailable pension</option>
            )}
            {options.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {s && (
          <SippTerms
            s={s}
            change={(patch) => update({ sipp: { ...s, ...patch } })}
          />
        )}
      </div>
    </details>
  );
}

function SippTerms({ s, change }: Terms) {
  return (
    <>
      <p className="col-span-2 text-muted-foreground">
        When you apply a monthly split, the forecast uses each account’s growth
        rate. Enter only annual charges missing from those rates.
      </p>
      <Amount
        label="Workplace fees (%/yr)"
        value={s.workplaceFee}
        max={10}
        onChange={(workplaceFee) => change({ workplaceFee })}
      />
      <Amount
        label="SIPP fees (%/yr)"
        value={s.sippFee}
        max={10}
        onChange={(sippFee) => change({ sippFee })}
      />
      <TransferSettings s={s} change={change} />
    </>
  );
}
function TransferSettings({ s, change }: Terms) {
  return (
    <>
      {" "}
      <Amount
        label="Partial transfer (£)"
        value={s.transferAmount}
        onChange={(transferAmount) => change({ transferAmount })}
      />
      <Amount
        label="Every (working months)"
        value={s.intervalMonths}
        step={1}
        max={60}
        onChange={(v) =>
          change({
            intervalMonths: Math.min(60, Math.max(1, Math.round(v))),
          })
        }
      />
      {s.transferAmount > 0 && (
        <>
          <Amount
            label="Charge per transfer (£)"
            value={s.fee}
            onChange={(fee) => change({ fee })}
          />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={s.cashMonth}
              onChange={(e) => change({ cashMonth: e.target.checked })}
            />
            <span>One month out of the market</span>
          </label>
        </>
      )}
      <p className="col-span-2 text-muted-foreground">
        Zero compares direct contributions only. Transfers leave workplace
        contributions running and skip any payment that would empty the pot.
        Check your scheme permits partial transfers.
      </p>
    </>
  );
}
