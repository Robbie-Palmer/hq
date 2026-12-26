import { addMonths, format, parseISO } from "date-fns";
import { closingBalance } from "finance-portfolio/ledger";
import type {
  HousingMortgagePayment,
  HousingPlanningPosition,
  HousingStrategyOutcome,
} from "./housingStrategy";

const NO_PAYMENTS = { principal: 0, interest: 0, fees: 0 };

function totalPayments(payments: readonly HousingMortgagePayment[]) {
  return payments.reduce(
    (total, payment) => ({
      principal: total.principal + payment.principal,
      interest: total.interest + payment.interest,
      fees: total.fees + payment.fees,
    }),
    NO_PAYMENTS,
  );
}

function paymentsDuring(
  payments: NonNullable<HousingPlanningPosition["mortgagePayments"]>,
  after: string,
  through: string,
) {
  return totalPayments(
    payments.filter(({ date }) => date > after && date <= through),
  );
}

function scheduledMortgageBalance(
  payments: NonNullable<HousingPlanningPosition["mortgagePayments"]>,
  startDate: string,
) {
  const balances = new Map<string, number>();
  for (const payment of payments.toSorted((a, b) =>
    a.date.localeCompare(b.date),
  )) {
    if (payment.date < startDate || balances.has(payment.accountId)) continue;
    const principalDue = payment.date === startDate ? payment.principal : 0;
    balances.set(
      payment.accountId,
      Math.max(0, payment.openingBalance - principalDue),
    );
  }
  return [...balances.values()].reduce((total, balance) => total + balance, 0);
}

export function projectHousingCosts(
  position: HousingPlanningPosition,
  outcome: HousingStrategyOutcome,
  startDate: string,
  months: number,
) {
  const start = parseISO(startDate);
  const payments = position.mortgagePayments ?? [];
  const currentMortgage =
    position.mortgagePayments == null
      ? position.mortgageBalance
      : scheduledMortgageBalance(position.mortgagePayments, startDate);
  const refinancing = outcome.kind === "equity-release";
  const staying = outcome.kind === "stay";
  const openingPayment =
    staying || refinancing
      ? totalPayments(payments.filter(({ date }) => date === startDate))
      : NO_PAYMENTS;
  let mortgageDebt = 0;
  if (staying) mortgageDebt = currentMortgage;
  else if (refinancing)
    mortgageDebt = currentMortgage + outcome.equityReleaseAdvance;
  let netWorth = closingBalance(outcome.totalNetWorth, {
    withdrawals: openingPayment.interest,
    fees: openingPayment.fees,
  });
  let cumulativeInterest = openingPayment.interest;
  const annualRunningCosts =
    outcome.annualRent +
    outcome.annualOwnershipCost +
    (refinancing ? 0 : outcome.annualBorrowingCost);
  const points = [
    { date: startDate, netWorth, mortgageDebt, cumulativeInterest },
  ];

  let previousDate = startDate;
  for (let month = 1; month <= months; month += 1) {
    const date = format(addMonths(start, month), "yyyy-MM-dd");
    let interest = 0;
    let fees = 0;
    if (staying) {
      const period = paymentsDuring(payments, previousDate, date);
      interest = period.interest;
      fees = period.fees;
      mortgageDebt = Math.max(0, mortgageDebt - period.principal);
    } else if (refinancing) {
      interest = (mortgageDebt * (outcome.equityReleaseAnnualRate ?? 0)) / 12;
      mortgageDebt = Math.max(
        0,
        mortgageDebt + interest - outcome.annualBorrowingCost / 12,
      );
    }
    // Principal reduces cash and debt together. Interest reduces net worth
    // whether paid from cash or added to the mortgage balance.
    netWorth = closingBalance(netWorth, {
      withdrawals: annualRunningCosts / 12 + interest,
      fees,
    });
    cumulativeInterest += interest;
    points.push({ date, netWorth, mortgageDebt, cumulativeInterest });
    previousDate = date;
  }
  return points;
}
