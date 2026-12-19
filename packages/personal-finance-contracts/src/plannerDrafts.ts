import { brokerEntry, reconstructHolding } from "finance-tax-rules/share-ledger";
import { z } from "zod";
import { CurrencySchema } from "./currency";
import { PropertyChangeSchema } from "./property";

const GrowthCashFlowSchema = z.object({
  id: z.string().max(500),
  label: z.string().max(500),
  kind: z.enum(["contribution", "withdrawal"]),
  amount: z.number(),
  startDate: z.string().max(500),
  frequency: z.enum(["once", "monthly", "quarterly", "yearly"]),
  endDate: z.string().max(500).optional(),
  source: z.enum(["manual", "internal-transfer", "employee-pension", "employer-pension"]).optional(),
  dedupeKey: z.string().max(500).optional(),
});

export const PlannerDraftSchema = z.object({
  id: z.string().max(500),
  name: z.string().max(500),
  startDate: z.string().max(500),
  horizonMonths: z.number(),
  principal: z.number(),
  selectedAccountIds: z.array(z.string().max(500)).max(4000),
  recurringFlow: GrowthCashFlowSchema,
  oneOffFlow: GrowthCashFlowSchema,
  contributionTiming: z.enum(["beginning", "end"]),
  annualReturn: z.number(),
  returnConvention: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("effective-annual") }),
    z.object({
      kind: z.literal("nominal-annual"),
      compoundingPeriods: z.number(),
    }),
  ]),
  returnType: z.enum(["guaranteed-savings", "uncertain-investment"]),
  annualFeeRate: z.number(),
  wrapper: z.enum(["taxable", "isa", "pension"]),
  taxableGrowthTaxRate: z.number(),
  futureInflationRate: z.number(),
  stressReturnDelta: z.number(),
  stressInflationDelta: z.number(),
});

export type PlannerDraft = z.infer<typeof PlannerDraftSchema>;

const AssumptionSetSchema = z.object({
  id: z.string().max(500).trim().min(1),
  name: z.string().max(500),
  annualReturn: z.number(),
  annualInflation: z.number(),
  annualSpendingChange: z.number(),
  annualFeeRate: z.number(),
  longevityYears: z.number(),
  earlyReturnShock: z.number(),
  earlyReturnShockYears: z.number(),
});

const whole = (min: number, max: number) => z.number().int().min(min).max(max).meta({format: "int32"});
export const RiskMixSchema = z.object({
  stocks: whole(0, 100),
  cash: whole(0, 100),
  cashRate: z.number().min(-10).max(100),
}).refine(v => v.stocks + v.cash <= 100, "Stocks and cash cannot exceed 100%.");
export type RiskMix = z.infer<typeof RiskMixSchema>;
const seed = z.number().int().min(0).max(4294967295).meta({format: "int64"});
const budget = whole(1, 10_000_000);
const accessDates = z.array(z.object({
  accountId: z.string().min(1).max(500), date: z.iso.date().max(10),
})).min(1).max(4000).refine(a => new Set(a.map(v => v.accountId)).size === a.length);
const exploration = z.object({
  riskMix: RiskMixSchema.optional(),
  jobId: z.string().min(1).max(500).optional(),
  age: whole(0,119).optional(),
  endAge: whole(1,120).optional(),
  until: z.iso.date().max(10).optional(),
  initialFall: z.number().min(0).max(100).optional(),
  retirementFall: z.number().min(0).max(100).optional(),
  includePension: z.boolean().optional(),
  accessDates: accessDates.optional(),
  mode: z.enum(["replay","simulation"]).optional(),
  control: z.boolean().optional(),
  trials: whole(10,1000).optional(),
  seed: seed.optional(),
  cut: whole(0,100).optional(),
  gridAnnual: budget.optional(),
  gridInterval: whole(1,10).optional(),
  gridTrials: whole(10,1000).optional(),
  gridSeed: seed.optional(),
  lean: budget.optional(),
  fat: budget.optional(),
  barista: budget.optional(),
});
export type Exploration = z.infer<typeof exploration>;

export const RetirementStressDraftSchema = z.object({
  startDate: z.iso.date().max(10),
  plannedRetirementDate: z.iso.date().max(10),
  annualSpending: z.number(),
  annualNetEmploymentIncome: z.number(),
  delayedIncomeAnnual: z.number(),
  delayedIncomeStartDate: z.iso.date().max(10),
  pensionAccessDate: z.iso.date().max(10),
  taxableWithdrawalTaxRate: z.number(),
  pensionWithdrawalTaxRate: z.number(),
  annualEmployeePensionContribution: z.number(),
  annualEmployerPensionContribution: z.number(),
  lowerIncomeRate: z.number(),
  housingStrategy: z.enum(["retain-home", "release-equity"]),
  housingReleaseDate: z.iso.date().max(10),
  housingReleaseTax: z.number(),
  housingReleaseFees: z.number(),
  housingRetainedValue: z.number(),
  exploration: exploration.optional(),
  assumptionSets: z.array(AssumptionSetSchema).max(100),
});

export type RetirementStressDraft = z.infer<typeof RetirementStressDraftSchema>;

const monthDate = z.iso.date().max(10);
const monthlyAmount = z.number().nonnegative().max(1_000_000_000);
const reference = z.string().trim().min(1).max(500);
const scenarioMember = z.object({
  memberId: reference,
  stopDate: monthDate,
  monthlyTakeHome: monthlyAmount,
  monthlyPension: monthlyAmount,
  pensionAccountId: reference.optional(),
  sipp: z.object({
    accountId: reference,
    transferAmount: monthlyAmount,
    intervalMonths: whole(1, 60),
    fee: monthlyAmount,
    cashMonth: z.boolean(),
    workplaceFee: z.number().min(0).max(10),
    sippFee: z.number().min(0).max(10),
  }).optional(),
  accessDate: monthDate.optional(),
  monthlyLaterIncome: monthlyAmount,
  laterIncomeDate: monthDate.optional(),
}).superRefine((person, ctx) => {
  if (person.sipp && (!person.pensionAccountId || person.sipp.accountId === person.pensionAccountId))
    ctx.addIssue({code:"custom",path:["sipp"],message:"Choose a separate SIPP for this person."});
  if (person.sipp?.transferAmount && person.sipp.transferAmount <= person.sipp.fee)
    ctx.addIssue({code:"custom",path:["sipp"],message:"Transfer must exceed its fee."});
  if ((person.monthlyPension || person.accessDate) && !person.pensionAccountId)
    ctx.addIssue({ code: "custom", path: ["pensionAccountId"], message: "Choose a pension for contributions or access." });
  if (person.monthlyLaterIncome && !person.laterIncomeDate)
    ctx.addIssue({ code: "custom", path: ["laterIncomeDate"], message: "Enter the first payment date for later income." });
});

const dated = { id: reference, date: monthDate, label: z.string().trim().min(1).max(120) };
const paidWork = { ...dated, memberId: reference, monthlyPension: monthlyAmount };
const timelineEvent = z.discriminatedUnion("kind", [
  z.object({ ...paidWork, kind: z.literal("work"), monthlyTakeHome: monthlyAmount }),
  z.object({ ...dated, kind: z.literal("break"), memberId: reference, through: monthDate,
    niCredits: z.object({ from: monthDate, through: monthDate }).optional(),
  }),
  z.object({ ...dated, kind: z.literal("job"), memberId: reference, jobId: reference }),
  z.object({
    ...paidWork, kind: z.literal("consultancy"), dayRate: z.number().min(0.01).max(100000),
    daysPerWeek: z.number().min(0.01).max(7), weeksOff: z.number().min(0).max(52),
    annualCosts: monthlyAmount, directorSalary: monthlyAmount,
    jurisdiction: z.enum(["england-and-northern-ireland", "wales", "scotland"]),
  }),
  z.object({
    ...dated, kind: z.enum(["cost", "receipt"]), amount: monthlyAmount.min(0.01), through: monthDate.optional(),
  }),
  z.object({
    ...dated, kind: z.literal("move"), propertyId: reference, cashId: reference,
    mortgageId: reference.optional(), retain: z.boolean().optional(), salePrice: monthlyAmount,
    replacementPrice: monthlyAmount, fees: monthlyAmount, tax: monthlyAmount,
  }),
]);
export type TimelineEvent = z.infer<typeof timelineEvent>;

function eventEnd(event: TimelineEvent) {
  return "through" in event ? event.through ?? event.date : event.date;
}

function validateCredits(event:TimelineEvent,endDate:string,currency:string,fail:(message:string)=>void) {
  if (event.kind !== "break" || !event.niCredits) return;
  const {from,through} = event.niCredits;
  const {date} = event;
  if (currency !== "GBP" || from < date || through < from || through.slice(0,7) > endDate.slice(0,7))
    fail("Check the National Insurance credit period.");
}

function validateTimeline(
  events: TimelineEvent[],
  members: z.infer<typeof scenarioMember>[],
  endDate: string,
  currency: string,
  ctx: z.RefinementCtx,
) {
  const ids = new Set<string>();
  const jobs = new Set<string>();
  const workThrough = new Map<string, string>();
  events.slice().sort((a,b) => a.date.localeCompare(b.date)).forEach(event => {
    const fail = (message: string) => ctx.addIssue({code: "custom", message: `${event.label} · ${message}`});
    const through = eventEnd(event);

    if (ids.has(event.id)) fail("Duplicate event.");
    ids.add(event.id);
    if (through.slice(0,7) < event.date.slice(0,7) || through.slice(0,7) > endDate.slice(0,7))
      fail("Check the event dates against the forecast horizon.");
    validateCredits(event,endDate,currency,fail);
    if (event.kind === "consultancy" && currency !== "GBP") fail("Consultancy requires GBP.");
    if (event.kind === "job") {
      if (jobs.has(event.jobId)) fail("Job already included.");
      jobs.add(event.jobId);
    }
    if ("memberId" in event)
      validateWorkChange(event, members, through, workThrough, fail);
  });
}

function validateWorkChange(
  event: Extract<TimelineEvent, { memberId: string }>,
  members: z.infer<typeof scenarioMember>[],
  through: string,
  workThrough: Map<string, string>,
  fail: (message: string) => void,
) {
  const person = members.find(m => m.memberId === event.memberId);
  if (!person || through.slice(0,7) >= person.stopDate.slice(0,7)) fail("Choose a person working during these months.");
  if ("monthlyPension" in event && event.monthlyPension && !person?.pensionAccountId)
    fail("Choose a pension account for this person.");
  if ((workThrough.get(event.memberId) ?? "") >= event.date.slice(0,7))
    fail("Work changes for one person cannot overlap.");
  workThrough.set(event.memberId, through.slice(0,7));
}

const percentRisk = z.number().min(0).max(100);
export const PolicyQuoteSchema = z.object({
  provider: z.string().max(100).optional(),
  product: z.string().max(100).optional(),
  occupation: z.enum(["Own","Suited","Any"]).optional(),
  premiumWaiver: z.enum(["incident","claim","never"]).optional(),
  premiumBasis: z.enum(["Guaranteed","Reviewable"]).optional(),
  indexation: z.enum(["Level","Increasing"]).optional(),
  reviewNotes: z.string().max(1000).optional(),
  declinedPercent: percentRisk.optional(),
  wait: whole(0,1440),
  limit: whole(0,1440),
  monthly: monthlyAmount,
  premium: monthlyAmount,
  lump: monthlyAmount,
  coverEnd: monthDate.optional(),
  exclusions: z.string().max(500).optional(),
  benefitTaxPercent: percentRisk.optional(),
  lumpDelay: whole(0,1440).optional(),
});
export type PolicyQuote = z.infer<typeof PolicyQuoteSchema>;

// One incident and one set of household assumptions for every competing quote.
// The original quote stays inline so existing saved scenarios still work.
export const ProtectionSchema = PolicyQuoteSchema.extend({
  type: z.enum(["Life","Income protection","Disability","Redundancy","Critical illness"]),
  memberId: reference,
  incident: monthDate,
  absent: whole(0,1440),
  sickness: z.object({
    annualPay: monthlyAmount,
    weeklyEarnings: monthlyAmount,
    jurisdiction: z.enum(["england-and-northern-ireland","wales","scotland"]),
    esa: z.enum(["none","year","support","credits"]),
    esaUntil: monthDate.optional(),
    pensionFrom: monthDate.optional(),
    weeklyPension: monthlyAmount.optional(),
    creditSsp: z.boolean().optional(),
    otherIncome: monthlyAmount.optional(),
  }).optional(),
  retirementTest: z.object({ memberId: reference, until: monthDate }).optional(),
  sickPay: monthlyAmount.optional(),
  sickMonths: whole(0,1440).optional(),
  initialCost: monthlyAmount.optional(),
  monthlyCost: monthlyAmount.optional(),
  existingLump: monthlyAmount.optional(),
  support: monthlyAmount.optional(),
  both: z.boolean().optional(),
  alternatives: z.array(PolicyQuoteSchema).min(1).max(2).optional(),
  combine: z.boolean().optional(),
  mortality: z.enum(["Male","Female"]).optional(),
  incidence: percentRisk.optional(),
  recovery: percentRisk.optional(),
  maxRisk: percentRisk.optional(),
  discount: z.number().min(0).max(30).optional(),
});
const allocation = z.object({
  source: reference.optional(),
  cost: monthlyAmount,
  overrides: z.array(z.object({accountId: reference, amount: monthlyAmount})).max(4000)
    .refine(a => new Set(a.map(v => v.accountId)).size === a.length),
});
// Keep the amounts a person chose, never a payroll quote or future allowance.
const savingSchedule = z.object({
  reserve: monthlyAmount,
  transfers: z.boolean(),
  targets: z.array(z.object({
    accountId: reference,
    amount: monthlyAmount.min(0.01).multipleOf(0.01),
    start: monthDate,
    until: monthDate.optional(),
  })).max(100),
}).superRefine(({ targets, transfers },ctx) => {
  if (!targets.length && !transfers) ctx.addIssue({code:"custom",message:"Choose a destination or remove the saving plan."});
  const ends = new Map<string,string>();
  for (const t of targets.toSorted((a,b)=>a.start.localeCompare(b.start))) {
    const start = t.start.slice(0,7);
    const until = t.until?.slice(0,7) ?? "9999-12";
    if (until <= start || (ends.get(t.accountId) ?? "") > start)
      ctx.addIssue({code:"custom",message:"Use non-overlapping saving periods for each account. Stop before a later month."});
    ends.set(t.accountId,until);
  }
});

const percentage = z.number().min(0).max(100);
const rentalProperty = z.object({
  existing: z.boolean(), start: monthDate, value: monthlyAmount.min(0.01),
  region: z.enum(["england-ni","scotland","wales"]), additional: z.boolean(),
  costBasis: monthlyAmount, purchaseFees: monthlyAmount, saleFees: monthlyAmount,
  rent: monthlyAmount, vacancy: percentage, management: percentage,
  repairs: monthlyAmount, insurance: monthlyAmount, growth: z.number().min(-20).max(20),
  loan: monthlyAmount, interestOnly: z.boolean(), rate: percentage, years: whole(1, 50),
  resetDate: monthDate.optional(), resetRate: percentage, resetFee: monthlyAmount,
  saleDate: monthDate.optional(), benchmarkRate: z.number().min(-20).max(20),
  owners: z.array(z.object({
    memberId: reference, share: percentage.min(0.01), income: monthlyAmount, laterIncome: monthlyAmount,
  })).min(1).max(100),
}).superRefine((r, ctx) => {
  const fail = (message:string) => ctx.addIssue({code:"custom",message});
  if (!r.existing && r.loan > r.value) fail("Borrow up to the purchase price.");
  if (r.existing && !r.costBasis) fail("Enter the original acquisition cost including allowable fees.");
  if (new Set(r.owners.map(o=>o.memberId)).size !== r.owners.length ||
    Math.abs(r.owners.reduce((sum,o)=>sum+o.share,0)-100)>1e-7)
    fail("Set distinct owners with shares totalling 100%.");
  if (r.saleDate && r.saleDate.slice(0,7)<=r.start.slice(0,7)) fail("Sell after the opening month.");
  if (r.resetDate && (r.resetDate.slice(0,7)<=r.start.slice(0,7) ||
      (r.saleDate && r.resetDate.slice(0,7)>=r.saleDate.slice(0,7))))
    fail("Refinance after opening and before sale.");
});
export type RentalProperty = z.infer<typeof rentalProperty>;

function validatePropertyChanges(
  propertyChanges: z.infer<typeof PropertyChangeSchema>[] | undefined,
  events: TimelineEvent[] | undefined,
  endDate: string,
  currency: string,
  ctx: z.RefinementCtx,
) {
  for (const event of events ?? [])
    if (event.kind === "move" && !event.retain && !event.salePrice)
      ctx.addIssue({ code: "custom", message: "Enter a sale price." });
  const changes = new Map<string, string>();
  for (const c of [...(propertyChanges ?? [])].sort((a, b) => a.date.localeCompare(b.date))) {
    const date = c.date.slice(0, 7);
    const prev = changes.get(c.propertyId);
    if (currency !== "GBP" || date > endDate.slice(0, 7) || prev === "sold" || prev === date)
      ctx.addIssue({
        code: "custom",
        message: "Use one change per property per month, in GBP, within the forecast and before sale.",
      });
    changes.set(c.propertyId, c.use === "sell" ? "sold" : date);
  }
}

function validateProtection(protection:z.infer<typeof ProtectionSchema>, members:z.infer<typeof scenarioMember>[],
    currency:string,ctx:z.RefinementCtx) {
  if (protection.sickness && (currency !== "GBP" || protection.sickPay || protection.sickMonths ||
      protection.type === "Life" || protection.type === "Redundancy"))
    ctx.addIssue({code:"custom",message:"Use either UK sickness estimates or manual sick pay."});
  if (protection.retirementTest && !members.some(m => m.memberId !== protection.memberId &&
      m.memberId === protection.retirementTest?.memberId))
    ctx.addIssue({code:"custom",message:"Choose another person for the retirement comparison."});
  if (!members.some(m => m.memberId === protection.memberId))
    ctx.addIssue({code: "custom", message: "Choose a person in this scenario for insurance."});
}

export const HouseholdScenarioSchema = z.object({
  id: reference,
  name: z.string().trim().min(1).max(120),
  currency: CurrencySchema,
  annualSpending: z.number().min(0.01).max(1_000_000_000),
  endDate: monthDate,
  members: z.array(scenarioMember).min(1).max(100),
  scopeMemberId: reference.optional(),
  compareId: reference.optional(),
  riskMix: RiskMixSchema.optional(),
  rental: rentalProperty.optional(),
  propertyChanges:z.array(PropertyChangeSchema).min(1).max(200).optional(),
  protection: ProtectionSchema.optional(),
  allocation: allocation.optional(),
  savings: savingSchedule.optional(),
  optimiser: z.object({
    monthlyBudget: monthlyAmount,
    reserveMonths: whole(0, 36),
    essentialMonthly: monthlyAmount,
    minimumSuccess: whole(1, 100),
    validationTrials: whole(1000, 10000).optional(),
  }).optional(),
  events: z.array(timelineEvent).min(1).max(200).optional(),
}).superRefine(({ members, endDate, events, scopeMemberId, currency, protection, savings, rental, propertyChanges }, ctx) => {
  validatePropertyChanges(propertyChanges,events,endDate,currency,ctx);
  if (rental && (currency !== "GBP" || rental.owners.some(o=>!members.some(m=>m.memberId===o.memberId)) ||
    [rental.start,rental.saleDate,rental.resetDate].some(date=>date && date.slice(0,7)>endDate.slice(0,7))))
    ctx.addIssue({code:"custom",message:"Use GBP, owners in this plan and rental dates within its horizon."});
  if (savings && (currency !== "GBP" || savings.targets.some(t => t.start > endDate) ||
      (savings.transfers && !members.some(m => m.sipp?.transferAmount))))
    ctx.addIssue({code:"custom",message:"Check saving dates, GBP currency and any workplace transfers."});
  if(protection) validateProtection(protection,members,currency,ctx);
  if (scopeMemberId && (members.length !== 1 || members[0]?.memberId !== scopeMemberId))
    ctx.addIssue({code: "custom", message: "Choose only the person in this view."});
  if (events) validateTimeline(events, members, endDate, currency, ctx);
  const seen = new Set<string>();
  const pensions = new Set<string>();
  members.forEach((person, i) => {
    const issue = (field: string, message: string) =>
      ctx.addIssue({ code: "custom", path: ["members", i, field], message });
    if (seen.has(person.memberId)) issue("memberId", "Each person can appear only once.");
    seen.add(person.memberId);
    if (person.stopDate > endDate) issue("stopDate", "Choose a stop date within the forecast.");
    if (person.sipp) {
      const {accountId} = person.sipp;
      if (pensions.has(accountId))
        issue("sipp", "Choose a separate SIPP for this person.");
      pensions.add(accountId);
    }
    if (person.pensionAccountId) {
      if (pensions.has(person.pensionAccountId)) issue("pensionAccountId", "Each person needs their own pension.");
      pensions.add(person.pensionAccountId);
    }
  });
});
export type HouseholdScenario = z.infer<typeof HouseholdScenarioSchema>;

// A comparison stores choices only. Current pay and account balances come from
// the household projection each time it runs.
export const SavingScenarioSchema = z.object({
  id: reference,
  memberId: reference,
  name: z.string().trim().min(1).max(120),
  startDate: monthDate,
  retirementDate: monthDate,
  annualExtra: monthlyAmount.min(0.01),
  allowanceDate: monthDate,
  isaUsed: monthlyAmount,
  pensionPaid: monthlyAmount.optional(),
  shockPercent: z.number().min(0).max(100),
  tiers: z.array(z.object({
    employeeRateUpToBasisPoints: z.number().int().min(1).max(10000).meta({format:"int32"}),
    matchRatioBasisPoints: z.number().int().min(0).max(100000).meta({format:"int32"}),
  })).max(20),
}).superRefine(({tiers, startDate, retirementDate},ctx)=>{
  if(startDate.slice(0,7)>=retirementDate.slice(0,7))
    ctx.addIssue({code:"custom",path:["retirementDate"],message:"Choose a retirement month after saving starts."});
  tiers.forEach((tier,i)=>{
    if(tier.employeeRateUpToBasisPoints <= (tiers[i-1]?.employeeRateUpToBasisPoints ?? 0))
      ctx.addIssue({code:"custom",path:["tiers",i],message:"Match limits must increase."});
  });
});
export type SavingScenario = z.infer<typeof SavingScenarioSchema>;

const fundAmount = z.number().nonnegative().max(100_000_000).multipleOf(0.01);
export const FundScenarioSchema = z.object({
  entries: z.array(brokerEntry).min(1).max(5000).optional(),
  id: z.string().min(1).max(500),
  memberId: z.string().min(1).max(500),
  name: z.string().trim().min(1).max(160),
  date: z.iso.date().max(10).refine(d=>d>="2025-04-06","Fund tax rules start in 2025–26."),
  isin: z.string().length(12).regex(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/).optional(),
  accountId: z.string().min(1).max(500).optional(),
  jurisdiction: z.enum(["england-and-northern-ireland", "wales"]),
  fund: z.enum(["uk-accumulation", "offshore-reporting-accumulation"]),
  rules: z.enum(["start-year", "reviewed"]),
  amount: fundAmount,
  pooledCost: fundAmount,
  isa: fundAmount,
  pay: fundAmount,
  totalReturn: z.number().min(-0.9999).max(1),
  incomeYield: z.number().min(0).max(1),
  dividends: fundAmount,
  interest: fundAmount,
  gains: fundAmount,
  workingYears: z.number().int().min(0).max(100).meta({format:"int32"}),
  retirementYears: z.number().int().min(0).max(100).meta({format:"int32"}),
  retirementIncome: fundAmount,
  draw: fundAmount,
  firstRoom: fundAmount,
  laterRoom: fundAmount,
  exemptOnly: z.boolean(),
}).strict().refine(s => s.workingYears + s.retirementYears > 0 && s.workingYears + s.retirementYears <= 100,
  "Choose a projection of 1 to 100 years.")
  .refine(s => s.amount > 0 || (s.isa > 0 && !s.pooledCost && !s.accountId),
    "Enter the taxable fund value and pooled acquisition cost.");
export type FundScenario = z.infer<typeof FundScenarioSchema>;

// These fields describe the investor once. The remaining assumptions describe
// the separate single-fund comparisons, or the cost of each linked position.
export function investorAssumptions(f: FundScenario) {
  const { pay, retirementIncome, dividends, interest, gains, jurisdiction, rules } = f;
  return { pay, retirementIncome, dividends, interest, gains, jurisdiction, rules };
}

export function pooledHoldings(scenarios: readonly FundScenario[]) {
  const groups = new Map<string,FundScenario[]>();
  for (const f of scenarios) {
    if (f.entries && (!f.accountId || !f.isin || f.fund !== "uk-accumulation"))
      throw new Error("Link the UK accumulation fund to a taxable account and enter its ISIN.");
    if (!f.accountId || !f.isin) continue;
    const key = JSON.stringify([f.memberId, f.isin]);
    const group = groups.get(key) ?? [];
    group.push(f);
    groups.set(key,group);
  }
  return [...groups.values()].filter(group=>group.some(f=>f.entries)).map(group=>reconstructHolding(group));
}

function ledgerIssue(scenarios: readonly FundScenario[]) {
  try {
    for (const holding of pooledHoldings(scenarios)) {
      for (const [id,cost] of holding.costs)
        if (scenarios.find(s=>s.id===id)?.pooledCost !== cost/100)
          return "Reconcile the imported cost against the broker statements before saving.";
    }
  } catch (error) {
    return error instanceof Error ? error.message : "Check the broker history.";
  }
}

export function fundLinkIssue(scenarios: readonly FundScenario[]) {
  const accounts = new Map<string, Set<string | undefined>>();
  const people = new Map<string, FundScenario>();
  for (const f of scenarios) {
    if (!f.accountId) continue;
    const linked = accounts.get(f.accountId) ?? new Set<string | undefined>();
    if (linked.size && (!f.isin || linked.has(undefined)))
      return "Enter a distinct ISIN for each fund in a mixed account.";
    if (linked.has(f.isin)) return "Only one linked fund comparison per ISIN is allowed in each account.";
    linked.add(f.isin);
    accounts.set(f.accountId, linked);
    const previous = people.get(f.memberId);
    if (
      previous &&
      (Object.entries(investorAssumptions(f)).some(
        ([key, value]) => previous[key as keyof FundScenario] !== value,
      ) ||
        (f.rules === "start-year" && previous.date !== f.date))
    )
      return "Use the same income and tax assumptions for all linked funds belonging to this investor.";
    people.set(f.memberId, f);
  }
  return ledgerIssue(scenarios);
}
