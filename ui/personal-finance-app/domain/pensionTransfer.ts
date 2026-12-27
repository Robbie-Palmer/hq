import { Decimal, settle } from "finance-money";

function catchUpMonths(
  initialGap: number,
  staying: Decimal,
  moving: Decimal,
  netRatio: Decimal,
) {
  if (initialGap >= 0) return 0;
  if (netRatio.lte(1)) return null;
  return staying
    .div(moving)
    .ln()
    .div(netRatio.ln())
    .times(12)
    .ceil()
    .toNumber();
}

// Compare only the transferred tranche. Payroll and the remaining pot are common to both paths.
export function partialTransfer(input: {
  amount: number;
  currentFee: number;
  destinationFee: number;
  charges: number;
  missedMove: number;
  workplaceGrowth: number;
  sippGrowth: number;
  years: number;
}) {
  const {
    amount,
    currentFee,
    destinationFee,
    charges,
    missedMove,
    workplaceGrowth,
    sippGrowth,
    years,
  } = input;
  if (
    !Object.values(input).every(Number.isFinite) ||
    amount <= 0 ||
    amount > 1e10 ||
    charges < 0 ||
    charges >= amount ||
    Math.min(currentFee, destinationFee) < 0 ||
    Math.max(currentFee, destinationFee) >= 100 ||
    missedMove <= -100 ||
    Math.min(workplaceGrowth, sippGrowth) <= -100 ||
    Math.max(workplaceGrowth, sippGrowth) > 100 ||
    missedMove > 100 ||
    !Number.isInteger(years) ||
    years < 1 ||
    years > 75
  )
    return null;
  const factor = (pct: number) =>
    new Decimal(1).plus(new Decimal(pct).div(100));
  const workplaceAnnual = factor(workplaceGrowth).times(factor(-currentFee));
  const afterSippFees = factor(-destinationFee);
  const sippAnnual = factor(sippGrowth).times(afterSippFees);
  const staying = new Decimal(amount).times(factor(missedMove));
  const moving = new Decimal(amount).minus(charges);
  const kept = staying.times(workplaceAnnual.pow(years));
  const transferred = moving.times(sippAnnual.pow(years));
  // Solve moving × ((1 + growth) × (1 - fee))^years = kept.
  const requiredSippGrowth = kept
    .div(moving)
    .pow(new Decimal(1).div(years))
    .div(afterSippFees)
    .minus(1)
    .times(100);
  const netRatio = sippAnnual.div(workplaceAnnual);
  const initialGap = settle(moving.minus(staying));
  const catchUp = catchUpMonths(initialGap, staying, moving, netRatio);
  return {
    kept: settle(kept),
    transferred: settle(transferred),
    difference: settle(transferred.minus(kept)),
    catchUp,
    requiredSippGrowth: requiredSippGrowth.toNumber(),
    equalGrowthDifference: settle(
      moving
        .times(factor(workplaceGrowth).times(afterSippFees).pow(years))
        .minus(kept),
    ),
    initialGap,
    neutralDifference: settle(
      transferred.minus(new Decimal(amount).times(workplaceAnnual.pow(years))),
    ),
  };
}
