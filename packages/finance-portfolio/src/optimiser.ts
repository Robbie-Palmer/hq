import { addYears, format, parseISO } from "date-fns";
import { minorUnits, sumAmounts } from "finance-money";
import {
  type HouseholdMonth, type PlanAccount, type HouseholdPlan, forecastMonths, retirementMonths, spendingPeriods, householdFundingTest,
  pensionBridge, projectHousehold, simulateHousehold, extendFinalRoles, retirementStressTests,
} from "./household";
import { dueInMonth, mortgagePath, reserveCash, type SavingTarget } from "./monthlySaving";

import {validateRetirement,type Markets,type Tick} from "./optimiserValidation";

export type SavingOption = {
  id: string;
  isa?: NonNullable<SavingTarget["isa"]>;
  direct?:boolean;
  quote?: (cost: number, prior?:SavingTarget[]) => SavingTarget["pension"];
  reduction?: { owner:string; extraPay:number; pensionLost:number; fixedEmployer:boolean };
};

type Request = {
  plan: HouseholdPlan;
  start: string;
  cashIds: string[];
  reserve: number;
  budget: number;
  minimumSuccess: number;
  options: SavingOption[];
  paths: Markets;
  validationPaths?:Markets;
};

function allocation(group:SavingOption[],parts:number[]) {
  const targets:SavingTarget[]=[];
  // Salary sacrifice changes the income on which personal relief is calculated.
  for(const [i,option] of [...group.entries()].sort((a,b)=>Number(!!a[1].direct)-Number(!!b[1].direct))) {
    const cost=(parts[i] ?? 0)/100;
    if(!cost) continue;
    const pension=option.quote?.(cost,targets);
    if(option.quote && !pension) return;
    targets.push({id:option.id,cost,pension,isa:option.isa});
  }
  return targets;
}

function combinations(options: SavingOption[], budget: number) {
  const choices: SavingTarget[][] = [[]];
  const total = minorUnits(budget);
  function split(group: SavingOption[], parts: number[]) {
    const targets=allocation(group,parts);
    if(targets?.length) choices.push(targets);
  }
  for (const [i, a] of options.entries()) {
    split([a], [total]);
    for (const fraction of [0.25, 0.5, 0.75]) {
      const first = Math.round(total * fraction);
      if (first === total) continue;
      split([a], [first]);
      for (const b of options.slice(i + 1)) split([a,b], [first,total-first]);
    }
  }
  if (options.length > 2) {
    const portion = (n: number) => Math.round(total * n / options.length);
    split(options, options.map((_,i)=>portion(i+1)-portion(i)));
  }
  // Small budgets and single-destination fractional splits can round to
  // exactly the same pennies. Never simulate identical allocations twice.
  return [...new Map(choices.map(c=>[JSON.stringify(c.map(t=>[t.id,t.cost])),c])).values()];
}

type SavingInputs = Pick<Request, "plan" | "start" | "cashIds" | "reserve" | "budget">;

// Split at each change so simultaneous workplace and SIPP contributions always
// use the same payroll quote, even when only one instruction changes.
export function scheduledTargets(options: SavingOption[], instructions: {
  accountId: string; amount: number; start: string; until?: string;
}[]): SavingTarget[] {
  const month = (s:string) => s.slice(0,7);
  const changes = [...new Set(instructions.flatMap(t => [month(t.start), ...(t.until ? [month(t.until)] : [])]))].sort((a, b) => a.localeCompare(b));
  return changes.flatMap((from,i) => {
    const active=instructions.filter(t => month(t.start)<=from && (!t.until || month(t.until)>from));
    const group=active.map(t => {
      const option=options.find(o=>o.id===t.accountId);
      if (!option) throw new Error("A saving destination is no longer available.");
      return option;
    });
    const targets=allocation(group,active.map(t=>minorUnits(t.amount)));
    if (!targets) throw new Error("Check contributions against payroll and pension limits.");
    return targets.map(t=>({...t,from,until:changes[i+1]}));
  });
}

export function savingPlan(input: SavingInputs, targets: SavingTarget[], transfers=false) {
  const { plan, cashIds, budget, reserve, start } = input;
  let trial: HouseholdPlan = {
    ...plan, preserveCashReturns: true,
    pensionSwitches:transfers ? plan.pensionSwitches : plan.pensionSwitches?.map(t=>({...t,transferAmount:0})),
    savingPolicy: { cashIds, budget, reserve, start, targets },
  };
  for (const id of new Set(targets.map(t=>t.id))) {
    const a = plan.accounts.find(account => account.id === id);
    if (a?.isMortgage) {
      const loan = mortgagePath(trial, a);
      if (!loan) throw new Error("Missing mortgage schedule");
      trial = loan;
    }
  }
  return trial;
}

function trialPlan(input: Request, targets: SavingTarget[], transfers=false) {
  const {plan}=input;
  return extendFinalRoles({
    ...savingPlan(input,targets,transfers),
    retirementDate: `${plan.retirementDate.slice(0, 7)}-01`,
  });
}

function retirementDates({ plan, start }: Request) {
  const months = retirementMonths(plan).filter(date => date >= start);
  const stop = parseISO(plan.retirementDate);
  const first = months[0];
  const last=months.at(-1);
  if (!first || !last || plan.retirementDate < first) throw new Error("Choose a future stop date in the scenario.");
  return [...new Set([-4, -2, 0, 2, 4].map(n => format(addYears(stop, n), "yyyy-MM-01"))
    .map(date => date < first ? first : date)
    .map(date => date > last ? last : date))];
}

function atStop(plan: HouseholdPlan, rows: HouseholdMonth[]) {
  const row = rows.findLast(r => r.date < plan.retirementDate) ?? rows[0];
  if (!row) throw new Error("No projection before retirement");
  return row;
}

function invested(rows: HouseholdMonth[]) {
  return sumAmounts(...rows.flatMap(r => Object.values(r.saving?.costs ?? {})));
}

type Winner = { transfers:boolean; targets: SavingTarget[]; rate: number; date: string; final: number };
type Score = (plan: HouseholdPlan, threshold?: number) => Promise<number>;

function marketScoring(paths: Request["paths"], tick: Tick, total: number) {
  let done = 0;
  // Failures often repeat across nearby dates. Try those paths first so a
  // rejected candidate can stop early without changing the common sample.
  const order=paths.map(monthlyRealReturns=>({monthlyRealReturns,failures:0}));
  return async (p: HouseholdPlan, threshold = 0) => {
    const test = householdFundingTest(p, "simulation");
    let hits = 0;
    order.sort((a,b)=>b.failures-a.failures);
    for (const [i, path] of order.entries()) {
      await tick(done++, total);
      if (test({ monthlyRealReturns:path.monthlyRealReturns })) hits++;
      else path.failures++;
      const left = paths.length - i - 1;
      if ((hits + left) * 100 < threshold * paths.length) {
        done += left;
        return -1;
      }
    }
    return hits * 100 / paths.length;
  };
}

function reserveBalance(cash: PlanAccount[], row: HouseholdMonth) {
  return sumAmounts(...cash.map(a=>row.balances[a.id] ?? 0));
}

function feasible(trial: HouseholdPlan, rows: HouseholdMonth[], cash: PlanAccount[], target: number) {
  return !rows.some(r => r.shortfall >= 0.005) && reserveBalance(cash, atStop(trial, rows)) + 0.005 >= target;
}

function better(candidate:Winner, current?:Winner) {
  return !current || candidate.rate>current.rate || (candidate.rate===current.rate && candidate.final>current.final);
}

function feasibleChoices(input:Request,date:string,choices:SavingTarget[][],cash:PlanAccount[]) {
  const variants=input.plan.pensionSwitches?.some(t=>t.transferAmount) ? [false,true] : [false];
  const candidates=[];
  for(const targets of choices) for(const transfers of variants) {
    const trial={...trialPlan(input,targets,transfers),retirementDate:date};
    const rows=simulateHousehold(trial);
    if(!feasible(trial,rows,cash,input.reserve) || (targets.length && !invested(rows))) continue;
    candidates.push({trial,targets,transfers,date,final:rows.at(-1)?.netWorth ?? 0});
  }
  return candidates.sort((a,b)=>b.final-a.final);
}

async function bestAtDate(input:Request,date:string,choices:SavingTarget[][],cash:PlanAccount[],score:Score) {
  // Highest ending wealth wins a tie. Later candidates must strictly improve
  // the success rate, so a perfect result short-circuits the rest of this grid.
  let winner:Winner|undefined;
  for(const {trial,...candidate} of feasibleChoices(input,date,choices,cash)) {
    const threshold=winner ? winner.rate+50/input.paths.length : input.minimumSuccess;
    const rate=await score(trial,threshold);
    if(rate>=threshold) winner={...candidate,rate};
    if(rate===100) break;
  }
  return winner;
}

// Shift one increment between any two accounts, including unallocated cash.
function neighbours(input:Request,winner:Winner,percent:number) {
  const costs=input.options.map(o=>minorUnits(winner.targets.find(t=>t.id===o.id)?.cost ?? 0));
  costs.push(minorUnits(input.budget)-costs.reduce((a,b)=>a+b,0));
  const step=Math.max(1,Math.round(minorUnits(input.budget)*percent/100));
  const result:SavingTarget[][]=[];
  for(const [i,value] of costs.entries()) {
    if(value<step) continue;
    for(const j of costs.keys()) {
      if(i===j) continue;
      const shifted = [...costs];
      shifted[i] = value - step;
      shifted[j] = (costs[j] ?? 0) + step;
      const targets=allocation(input.options,shifted);
      if(targets) result.push(targets);
    }
  }
  return result;
}

// Test one change of direction halfway to the screened retirement month.
// Each leg uses a complete existing quote, including any coupled pension relief.
function stagedChoices(input:Request,best:Winner) {
  const months=retirementMonths(input.plan).filter(d=>d>=input.start && d<best.date);
  const split=months[Math.floor(months.length/2)];
  if(months.length<24 || !split || !input.budget) return [];
  const alternatives=input.options.flatMap(option=>{
    const targets=allocation([option],[minorUnits(input.budget)]);
    if(!targets?.length || (best.targets.length===1 && best.targets[0]?.id===option.id && best.targets[0]?.cost===input.budget)) return [];
    return [targets];
  });
  function pair(a:SavingTarget[],b:SavingTarget[]){
    return [...a.map(t=>({...t,until:split})),...b.map(t=>({...t,from:split}))];
  }
  return alternatives.flatMap(t=>[pair(best.targets,t),pair(t,best.targets)]).filter(t=>t.length<=100);
}

async function shortlist(input:Request, dates:string[],choices:SavingTarget[][],cash:PlanAccount[],score:Score) {
  let count=choices.length;
  let best:Winner|undefined;
  for(const date of dates) {
    best=await bestAtDate(input,date,choices,cash,score);
    if(best) break;
  }
  if(best) for(const step of [10,5,2,1]) {
    const nearby=neighbours(input,best,step);
    count+=nearby.length;
    const next=await bestAtDate({...input,minimumSuccess:best.rate},best.date,nearby,cash,score);
    if(next && better(next,best)) best=next;
  }
  if(best) {
    const phases=stagedChoices(input,best);
    count+=phases.length;
    const staged=await bestAtDate({...input,minimumSuccess:best.rate},best.date,phases,cash,score);
    if(staged && better(staged,best)) best=staged;
  }
  return {best,count};
}

// A dated expense, job change or windfall can break monotonicity. Inspect
// months in order and replay each new threshold with settlement arithmetic.
async function milestones(input:Request,plan:HouseholdPlan,dates:string[],cash:PlanAccount[],score:Score,levels:number[],checkpoint?:()=>Promise<void>) {
  const thresholds=[...new Set(levels)].sort((a,b)=>a-b);
  const results=new Map<number,{date:string;rate:number}>();
  for(const retirementDate of dates) {
    const next=thresholds[results.size];
    await checkpoint?.();
    if(next==null) break;
    const trial={...plan,retirementDate};
    if(!feasible(trial,simulateHousehold(trial),cash,input.reserve)) continue;
    const rate=await score(trial,next);
    if(rate<next || !feasible(trial,projectHousehold(trial),cash,input.reserve)) continue;
    for(const level of thresholds) if(level<=rate && !results.has(level)) results.set(level,{date:retirementDate,rate});
  }
  return thresholds.map(minimum=>({minimum,...results.get(minimum)}));
}

async function compareMonths(input:Request,baseline:HouseholdPlan,best:Winner|undefined,months:string[],cash:PlanAccount[],score:Score) {
  const minimum=input.minimumSuccess;
  const levels=[80,90,95,99,minimum];
  async function screen(chosen:HouseholdPlan) {
    const thresholds=await milestones(input,chosen,months,cash,score,levels);
    const winner=thresholds.find(t=>t.minimum===minimum && t.date);
    return {chosen,thresholds,winner};
  }
  if(!best || (!best.transfers && !best.targets.length)) {
    const result=await screen(baseline);
    return {...result,cashDate:result.winner?.date ?? null};
  }
  const selected=await screen(trialPlan(input,best.targets,best.transfers));
  const cashDate=(await milestones(input,baseline,months,cash,score,[minimum]))[0]?.date ?? null;
  const earlier=cashDate && (!selected.winner?.date || cashDate<selected.winner.date);
  return {...(earlier ? await screen(baseline):selected),cashDate};
}

async function yearEarlier(input:Request,plan:HouseholdPlan,date:string,cash:PlanAccount[],score:Score) {
  const retirementDate=format(addYears(parseISO(date),-1),"yyyy-MM-01");
  const dates = plan.periods?.map(p => p.date) ?? forecastMonths(plan);
  const eligible = (date: string) => date >= input.start && date < retirementDate;
  const months = dates.filter(eligible);
  if (!months.length) return;
  const funded=async(amount:number)=>{
    const extra = (date: string) => ({date,label:"Extra monthly cash",amount,accountId:cash[0]?.id});
    // An extra payday receipt can fund same-day charges but never earlier bills.
    const periods = plan.periods?.map(p => !eligible(p.date) ? p : {
      ...p, flows: [...p.flows.filter(f => f.date < p.date), extra(p.date), ...p.flows.filter(f => f.date >= p.date)],
    });
    const flows = periods ? plan.flows : [...plan.flows, ...months.map(extra)];
    const trial = {...plan, retirementDate, periods, flows};
    return feasible(trial,simulateHousehold(trial),cash,input.reserve) &&
      await score(trial,input.minimumSuccess)>=input.minimumSuccess;
  };
  let low=1,high=100;
  while(high<12800 && !await funded(high)) high*=2;
  if(!await funded(high)) return;
  while(low<high) {
    const mid=Math.floor((low+high)/2);
    if(await funded(mid)) high=mid;
    else low=mid+1;
  }
  return high;
}

async function spendingFrontier(chosen: HouseholdPlan, dates: string[], success: Score) {
  const frontier = [];
  for (const factor of [0.9, 1, 1.1]) {
    const annualSpending = chosen.annualSpending * factor;
    const periods = spendingPeriods(chosen, factor);
    const rates = [];
    for (const retirementDate of dates)
      rates.push(await success({ ...chosen, annualSpending, periods, retirementDate }));
    frontier.push({ annualSpending, rates });
  }
  return frontier;
}

function compareHundred(input: Request, reference: HouseholdMonth) {
  return input.options.map(option => {
    const pension = option.quote?.(100);
    if (option.quote && !pension) return { id: option.id };
    const p = trialPlan({ ...input, budget: 100 }, [{ id: option.id, cost: 100, isa: option.isa, pension }]);
    const trial = projectHousehold(p);
    const stop = atStop(p, trial);
    return { id: option.id, pension, deployed: invested(trial),
      wealth: sumAmounts(stop.netWorth, -reference.netWorth),
      accessible: sumAmounts(stop.accessible, -reference.accessible) };
  });
}

// Keep a reduction separate from the extra-saving search. Never change a
// future role or the salary already accrued since the latest valuation.
function pensionTradeoffs(input: Request, baseline: HouseholdPlan, reference: HouseholdMonth) {
  const first = retirementMonths(baseline).find(date => date >= input.start);
  if (!first) return [];
  return input.options.flatMap(({id, reduction}) => {
    if (!reduction) return [];
    const { owner, extraPay, pensionLost, fixedEmployer } = reduction;
    const job = baseline.work.find(w => w.memberId === owner && w.pensionAccountId === id &&
      w.startDate <= first && (!w.endDate || first < w.endDate));
    if (!job || job.monthlyNetPay || job.annualPension < pensionLost) return [];
    const change = { ...job, startDate: first, annualNetPay: sumAmounts(job.annualNetPay, extraPay),
      annualPension: sumAmounts(job.annualPension,-pensionLost) };
    const work = baseline.work.flatMap(w => w === job ? [{...job,endDate:first},change] : [w]);
    const cost = minorUnits(extraPay / 12) / 100;
    const isa = input.options.find(o => o.isa?.owner === owner);
    const targets = isa ? [{id:isa.id,isa:isa.isa,cost,until:job.endDate}] : [];
    const p = { ...trialPlan({...input,budget:cost},targets),work };
    const rows = projectHousehold(p);
    const stop = atStop(p,rows);
    return [{ id, cost, fixedEmployer, isa:isa?.id, deployed:invested(rows),
      bridge: pensionBridge(p,rows).gap, wealth:sumAmounts(stop.netWorth,-reference.netWorth),
      accessible:sumAmounts(stop.accessible,-reference.accessible) }];
  });
}

export async function optimiseHousehold(input: Request, tick: Tick) {
  const { plan, budget, reserve, start, paths, minimumSuccess } = input;
  const cash = reserveCash(plan, input.cashIds);
  if (!cash.length) throw new Error("Include an accessible cash account for emergency savings.");
  if (!paths.length || !Number.isFinite(budget + reserve) || budget < 0 || reserve < 0 ||
      minimumSuccess < 1 || minimumSuccess > 100) throw new Error("Check the saving targets.");
  const dates = retirementDates(input);
  const choices = combinations(input.options, budget);
  const baseline = trialPlan(input, []);
  const months=retirementMonths(plan).filter(d=>d>=start && d<=(dates.at(-1) ?? plan.endDate));
  const total=(dates.length*(choices.length+3)+2*months.length+24)*paths.length;
  const score=marketScoring(paths,done=>tick(Math.min(done,total),total*2),total);
  const {best,count}=await shortlist(input,dates,choices,cash,score);
  const {chosen,thresholds,winner,cashDate}=await compareMonths(input,baseline,best,months,cash,score);
  const targets=chosen.savingPolicy?.targets ?? [];
  const extra=winner?.date ? await yearEarlier(input,chosen,winner.date,cash,score):undefined;
  const rows = projectHousehold(chosen);
  const cashRows = projectHousehold(baseline);
  const reference = atStop(baseline, cashRows);
  const cashAt = (r: HouseholdMonth) => reserveBalance(cash,r);
  const opening = rows.findLast(r => r.date < start) ?? rows[0];
  if (!opening) throw new Error("Missing opening balances");
  const saving = rows.filter(r => !r.openingSnapshot && r.date >= start && r.date < chosen.retirementDate);
  const frontier = await spendingFrontier(chosen,dates,score);
  const marginal = compareHundred(input,reference);
  const bridge = pensionBridge(chosen,rows);
  const compare=await validateFinalists(input,chosen,baseline,winner?.date,cash,tick);
  const transfer=transferComparison(input,targets);
  await tick(1,1);
  return {
    reductions: pensionTradeoffs(input,baseline,reference),
    dates, frontier, marginal, trials: paths.length, combinations: count,
    thresholds,extra,compare,transfer,transfers:chosen!==baseline && !!best?.transfers,through:months.at(-1),
    earliest: winner?.date ?? null, cashDate, rate: winner?.rate,
    targets: targets.map(({ id, cost, pension, from, until }) => ({ id, cost, from, until, gross: pension?.gross, providerRelief:pension?.providerRelief, claimedRelief:pension?.claimedRelief,
      deployed: sumAmounts(...saving.filter(r=>dueInMonth({from,until},r.date)).map(row => row.saving?.costs[id] ?? 0)) })),
    reserveDate: cashAt(opening) >= reserve ? opening.date : saving.find(r => cashAt(r) >= reserve)?.date,
    first: saving[0]?.saving,
    bridgeEnd: bridge.bridgeEnd,
    bridge: bridge.gap, cashBridge: pensionBridge(baseline, cashRows).gap,
    wealthChange: sumAmounts(atStop(chosen, rows).netWorth, -reference.netWorth),
  };
}

async function validateFinalists(input:Request,chosen:HouseholdPlan,baseline:HouseholdPlan,date:string|undefined,cash:PlanAccount[],tick:Tick) {
  const paths=input.validationPaths;
  if(!paths?.length) return;
  const retirementDate=date ?? chosen.retirementDate;
  const selected=await validateRetirement({...chosen,retirementDate},paths,cash,(i,n)=>tick(2*n+i,4*n));
  const same=!chosen.savingPolicy?.targets.length && !chosen.pensionSwitches?.some(t=>t.transferAmount);
  const reference=same ? selected : await validateRetirement({...baseline,retirementDate},paths,cash,(i,n)=>tick(3*n+i,4*n));
  return {selected,reference,retirementDate};
}

function transferComparison(input:Request,targets:SavingTarget[]) {
  if(!input.plan.pensionSwitches?.some(t=>t.transferAmount)) return;
  const withPlan=trialPlan(input,targets,true),without=trialPlan(input,targets);
  const rows=projectHousehold(withPlan);
  const moves=rows.flatMap(r=>r.ledger.pensionTransfers ?? []);
  return {count:moves.length,amount:sumAmounts(...moves.map(t=>t.sent)),fees:sumAmounts(...moves.map(t=>t.fee)),
    wealth:sumAmounts(atStop(withPlan,rows).netWorth,-atStop(without,projectHousehold(without)).netWorth)};
}
// A screen compares like-for-like retirement dates. A holdout stays independent
// of strategy selection, including in the two sensitivity checks.
type TimingChoice = {
  kind: "cash" | "destination" | "split";
  id?: string;
  plan: HouseholdPlan;
};
export function timingChoices(
  input: Request,
  split: SavingTarget[],
  transfers: boolean,
) {
  const choices: TimingChoice[] = [
    { kind: "cash", plan: trialPlan(input, []) },
  ];
  const unavailable: string[] = [];
  for (const option of input.options) {
    if (!input.budget) break;
    const targets = allocation([option], [minorUnits(input.budget)]);
    if (!targets) {
      unavailable.push(option.id);
      continue;
    }
    choices.push({
      kind: "destination",
      id: option.id,
      plan: trialPlan(input, targets),
    });
  }
  const same =
    split.length === 1 &&
    split[0]?.cost === input.budget &&
    !split[0]?.until &&
    (!split[0]?.from || split[0].from <= input.start) &&
    choices.some((c) => c.id === split[0]?.id);
  if (transfers || (split.length && !same))
    choices.push({ kind: "split", plan: trialPlan(input, split, transfers) });
  return { choices: choices.map(c => ({ ...c, key: c.kind + (c.id ?? "") })), unavailable };
}

export async function rankSavingChoices(
  input: Request,
  split: SavingTarget[],
  transfers: boolean,
  tick: Tick,
) {
  const cash = reserveCash(input.plan, input.cashIds);
  if (!cash.length || !input.paths.length)
    throw new Error("Add reserve cash and market paths.");
  const through = retirementDates(input).at(-1) ?? input.plan.endDate;
  const dates = retirementMonths(input.plan);
  const months = dates.filter((d) => d >= input.start && d <= through);
  const firstPayment = input.plan.periods?.find(p => p.date >= input.start)?.date ?? months[0];
  const delay = format(addYears(parseISO(firstPayment ?? input.start), 1), "yyyy-MM-01");
  const { choices, unavailable } = timingChoices(input, split, transfers);
  const total = choices.length * 4;
  let completed = 0;
  // Tick even when every retirement date fails the planned-return check.
  async function screen(plan: HouseholdPlan) {
    const report = () => tick(completed, total);
    const score = marketScoring(input.paths, report, 1);
    const result = await milestones(
      input,
      plan,
      months,
      cash,
      score,
      [input.minimumSuccess],
      report,
    );
    await tick(++completed, total);
    return result[0]?.date ?? null;
  }
  const rows = [];
  for (const { key, kind, id, plan } of choices) {
    const now = await screen(plan);
    const tests = retirementStressTests(plan, input.start);
    const higherSpending = await screen(tests.higherSpending);
    const shock = await screen(tests.shock);
    const policy = plan.savingPolicy;
    const before = projectHousehold(plan);
    const stop = atStop(plan, before);
    let wait:
      | { date: string | null; wealth: number; accessible: number }
      | undefined;
    if (policy?.targets.length) {
      // The surplus stays in cash. Do not move dated commitments, role changes,
      // allowance years or previously scheduled transfers between pensions.
      const later = { ...plan, savingPolicy: { ...policy, start: delay } };
      const after = atStop(later, projectHousehold(later));
      wait = {
        date: await screen(later),
        wealth: sumAmounts(after.netWorth, -stop.netWorth),
        accessible: sumAmounts(after.accessible, -stop.accessible),
      };
    } else await tick(++completed, total);
    rows.push({
      key,
      kind,
      id,
      now,
      shock,
      higherSpending,
      wait,
      invested: invested(before),
    });
  }
  rows.sort((a, b) => (a.now ?? "z").localeCompare(b.now ?? "z"));
  return { rows, through, delay, unavailable, trials: input.paths.length };
}

type WorkSearch<T> = Pick<Request, "plan" | "cashIds" | "reserve" | "minimumSuccess" | "paths"> & {
  validationPaths: Markets;
  patterns: T[];
  dates: string[];
  objective: "earliest" | "leastWork";
  project: (pattern: T, date: string) => { plan: HouseholdPlan; workMonths: number } | undefined;
};

function workGrid<T>(input: WorkSearch<T>) {
  const {plan, patterns, paths, validationPaths, minimumSuccess, reserve} = input;
  const dates = [...new Set(input.dates)].sort((a, b) => a.localeCompare(b));
  if (!patterns.length || !dates.length || !paths.length || !validationPaths.length ||
      !(minimumSuccess > 0 && minimumSuccess <= 100) || !Number.isFinite(reserve) || reserve < 0)
    throw new Error("Check the work options, retirement dates, reserve and success threshold.");
  const cash = reserveCash(plan, input.cashIds);
  if (reserve && !cash.length) throw new Error("Include accessible cash for the reserve.");
  return {cash, dates};
}

async function checkWorkDate(
  candidate: HouseholdPlan, date: string, cash: PlanAccount[], reserve: number, minimumSuccess: number, score: Score,
) {
  const trial = {...candidate, preserveCashReturns:true};
  // A fixed member may keep working. Check the reserve at the selected
  // workers' last stop without cutting that other member's income short.
  const stop = {...trial, retirementDate:date};
  if (!feasible(stop, simulateHousehold(trial), cash, reserve)) return;
  const rate = await score(trial, minimumSuccess);
  if (rate < minimumSuccess) return;
  const projection = projectHousehold(trial);
  if (!feasible(stop, projection, cash, reserve)) return;
  const balance = atStop(stop, projection);
  return {rate, cash:reserveBalance(cash, balance), accessible:balance.accessible};
}

// Each pattern has positive working hours. Its first qualifying stop minimises
// both time and work for that pattern, even if later dates fail again.
export async function optimiseWork<T>(input: WorkSearch<T>, tick: Tick) {
  const {plan, patterns, paths, validationPaths, objective, minimumSuccess, reserve} = input;
  const {cash, dates} = workGrid(input);
  const steps = dates.length * patterns.length;
  const total = steps + 2 * validationPaths.length / paths.length;
  let index = 0;
  const score = marketScoring(paths, () => tick(index, total), steps);
  const rows = [];
  let tested = 0;
  for (const [i, pattern] of patterns.entries()) {
    index = i * dates.length;
    for (const date of dates) {
      await tick(index++, total);
      const option = input.project(pattern, date);
      if (!option) continue;
      tested++;
      const {plan: candidate, workMonths} = option;
      const outcome = await checkWorkDate(candidate, date, cash, reserve, minimumSuccess, score);
      if (!outcome) continue;
      rows.push({pattern, workMonths, date, ...outcome});
      break;
    }
  }
  rows.sort(workOrder(objective));
  const result = {rows, tested, patterns:patterns.length, dates, trials:paths.length};
  const best = rows[0];
  if (!best) return {...result, check:undefined};
  const validate = (candidate:HouseholdPlan, offset:number) => validateRetirement(
    {...candidate, preserveCashReturns:true}, validationPaths, cash,
    n => tick(steps + (offset + n) / paths.length,total),
  );
  const top = input.project(best.pattern, best.date);
  if (!top) throw new Error("The selected work pattern is no longer available.");
  const chosen = await validate(top.plan,0);
  const draft = await validate(plan,validationPaths.length);
  return {...result,check:{chosen,draft}};
}

type WorkOutcome = { date: string; workMonths: number; rate: number; accessible: number };
function workOrder(objective: WorkSearch<unknown>["objective"]) {
  return (a: WorkOutcome, b: WorkOutcome) => {
    const time = a.date.localeCompare(b.date);
    const work = a.workMonths - b.workMonths;
    return (objective === "earliest" ? time || work : work || time) ||
      b.rate - a.rate || b.accessible - a.accessible;
  };
}
