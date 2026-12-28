import type { estimateMortgageRateChangeImpact } from "@/personal-finance-app/domain/mortgagePaymentHistory";

type RateChangeInput = Parameters<typeof estimateMortgageRateChangeImpact>[0];

const rateChangeInput: RateChangeInput = {
  balanceHistory: [
    { date: "2026-10-01", balance: -98_000 },
    { date: "2026-07-30", balance: -100_000 },
  ],
  previousRate: 0.03,
  change: { date: "2026-08-03", rate: 0.06 },
  regularPayments: [
    { startDate: "2021-07-01", endDate: "2026-07-31", amount: 575 },
  ],
  recordedPayments: [
    { date: "2026-08-03", amount: 700 },
    { date: "2026-07-01", amount: 500 },
    { date: "2026-07-01", amount: 45 },
  ],
};

export const mortgageRateChangeCases = [
  {
    name: "uses dated payments ahead of the regular amount on a rate rise",
    input: rateChangeInput,
    expected: {
      balance: 100_000,
      balanceDate: "2026-07-30",
      before: {
        rate: 0.03,
        payment: 545,
        paymentDate: "2026-07-01",
        interest: 250,
      },
      after: {
        rate: 0.06,
        payment: 700,
        paymentDate: "2026-08-03",
        interest: 500,
      },
    },
  },
  {
    name: "uses the regular payment when actual amounts are missing",
    input: { ...rateChangeInput, recordedPayments: [] },
    expected: {
      balance: 100_000,
      balanceDate: "2026-07-30",
      before: {
        rate: 0.03,
        payment: 575,
        paymentDate: undefined,
        interest: 250,
      },
      after: {
        rate: 0.06,
        payment: undefined,
        paymentDate: undefined,
        interest: 500,
      },
    },
  },
  {
    name: "shows lower interest on a rate cut at the same balance",
    input: {
      ...rateChangeInput,
      previousRate: 0.06,
      change: { date: "2026-08-03", rate: 0.03 },
    },
    expected: {
      balance: 100_000,
      balanceDate: "2026-07-30",
      before: {
        rate: 0.06,
        payment: 545,
        paymentDate: "2026-07-01",
        interest: 500,
      },
      after: {
        rate: 0.03,
        payment: 700,
        paymentDate: "2026-08-03",
        interest: 250,
      },
    },
  },
];
