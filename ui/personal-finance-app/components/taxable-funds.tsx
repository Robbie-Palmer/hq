"use client";

import { Button } from "@hq/ui/button";
import { Input } from "@hq/ui/input";
import { ukTaxYearForDate } from "finance-tax-rules/historical-salary";
import { fundRules } from "finance-tax-rules/taxable-fund";
import { globalAllCap as fund } from "personal-finance-contracts/fund-market";
import {
  type FundScenario,
  FundScenarioSchema,
  fundLinkIssue,
  investorAssumptions,
} from "personal-finance-contracts/planner-drafts";
import { useId, useState } from "react";
import type { compareFunds } from "../domain/equityFunds";
import { eligibleFunds, type FundTrial } from "../domain/equityFunds";
import { taxableSalary } from "../domain/taxPolicy";
import { monthDistance } from "../domain/workSpending";
import { todayIsoDate } from "../lib";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { useCatalogue } from "./fund-catalogue";
import { UnitValuation } from "./fund-market";
import {
  PlanningSeriesChart,
  planningSeriesColor,
} from "./planning-series-chart";
import { PlanningTimeSlider } from "./planning-time-slider";
import type { SavingProps } from "./saving-panel";
import { compact, fieldGrid, gbp, selection } from "./tradeoff-fields";
import { useComparison } from "./use-comparison";

type Paths = ReturnType<typeof compareFunds>;
const money = (pence: number) => gbp(pence / 100);

function pathLabel(path: Paths[number]) {
  const first = path.withdrawal === "isa-first" ? "ISA first" : "Fund first";
  return path.migration === "none" ? first : `${first} + Bed and ISA`;
}

function YearDetails({ path, index }: { path: Paths[number]; index: number }) {
  const row = path.years[index];
  if (!row) return null;
  const figures = [
    ["Reinvested income", row.distribution],
    ["Capital change", row.appreciation],
    ["Extra income tax", row.incomeTax],
    ["Fund sold", row.salePence],
    ["Gain or loss realised", row.gain],
    ["Extra CGT", row.capitalTax],
    ["Moved to ISA", row.transfer],
    ["ISA drawn", row.isaDraw],
    ["Spending funded", row.paid],
    ["Spending gap", row.shortfall],
    ["Fund remaining", row.closing.market],
    ["Pooled cost remaining", row.closing.cost],
    ["ISA remaining", row.closing.isa],
    ["Losses carried forward", row.closing.losses],
    ["Cash or tax due", row.closing.cash],
    ["After selling both", row.liquidated],
  ] as const;
  return (
    <div className="space-y-2">
      <p className="font-medium">
        {pathLabel(path)} · {row.taxYear} · {row.ruleYear} rules
        {row.savingsYear !== row.ruleYear &&
          ` with ${row.savingsYear} savings rates`}{" "}
        · {row.retired ? "Retired" : "Working"}
      </p>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {figures.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums">{money(value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Results({ paths }: { paths: Paths }) {
  const [active, setActive] = useState(0);
  const [index, setIndex] = useState(0);
  const path = paths[active];
  if (!path) return null;
  const data = path.years.map(({ year }, i) => ({
    time: year,
    ...Object.fromEntries(
      paths.map((p, j) => [`path${j}`, (p.years[i]?.liquidated ?? 0) / 100]),
    ),
  }));
  return (
    <div className="min-w-0 space-y-3 border-t pt-3">
      <h4 className="font-medium">
        What you could spend after selling the remaining fund
      </h4>
      <p className="text-xs text-muted-foreground">
        Each point includes the ISA and deducts tax on a full sale that year,
        after planned withdrawals. Compare spending funded as well as the final
        balance. Select a strategy to inspect its actual sales.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {paths.map((p, i) => (
          <button
            key={pathLabel(p)}
            type="button"
            aria-pressed={i === active}
            onClick={() => setActive(i)}
            className="rounded-md border p-3 text-left aria-pressed:border-primary aria-pressed:bg-muted/40"
          >
            <span className="flex flex-wrap items-center gap-2">
              <span
                className="size-3 rounded-full"
                style={{ backgroundColor: planningSeriesColor(i) }}
              />
              {pathLabel(p)}
              <strong className="ml-auto tabular-nums">
                {money(p.net)} left
              </strong>
            </span>
            <span className="text-xs text-muted-foreground">
              {money(p.paid)} spent · {money(p.tax)} extra tax through sale ·{" "}
              {money(p.moved)} moved to ISA
            </span>
            {p.firstGap && (
              <span className="block font-medium text-destructive">
                First shortfall in year {p.firstGap}
              </span>
            )}
          </button>
        ))}
      </div>
      <PlanningSeriesChart
        data={data}
        label="Fund and ISA after selling each year"
        timeLabel={(time) => `Year ${time}`}
        formatValue={compact}
        formatTooltipValue={gbp}
        selected={index + 1}
        series={paths.map((p, i) => ({
          id: `path${i}`,
          label: pathLabel(p),
          color: planningSeriesColor(i),
          dot: data.length === 1,
          opacity: i === active ? 1 : 0.65,
        }))}
      />
      <PlanningTimeSlider
        label="Inspect year"
        maximum={data.length}
        minimum={1}
        display={String(index + 1)}
        value={index + 1}
        onChange={(year) => setIndex(year - 1)}
      />
      <YearDetails path={path} index={index} />
    </div>
  );
}

function Field({
  label,
  name,
  initial,
  min = 0,
  max = 100000000,
  whole = false,
  control,
}: {
  label: string;
  name: string;
  initial?: number;
  min?: number;
  max?: number;
  whole?: boolean;
  control?: {
    value: string;
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  };
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="grid min-w-0 gap-1 text-xs">
      {label}
      <Input
        id={id}
        type="number"
        required
        name={name}
        defaultValue={initial}
        {...control}
        min={min}
        max={max}
        step={whole ? 1 : 0.01}
      />
    </label>
  );
}

function Method() {
  return (
    <details className="space-y-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer">
        How tax and sales are estimated
      </summary>
      <p>
        One person, one accumulation share class, constant nominal amounts and
        full tax years. Income is included in total return and increases the
        pooled cost. Use the annual tax statement for a{" "}
        <a
          href="https://www.gov.uk/hmrc-internal-manuals/capital-gains-manual/cg57707"
          className="underline"
        >
          UK fund
        </a>{" "}
        or excess reportable income deemed received that year for an{" "}
        <a
          className="underline"
          href="https://www.gov.uk/government/publications/offshore-funds-self-assessment-helpsheet-hs265/hs265-offshore-funds"
        >
          offshore reporting fund
        </a>
        . Excludes non-reporting funds, cash distributions, equalisation and
        foreign tax credits.
      </p>
      <p>
        Extra tax compares your income and gains with and without this fund,
        including any Personal Allowance lost. Assumes losses are claimed. Each
        year ends with one{" "}
        <a
          className="underline"
          href="https://www.gov.uk/hmrc-internal-manuals/capital-gains-manual/cg51550"
        >
          pooled sale
        </a>{" "}
        to cover tax, spending and{" "}
        <a
          className="underline"
          href="https://www.gov.uk/guidance/manage-isa-subscriptions-for-your-investors"
        >
          Bed and ISA
        </a>{" "}
        purchases. No other trades, dealing fees, same-day or following 30-day
        taxable purchases. ISA withdrawals do not restore room.
      </p>
    </details>
  );
}

const selectFunds = selectAssetTrackerFields(
  "fundScenarios",
  "saveFundScenarios",
  "accountDetails",
  "householdAccounts",
  "localDatasetId",
);
const globalAllCap = fund.isin;

function memberFunds(scenarios: readonly FundScenario[], memberId: string) {
  return scenarios.filter((scenario) => scenario.memberId === memberId);
}

function editableFundRows(
  all: readonly FundScenario[],
  mine: readonly FundScenario[],
  memberId: string,
  savedId: string | undefined,
) {
  return [
    ...all.filter((scenario) => scenario.memberId !== memberId),
    ...mine.filter((scenario) => scenario.id !== savedId),
  ];
}

export function TaxableFunds(props: SavingProps) {
  const tracker = useAssetTracker(selectFunds);
  const all = tracker.fundScenarios ?? [];
  const [mine, setMine] = useState(memberFunds(all, props.pay.id));
  const [id, setId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const saved = mine.find((s) => s.id === id);
  const accounts = eligibleFunds(tracker, props.plan, props.pay.id);
  async function persist(next?: FundScenario, applyToAll = false) {
    const rows = editableFundRows(all, mine, props.pay.id, saved?.id);
    const updated =
      next?.accountId && applyToAll
        ? rows.map((row) =>
            row.accountId && row.memberId === next.memberId
              ? {
                  ...row,
                  ...investorAssumptions(next),
                  ...(next.rules === "start-year" ? { date: next.date } : {}),
                }
              : row,
          )
        : rows;
    const desired = next ? [...updated, next] : updated;
    const issue = fundLinkIssue(desired);
    if (issue) {
      setMessage(issue);
      return;
    }
    setBusy(true);
    setMessage("Saving…");
    try {
      const memberScenarios = memberFunds(desired, props.pay.id);
      await tracker.saveFundScenarios({
        localDatasetId: tracker.localDatasetId,
        memberId: props.pay.id,
        previous: mine,
        scenarios: memberScenarios,
      });
      setMine(memberScenarios);
      setId(next?.id ?? "");
      setMessage(next ? "Comparison saved." : "Comparison deleted.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      {mine.length > 0 && (
        <label className="grid gap-1 text-xs">
          Saved comparison
          <select
            className={selection}
            value={id}
            disabled={busy}
            onChange={(e) => {
              setId(e.target.value);
              setMessage("");
            }}
          >
            <option value="">New comparison</option>
            {mine.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.accountId ? " · linked" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
      <FundEditor
        otherFunds={mine.filter((f) => f.accountId && f.id !== saved?.id)}
        shared={mine.find((s) => s.accountId && s.id !== saved?.id)}
        key={saved?.id ?? "new"}
        {...props}
        accounts={accounts}
        saved={saved}
        persist={persist}
        busy={busy}
        message={message}
        setMessage={setMessage}
      />
    </div>
  );
}

function canDelete(fund: FundScenario | undefined) {
  return !!fund && !fund.entries;
}
function changesHistory(
  saved: FundScenario | undefined,
  account: string,
  isin: string,
  cost: number,
) {
  return (
    saved?.entries &&
    (saved.accountId !== account ||
      saved.isin !== isin ||
      cost !== saved.pooledCost)
  );
}

function FundEditor({
  otherFunds,
  shared,
  plan,
  pay,
  accounts,
  saved,
  persist,
  busy,
  message,
  setMessage,
}: SavingProps & {
  accounts: SavingProps["plan"]["accounts"];
  otherFunds: FundScenario[];
  shared?: FundScenario;
  saved?: FundScenario;
  persist: (next?: FundScenario, applyToAll?: boolean) => Promise<void>;
  busy: boolean;
  message: string;
  setMessage: (message: string) => void;
}) {
  const nameId = useId();
  const isinId = useId();
  const catalogue = useCatalogue();
  const [existing, setExisting] = useState(!!saved);
  const [offshore, setOffshore] = useState(
    saved?.fund === "offshore-reporting-accumulation",
  );
  const [isin, setIsin] = useState(saved?.isin ?? "");
  const [link, setLink] = useState(saved?.accountId ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const comparison = useComparison(plan, "funds");
  const { date, jurisdiction, values } = comparisonDefaults(
    saved,
    plan,
    pay,
    shared,
  );
  const [amount, setAmount] = useState(String(values.amount ?? ""));
  const year = ukTaxYearForDate(date);
  if (jurisdiction === "scotland")
    return (
      <p>
        Combined income and investment tax rules are unavailable for this region
        or year.
      </p>
    );
  const rules = fundRules(year, jurisdiction);
  const limit = rules.household.isaAnnualAllowancePence;

  return (
    <section className="min-w-0 space-y-4 rounded-lg border p-4">
      <h3 className="font-semibold">Taxable equity fund and ISA</h3>
      <p>
        Compare selling a fund in a general investment account with drawing from
        an ISA first. Enter spare ISA room to test selling and buying back
        inside the ISA each year.
      </p>
      <form
        className="space-y-3"
        onChange={() => {
          comparison.reset();
          setMessage("");
          setConfirmDelete(false);
        }}
        onSubmit={(e) => {
          e.preventDefault();
          const fields = new FormData(e.currentTarget);
          const trial = parseTrial(
            fields,
            date,
            jurisdiction,
            existing,
            offshore,
          );
          if (
            (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
              "save" &&
            pay
          ) {
            if (changesHistory(saved, link, isin, trial.pooledCost)) {
              setMessage(
                "This fund has broker records. Update the cost through Imports and keep the account and ISIN unchanged.",
              );
              return;
            }
            const parsed = FundScenarioSchema.safeParse({
              entries: saved?.entries,
              ...trial,
              memberId: pay.id,
              id: saved?.id ?? crypto.randomUUID(),
              name: fields.get("name") || "Fund comparison",
              isin: isin || undefined,
              accountId: link || undefined,
            });
            if (!parsed.success) {
              setMessage(
                parsed.error.issues[0]?.message ?? "Check your inputs.",
              );
              return;
            }
            void persist(parsed.data, fields.has("applyToAll"));
          } else void comparison.run(trial);
        }}
      >
        <div className={fieldGrid}>
          {pay && (
            <label htmlFor={nameId} className="grid gap-1 text-xs">
              Comparison name
              <Input
                id={nameId}
                name="name"
                maxLength={160}
                defaultValue={saved?.name}
                placeholder="Fund comparison"
              />
            </label>
          )}
          <label htmlFor={isinId} className="grid min-w-0 gap-1 text-xs">
            Share class or ISIN (optional)
            <Input
              id={isinId}
              list="fund-classes"
              placeholder="Search or enter ISIN"
              maxLength={12}
              pattern="[A-Z]{2}[A-Z0-9]{9}[0-9]"
              value={isin}
              onChange={(e) => {
                const value = e.target.value.toUpperCase();
                setIsin(value);
                if (value === globalAllCap) setOffshore(false);
              }}
            />
            <datalist id="fund-classes">
              <option value={globalAllCap}>{fund.name}</option>
              {catalogue.data.entries
                .filter((e) => e.isin !== globalAllCap)
                .map((e) => (
                  <option key={e.isin} value={e.isin}>
                    {e.name}
                  </option>
                ))}
            </datalist>
          </label>
          <label className="grid min-w-0 gap-1 text-xs">
            Tax rules
            <select
              name="rules"
              className={selection}
              defaultValue={saved?.rules ?? shared?.rules ?? "reviewed"}
            >
              <option value="reviewed">Update by tax year</option>
              <option value="start-year">Hold {year} rules fixed</option>
            </select>
          </label>
        </div>
        {isin === globalAllCap && (
          <>
            <p className="text-xs">
              <a
                className="underline"
                href="https://www.vanguard.co.uk/professional/product/fund/equity/8617/GB00BD3RZ582"
              >
                Vanguard FTSE Global All Cap Index Fund · GBP Acc
              </a>{" "}
              · UK fund holding global equities. Use units × NAV for market
              value and your annual tax statement for distributions.
            </p>
            <UnitValuation
              existing={existing}
              apply={(value) => {
                setAmount(value);
                comparison.reset();
                setMessage("");
                setConfirmDelete(false);
              }}
            />
          </>
        )}
        <div className={fieldGrid}>
          <label className="grid min-w-0 gap-1 text-xs">
            Accumulation fund
            <select
              className={selection}
              disabled={isin === globalAllCap}
              value={offshore ? "offshore" : "uk"}
              onChange={(e) => setOffshore(e.target.value === "offshore")}
            >
              <option value="uk">UK equity</option>
              <option value="offshore">Offshore reporting equity</option>
            </select>
          </label>
          <Field
            name="growth"
            label="Total return after fees (%)"
            initial={Number((values.totalReturn * 100).toFixed(2))}
            min={-99.99}
            max={100}
          />
          <Field
            name="yield"
            label={
              offshore
                ? "Excess reportable income (%)"
                : "Dividend yield within return (%)"
            }
            initial={Number((values.incomeYield * 100).toFixed(2))}
            max={100}
          />
          <Field
            name="amount"
            label={existing ? "Fund market value (£)" : "New fund purchase (£)"}
            control={{
              value: amount,
              onChange: (e) => setAmount(e.target.value),
            }}
          />
          <Field
            name="isa"
            label="ISA in the same fund (£)"
            initial={values.isa}
          />
          <label className="flex items-center gap-2 py-2">
            <input
              type="checkbox"
              checked={existing}
              disabled={!!link}
              onChange={(e) => setExisting(e.target.checked)}
            />
            Already own the fund
          </label>
          {existing && (
            <Field
              name="cost"
              label="Pooled cost incl. prior reinvested income and purchase fees (£)"
              initial={values.pooledCost}
            />
          )}
        </div>
        <div className={fieldGrid}>
          <Field
            name="pay"
            label="Annual pay after sacrifice, before tax (£)"
            initial={values.pay}
          />
          <Field
            name="work"
            label="Years before retirement"
            initial={values.workingYears}
            max={100}
            whole
          />
          <Field
            name="retirement"
            label="Years in retirement"
            initial={values.retirementYears}
            max={100}
            whole
          />
          <Field
            name="income"
            label="Taxable pension and other pay in retirement (£/yr)"
            initial={values.retirementIncome}
          />
          <Field
            name="draw"
            label="Retirement spending from fund and ISA (£/yr)"
            initial={values.draw}
          />
        </div>
        <fieldset className="space-y-2">
          <legend className="font-medium">Bed and ISA</legend>
          <div className={fieldGrid}>
            <Field
              name="first"
              label="Unused ISA room in first year (£)"
              initial={values.firstRoom}
              max={limit / 100}
            />
            <Field
              name="later"
              label="Room in each later year (£)"
              initial={values.laterRoom}
              max={limit / 100}
            />
            <label className="flex items-center gap-2 py-2">
              <input
                type="checkbox"
                name="exempt"
                defaultChecked={saved?.exemptOnly ?? true}
              />
              Limit moves to gains covered by losses and the annual exemption
            </label>
          </div>
        </fieldset>
        <details className="space-y-2">
          <summary className="cursor-pointer font-medium">
            Other investments each year
          </summary>
          <div className={fieldGrid}>
            <Field
              name="dividends"
              label="Other taxable dividends (£)"
              initial={values.dividends}
            />
            <Field
              name="interest"
              label="Taxable savings interest (£)"
              initial={values.interest}
            />
            <Field
              name="gains"
              label="Other net gains before exemption (£)"
              initial={values.gains}
            />
          </div>
        </details>
        <AccountLink
          amount={Number(amount)}
          otherFunds={otherFunds}
          shared={!!shared}
          accounts={accounts}
          link={link}
          choose={(value) => {
            setLink(value);
            if (value) setExisting(true);
          }}
        />
        <p className="text-xs text-muted-foreground">
          Starts in {year}. Annual updates include the{" "}
          <a
            className="underline"
            href="https://www.legislation.gov.uk/ukpga/2026/11/section/5/enacted"
          >
            2027–28 savings rates
          </a>
          . Where rules are unknown, the last reviewed values carry forward.
        </p>
        <FundActions
          busy={busy}
          pending={comparison.pending}
          canSave={!!pay}
          saved={canDelete(saved)}
          confirmDelete={confirmDelete}
          remove={() => {
            if (confirmDelete) void persist();
            else setConfirmDelete(true);
          }}
        />
        {message && <p role="status">{message}</p>}
      </form>
      <Method />
      {comparison.status && <p role="status">{comparison.status}</p>}
      {comparison.result && <Results paths={comparison.result} />}
    </section>
  );
}

function AccountLink({
  amount,
  otherFunds,
  shared,
  accounts,
  link,
  choose,
}: {
  amount: number;
  otherFunds: FundScenario[];
  shared: boolean;
  accounts: SavingProps["plan"]["accounts"];
  link: string;
  choose: (id: string) => void;
}) {
  return (
    <>
      {" "}
      {(accounts.length > 0 || link) && (
        <div className="space-y-1">
          <label className="grid gap-1 text-xs">
            Use pooled cost in household forecast
            <select
              className={selection}
              value={link}
              onChange={(e) => {
                choose(e.target.value);
              }}
            >
              <option value="">Comparison only</option>
              {link && !accounts.some((a) => a.id === link) && (
                <option value={link} disabled>
                  Link unavailable · check ownership and wrapper
                </option>
              )}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {gbp(a.balance)}
                </option>
              ))}
            </select>
          </label>
          {link && shared && (
            <label className="flex gap-2 items-center text-sm">
              <input type="checkbox" name="applyToAll" />
              Apply income and tax settings to all my linked funds on save,
              including the start date if using fixed rules.
            </label>
          )}
          {link && (
            <p className="text-xs text-muted-foreground">
              Add a separate comparison for each fund in this account. For a
              mixed account enter distinct ISINs, market values and each fund’s
              own cost. Matching ISINs pool costs across providers. Update after
              trades and distributions.
            </p>
          )}
          {link && (
            <Allocation link={link} amount={amount} others={otherFunds} />
          )}
        </div>
      )}
    </>
  );
}

function newFundValues(
  plan: SavingProps["plan"],
  pay: SavingProps["pay"],
  date: string,
) {
  const salary = taxableSalary(pay);
  const work = Math.max(
    0,
    Math.round(monthDistance(date, plan.retirementDate) / 12),
  );
  const retirement = Math.max(
    1,
    Math.round(monthDistance(date, plan.endDate) / 12) - work,
  );
  return {
    pay: salary,
    workingYears: work,
    retirementYears: retirement,
    amount: undefined,
    pooledCost: undefined,
    isa: 0,
    retirementIncome: 0,
    draw: 0,
    firstRoom: 0,
    laterRoom: 0,
    dividends: 0,
    interest: 0,
    gains: 0,
    totalReturn: 0.05,
    incomeYield: 0.02,
  };
}

function parseTrial(
  fields: FormData,
  date: string,
  jurisdiction: FundTrial["jurisdiction"],
  existing: boolean,
  offshore: boolean,
) {
  const value = (name: string) => Number(fields.get(name));
  const trial: FundTrial = {
    rules: fields.get("rules") === "start-year" ? "start-year" : "reviewed",
    date,
    jurisdiction,
    fund: offshore ? "offshore-reporting-accumulation" : "uk-accumulation",
    amount: value("amount"),
    pooledCost: existing ? value("cost") : value("amount"),
    isa: value("isa"),
    totalReturn: value("growth") / 100,
    incomeYield: value("yield") / 100,
    workingYears: value("work"),
    retirementYears: value("retirement"),
    pay: value("pay"),
    retirementIncome: value("income"),
    draw: value("draw"),
    firstRoom: value("first"),
    laterRoom: value("later"),
    exemptOnly: fields.has("exempt"),
    dividends: value("dividends"),
    gains: value("gains"),
    interest: value("interest"),
  };
  return trial;
}

function comparisonDefaults(
  saved: FundScenario | undefined,
  plan: SavingProps["plan"],
  pay: SavingProps["pay"],
  shared?: FundScenario,
) {
  const date = saved?.date ?? shared?.date ?? todayIsoDate();
  const jurisdiction =
    saved?.jurisdiction ??
    shared?.jurisdiction ??
    pay?.jurisdiction ??
    "england-and-northern-ireland";
  return {
    date,
    jurisdiction,
    values: saved ?? {
      ...newFundValues(plan, pay, date),
      ...(shared && investorAssumptions(shared)),
    },
  };
}

function FundActions({
  busy,
  pending,
  canSave,
  saved,
  confirmDelete,
  remove,
}: {
  busy: boolean;
  pending: boolean;
  canSave: boolean;
  saved: boolean;
  confirmDelete: boolean;
  remove: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" type="submit" disabled={pending}>
        Compare fund strategies
      </Button>
      {canSave && (
        <Button
          type="submit"
          value="save"
          variant="outline"
          size="sm"
          disabled={busy}
        >
          Save comparison
        </Button>
      )}
      {saved && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={remove}
        >
          {confirmDelete ? "Confirm deletion" : "Delete comparison"}
        </Button>
      )}
    </div>
  );
}

function Allocation({
  link,
  amount,
  others,
}: {
  link: string;
  amount: number;
  others: FundScenario[];
}) {
  const positions = others.filter((f) => f.accountId === link);
  if (!positions.length) return null;
  const total = positions.reduce((n, p) => n + p.amount, amount);
  return (
    <div className="rounded-md bg-muted p-3 text-xs space-y-1">
      <strong>Account split · {gbp(total)} entered</strong>
      {positions.map((f) => (
        <p key={f.id}>
          {f.name} · {f.isin ?? "ISIN needed"} ·{" "}
          {((100 * f.amount) / total).toFixed(1)}%
        </p>
      ))}
      <p>This fund · {((100 * amount) / total).toFixed(1)}%</p>
      <p>
        Include every fund. These proportions divide the recorded balance and
        projected cash flows. All holdings use the account’s growth rate. Extra
        sales to pay tax follow ISIN order within the account.
      </p>
    </div>
  );
}
