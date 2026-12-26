import { type HouseholdPlan, statePensionMonth } from "finance-portfolio";
import { esaEvidence, type PensionEvidence } from "../domain/pensionEvidence";
import { taxableSalary } from "../domain/taxPolicy";
import { type Fields, PolicyMonth } from "./insurance-library";
import {
  Amount,
  fieldGrid,
  monthLabel,
  selection,
  type TradeoffProps,
} from "./tradeoff-fields";

type Props = Fields &
  Readonly<{
    pay: TradeoffProps["pay"];
    birth?: string;
    plan: HouseholdPlan;
    stop?: string;
    evidence?: PensionEvidence;
  }>;
type Settings = NonNullable<Fields["policy"]["sickness"]>;

function Esa({
  value,
  edit,
  birth,
}: Readonly<{
  value: Settings;
  edit: (v: Partial<Settings>) => void;
  birth?: string;
}>) {
  const spa = birth && statePensionMonth(birth)?.startDate;
  return (
    <>
      <label className="grid min-w-0 gap-1 text-xs">
        <span>After SSP · main scenario</span>
        <select
          className={selection}
          value={value.esa}
          onChange={(e) => edit({ esa: e.target.value as Settings["esa"] })}
        >
          <option value="none">No ESA</option>
          <option value="year">Work-related activity · 1 year</option>
          <option value="support">Support group</option>
          <option value="credits">NI credits only</option>
        </select>
      </label>

      <PolicyMonth
        label="Stop ESA and credits from"
        value={value.esaUntil ?? spa}
        onChange={(esaUntil) => edit({ esaUntil: esaUntil || undefined })}
      />

      <Amount
        label="Private pension received (£/week)"
        value={value.weeklyPension ?? 0}
        onChange={(weeklyPension) => edit({ weeklyPension })}
      />
      {!!value.weeklyPension && (
        <PolicyMonth
          label="Private pension starts"
          value={value.pensionFrom}
          onChange={(pensionFrom) =>
            edit({ pensionFrom: pensionFrom || undefined })
          }
        />
      )}
      <p className="col-span-full text-xs text-muted-foreground">
        {spa || value.esaUntil
          ? "Compare cover or retirement dates to see all three ESA outcomes. The selection above controls the main forecast."
          : "Enter a stop month above or add a birth month in Settings to compare ESA outcomes. Without it only the no-ESA baseline is available."}{" "}
        ESA assumes eligibility and ends on recovery
        {spa ? " or by " + monthLabel(spa) : " or at State Pension age"}. Half
        of weekly private pension income over £85 reduces ESA. Enter pension
        income already in your plan for this adjustment and tax only.
      </p>
    </>
  );
}

function ContributionCheck({
  plan,
  policy,
  stop,
  evidence,
}: Pick<Props, "plan" | "policy" | "stop" | "evidence">) {
  if (!stop || !policy.incident) return null;
  const years = esaEvidence(
    plan,
    policy.memberId,
    policy.incident,
    stop,
    evidence,
  );
  return (
    <div className="col-span-full space-y-1 rounded-md border p-2 text-xs">
      <strong>National Insurance · estimated years to check after SSP</strong>
      {years.map((y) => (
        <p key={y.year}>
          {y.year} · {y.detail}
        </p>
      ))}
      <p className="text-muted-foreground">
        Pay history and planned work cannot confirm contributions or medical
        eligibility. Check your{" "}
        <a
          className="underline"
          href="https://www.gov.uk/check-national-insurance-record"
        >
          NI record
        </a>{" "}
        and{" "}
        <a
          className="underline"
          href="https://www.nidirect.gov.uk/articles/employment-and-support-allowance"
        >
          ESA conditions
        </a>
        . Exact claim dates and linked claims can change these years.
      </p>
    </div>
  );
}

function SicknessInputs({
  value,
  edit,
  birth,
}: Readonly<{
  value: Settings;
  edit: (patch: Partial<Settings>) => void;
  birth?: string;
}>) {
  return (
    <>
      <Amount
        label="Normal taxable salary (£/year)"
        value={value.annualPay}
        onChange={(annualPay) => edit({ annualPay })}
      />
      <Amount
        label="Average weekly earnings for SSP (£)"
        value={value.weeklyEarnings}
        onChange={(weeklyEarnings) => edit({ weeklyEarnings })}
      />
      <Amount
        label="Other taxable non-savings income (£/year)"
        value={value.otherIncome ?? 0}
        onChange={(otherIncome) => edit({ otherIncome })}
      />
      <label className="grid min-w-0 gap-1 text-xs">
        <span>Income tax region</span>
        <select
          className={selection}
          value={value.jurisdiction}
          onChange={(event) =>
            edit({
              jurisdiction: event.target.value as Settings["jurisdiction"],
            })
          }
        >
          <option value="england-and-northern-ireland">
            England or Northern Ireland
          </option>
          <option value="wales">Wales</option>
          <option value="scotland">Scotland</option>
        </select>
      </label>
      <Esa value={value} edit={edit} birth={birth} />
    </>
  );
}

function SicknessEvidence({
  props,
  value,
  edit,
}: Readonly<{
  props: Props;
  value: Settings;
  edit: (patch: Partial<Settings>) => void;
}>) {
  return (
    <>
      <ContributionCheck
        plan={props.plan}
        policy={props.policy}
        stop={props.stop}
        evidence={props.evidence}
      />
      <label className="col-span-full flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={!!value.creditSsp}
          onChange={(event) => edit({ creditSsp: event.target.checked })}
        />
        <span>Assume an application for NI credits during SSP succeeds</span>
      </label>
      <p className="col-span-full text-xs text-muted-foreground">
        Check pay for the incident month.{" "}
        <a
          className="underline"
          href="https://www.gov.uk/statutory-sick-pay/what-youll-get"
        >
          SSP
        </a>{" "}
        assumes eligibility for up to 28 weeks. Tax uses April–March working
        months at this salary and 2026–27 bands. No employee NI on SSP alone. We
        use{" "}
        <a
          className="underline"
          href="https://www.gov.uk/government/publications/benefit-and-pension-rates-2027-to-2028/proposed-benefit-and-pension-rates-2027-to-2028"
        >
          proposed April 2027 rates
        </a>{" "}
        from then on in today’s pounds.{" "}
        <a
          className="underline"
          href="https://www.gov.uk/employment-support-allowance/what-youll-get"
        >
          ESA credits
        </a>{" "}
        count towards complete tax years. Add any other net support separately.
      </p>
    </>
  );
}

export function SicknessSupport({
  policy,
  update,
  pay,
  birth,
  plan,
  stop,
  evidence,
}: Props) {
  const v = policy.sickness;
  const annualPay = taxableSalary(pay) ?? 0;
  const earnings =
    pay?.pensionMethod === "netPay"
      ? annualPay + (pay.annualEmployeePension ?? 0)
      : annualPay;
  function edit(patch: Partial<Settings>) {
    if (v) update({ sickness: { ...v, ...patch } });
  }
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={!!v}
          onChange={(e) =>
            update({
              sickPay: undefined,
              sickMonths: undefined,
              sickness: e.target.checked
                ? {
                    annualPay,
                    weeklyEarnings: Math.round((earnings * 100) / 52) / 100,
                    jurisdiction:
                      pay?.jurisdiction ?? "england-and-northern-ireland",
                    esa: "none",
                  }
                : undefined,
            })
          }
        />
        <span>Estimate UK sick pay after tax instead of manual sick pay</span>
      </label>
      {v && (
        <div className={fieldGrid}>
          <SicknessInputs value={v} edit={edit} birth={birth} />
          <SicknessEvidence
            props={{ policy, update, pay, birth, plan, stop, evidence }}
            value={v}
            edit={edit}
          />
        </div>
      )}
    </div>
  );
}
