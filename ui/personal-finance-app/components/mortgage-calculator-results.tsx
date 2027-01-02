import {
  type MortgageCalculatorResult,
  nextMortgageYear,
} from "@/personal-finance-app/domain";
import { PlanningComparisonBars } from "./planning-comparison-bars";

type FormatMoney = (value: number) => string;

function percentage(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function rateAdjustmentLabel(rateAdjustment: number): string {
  if (rateAdjustment === 0) return "Assumption";
  const direction = rateAdjustment > 0 ? "+" : "−";
  return `${direction}${Math.abs(rateAdjustment * 100)} pp`;
}

export function MortgageCalculatorHighlights({
  existingMortgage,
  rateAvailable,
  result,
  money,
}: Readonly<{
  existingMortgage: boolean;
  rateAvailable: boolean;
  result: MortgageCalculatorResult;
  money: FormatMoney;
}>) {
  const { selected } = result;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {[
        ["Mortgage", money(selected.openingLoan)],
        ["Loan to value", percentage(selected.loanToValue)],
        [
          "Modelled monthly payment",
          rateAvailable ? money(selected.initialMonthlyPayment) : "Rate needed",
        ],
        [
          existingMortgage ? "Investments retained" : "Cash retained",
          money(selected.retainedLiquidity),
        ],
      ].map(([label, value]) => (
        <div key={label} className="rounded-md border p-3">
          <p className="text-xs text-muted-foreground">{label}</p>
          <p className="mt-1 text-lg font-semibold">{value}</p>
        </div>
      ))}
    </div>
  );
}

function MortgageDepositRow({
  money,
  option,
  rateAvailable,
  selectedDeposit,
}: Readonly<{
  money: FormatMoney;
  option: MortgageCalculatorResult["depositOptions"][number];
  rateAvailable: boolean;
  selectedDeposit: number;
}>) {
  return (
    <tr
      className={
        option.depositAmount === selectedDeposit
          ? "border-t bg-muted/30 font-medium"
          : "border-t"
      }
    >
      <th className="whitespace-nowrap px-3 py-2 text-left">
        {money(option.depositAmount)} ({percentage(option.depositPercentage)})
      </th>
      <td className="whitespace-nowrap px-3 py-2 text-right">
        {percentage(option.loanToValue)}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right">
        {money(option.retainedLiquidity)}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right">
        {rateAvailable ? money(option.initialMonthlyPayment) : "Rate needed"}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right">
        {rateAvailable ? money(option.totalInterest) : "Rate needed"}
      </td>
      <td className="whitespace-nowrap px-3 py-2 text-right">
        {option.payoffDate}
      </td>
    </tr>
  );
}

type DepositProps = Readonly<{
  existingMortgage: boolean;
  rateAvailable: boolean;
  result: MortgageCalculatorResult;
  money: FormatMoney;
}>;

type ResultProps = Pick<DepositProps, "result" | "money">;

function DepositDetails({
  existingMortgage,
  rateAvailable,
  result,
  money,
}: DepositProps) {
  return (
    <details>
      <summary className="cursor-pointer text-sm text-muted-foreground">
        Deposit figures
      </summary>
      <div className="mt-2 overflow-x-auto rounded-md border">
        <table
          className="w-full min-w-[760px] text-sm"
          aria-label="Mortgage deposit comparison"
        >
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">
                {existingMortgage ? "Home equity" : "Deposit"}
              </th>
              <th className="px-3 py-2 text-right font-medium">LTV</th>
              <th className="px-3 py-2 text-right font-medium">
                {existingMortgage ? "Investments retained" : "Cash retained"}
              </th>
              <th className="px-3 py-2 text-right font-medium">
                Modelled payment
              </th>
              <th className="px-3 py-2 text-right font-medium">
                Total interest
              </th>
              <th className="px-3 py-2 text-right font-medium">Payoff</th>
            </tr>
          </thead>
          <tbody>
            {result.depositOptions.map((option) => (
              <MortgageDepositRow
                key={option.depositAmount}
                money={money}
                option={option}
                rateAvailable={rateAvailable}
                selectedDeposit={result.selected.depositAmount}
              />
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function MortgageDepositComparison(props: DepositProps) {
  const { existingMortgage, rateAvailable, result, money } = props;
  const liquidity = existingMortgage ? "Investments retained" : "Cash retained";
  type Option = MortgageCalculatorResult["selected"];
  const liquidityMetric = {
    label: liquidity,
    value: (option: Option) => option.retainedLiquidity,
    format: money,
  };
  return (
    <div className="space-y-3">
      <PlanningComparisonBars
        label={existingMortgage ? "LTV comparison" : "Deposit comparison"}
        items={result.depositOptions}
        identify={(option) => String(option.depositAmount)}
        describe={(option) =>
          `${percentage(option.loanToValue)} LTV (${money(option.depositAmount)} ${existingMortgage ? "equity" : "deposit"})`
        }
        selectedId={String(result.selected.depositAmount)}
        metrics={[
          ...(rateAvailable
            ? [
                {
                  label: "Monthly payment",
                  value: (option: Option) => option.initialMonthlyPayment,
                  format: money,
                },
                {
                  label: "Total interest",
                  value: (option: Option) => option.totalInterest,
                  format: money,
                },
              ]
            : []),
          liquidityMetric,
        ]}
      />

      <DepositDetails {...props} />
    </div>
  );
}

function StressDetails({ result, money }: ResultProps) {
  return (
    <details>
      <summary className="cursor-pointer text-sm text-muted-foreground">
        Rate stress figures
      </summary>
      <div className="mt-2 overflow-x-auto rounded-md border">
        <table
          className="w-full min-w-[620px] text-sm"
          aria-label="Mortgage rate stress"
        >
          <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 font-medium">Rate change</th>
              <th className="px-3 py-2 text-right font-medium">Initial rate</th>
              <th className="px-3 py-2 text-right font-medium">After fix</th>
              <th className="px-3 py-2 text-right font-medium">
                First payment
              </th>
              <th className="px-3 py-2 text-right font-medium">
                Total interest
              </th>
            </tr>
          </thead>
          <tbody>
            {result.rateStress.map((stress) => (
              <tr key={stress.rateAdjustment} className="border-t">
                <th className="px-3 py-2 text-left">
                  {rateAdjustmentLabel(stress.rateAdjustment)}
                </th>
                <td className="px-3 py-2 text-right">
                  {percentage(stress.initialAnnualRate)}
                </td>
                <td className="px-3 py-2 text-right">
                  {percentage(stress.followOnAnnualRate)}
                </td>
                <td className="px-3 py-2 text-right">
                  {money(stress.initialMonthlyPayment)}
                </td>
                <td className="px-3 py-2 text-right">
                  {money(stress.totalInterest)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

export function MortgageRateStress({
  result,
  money,
}: Readonly<{
  result: MortgageCalculatorResult;
  money: FormatMoney;
}>) {
  type Stress = MortgageCalculatorResult["rateStress"][number];
  return (
    <div className="space-y-3">
      <PlanningComparisonBars
        label="Rate stress"
        items={result.rateStress}
        identify={(stress) => String(stress.rateAdjustment)}
        describe={(stress) =>
          `${percentage(stress.initialAnnualRate)} initial rate (${rateAdjustmentLabel(stress.rateAdjustment)})`
        }
        selectedId="0"
        metrics={[
          {
            label: "Initial payment",
            value: (stress: Stress) => stress.initialMonthlyPayment,
            format: money,
          },
          {
            label: "Total interest",
            value: (stress: Stress) => stress.totalInterest,
            format: money,
          },
        ]}
      />

      <StressDetails result={result} money={money} />
    </div>
  );
}

export function MortgageScheduleDetails({ result, money }: ResultProps) {
  return (
    <details className="rounded-md border p-4">
      <summary className="cursor-pointer text-sm font-medium">
        First 12 instalments and interim charges
      </summary>
      <div className="mt-4 overflow-x-auto rounded-md border">
        <table
          className="w-full min-w-[760px] text-xs"
          aria-label="Mortgage calculator schedule"
        >
          <thead className="bg-muted/50 text-left text-muted-foreground">
            <tr>
              <th className="px-2 py-2 font-medium">Date</th>
              <th className="px-2 py-2 text-right font-medium">Total due</th>
              <th className="px-2 py-2 text-right font-medium">Interest</th>
              <th className="px-2 py-2 text-right font-medium">Principal</th>
              <th className="px-2 py-2 text-right font-medium">Overpayment</th>
              <th className="px-2 py-2 text-right font-medium">
                Fees and charges
              </th>
              <th className="px-2 py-2 text-right font-medium">Balance</th>
            </tr>
          </thead>
          <tbody>
            {nextMortgageYear(result.selected.schedule).map((row) => (
              <tr key={row.date} className="border-t">
                <td className="whitespace-nowrap px-2 py-2">{row.date}</td>
                {[
                  row.totalDue,
                  row.interest,
                  row.principal - row.overpayment,
                  row.overpayment,
                  row.fees + row.overpaymentCharge,
                  row.closingBalance,
                ].map((value, index) => (
                  <td
                    key={`${row.date}-${index}`}
                    className="whitespace-nowrap px-2 py-2 text-right"
                  >
                    {money(value)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        Values round to pennies each month. The first period uses daily interest
        when its start date is supplied.
      </p>
    </details>
  );
}
