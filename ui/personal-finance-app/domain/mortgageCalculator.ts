import { settle as roundMoney } from "finance-money";
import {
  type MortgageCalculatorAssumptions,
  MortgageCalculatorAssumptionsSchema,
} from "personal-finance-contracts/mortgage-scenarios";
import {
  buildMortgageSchedule,
  type MortgageRepaymentType,
  type MortgageScheduleRow,
} from "./mortgage";

export * from "personal-finance-contracts/mortgage-scenarios";

export type MortgageOptionResult = {
  depositAmount: number;
  depositPercentage: number;
  openingLoan: number;
  loanToValue: number;
  retainedLiquidity: number;
  fundingShortfall: number;
  initialMonthlyPayment: number;
  totalInterest: number;
  totalFeesAndCharges: number;
  totalRequiredPayments: number;
  payoffDate: string;
  balanceAtFixExpiry: number | null;
  schedule: MortgageScheduleRow[];
};

export type MortgageRateStressResult = MortgageOptionResult & {
  rateAdjustment: number;
  initialAnnualRate: number;
  followOnAnnualRate: number;
};

export type MortgageCalculatorResult = {
  selected: MortgageOptionResult;
  depositOptions: MortgageOptionResult[];
  rateStress: MortgageRateStressResult[];
};

function clampRate(rate: number): number {
  return Math.min(Math.max(rate, 0), 1);
}

export function mortgageCalculatorRateChanges(
  assumptions: MortgageCalculatorAssumptions,
) {
  const changes = new Map(
    (assumptions.additionalRateChanges ?? []).map(({ date, rate }) => [
      date,
      rate,
    ]),
  );
  if (assumptions.fixedPeriodEnd != null) {
    changes.set(assumptions.fixedPeriodEnd, assumptions.followOnAnnualRate);
  }
  return [...changes]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, rate]) => ({ date, rate }));
}

function scheduleFor(
  assumptions: MortgageCalculatorAssumptions,
  depositAmount: number,
  rateAdjustment: number,
): MortgageOptionResult {
  const deposit = Math.min(
    Math.max(depositAmount, 0),
    assumptions.purchasePrice,
  );
  const openingLoan = roundMoney(assumptions.purchasePrice - deposit);
  const upfrontCosts =
    assumptions.purchaseFees + assumptions.taxes + assumptions.transactionCosts;
  const fixedPeriodEnd = assumptions.fixedPeriodEnd;
  const rateChanges = mortgageCalculatorRateChanges(assumptions).map(
    ({ date, rate }) => ({ date, rate: clampRate(rate + rateAdjustment) }),
  );
  const fees =
    fixedPeriodEnd == null || assumptions.refinanceFee <= 0
      ? []
      : [
          {
            date: fixedPeriodEnd,
            amount: assumptions.refinanceFee,
          },
        ];
  const schedule =
    openingLoan === 0
      ? []
      : buildMortgageSchedule({
          openingBalance: -openingLoan,
          initialAnnualRate: clampRate(
            assumptions.initialAnnualRate + rateAdjustment,
          ),
          rateChanges,
          repaymentType: assumptions.repaymentType,
          monthlyOverpayment: assumptions.monthlyOverpayment,
          accrualStartDate: assumptions.accrualStartDate,
          terms: {
            firstPaymentDate: assumptions.firstPaymentDate,
            remainingTermMonths: assumptions.termMonths,
            overpaymentAllowance: {
              amount: assumptions.overpaymentAllowance,
              chargeRate: assumptions.overpaymentChargeRate,
            },
            fees,
            overpayments: [],
            termChanges: [],
          },
        });
  const requiredUpfront = deposit + upfrontCosts;
  const rowAtFixExpiry =
    fixedPeriodEnd == null
      ? undefined
      : schedule.find((row) => row.date >= fixedPeriodEnd);
  return {
    depositAmount: roundMoney(deposit),
    depositPercentage: deposit / assumptions.purchasePrice,
    openingLoan,
    loanToValue: openingLoan / assumptions.purchasePrice,
    retainedLiquidity: roundMoney(
      Math.max(assumptions.availableFunds - requiredUpfront, 0),
    ),
    fundingShortfall: roundMoney(
      Math.max(requiredUpfront - assumptions.availableFunds, 0),
    ),
    initialMonthlyPayment:
      schedule.find((row) => !row.interimFor)?.scheduledPayment ?? 0,
    totalInterest: roundMoney(
      schedule.reduce((sum, row) => sum + row.interest, 0),
    ),
    totalFeesAndCharges: roundMoney(
      upfrontCosts +
        schedule.reduce(
          (sum, row) => sum + row.fees + row.overpaymentCharge,
          0,
        ),
    ),
    totalRequiredPayments: roundMoney(
      requiredUpfront + schedule.reduce((sum, row) => sum + row.totalDue, 0),
    ),
    payoffDate: schedule.at(-1)?.date ?? assumptions.firstPaymentDate,
    balanceAtFixExpiry: rowAtFixExpiry?.openingBalance ?? null,
    schedule,
  };
}

function depositOptions(assumptions: MortgageCalculatorAssumptions): number[] {
  const ltvStep = 5;
  const currentLtv =
    (100 * (assumptions.purchasePrice - assumptions.depositAmount)) /
    assumptions.purchasePrice;
  // Use distinct round targets on either side, even when the chosen LTV is
  // already on a comparison point.
  const nearestStep = Math.round(currentLtv / ltvStep);
  const onStep = Math.abs(currentLtv - nearestStep * ltvStep) < 0.00001;
  const lowerLtv =
    (onStep ? nearestStep - 1 : Math.floor(currentLtv / ltvStep)) * ltvStep;
  const upperLtv =
    (onStep ? nearestStep + 1 : Math.ceil(currentLtv / ltvStep)) * ltvStep;
  return [
    assumptions.depositAmount,
    ...[lowerLtv, upperLtv, 60].map(
      (target) => assumptions.purchasePrice * (1 - target / 100),
    ),
  ]
    .map((amount) =>
      Math.min(Math.max(roundMoney(amount), 0), assumptions.purchasePrice),
    )
    .filter((amount, index, values) => values.indexOf(amount) === index)
    .toSorted((a, b) => a - b);
}

export function calculateMortgageOptions(
  input: MortgageCalculatorAssumptions,
): MortgageCalculatorResult {
  const assumptions = MortgageCalculatorAssumptionsSchema.parse(input);
  const selected = scheduleFor(assumptions, assumptions.depositAmount, 0);
  return {
    selected,
    depositOptions: depositOptions(assumptions).map((deposit) =>
      scheduleFor(assumptions, deposit, 0),
    ),
    rateStress: [-0.02, 0, 0.02].map((rateAdjustment) => ({
      ...scheduleFor(assumptions, assumptions.depositAmount, rateAdjustment),
      rateAdjustment,
      initialAnnualRate: clampRate(
        assumptions.initialAnnualRate + rateAdjustment,
      ),
      followOnAnnualRate: clampRate(
        assumptions.followOnAnnualRate + rateAdjustment,
      ),
    })),
  };
}

export function repaymentTypeLabel(value: MortgageRepaymentType): string {
  return value === "repayment" ? "Repayment" : "Interest-only";
}
