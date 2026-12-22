import { expect, it } from "vitest";
import {
  EMPTY_HOUSEHOLD_OWNERSHIP,
  type Household,
  personalOwnership,
} from "../../domain/household";
import { IncomeRecordSchema } from "../../domain/incomeRecord";
import { pensionEvidence } from "../../domain/pensionEvidence";
import {
  type SalaryHistoryRecord,
  SalaryHistoryRecordSchema,
} from "../../domain/salaryHistory";

const today = "2026-12-01";
const household: Household = {
  id: "test",
  activeScope: { kind: "household" },
  members: ["a", "b"].map((id) => ({
    id,
    displayName: "Alex",
    birthMonth: "1995-01",
  })),
};
const salary: SalaryHistoryRecord = {
  id: "initial",
  person: "Original name",
  householdMemberId: "b",
  employer: "North",
  employmentId: "job",
  jurisdiction: "England",
  effectiveStart: "2025-04-06",
  currency: "GBP",
  amountKind: "annualSalary",
  payFrequency: "monthly",
  grossPay: 24000,
  source: { kind: "manual" },
  acceptedAt: "2026-01-01T00:00:00.000Z",
};
const data = {
  household,
  ownership: EMPTY_HOUSEHOLD_OWNERSHIP,
  salaryHistory: [],
  incomeHistory: [],
};
const receipts = Array.from({ length: 12 }, (_, i) => ({
  date: `2025-${String(i + 1).padStart(2, "0")}-28`,
  currency: "GBP" as const,
  amount: 1500,
  memberId: "b",
}));
function fromSalary(...salaryHistory: SalaryHistoryRecord[]) {
  return pensionEvidence({ ...data, salaryHistory }, today);
}

it("counts each completed tax year once and keeps each person's receipts separate", () => {
  const input = { ...data, incomeHistory: receipts };
  expect(pensionEvidence(input, today)).toMatchObject([
    {
      memberId: "b",
      qualifyingYears: 1,
      years: [
        { year: "2024-25", basis: "partial" },
        { year: "2025-26", basis: "income" },
      ],
    },
  ]);
  expect(pensionEvidence(input, "2026-04-05")[0]?.qualifyingYears).toBe(0);
  expect(pensionEvidence(input, "2026-04-06")[0]?.qualifyingYears).toBe(1);
  expect(
    pensionEvidence({ ...input, salaryHistory: [salary] }, today)[0]?.years.at(
      -1,
    )?.basis,
  ).toBe("salary");
});

it("uses stable member IDs after a rename and skips ambiguous or unlinked pay", () => {
  expect(fromSalary(salary)).toMatchObject([
    { memberId: "b", qualifyingYears: 1 },
  ]);
  expect(
    fromSalary(
      { ...salary, person: "Alex", householdMemberId: undefined },
      { ...salary, person: "a", householdMemberId: null },
    ),
  ).toEqual([]);
});

it("uses the primary member for legacy income except where ownership is recorded", () => {
  const incomeHistory = receipts.map(({ date, amount, currency }) => ({
    date,
    amount,
    currency,
  }));
  expect(pensionEvidence({ ...data, incomeHistory }, today)[0]?.memberId).toBe(
    "a",
  );
  const ownership = {
    ...data.ownership,
    incomeHistory: Object.fromEntries(
      incomeHistory.map((r) => [r.date, personalOwnership("b")]),
    ),
  };
  expect(
    pensionEvidence({ ...data, incomeHistory, ownership }, today),
  ).toMatchObject([{ memberId: "b" }]);
  expect(
    pensionEvidence(
      {
        ...data,
        incomeHistory: incomeHistory.slice(0, 1),
        ownership: {
          ...ownership,
          incomeHistory: {
            "2025-01-28": {
              kind: "shared",
              shares: [
                { memberId: "a", share: 0.5 },
                { memberId: "b", share: 0.5 },
              ],
            },
          },
        },
      },
      today,
    ),
  ).toEqual([]);
});

it("ignores zero and foreign receipts, and caps a duplicated windfall within its tax month", () => {
  const receipt = {
    date: "2025-07-20",
    currency: "GBP" as const,
    amount: 100000,
  };
  expect(
    pensionEvidence(
      {
        ...data,
        incomeHistory: [
          { ...receipt, amount: 0 },
          { ...receipt, currency: "USD" },
        ],
      },
      today,
    ),
  ).toEqual([]);
  expect(
    pensionEvidence({ ...data, incomeHistory: [receipt, receipt] }, today)[0]
      ?.qualifyingYears,
  ).toBe(0);
});

it("caps oversized personal receipts before converting them to pence", () => {
  const incomeHistory = ["2025-04-07", "2025-04-08"].map((date) =>
    IncomeRecordSchema.parse({
      date,
      currency: "GBP",
      amount: Number.MAX_VALUE,
      memberId: "a",
    }),
  );
  expect(
    pensionEvidence({ ...data, incomeHistory, salaryHistory: [salary] }, today),
  ).toMatchObject([
    {
      memberId: "a",
      qualifyingYears: 0,
      years: [{ year: "2025-26", basis: "partial" }],
    },
    { memberId: "b", qualifyingYears: 1 },
  ]);
});

it("caps oversized gross salary before converting monthly earnings to pence", () => {
  const record = SalaryHistoryRecordSchema.parse({
    ...salary,
    grossPay: Number.MAX_VALUE,
    effectiveEnd: "2025-05-05",
  });
  expect(fromSalary(record)[0]?.qualifyingYears).toBe(0);
  expect(
    fromSalary({ ...record, effectiveEnd: "2025-06-05" })[0]?.qualifyingYears,
  ).toBe(1);
});

it("never combines two incomplete sources to reach the earnings threshold", () => {
  const incomeHistory = [
    {
      date: "2025-05-05",
      currency: "GBP" as const,
      amount: 4000,
      memberId: "b",
    },
  ];
  const salaryHistory = [{ ...salary, effectiveEnd: "2025-06-05" }];
  expect(
    pensionEvidence({ ...data, salaryHistory, incomeHistory }, today)[0]?.years,
  ).toEqual([{ year: "2025-26", basis: "partial" }]);
});

it("applies both monthly and annual limits and uses the tax year's own rules", () => {
  expect(
    fromSalary({ ...salary, jurisdiction: "UK", grossPay: 542 * 12 })[0]
      ?.qualifyingYears,
  ).toBe(1);
  expect(
    fromSalary({
      ...salary,
      grossPay: 541.99 * 12,
      effectiveStart: "2024-04-06",
    })[0]?.years,
  ).toEqual([
    { year: "2024-25", basis: "salary" },
    { year: "2025-26", basis: "partial" },
  ]);
  expect(
    fromSalary({ ...salary, grossPay: 39000, effectiveEnd: "2025-06-05" })[0]
      ?.qualifyingYears,
  ).toBe(1);
  expect(
    fromSalary({ ...salary, grossPay: 38999, effectiveEnd: "2025-06-05" })[0]
      ?.qualifyingYears,
  ).toBe(0);
});

it("drops corrections and never revives an old salary after a pay cut or end date", () => {
  const lower = { ...salary, id: "new", grossPay: 1000 };
  expect(
    fromSalary(salary, { ...lower, correctsId: salary.id })[0]?.qualifyingYears,
  ).toBe(0);
  expect(
    fromSalary(salary, {
      ...lower,
      effectiveStart: "2025-05-06",
      effectiveEnd: "2025-06-05",
    })[0]?.qualifyingYears,
  ).toBe(0);
  expect(fromSalary({ ...salary, effectiveEnd: "2025-04-30" })).toEqual([]);
});

it("skips a tax month when the recorded rate changes part way through", () => {
  const rate = { ...salary, grossPay: 39000 };
  expect(
    fromSalary(rate, {
      ...rate,
      id: "change",
      effectiveStart: "2025-05-25",
      grossPay: 4800,
    })[0]?.qualifyingYears,
  ).toBe(0);
});

it("separates receipts on the fifth and sixth of April", () => {
  const incomeHistory = ["2025-04-05", "2025-04-06", "2025-05-06"].map(
    (date) => ({
      date,
      amount: 3250,
      currency: "GBP" as const,
    }),
  );
  expect(pensionEvidence({ ...data, incomeHistory }, today)[0]?.years).toEqual([
    { year: "2024-25", basis: "partial" },
    { year: "2025-26", basis: "income" },
  ]);
});

it("requires UK gross salary and skips irregular payments", () => {
  expect(
    fromSalary(
      { ...salary, currency: "USD" },
      { ...salary, employmentId: "foreign", jurisdiction: "Canada" },
      {
        ...salary,
        employmentId: "net",
        grossPay: undefined,
        takeHomePay: 50000,
      },
      { ...salary, amountKind: "periodPay", payFrequency: "irregular" },
    ),
  ).toEqual([]);
});

it("excludes pre-2016 years, the pension age year and months before turning 16", () => {
  const members = [
    { id: "b", displayName: "B", birthMonth: "1954-11" },
    { id: "a", displayName: "A", birthMonth: "2009-12" },
  ];
  const salaryHistory = [
    { ...salary, effectiveStart: "2014-01-01" },
    { ...salary, householdMemberId: "a" },
  ];
  const result = pensionEvidence(
    { ...data, household: { ...household, members }, salaryHistory },
    today,
  );
  expect(result[0]?.years.map((y) => y.year)).toEqual([
    "2016-17",
    "2017-18",
    "2018-19",
    "2019-20",
  ]);
  expect(result[1]?.years).toEqual([{ year: "2025-26", basis: "partial" }]);
});

it("skips missing or unsupported birth months and respects a saved forecast", () => {
  const member = { id: "b", displayName: "B" };
  for (const person of [
    member,
    { ...member, birthMonth: "1954-10" },
    {
      ...member,
      birthMonth: "1995-02",
      statePension: {
        source: "DWP",
        annualNet: 5800,
        asOfDate: today,
        startDate: "2063-03-01",
      },
    },
  ]) {
    expect(
      pensionEvidence(
        {
          ...data,
          household: { ...household, members: [person] },
          incomeHistory: receipts,
        },
        today,
      ),
    ).toEqual([]);
  }
});
