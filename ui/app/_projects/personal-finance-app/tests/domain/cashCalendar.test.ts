import { describe, expect, it } from "vitest";
import { buildRepository, defaultHouseholdFields } from "../../domain";
import {
  buildCashSchedule,
  cashCalendarEvents,
  projectCashCalendar,
} from "../../domain/cashCalendar";
import { FutureCashFlowSchema } from "../../domain/futureCashFlow";

const start = "2018-01-01";
const middle = "2018-01-15";
const end = "2018-02-01";
describe("available cash", () => {
  const ids = new Set(["a", "b"]);
  const window = {
    start,
    end,
    ids,
    convert: ({ amount }: { amount: number }) => amount,
  };
  const timeline = [
    { date: start, accountBalances: { a: 500, b: 100 } },
    // A transfer of 60 to b and the remaining 180 in commitments.
    { date: end, accountBalances: { a: 260, b: 160 } },
  ];
  const record = FutureCashFlowSchema.parse({
    id: "bill",
    name: "Booking",
    kind: "commitment",
    currency: "GBP",
    labels: [],
    stages: [
      {
        id: "deposit",
        fromAccountId: "a",
        dueDate: start,
        amount: 50,
        actuals: [
          { id: "paid", date: start, direction: "payment", amount: 50 },
        ],
      },
      {
        id: "part",
        fromAccountId: "a",
        dueDate: middle,
        amount: 120,
        actuals: [
          { id: "partial", date: start, direction: "payment", amount: 20 },
        ],
      },
      { id: "final", fromAccountId: "a", dueDate: middle, amount: 80 },
    ],
  });
  it("never repeats deposits or transfers and aggregates simultaneous bills", () => {
    const { events, paid } = cashCalendarEvents([record], window);
    expect(paid).toHaveLength(2);
    const result = projectCashCalendar(
      { timeline, ids, events, end },
      200,
      start,
    );
    if (!result) throw new Error("Missing result");
    expect(result.days.map((d) => [d.date, d.cash])).toEqual([
      [start, 600],
      [middle, 420],
      [end, 420],
    ]);
    expect(result.days[1]?.items).toHaveLength(2);
    expect(result.accounts.map((a) => a.balance)).toEqual([260, 100]);
    expect(result.available).toBe(220);
  });
  it("uses only days inside the requested window for every low point", () => {
    const schedule = { timeline, ids, events: [], end: middle };
    const result = projectCashCalendar(schedule, 200, middle);
    expect(result?.days).toHaveLength(1);
    expect(result?.cashLow).toMatchObject({ date: middle, cash: 600 });
    expect(result?.low).toMatchObject({ date: middle, headroom: 400 });
    expect(result?.accounts.map((account) => account.balance)).toEqual([
      500, 100,
    ]);
    expect(projectCashCalendar(schedule, 200, end)).toBeNull();
  });

  it("subtracts late payments on the actual day and keeps overdue commitments at opening", () => {
    const late = FutureCashFlowSchema.parse({
      ...record,
      stages: [
        {
          id: "late",
          fromAccountId: "a",
          dueDate: "2017-12-31",
          amount: 100,
          actuals: [
            { id: "paid", direction: "payment", date: middle, amount: 80 },
          ],
        },
      ],
    });
    const { events } = cashCalendarEvents([late], window);
    const result = projectCashCalendar(
      { timeline: timeline.slice(0, 1), ids, events, end: middle },
      520,
      start,
    );
    if (!result) throw new Error("Missing result");
    expect(result.days.map((d) => d.cash)).toEqual([580, 500]);
    expect(result.firstBreach?.date).toEqual(middle);
    expect(result.available).toEqual(0);
  });
  it("keeps the remaining receipt and recorded returns separate", () => {
    const receipt = FutureCashFlowSchema.parse({
      ...record,
      stages: [
        {
          id: "receipt",
          name: "Rebate",
          direction: "receipt",
          toAccountId: "b",
          dueDate: end,
          amount: 90,
          actuals: [
            { id: "first", direction: "receipt", date: middle, amount: 40 },
            { id: "return", direction: "return", date: middle, amount: 10 },
          ],
        },
      ],
    });
    const { events } = cashCalendarEvents([receipt], window);
    expect(events.map((e) => e.amount)).toEqual([40, -10, 60]);
    expect(
      projectCashCalendar({ timeline, ids, events, end }, 0, middle)?.days.map(
        (d) => d.cash,
      ),
    ).toEqual([630, 450]);
    const cancelled = FutureCashFlowSchema.parse({
      ...receipt,
      status: "cancelled",
    });
    expect(
      cashCalendarEvents([cancelled], window).events.map((e) => e.amount),
    ).toEqual([40, -10]);
  });

  it("uses the decision group status and sets aside unpriced and undated costs", () => {
    const stage = {
      fromAccountId: "a",
      expectedDate: middle,
      minimumAmount: 20,
      expectedAmount: 30,
      maximumAmount: 50,
    };
    const decision = FutureCashFlowSchema.parse({
      id: "trip",
      kind: "decision",
      name: "Trip",
      status: "selected",
      groups: [
        {
          id: "first",
          name: "Travel",
          status: "committed",
          unresolvedCosts: [
            { id: "fee", name: "Fee", amount: 5, date: end },
            { id: "food", name: "Food", date: middle },
            { id: "bus", name: "Bus", amount: 10 },
          ],
        },
        {
          id: "second",
          name: "Tour",
          status: "considering",
          unresolvedCosts: [
            { id: "tip", name: "Tip", amount: 7, date: middle },
          ],
        },
        { id: "third", name: "Lodging", status: "committed" },
      ],
      stages: [
        { ...stage, id: "ticket", groupId: "first" },
        { ...stage, id: "guide", groupId: "second" },
        { ...stage, id: "other" },
        { ...stage, id: "later", expectedDate: "2018-03-01" },
      ],
    });
    const { events, pending } = cashCalendarEvents([decision], window);
    expect(pending).toEqual([
      "Travel · Food · 2018-01-15 · Price needed",
      "Travel · Bus · No date · GBP 10",
    ]);
    expect(events.map((e) => [e.kind, e.amount])).toEqual([
      ["Estimate", -5],
      ["Optional", -7],
      ["Optional", -30],
      ["Estimate", -30],
      ["Committed", -30],
    ]);
    const projection = projectCashCalendar(
      { timeline, ids, events, end },
      100,
      start,
    );
    expect(projection?.cashLow.cash).toBe(318);
    expect(projection?.accounts.map((a) => a.balance)).toEqual([170, 100]);
    const declined = FutureCashFlowSchema.parse({
      ...decision,
      status: "declined",
    });
    expect(cashCalendarEvents([declined], window)).toEqual({
      events: [],
      pending: [],
      paid: [],
    });
  });

  it("does not flag a fraction of a penny as an overdraft after settling the balance", () => {
    const result = projectCashCalendar(
      {
        timeline: [{ date: start, accountBalances: { a: 0.3 } }],
        ids,
        end,
        events: [
          {
            accountId: "a",
            amount: -0.1,
            name: "First",
            date: middle,
            kind: "Actual",
          },
          {
            accountId: "a",
            amount: -0.2,
            name: "Second",
            date: end,
            kind: "Actual",
          },
        ],
      },
      0,
      start,
    );
    expect(result?.firstBreach).toBeUndefined();
    expect(result?.low.headroom).toBe(0);
    expect(result?.accounts.map((a) => a.balance)).toEqual([0, 0]);
  });

  it("reports funding and conversion problems separately from dated amounts", () => {
    expect(
      cashCalendarEvents([record], { ...window, ids: new Set() }).pending,
    ).toHaveLength(2);
    expect(
      cashCalendarEvents([record], { ...window, convert: () => null }).events,
    ).toEqual([]);
  });

  it("flags overdrawn accounts even when combined cash covers the reserve", () => {
    const events = cashCalendarEvents([record], window).events;
    const result = projectCashCalendar(
      {
        timeline: [{ date: start, accountBalances: { a: 160, b: 500 } }],
        ids,
        events,
        end,
      },
      100,
      start,
      undefined,
    );
    expect(result?.firstBreach).toMatchObject({ date: middle, cash: 480 });
    expect(result?.available).toBe(0);
  });

  it("keeps the opening balance in base currency and converts a bill just once at the same rate", () => {
    const repository = buildRepository({
      ...defaultHouseholdFields(),
      accounts: [
        {
          id: "a",
          name: "Savings",
          provider: "Bank",
          assetType: "cash",
          currency: "USD",
          expectedAnnualReturn: 0,
          createdAt: start,
        },
      ],
      snapshots: [{ accountId: "a", date: start, balance: 1000 }],
      exchangeRateObservations: [
        {
          id: "rate",
          fromCurrency: "USD",
          toCurrency: "GBP",
          rate: 0.8,
          validAt: start,
          acceptedAt: `${start}T12:00:00Z`,
          source: { kind: "manual", id: "source" },
        },
      ],
      salaryHistory: [],
      incomeHistory: [],
      recurringFlows: [],
      capitalFlows: [],
      transfers: [],
      planningCases: [],
      forecastAssumptionSets: [],
      plannedExpenditures: [],
      futureCashFlows: [{ ...record, currency: "USD" }],
      settings: {
        baseCurrency: "GBP",
        valuationMaxAgeDays: 7,
        expectedAnnualInflation: 0,
        withdrawalRate: 0.04,
      },
    });
    const spending = {
      representativeAnnualExpenditure: 120,
      representativeAnnualCurrentExpenditure: 120,
    };
    const schedule = buildCashSchedule(repository, spending, start, start, 1);
    if (!schedule) throw new Error("Missing schedule");
    expect(
      projectCashCalendar(schedule, 0, start)?.days.map((d) => d.cash),
    ).toEqual([800, 656, 646]);
    expect(
      buildCashSchedule(
        { ...repository, accounts: new Map() },
        spending,
        start,
        start,
        1,
      ),
    ).toBeNull();
    expect(
      buildCashSchedule(repository, spending, start, "2017-12-31", 1)?.end,
    ).toBe(end);
    const older = buildCashSchedule(repository, spending, start, middle, 2);
    expect(older?.end).toBe("2018-03-15");
    expect(older?.timeline.at(-1)?.date).toBe("2018-03-01");
  });
});
