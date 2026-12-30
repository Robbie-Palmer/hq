import type { MortgageInvestmentSensitivity } from "@/personal-finance-app/domain";
import type { MortgageInvestmentFormatters } from "./mortgage-investment-results";
import { PLANNING_SERIES_COLORS } from "./planning-series-chart";

const [investColor, , overpayColor] = PLANNING_SERIES_COLORS;

function SensitivityLegend() {
  return (
    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <span className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="size-2 rounded-full"
          style={{ backgroundColor: investColor }}
        />
        <span>Investing leads (+)</span>
      </span>
      <span className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="size-2 rounded-full"
          style={{ backgroundColor: overpayColor }}
        />
        <span>Overpaying leads (−)</span>
      </span>
    </div>
  );
}

function SensitivityCells({
  investmentReturns,
  mortgageRate,
  advantages,
  maxDifference,
  money,
}: Readonly<{
  investmentReturns: number[];
  mortgageRate: number;
  advantages: Map<string, number>;
  maxDifference: number;
  money: MortgageInvestmentFormatters["money"];
}>) {
  return (
    <>
      {investmentReturns.map((investmentReturn, returnIndex) => {
        const difference = advantages.get(
          `${mortgageRate}:${investmentReturn}`,
        );
        const investingLeads = (difference ?? 0) > 0;
        const color = investingLeads ? investColor : overpayColor;
        const prefix = investingLeads ? "+" : "";
        const intensity =
          40 * Math.sqrt(Math.abs(difference ?? 0) / maxDifference);
        return (
          <td
            className="whitespace-nowrap px-3 py-2 text-right tabular-nums"
            key={`${investmentReturn}:${returnIndex}`}
            style={{
              backgroundColor: `color-mix(in srgb, ${color} ${intensity}%, transparent)`,
            }}
          >
            {difference == null ? "—" : `${prefix}${money(difference)}`}
          </td>
        );
      })}
    </>
  );
}

type SensitivityProps = Readonly<{
  sensitivity: MortgageInvestmentSensitivity[];
  mortgageRates: number[];
  investmentReturns: number[];
  money: MortgageInvestmentFormatters["money"];
  percent: MortgageInvestmentFormatters["percent"];
}>;

function sensitivityScale(sensitivity: MortgageInvestmentSensitivity[]) {
  const advantages = new Map(
    sensitivity.map((entry) => [
      `${entry.mortgageRate}:${entry.investmentReturn}`,
      entry.investNetWorthAdvantage,
    ]),
  );
  const maxDifference = Math.max(
    1,
    ...sensitivity.map(({ investNetWorthAdvantage }) =>
      Math.abs(investNetWorthAdvantage),
    ),
  );

  return { advantages, maxDifference };
}

export function MortgageInvestmentSensitivityChart({
  sensitivity,
  mortgageRates,
  investmentReturns,
  money,
  percent,
}: SensitivityProps) {
  const { advantages, maxDifference } = sensitivityScale(sensitivity);
  return (
    <div>
      <h3 className="font-medium">Rate sensitivity</h3>

      <SensitivityLegend />
      <div className="mt-3 overflow-x-auto rounded-md border">
        <table
          className="w-full min-w-[560px] text-sm"
          aria-label="Mortgage and investment return sensitivity"
        >
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Mortgage rate</th>
              {investmentReturns.map((rate, index) => (
                <th
                  className="px-3 py-2 text-right font-medium"
                  key={`${rate}:${index}`}
                >
                  Investment {percent(rate)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {mortgageRates.map((mortgageRate, mortgageRateIndex) => (
              <tr
                className="border-t"
                key={`${mortgageRate}:${mortgageRateIndex}`}
              >
                <th scope="row" className="px-3 py-2 text-left font-medium">
                  {percent(mortgageRate)}
                </th>

                <SensitivityCells
                  {...{
                    investmentReturns,
                    mortgageRate,
                    advantages,
                    maxDifference,
                    money,
                  }}
                />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
