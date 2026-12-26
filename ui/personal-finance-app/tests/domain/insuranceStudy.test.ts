// @vitest-environment node
import {
  forecastMonths,
  type HouseholdPlan,
  incidentDistribution,
  recoveryMonths,
  statePensionEstimates,
  ukDeathProbability,
} from "finance-portfolio";
import { JobMoveScenarioSchema } from "personal-finance-contracts/job-move-scenarios";
import { HouseholdScenarioSchema } from "personal-finance-contracts/planner-drafts";
import { expect, it } from "vitest";
import { householdWorkPlan } from "../../domain/householdScenario";
import {
  book,
  gaps,
  options,
  overlay,
  type Study,
} from "../../domain/insuranceOptions";
import { insuranceRetirement } from "../../domain/insuranceRetirement";
import {
  delay,
  eventDistribution,
  insuranceRisk,
} from "../../domain/insuranceRisk";
import { esaEvidence } from "../../domain/pensionEvidence";
import { protectionEvents, protectionScenarios } from "../../domain/protection";
import { compareQuotes, sensitivities } from "../../domain/protectionStudy";
import { approvedTerms, readPolicyTerms } from "../../domain/quoteImport";

const stop = "2028-02-01",
  start = "2027-01-01";
function example(): Study {
  const base: HouseholdPlan = {
    startDate: start,
    endDate: stop,
    retirementDate: stop,
    accounts: [
      {
        id: "cash",
        name: "Cash",
        balance: 1000,
        kind: "cash",
        annualRealReturn: 0,
        accessibleFrom: start,
        taxRate: 0,
        feeRate: 0,
      },
    ],
    withdrawalOrder: ["cash"],
    work: [],
    annualSpending: 12000,
    annualInflation: 0,
    withdrawalRate: 0.04,
    flows: [],
    shortfallBorrowingRate: 0,
  };
  const s: Study["s"] = {
    id: "test",
    name: "Shared plan",
    currency: "GBP",
    annualSpending: 12000,
    endDate: stop,
    members: ["p", "q"].map((memberId) => ({
      memberId,
      stopDate: stop,
      monthlyTakeHome: 500,
      monthlyPension: 0,
      monthlyLaterIncome: 0,
    })),
  };
  const policy: Study["policy"] = {
    memberId: "p",
    type: "Income protection",
    incident: "2027-02-01",
    absent: 12,
    wait: 0,
    limit: 12,
    monthly: 625,
    premium: 50,
    lump: 0,
    incidence: 100,
    declinedPercent: 0,
    benefitTaxPercent: 20,
    alternatives: [
      {
        provider: "Late",
        wait: 3,
        limit: 12,
        monthly: 700,
        premium: 10,
        lump: 0,
        declinedPercent: 0,
      },
    ],
  };
  return { s, start, policy, plan: householdWorkPlan(base, s) };
}
const signal = new AbortController().signal;
const run = (input: Study) =>
  insuranceRisk(
    { ...input, mix: { stocks: 100, cash: 0, cashRate: 0 }, trials: 20 },
    signal,
    () => {},
  );
it("applies income loss and existing benefits once even if two policies can pay", async () => {
  const input = example();
  Object.assign(input.policy, {
    combine: true,
    support: 50,
    existingLump: 100,
    sickMonths: 1,
    sickPay: 300,
  });
  const r = await compareQuotes(input, signal, () => {});
  expect(r.without.atRetirement).toBe(-5000);
  expect(r.comparisons.map((c) => c.benefits)).toEqual([6000, 6300, 12300]);
  expect(r.comparisons.map((c) => c.withCover.atRetirement)).toEqual([
    1000, 1300, 7300,
  ]);
  expect(r.comparisons[2]!.noIncident.atRetirement).toBe(-720);
  expect(r.comparisons[2]!.excluded.atRetirement).toBe(-5000);
});
it("rejects the cheaper late policy when it requires debt before the first benefit", async () => {
  const input = example();
  const r = await run(input);
  expect(r.rows.map((row) => row.risk)).toEqual([100, 0, 100]);
  expect(r.best?.indices).toEqual([0]);
  expect(r.best?.paid).toBe(6000);
  expect(r.rows[0]?.tail).toBe(6000);
  expect(r.rows[1]?.delays).toEqual([20, 0, 0, 0, 0]);
  input.policy.declinedPercent = 100;
  expect((await run(input)).best).toBeUndefined();
});
it("can choose no insurance and only charges premiums to expiry in a no-event path", async () => {
  const input = example();
  input.policy.incidence = 0;
  input.policy.coverEnd = "2027-02-01";
  const r = await run(input);
  expect(r.incidents).toBe(0);
  expect(r.best?.indices).toEqual([]);
  expect(r.rows.map((row) => row.cost)).toEqual([0, 50, 120]);
  expect(r.rows.map((row) => row.paid)).toEqual([0, 0, 0]);
});
it("uses identical event, recovery, exclusion and market draws for equivalent quotes", async () => {
  const input = example();
  const q = {
    wait: 1,
    limit: 5,
    monthly: 550,
    lump: 100,
    premium: 7,
    declinedPercent: 25,
    benefitTaxPercent: 10,
  };
  Object.assign(input.policy, {
    ...q,
    incidence: 50,
    recovery: 15,
    discount: 3,
    alternatives: [q, q],
  });
  expect(options(input.policy)).toHaveLength(4);
  const r = await run(input);
  expect(r.incidents).toBeGreaterThan(0);
  expect(r.incidents).toBeLessThan(20);
  expect(r.rows[1]?.paid).toBeGreaterThan(r.rows[1]!.pv);
  for (const row of r.rows.slice(2))
    expect(row).toEqual({
      ...r.rows[1],
      label: row.label,
      indices: row.indices,
    });
  input.policy.combine = true;
  expect(options(input.policy)).toHaveLength(8);
});
it("distinguishes simultaneous redundancies and shorter absences from one lost job", async () => {
  const input = example();
  Object.assign(input.policy, { both: true, type: "Redundancy" });
  const result = await sensitivities(input, signal, () => {});
  expect(result.byDuration[0]?.values[0]?.loss).toBe(1000);
  expect(result.byDate[0]?.values[0]?.loss).toBe(12000);
  expect(result.byDate.at(-1)?.values[0]?.loss).toBe(1000);
});
it("compounds ONS qx at attained age and never guesses non-life rates", () => {
  const input = example();
  input.policy.incidence = undefined;
  expect(() => eventDistribution(input)).toThrow(/incident assumption/);
  Object.assign(input.policy, { type: "Life", mortality: "Female" });
  expect(() => eventDistribution(input)).toThrow(/birth month/);
  input.birth = "1987-02";
  expect(eventDistribution(input).at(-1)).toBeCloseTo(0.000861, 10);
  expect(ukDeathProbability("Male", 40)).toBe(0.001403);
  expect(incidentDistribution(Array(24).fill(0.1)).at(-1)).toBeCloseTo(0.19);
  expect([0, 1, 0.5].map((p) => recoveryMonths(0.75, p, 9))).toEqual([9, 1, 3]);
});
it("only accepts reviewed, unambiguous and correctly denominated policy figures", () => {
  const terms = readPolicyTerms(
    "Monthly premium: £17.40 Monthly benefit £2,500.00 Waiting period: 13 weeks Maximum payment period 2 years Lump sum £1,000 Lump sum £800",
  );
  expect(terms.conflicts).toEqual(["Lump sum"]);
  expect(approvedTerms(terms, [])).toEqual({});
  expect(approvedTerms(terms, ["premium", "limit", "wait", "lump"])).toEqual({
    premium: 17.4,
    limit: 24,
  });
  expect(terms.suggestions.find((v) => v.key === "monthly")?.value).toBe(2500);
  expect(
    readPolicyTerms("Monthly benefit £200 per week Monthly premium £33.765")
      .suggestions,
  ).toEqual([]);
  expect(
    readPolicyTerms(
      "Monthly cover £100 /week Monthly premium £240 /year Life cover £10 per annum",
    ).suggestions,
  ).toEqual([]);
  expect(readPolicyTerms("Monthly premium £.").suggestions).toEqual([]);
});

it("parses supported quote labels without scanning ambiguous amounts", () => {
  const terms = readPolicyTerms(
    "Monthly cover - £1,250.50 Sum assured – £40,000 Deferred period 1 year Maximum claim period: 18 months",
  );
  expect(terms).toMatchObject({
    conflicts: [],
    suggestions: [
      { key: "monthly", value: 1250.5 },
      { key: "lump", value: 40000 },
      { key: "wait", value: 12 },
      { key: "limit", value: 18 },
    ],
  });
  expect(
    readPolicyTerms(
      "Monthly premium £1,2 Monthly benefit £200 annually Life cover £500. Maximum benefit period 121 years",
    ),
  ).toEqual({ suggestions: [], conflicts: ["Maximum months paid"] });
});

it("handles long pasted quote text in linear time", () => {
  const padding = "9".repeat(100_000);
  const terms = readPolicyTerms(
    `Monthly premium £${padding}% Monthly payment £900 /yr Payment period 2 months`,
  );
  expect(terms).toEqual({
    suggestions: [
      {
        key: "limit",
        label: "Maximum months paid",
        value: 2,
        source: "Payment period 2 months",
      },
    ],
    conflicts: [],
  });
});

it("returns immediately when a pasted waiting period has no unit yet", () => {
  expect(readPolicyTerms("Waiting period 3")).toEqual({
    suggestions: [],
    conflicts: [],
  });
});

it("posts insurance cash on statement dates before measuring a dated plan", () => {
  const plan: HouseholdPlan = {
    ...example().plan,
    startDate: "2027-01-31",
    endDate: "2027-03-31",
    retirementDate: "2027-03-31",
    work: [],
    annualSpending: 0,
    accounts: example().plan.accounts.map((account) => ({
      ...account,
      balance: 100,
    })),
    periods: ["2027-01-31", "2027-02-28", "2027-03-31"].map((date) => ({
      date,
      flows: [],
    })),
    flows: [],
  };
  const path = overlay(plan, [
    {
      id: "premium",
      kind: "cost",
      label: "Premium",
      amount: 10,
      date: "2027-02-01",
      through: "2027-03-01",
    },
  ]);
  expect(path.flows.map((flow) => flow.date)).toEqual([
    "2027-02-28",
    "2027-03-31",
  ]);
  expect(gaps(path).worth).toBe(80);
});

it("keeps sensitivity samples whose delayed lump falls beyond the forecast", async () => {
  const input = example();
  Object.assign(input.policy, { lump: 1000, lumpDelay: 2 });
  expect(() => book(input, "2028-01-01", 1)).toThrow(/Extend the forecast/);
  expect(
    book(input, "2028-01-01", 1, true)[0]?.receipts.some((event) =>
      event.label.includes("lump sum"),
    ),
  ).toBe(false);
  const result = await sensitivities(input, signal, () => {});
  expect(result.byDate.at(-1)?.date).toBe("2028-01-01");
});

it("only defers retirement for a worker still earning at the planned stop", () => {
  const { plan } = example();
  const extended = { ...plan, endDate: "2029-03-01" };
  // The household has one month of spending in cash. With both still earning,
  // another 12 months at work is insufficient for the last two months.
  expect(delay(extended)).toBe(-1);
  extended.accounts = plan.accounts.map((a) => ({ ...a, balance: 2000 }));
  expect(delay(extended)).toBe(1);
  expect(
    delay({
      ...extended,
      work: plan.work.map((w) => ({ ...w, endDate: "2027-12-01" })),
    }),
  ).toBe(-1);
});

it("prices time saved without extending the claimant's role or changing the original plan", async () => {
  const input = example();
  const endDate = "2028-07-01";
  const early = "2027-07-19";
  input.s.members[1]!.stopDate = early;
  input.s.endDate = endDate;
  input.plan = householdWorkPlan(
    {
      ...input.plan,
      endDate,
      accounts: [{ ...input.plan.accounts[0]!, balance: 11000 }],
    },
    input.s,
  );
  // 18 months spending minus 11k opening, 2.5k partner wages and 0. Claimant
  // loses 12 months and stops in February. The gap is £4,500 (9 extra months).
  const result = await insuranceRetirement(
    {
      ...input,
      memberId: "q",
      until: endDate,
      market: { trials: 10, mix: { stocks: 100, cash: 0, cashRate: 0 } },
    },
    signal,
    () => {},
  );
  expect(result.rows[0]).toMatchObject({ extra: 9, date: "2028-04-19" });
  expect(result.rows[1]).toMatchObject({
    extra: 0,
    saved: 9,
    claimPremiums: 0,
    fullPremiums: 600,
    date: early,
    failures: 0,
  });
  expect(input.plan.work[1]?.endDate).toBe(early);
  const short = await insuranceRetirement(
    { ...input, memberId: "q", until: early },
    signal,
    () => {},
  );
  expect(short.rows[0]?.gap).toBeTruthy();
  expect(short.rows[1]?.saved).toBeUndefined();
});

it("keeps the NI record and taxable receipts identical in the preview and saved copy", async () => {
  const input = example();
  const endDate = "2032-05-01";
  input.s.endDate = endDate;
  input.plan = {
    ...input.plan,
    endDate,
    statePensions: input.s.members.map((m) => ({
      memberId: m.memberId,
      name: m.memberId,
      working: true,
      startDate: "2032-04-06",
      source: "Example",
      qualifyingYears: 9,
      annualNet: 10500,
    })),
  };
  const policy: Study["policy"] = {
    ...input.policy,
    absent: 60,
    wait: 2,
    limit: 36,
    premiumWaiver: "claim",
    coverEnd: "2031-02-01",
    sickness: {
      annualPay: 24000,
      weeklyEarnings: 460,
      jurisdiction: "england-and-northern-ireland",
      esa: "support",
      esaUntil: "2031-04-01",
    },
  };
  const stored = HouseholdScenarioSchema.parse({
    ...input.s,
    protection: policy,
  });
  const paths = protectionScenarios(stored, start, stored.protection!);
  const preview = overlay(
    input.plan,
    protectionEvents(stored, start, policy).shared,
  );
  const copy = householdWorkPlan(
    input.plan,
    HouseholdScenarioSchema.parse(paths.without),
  );
  expect(statePensionEstimates(copy)).toEqual(statePensionEstimates(preview));
  expect(statePensionEstimates(copy).map((p) => p.earned)).toEqual([3, 0]);
  expect(copy.flows).toEqual(preview.flows);
  const comparison = await insuranceRetirement(
    { ...input, s: stored, policy, memberId: "q", until: stop },
    signal,
    () => {},
  );
  expect(comparison.branches?.[0]?.support?.credit).toEqual({
    years: 0,
    pensionGain: 0,
  });
  expect(comparison.support?.credit).toEqual({ years: 3, pensionGain: 3600 });
  expect(paths).toMatchObject({ premiumMonths: 2, paid: 36 });
  expect(paths.excluded.events?.find((e) => e.kind === "cost")).toMatchObject({
    through: "2031-02-01",
  });
  expect(paths.noIncident.events?.some((e) => e.kind === "break")).toBe(false);
});

it("splits a generated absence around existing work changes and merges leave", () => {
  const input = example();
  const stored = HouseholdScenarioSchema.parse({
    ...input.s,
    events: [
      {
        id: "leave",
        kind: "break",
        memberId: "p",
        label: "Existing leave",
        date: "2027-04-01",
        through: "2027-05-01",
      },
      {
        id: "hours",
        kind: "work",
        memberId: "p",
        label: "New hours",
        date: "2027-06-15",
        monthlyTakeHome: 400,
        monthlyPension: 0,
      },
    ],
  });
  const path = protectionScenarios(stored, start, {
    ...input.policy,
    absent: 8,
  }).withCover;
  expect(path.events?.filter((event) => "memberId" in event)).toMatchObject([
    { kind: "break", date: "2027-02-01", through: "2027-05-01" },
    { kind: "work", date: "2027-06-15" },
    { kind: "break", date: "2027-06-15", through: "2027-09-01" },
  ]);
  expect(
    householdWorkPlan(input.plan, path)
      .work.filter((period) => period.memberId === "p")
      .map(({ startDate, endDate, annualNetPay }) => ({
        startDate,
        endDate,
        annualNetPay,
      })),
  ).toEqual([
    {
      startDate: "2027-01-01",
      endDate: "2027-02-01",
      annualNetPay: 6000,
    },
    {
      startDate: "2027-10-01",
      endDate: "2028-02-01",
      annualNetPay: 4800,
    },
  ]);
});

it("preserves a saved job transition gap through protection leave", () => {
  const input = example();
  const job = JobMoveScenarioSchema.parse({
    id: "role",
    name: "New job",
    employmentStatus: "employed",
    householdMemberId: "p",
    transitionDate: "2027-03-01",
    roleStartDate: "2027-04-01",
    employer: "Example",
    baseGrossPay: 30000,
    currency: "GBP",
    jurisdiction: "Ireland",
    annualTakeHomeOverride: 24000,
    annualEmployeePensionOverride: 0,
    annualEmployerPensionOverride: 0,
    destinationAccountId: "cash",
    replacedRecurringFlowIds: ["salary"],
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
  });
  const stored = HouseholdScenarioSchema.parse({
    ...input.s,
    events: [
      {
        id: "job",
        kind: "job",
        memberId: "p",
        jobId: job.id,
        label: job.name,
        date: job.transitionDate,
      },
      {
        id: "leave",
        kind: "break",
        memberId: "p",
        label: "Existing leave",
        date: "2027-04-01",
        through: "2027-05-01",
      },
    ],
  });
  const path = protectionScenarios(stored, start, {
    ...input.policy,
    incident: "2027-03-01",
    absent: 7,
    sickness: {
      annualPay: 24000,
      weeklyEarnings: 460,
      jurisdiction: "england-and-northern-ireland",
      esa: "none",
      creditSsp: true,
    },
  }).withCover;
  expect(path.events?.filter((event) => "memberId" in event)).toMatchObject([
    { kind: "job", date: "2027-03-01" },
    { kind: "break", date: "2027-03-01", through: "2027-09-01" },
  ]);
  expect(
    path.events?.find((event) => event.kind === "break")?.niCredits?.from,
  ).toBe("2027-03-01");
  expect(
    householdWorkPlan(input.plan, path, [job])
      .work.filter((period) => period.memberId === "p")
      .map(({ startDate, endDate, annualNetPay }) => ({
        startDate,
        endDate,
        annualNetPay,
      })),
  ).toEqual([
    {
      startDate: "2027-01-01",
      endDate: "2027-03-01",
      annualNetPay: 6000,
    },
    {
      startDate: "2027-10-01",
      endDate: "2028-02-01",
      annualNetPay: 24000,
    },
  ]);
});

it("preserves disjoint historical leave while normalising a future absence", () => {
  const input = example();
  const stored = HouseholdScenarioSchema.parse({
    ...input.s,
    events: [
      {
        id: "historical-leave",
        kind: "break",
        memberId: "p",
        label: "Historical leave",
        date: "2027-02-15",
        through: "2027-02-28",
      },
    ],
  });
  const path = protectionScenarios(stored, start, {
    ...input.policy,
    incident: "2027-04-01",
    absent: 2,
  }).withCover;
  expect(path.events?.find((event) => event.id === "historical-leave")).toEqual(
    stored.events?.[0],
  );
});

it("keeps separate NI credit periods across one generated absence", () => {
  const input = example();
  const stored = HouseholdScenarioSchema.parse({
    ...input.s,
    events: [
      {
        id: "first-credit",
        kind: "break",
        memberId: "p",
        label: "First credited leave",
        date: "2027-04-01",
        through: "2027-04-01",
        niCredits: { from: "2027-04-01", through: "2027-06-01" },
      },
      {
        id: "second-credit",
        kind: "break",
        memberId: "p",
        label: "Second credited leave",
        date: "2027-05-01",
        through: "2027-05-01",
        niCredits: { from: "2027-08-01", through: "2027-09-01" },
      },
    ],
  });
  const path = protectionScenarios(stored, start, {
    ...input.policy,
    absent: 8,
  }).withCover;
  expect(
    path.events?.flatMap((event) =>
      event.kind === "break" && event.niCredits ? [event.niCredits] : [],
    ),
  ).toEqual([
    { from: "2027-04-01", through: "2027-06-01" },
    { from: "2027-08-01", through: "2027-09-01" },
  ]);
});

it("keeps dated jobs for State Pension accrual and routes unassigned pay", () => {
  const startDate = "2026-03-01";
  const endDate = "2027-05-01";
  const plan: HouseholdPlan = {
    startDate,
    endDate,
    retirementDate: "2027-04-01",
    accounts: [
      {
        id: "cash",
        name: "Cash",
        balance: 0,
        kind: "cash",
        annualRealReturn: 0,
        accessibleFrom: startDate,
        taxRate: 0,
        feeRate: 0,
      },
    ],
    withdrawalOrder: ["cash"],
    annualSpending: 0,
    annualInflation: 0,
    withdrawalRate: 0.04,
    work: [
      {
        startDate,
        endDate: "2027-04-01",
        annualNetPay: 1200,
        annualPension: 0,
      },
    ],
    statePension: {
      startDate: "2027-04-06",
      annualNet: 1200,
      qualifyingYears: 9,
      source: "NI record",
    },
    flows: [],
    periods: forecastMonths({ startDate, endDate }).map((date) => ({
      date,
      flows: [],
    })),
  };
  const result = gaps(plan);
  expect(result.gap).toBe(0);
  expect(result.worth).toBeCloseTo(1228.57, 2);
});

it("measures reliance on ESA across the same insurance quotes and partner's work dates", async () => {
  const input = example();
  const endDate = "2030-02-01";
  input.s.endDate = endDate;
  input.s.members[0]!.stopDate = endDate;
  input.s.members[0]!.monthlyTakeHome = 1700;
  input.s.members[1]!.stopDate = input.policy.incident;
  input.plan = householdWorkPlan(
    {
      ...input.plan,
      endDate,
      accounts: [{ ...input.plan.accounts[0]!, balance: 30000 }],
    },
    input.s,
  );
  input.policy.absent = 36;
  input.policy.sickness = {
    annualPay: 24000,
    weeklyEarnings: 460,
    jurisdiction: "england-and-northern-ireland",
    esa: "none",
  };
  // Missing age evidence must not silently project benefits past pension age.
  expect(
    (await compareQuotes(input, signal, () => {})).branches,
  ).toBeUndefined();
  input.birth = "1995-01";
  const result = await compareQuotes(input, signal, () => {});
  const [base, year, long] = result.branches!;
  expect(result.branches?.map((b) => b.esa)).toEqual([
    "none",
    "year",
    "support",
  ]);
  expect(base?.rows[0]?.peakDebt).toBe(result.without.peakDebt);
  // 37 months of spending, less £30,000 cash and £3,320.50 after-tax SSP.
  expect(base?.rows[0]?.peakDebt).toBe(3679.5);
  expect(year?.rows[0]?.peakDebt).toBe(0);
  // 156 weeks, less 28 weeks SSP. All ESA falls in years with no wages.
  expect(year!.net! - base!.net!).toBeCloseTo(52 * 98.9, 2);
  expect(long!.net! - base!.net!).toBeCloseTo(13 * 98.9 + 115 * 151, 2);
  const run = await insuranceRetirement(
    {
      ...input,
      memberId: "q",
      until: endDate,
      market: { trials: 5, mix: { stocks: 100, cash: 0, cashRate: 0 } },
    },
    signal,
    () => {},
  );
  expect(run.branches?.map((b) => b.rows[0]?.extra)).toEqual([8, 0, 0]);
  expect(run.branches?.map((b) => b.net)).toEqual(
    result.branches?.map((b) => b.net),
  );
  expect(run.rows[0]?.extra).toBe(8);
  expect(run.branches?.every((b) => b.rows.length === 3)).toBe(true);
  expect(input.policy.sickness.esa).toBe("none");
});

it("shows gaps in the claimant's NI evidence even when the other person works", () => {
  const { plan } = example();
  const forecast: HouseholdPlan = {
    ...plan,
    endDate: "2035-01-01",
    retirementDate: "2035-01-01",
    work: plan.work.map((w) => ({
      ...w,
      endDate: w.memberId === "p" ? "2028-01-01" : "2032-01-01",
    })),
    statePensions: [
      {
        memberId: "p",
        name: "P",
        working: true,
        annualNet: 12000,
        startDate: "2060-04-01",
        source: "Example",
        creditPeriods: [{ from: "2028-01-01", through: "2028-03-01" }],
      },
    ],
  };
  expect(esaEvidence(forecast, "p", "2030-02-01", "2035-01-01")).toEqual([
    { year: "2027-28", detail: "9 mo planned work · 3 mo credits" },
    { year: "2028-29", detail: "0 mo planned work · 12 mo gap" },
  ]);
});
