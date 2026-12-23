import {
  addDays,
  addMonths,
  differenceInCalendarMonths,
  format,
  parseISO,
} from "date-fns";
import { householdFundingTest, projectHousehold } from "finance-portfolio";
import {
  createMonthlySalaryTakeHomeCalculator,
  grossSalaryAtTakeHome,
  type Jurisdiction,
  type SalaryPayroll,
} from "finance-tax-rules/historical-salary";
import { checkpoint, type Progress } from "./comparisonProgress";
import { retirementStatementPlan } from "./retirementCapital";
import {
  type RetirementStopSearchInput,
  retirementStopScenarios,
} from "./retirementProjectionRange";

export function monthAt(start: string, month: number) {
  return format(addMonths(parseISO(start), month), "yyyy-MM-dd");
}

export function monthDistance(start: string, end: string) {
  return differenceInCalendarMonths(parseISO(end), parseISO(start));
}

// Count paydays strictly before the change, including a payday in the
// transition month when the job ends after that month's statement.
export function statementsBefore(
  { facts }: RetirementStopSearchInput,
  change: string,
) {
  const distance = monthDistance(facts.startDate, change);
  const afterPayday = monthAt(facts.startDate, distance) < change;
  return Math.max(
    0,
    distance + Number(afterPayday) - Number(Boolean(facts.openingSnapshot)),
  );
}

export type TrialRole = SalaryPayroll & {
  date: string;
  jurisdiction: Jurisdiction;
  gross: number;
  otherNet: number;
  otherPension: number;
  pensionAccountId: string;
  startAfter: number;
  breakMonths: number;
};
export type WorkRequest = {
  plan: RetirementStopSearchInput;
  role: TrialRole;
  budgets: { label: string; amount: number }[];
};

type Plan = ReturnType<typeof retirementStatementPlan>;

export function annualPension({ facts }: RetirementStopSearchInput) {
  return (facts.contributionPlans ?? []).reduce(
    (total, p) => total + p.annualEmployeeGross + p.annualEmployer,
    0,
  );
}

function replacement(
  plan: RetirementStopSearchInput,
  role: TrialRole,
  net?: number,
) {
  const { facts } = plan;
  const total = annualPension(plan);
  const share = total ? role.otherPension / total : 0;
  const contributionPlans = (facts.contributionPlans ?? []).map((p) => ({
    accountId: p.accountId,
    annualEmployeeGross: p.annualEmployeeGross * share,
    annualEmployer: p.annualEmployer * share,
  }));
  const employee = net == null ? 0 : role.annualEmployeePension;
  const employer = net == null ? 0 : role.annualEmployerPension;
  if (employee + employer > 0) {
    if (
      !facts.accounts.some(
        (a) => a.id === role.pensionAccountId && a.taxWrapper === "pension",
      )
    )
      throw new Error(
        "Choose a tracked pension account for the trial contributions.",
      );
    const entry = contributionPlans.find(
      (p) => p.accountId === role.pensionAccountId,
    );
    if (entry) {
      entry.annualEmployeeGross += employee;
      entry.annualEmployer += employer;
    } else {
      contributionPlans.push({
        accountId: role.pensionAccountId,
        annualEmployeeGross: employee,
        annualEmployer: employer,
      });
    }
  }
  const scenarios = retirementStopScenarios({
    ...plan,
    facts: {
      ...facts,
      annualNetEmploymentIncome: role.otherNet + (net ?? 0),
      contributionPlans,
    },
  });
  return retirementStatementPlan(scenarios.working).periods;
}

function schedule(plan: RetirementStopSearchInput, role: TrialRole) {
  const scenarios = retirementStopScenarios(plan);
  const retired = retirementStatementPlan(scenarios.retired);
  const current = retirementStatementPlan(scenarios.working).periods;
  if (
    ![role.startAfter, role.breakMonths].every(
      (n) => Number.isInteger(n) && n >= 0,
    ) ||
    role.startAfter + role.breakMonths >= current.length
  )
    throw new Error("Choose a return date within the forecast.");
  const before = current.slice(0, role.startAfter);
  const off = replacement(plan, role);
  let last: { net: number; periods: Plan["periods"] } | undefined;
  const working = (net: number, months = role.breakMonths) => {
    if (last?.net !== net)
      last = { net, periods: replacement(plan, role, net) };
    const back = role.startAfter + months;
    return [
      ...before,
      ...off.slice(role.startAfter, back),
      ...last.periods.slice(back),
    ];
  };
  return { retired, current, working };
}

function stopped(
  retired: Plan,
  working: Plan["periods"],
  retirementDate: string,
  annualSpending: number,
) {
  return {
    ...retired,
    retirementDate,
    annualSpending,
    periods: retired.periods.map((p, i) =>
      p.date < retirementDate ? (working[i] ?? p) : p,
    ),
  };
}

export function workTrial(
  plan: RetirementStopSearchInput,
  role: TrialRole,
  net: number,
  annualSpending: number,
  date: string,
) {
  const { retired, working } = schedule(plan, role);
  return stopped(retired, working(net), date, annualSpending);
}

function funded(plan: Plan) {
  return householdFundingTest(plan)({});
}

/** Search whole pounds or a count of paid statements. */
function firstPassing(
  test: (value: number) => boolean,
  ceiling: number,
  floor = 0,
) {
  if (!test(ceiling)) return null;
  let low = floor - 1,
    high = ceiling;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (test(mid)) high = mid;
    else low = mid;
  }
  return high;
}

// Working longer only adds non-negative pay and pension deposits. All dated
// costs, other income, access rules and the draw order are unchanged.
function earliest(
  retired: Plan,
  working: Plan["periods"],
  from = 0,
  budget = retired.annualSpending,
) {
  const date = (count: number) => {
    const last = working[count - 1];
    return last
      ? format(addDays(parseISO(last.date), 1), "yyyy-MM-dd")
      : retired.startDate;
  };
  const count = firstPassing(
    (n) => funded(stopped(retired, working, date(n), budget)),
    working.length - 1,
    from,
  );
  return count == null ? null : date(count);
}

function solveTrialSalary(
  pay: (gross: number) => number | null,
  role: TrialRole,
  at: (net: number) => Plan,
) {
  const required = firstPassing((net) => funded(at(net)), 10_000_000);
  if (required == null) return null;
  const gross = grossSalaryAtTakeHome(
    required * 100,
    pay,
    role.annualEmployeePension,
  );
  if (gross == null) return null;
  const net = pay(gross);
  if (net == null || !funded(at(net / 100))) return null;
  return { gross, net: net / 100, required };
}

function spendingChoices(plan: RetirementStopSearchInput, first: string) {
  const { startDate, plannedRetirementDate } = plan.facts;
  const centre = monthDistance(startDate, plannedRetirementDate);
  return [
    ...new Set(
      [-60, -24, 0, 12, 24, 60].map((offset) =>
        offset ? monthAt(startDate, centre + offset) : plannedRetirementDate,
      ),
    ),
  ].filter((d) => d >= first && d <= plan.endDate);
}

function breakDurations(count: number, role: TrialRole) {
  return [...new Set([0, 1, 3, 6, 9, 12, 18, 24, 36, role.breakMonths])]
    .filter((n) => n + role.startAfter < count)
    .sort((a, b) => a - b);
}

type Schedule = ReturnType<typeof schedule>;
type Step = () => Promise<void>;
async function breakChoices(
  { retired, working }: Schedule,
  role: TrialRole,
  durations: number[],
  net: number,
  step: Step,
) {
  const breaks = [];
  for (const time of durations) {
    await step();
    const date = earliest(
      retired,
      working(net / 100, time),
      role.startAfter + time,
    );
    breaks.push({ time, date });
  }
  const without = breaks[0]?.date;
  return breaks.map(({ time, date }) => ({
    time,
    date,
    delay: date && without ? monthDistance(without, date) : undefined,
  }));
}
async function salaryGrid(
  { retired, working }: Schedule,
  salaries: number[],
  pay: (gross: number) => number | null,
  budgets: WorkRequest["budgets"],
  back: number,
  step: Step,
) {
  const grid = [];
  for (const gross of salaries) {
    const annualPay = pay(gross);
    const periods = annualPay == null ? null : working(annualPay / 100);
    const options = [];
    for (const { amount } of budgets) {
      await step();
      options.push(periods ? earliest(retired, periods, back, amount) : null);
    }
    grid.push({
      gross,
      net: annualPay == null ? null : annualPay / 100,
      dates: options,
    });
  }
  return grid;
}
async function spendingLimits(
  retired: Plan,
  trial: Plan["periods"],
  dates: string[],
  step: Step,
) {
  const spending = [];
  for (const retirementDate of dates) {
    await step();
    const firstFailure = firstPassing(
      (amount) => !funded(stopped(retired, trial, retirementDate, amount)),
      10_000_000,
    );
    spending.push({
      time: monthDistance(retired.startDate, retirementDate),
      amount: firstFailure ? firstFailure - 1 : undefined,
    });
  }
  return spending;
}
export async function workSpendingAnalysis(
  { plan, role, budgets }: WorkRequest,
  signal = new AbortController().signal,
  progress: Progress = () => {},
) {
  signal.throwIfAborted();
  const pay = createMonthlySalaryTakeHomeCalculator(
    role.date,
    role.jurisdiction,
    role,
  );
  const net = pay?.(role.gross);
  if (!pay || net == null || net < 0) return null;
  const search = schedule(plan, role);
  const { retired, current, working } = search;
  const { plannedRetirementDate: target, annualSpending } = plan.facts;
  const back = role.startAfter + role.breakMonths;
  const firstPay = current[back]?.date ?? plan.endDate;
  const trial = working(net / 100);
  const at = (value: number) =>
    stopped(retired, working(value), target, annualSpending);
  const salaries = [
    ...new Set(
      [0.5, 0.75, 1, 1.25, 1.5].map((scale) =>
        Math.max(role.annualEmployeePension, Math.round(role.gross * scale)),
      ),
    ),
  ];
  const dates = spendingChoices(plan, firstPay);
  const durations = breakDurations(current.length, role);
  const total =
    durations.length + salaries.length * budgets.length + dates.length + 1;
  const next = checkpoint(signal, progress);
  let done = 0;
  const step = () => next(done++, total);
  const baseline = earliest(retired, current);
  const targetPlan = stopped(retired, trial, target, annualSpending);
  const shortfall = projectHousehold(targetPlan).find(
    (p) => p.shortfall >= 0.005,
  );
  await step();
  const salary =
    target > firstPay && target <= plan.endDate
      ? solveTrialSalary(pay, role, at)
      : null;
  const breaks = await breakChoices(search, role, durations, net, step);
  const grid = await salaryGrid(search, salaries, pay, budgets, back, step);
  const spending = await spendingLimits(retired, trial, dates, step);
  progress(total, total);
  return {
    grid,
    breaks,
    spending,
    baseline,
    selected: breaks.find((b) => b.time === role.breakMonths)?.date ?? null,
    shortfall,
    salary,
    firstPay,
    net: net / 100,
  };
}
