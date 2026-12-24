import type { MortgageInvestmentComparison } from "@/personal-finance-app/domain";

export type MortgageInvestmentFormatters = {
  money: (value: number) => string;
  percent: (value: number) => string;
  fiDate: (value: string | null) => string;
};

export function MortgageInvestmentHighlights({
  comparison,
  horizonLabel,
  money,
  percent,
}: Readonly<{
  comparison: MortgageInvestmentComparison;
  horizonLabel: string;
  money: MortgageInvestmentFormatters["money"];
  percent: MortgageInvestmentFormatters["percent"];
}>) {
  const advantage = comparison.invest.netWorth - comparison.overpay.netWorth;
  const stressedAdvantage =
    comparison.invest.stressedNetWorth - comparison.overpay.stressedNetWorth;
  const winner = advantage >= 0 ? comparison.invest : comparison.overpay;
  const stressedWinner =
    stressedAdvantage >= 0 ? comparison.invest : comparison.overpay;
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-md border p-3">
        <p className="text-xs text-muted-foreground">At {horizonLabel}</p>
        <p className="mt-1 font-semibold">{money(Math.abs(advantage))}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {winner.label} leads
        </p>
      </div>
      <div className="rounded-md border p-3">
        <p className="text-xs text-muted-foreground">Break-even return</p>
        <p className="mt-1 font-semibold">
          {comparison.breakEvenInvestmentReturn == null
            ? "Outside model range"
            : percent(comparison.breakEvenInvestmentReturn)}
        </p>
      </div>
      <div className="rounded-md border p-3">
        <p className="text-xs text-muted-foreground">Stress case</p>
        <p className="mt-1 font-semibold">
          {money(Math.abs(stressedAdvantage))}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {stressedWinner.label} leads
        </p>
      </div>
    </div>
  );
}
