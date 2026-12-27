import { describe, expect, it } from "vitest";
import { forecastMonths, retirementStressTests, type HouseholdPlan, type PlanAccount, compareRetirementMonth, rankSavingChoices, fundingOptions, savingPlan, scheduledTargets, mortgagePath, optimiseWork, optimiseHousehold, projectHousehold } from "../src";

const startDate = "2026-01-01";
const cashIds = ["bank"];
const account = (id:string, kind:PlanAccount["kind"], balance=0): PlanAccount => ({
  id, name:id, kind, balance, accessibleFrom: startDate, annualRealReturn:0, feeRate:0, taxRate:0,
});
const base: HouseholdPlan = {
  startDate, endDate:"2026-08-01", retirementDate:"2026-07-01",
  accounts:[account("bank","cash",100), account("isa","isa")],
  annualSpending:1200, withdrawalOrder:cashIds, annualInflation:0, withdrawalRate:0.04,
  work:[{ startDate, annualNetPay:2400, annualPension:0 }], flows:[],
};
const isa = { owner:"a", room:{2025:1000,2026:1000} };
const policy = { start:startDate, cashIds, budget:100, reserve:200, targets:[{id:"isa",cost:100,isa}] };

describe("household surplus",()=>{
  it("funds and replenishes cash before investing, then stops on retirement",()=>{
    const rows = projectHousehold({...base, savingPolicy:policy, flows:[
      {date:"2026-04-11",label:"Emergency",amount:-160},
    ]});
    expect(rows.map(r=>[r.balances.bank,r.balances.isa])).toEqual([
      [100,0],[200,0],[200,100],[140,100],[200,140],[200,240],[100,240],[0,240],
    ]);
    expect(rows[4]?.saving).toEqual({spare:100,reserved:60,costs:{isa:40}});
    expect(rows[6]?.saving).toBeUndefined();
  });

  it("shares ISA room by person and resets it in April on every replay",()=>{
    const shared = { owner:"a",room:{2025:75,2026:125} };
    const plan = {...base, accounts:[...base.accounts,account("second","isa"),account("partner","isa")],
      savingPolicy:{...policy,reserve:0,targets:[
        {cost:40,id:"isa",isa:shared},{cost:40,id:"second",isa:shared},
        {cost:20,id:"partner",isa:{...shared,owner:"b"}},
      ]}};
    for (const rows of [projectHousehold(plan),projectHousehold(plan)]) {
      expect(rows[2]?.balances).toEqual({bank:185,isa:40,second:35,partner:40});
      expect(rows[5]?.balances).toEqual({bank:300,isa:120,second:80,partner:100});
    }
  });

  it("switches between members on the boundary without resetting a shared ISA limit",()=>{
    const plan={...base,accounts:[...base.accounts,account("second","isa"),account("partner","isa")]};
    const shared={owner:"one",room:{2025:150,2026:100}};
    const targets=scheduledTargets([{id:"isa",isa:shared},{id:"second",isa:shared},{id:"partner",isa}],[
      {accountId:"isa",amount:100,start:startDate,until:"2026-03-01"},
      {accountId:"second",amount:100,start:"2026-03-01",until:"2026-05-01"},
      {accountId:"partner",amount:80,start:"2026-05-01"},
    ]);
    const rows=projectHousehold(savingPlan({...policy,plan,reserve:0},targets));
    expect(rows[2]?.balances).toEqual({bank:150,isa:100,second:50,partner:0});
    expect(rows[5]?.balances).toEqual({bank:190,isa:100,second:150,partner:160});
    expect(rows[6]?.saving).toBeUndefined();
  });

  it("honours existing transfers, payroll gaps and access dates",()=>{
    const rows=projectHousehold({...base,
      accounts:[...base.accounts,{...account("work","pension"),accessibleFrom:"2040-01-01"}],
      work:[...base.work,{memberId:"b",startDate:"2026-03-01",endDate:"2026-05-01",
        annualNetPay:1200, annualPension:120,pensionAccountId:"work"}],
      flows:[{date:"2026-03-11",label:"Regular",fromAccountId:"bank",accountId:"isa",amount:160}],
      savingPolicy:{...policy,reserve:0,targets:[{id:"work",cost:100,pension:{memberId:"b",gross:170}}]},
    });
    expect(rows[2]?.balances).toEqual({bank:240,isa:160,work:10});
    expect(rows[3]).toMatchObject({earnings:200,pensionContributions:180,accessible:500,restrictedPension:190});
    expect(rows[4]?.balances.work).toBe(190);
  });

  it("checks the quoted payroll each month and excludes only years without pension room", () => {
    const payroll = { annualNetPay: 2400, annualPension: 120 };
    const job = { ...payroll, memberId: "b", pensionAccountId: "work", startDate };
    const pension = { memberId: "b", gross: 75, payroll, excludedYears: [2025] };
    const rows = projectHousehold({
      ...base,
      accounts: [...base.accounts, account("work", "pension")],
      work: [
        { ...job, endDate: "2026-05-01" },
        { ...job, startDate: "2026-05-01", monthlyNetPay: [200, 200, 200, 190, 200] },
      ],
      savingPolicy: { ...policy, reserve: 0, targets: [{ id: "work", cost: 50, pension }] },
    });
    expect(rows.slice(1, 6).map(r => r.saving?.costs)).toEqual([{}, {}, { work: 50 }, {}, { work: 50 }]);
  });

  it("reprices the mortgage on reduced principal and caps the final extra payment",()=>{
    const loan={...account("home","debt",-250),isMortgage:true};
    const plan=mortgagePath({...base,accounts:[...base.accounts,loan],
      work:[{startDate,annualNetPay:3600,annualPension:0}],
      flows:[102.5,101.5,50.5].map((payment,i)=>({date:`2026-0${i+2}-01`,amount:-payment,
        principal:i===2?50:100,label:"Mortgage",debtId:"home"})),
    },loan);
    if (!plan) throw new Error("Missing loan schedule");
    const rows=projectHousehold({...plan,savingPolicy:{...policy,reserve:0,targets:[{id:"home",cost:100}]}});
    expect(rows[1]?.balances.home).toBe(-52.5);
    expect(rows[2]?.interest).toBeCloseTo(0.525);
    expect(rows[2]?.balances.home).toBe(0);
    expect(rows[3]?.interest).toBe(0);
  });
});

it("selects an equal split when both people's allowances matter and reports no qualifying date when funding fails",async()=>{
  const plan={...base,annualSpending:1200, accounts:[...base.accounts,account("other","isa")].map(a=>({
    ...a,annualRealReturn:a.kind==="isa"?0.12:0,
  }))};
  const run=(annualSpending:number)=>optimiseHousehold({
    plan:{...plan,annualSpending},start:startDate,cashIds,reserve:200,budget:100,minimumSuccess:95,
    options:["isa","other"].map(id=>({id,isa:{owner:id,room:{2025:50,2026:150}}})),
    paths:[[],[0,0,0,0,0,0,0]],
  },async()=>{});
  const result=await run(1200);
  expect(result.earliest).toBe("2026-05-01");
  expect(result.targets.map(t=>[t.id,t.deployed])).toEqual([["isa",200],["other",200]]);
  expect(result.reserveDate).toBe("2026-02-01");
  expect(result.frontier[1]?.rates).toEqual([0,100,100]);
  expect(await run(6000)).toMatchObject({earliest:null,targets:[]});
});

it("applies the chosen success threshold to identical markets, with a separate reserve requirement",async()=>{
  const plan = {...base,endDate:"2027-01-01",accounts:[account("bank","cash",100),account("isa","isa",1000)]};
  const compare=(minimumSuccess:number,reserve:number)=>optimiseHousehold({
    plan,start:startDate,cashIds,budget:100,options:[],paths:[[],[-1]],minimumSuccess,reserve,
  },async()=>{});
  expect(await compare(50,200)).toMatchObject({earliest:"2026-03-01", rate:50});
  expect((await compare(51,200)).earliest).toBe("2026-08-01");
  expect((await compare(50,601)).earliest).toBe("2026-08-01");
});

describe("partial pension transfers",()=>{
  const pension=(id:string,balance:number)=>({...account(id,"pension",balance),accessibleFrom:"2040-01-01",ownerId:"p"});
  const pair={memberId:"p",from:"work",to:"sipp",start:startDate,transferAmount:200,intervalMonths:2,
    fee:5,cashMonth:true,workplaceFee:0,sippFee:0};
  const plan={...base,accounts:[...base.accounts,pension("work",400),pension("sipp",0)],
    work:[{startDate,memberId:"p",annualNetPay:2400,annualPension:120,pensionAccountId:"work"}],
    pensionSwitches:[pair]};
  it("reconciles each leg and fee, keeps matching pay active and never exposes cash before access",()=>{
    const rows=projectHousehold(plan);
    expect(rows[2]).toMatchObject({fees:5,pensionContributions:10,balances:{work:220,sipp:195},accessible:300});
    expect(rows[4]).toMatchObject({fees:5,pensionContributions:10,balances:{work:40,sipp:390}});
    expect(rows[5]).toMatchObject({fees:0,pensionContributions:10,balances:{work:50,sipp:390}});
    expect(rows[6]).toMatchObject({fees:0,pensionContributions:0,balances:{work:50,sipp:390}});
    expect(rows.at(-1)?.netWorth).toBe((projectHousehold({...plan,pensionSwitches:[]}).at(-1)?.netWorth ?? 0)-10);
  });
  it("misses one market month only on the amount in transit and skips transfers that would close the account",()=>{
    const rows=projectHousehold({...plan,monthlyRealReturns:[0,0,0.1,0.1],pensionSwitches:[{...pair,transferAmount:400}]});
    expect(rows[3]?.balances.sipp).toBe(395);
    expect(rows[4]?.balances.sipp).toBeCloseTo(434.5);
    expect(rows[4]?.fees).toBe(0);
  });
  it.each(["bank","other"])("rejects an invalid destination %s",to=>{
    expect(()=>projectHousehold({...plan,accounts:[...plan.accounts,{...pension("other",0),ownerId:"b"}],pensionSwitches:[{...pair,to}]})).toThrow(/same person/);
  });
});

it("keeps independent outcomes out of the selection and reports depleted reserves and bridge failures",async()=>{
  const plan={...base,accounts:[account("bank","cash",100),account("isa","isa",1000),{...account("p","pension",500),accessibleFrom:"2026-08-01"}]};
  const result=await optimiseHousehold({plan,start:startDate,cashIds,reserve:100,budget:0,minimumSuccess:95,
    options:[],paths:[[]],validationPaths:[[],[-1]]},async()=>{});
  expect(result).toMatchObject({earliest:"2026-02-01",rate:100,compare:{selected:{rate:50,exhausted:50,depleted:100}}});
  expect(result.thresholds.map(t=>t.minimum)).toEqual([80,90,95,99]);
});

it("refines a workplace quote to a 38% allowance boundary",async()=>{
  const plan={...base, accounts:[...base.accounts,account("p","pension")],
    work:[{memberId:"a",pensionAccountId:"p",startDate,annualNetPay:2400,annualPension:0}]};
  const result=await optimiseHousehold({plan,start:startDate,cashIds,reserve:0,budget:100,minimumSuccess:90,
    options:[{id:"p",quote:cost=>cost<=38 ? {memberId:"a",gross:cost*2}:undefined}],paths:[[]]},async()=>{});
  expect(result.targets).toMatchObject([{id:"p",cost:38,gross:76}]);
});

it.each([false, true])("finds extra monthly cash to retire one year earlier (dated statements %s)",async dated=>{
  const horizon = {...base,endDate:"2029-02-28",retirementDate:"2027-08-01"};
  const periods = dated ? forecastMonths(horizon).map(m => ({date:m.slice(0,7)+"-20",flows:[],spending:100})) : undefined;
  const plan = {...horizon,periods};
  const result=await optimiseHousehold({plan,start:dated ? "2026-02-10" : startDate,cashIds,reserve:0,budget:0,
    minimumSuccess:90,options:[],paths:[[]]},async()=>{});
  // 18 paydays at £200 plus £100 cash covers £3,700. After only six
  // paydays the missing £2,400 requires £400 extra per working month.
  expect(result).toMatchObject({earliest:"2027-08-01",extra:400});
  expect(result.frontier.map(row => row.rates[result.dates.indexOf("2027-08-01")])).toEqual([100,100,0]);
});

it("stresses explicit and fallback spending at the statement date and omits incomplete months", async () => {
  const plan = {...base,endDate:"2026-05-10",periods:[
    {date:"2026-02-20",flows:[],spending:90},
    {date:"2026-03-20",flows:[],spending:120},
    {date:"2026-04-20",flows:[]},
  ]};
  const stress = retirementStressTests(plan, "2026-03-15");
  expect(projectHousehold(stress.higherSpending).slice(1).map(r => r.spending)).toEqual([90,132,110]);
  expect(plan.periods[1]?.spending).toBe(120);
  const compare = (other:HouseholdPlan,date:string) => compareRetirementMonth(
    [{key:"base",plan},{key:"draft",plan:other}],"base",date,[[]],async()=>{});
  await expect(compare(plan,"2026-05-01")).rejects.toThrow(/within the projection/);
  await expect(compare({...plan,periods:plan.periods.slice(1)},"2026-04-01")).rejects.toThrow(/matching forecast/);
});

describe("decisions at the planned retirement date", () => {
  const today = "2026-01-17";
  const pension = {
    ...account("work", "pension", 800),
    accessibleFrom: "2026-09-01",
  };
  const plan = {
    ...base,
    accounts: [account("bank", "cash"), pension],
    work: [{ startDate, annualNetPay: 1200, annualPension: 0 }],
  };
  it.each([
    [today, 40, 29], // Two £100 bills, five paydays or seven months of reduced spending.
    ["2026-04-17", 100, 50], // Only May and June remain to earn more.
    ["2026-06-17", null, 100],
  ] as const)("only uses future months from %s", (today, extra, reduction) => {
    expect(fundingOptions({ plan, today })).toMatchObject({
      stressed: false,
      problem: { date: "2026-07-01", amount: 100, locked: 800, bridgeGap: 200 },
      extra,
      reduction,
    });
  });

  it("places dated income on statement days without repairing earlier bills", () => {
    const periods = forecastMonths(plan).map((date) => ({
      date: `${date.slice(0, 7)}-20`,
      flows: [],
      spending: 100,
    }));
    const dated = { ...plan, periods };
    expect(fundingOptions({ plan: dated, today })).toMatchObject({
      problem: { date: "2026-07-20", amount: 100 },
      extra: 40,
      reduction: 29,
      start: "2026-02-20",
      lastPay: "2026-06-20",
    });
    const earlyBill = {
      ...dated,
      periods: dated.periods.map((period, index) =>
        index === 0
          ? {
              ...period,
              flows: [
                { date: "2026-02-10", amount: -500, label: "Repairs" },
              ],
            }
          : period,
      ),
    };
    expect(fundingOptions({ plan: earlyBill, today })).toMatchObject({
      extra: null,
    });
  });

  it("leaves commitments intact and refuses to repair an earlier gap retrospectively", () => {
    const bills = {
      ...plan,
      flows: [{ date: "2026-02-02", amount: -500, label: "Repairs" }],
    };
    expect(fundingOptions({ plan: bills, today })).toMatchObject({
      extra: 500,
      reduction: null,
      problem: { beforeStop: true },
    });
    expect(
      fundingOptions({ plan: bills, today: "2026-03-01" }),
    ).not.toHaveProperty("extra");
  });

  it("separates a retirement market shock from the funded plan", () => {
    const invested = {
      ...plan,
      accounts: [account("bank", "cash"), account("isa", "isa", 200)],
    };
    expect(fundingOptions({ plan: invested, today })).toMatchObject({
      stressed: true,
      problem: { date: "2026-08-01", amount: 50 },
      extra: 10,
    });
    expect(fundingOptions({ plan: base, today })).toMatchObject({
      stressed: false,
      lowest: { date: "2026-08-01", accessible: 400 },
    });
  });

  it("quantifies the accessible cash gained and pension value lost by pausing only extra contributions", () => {
    const saving = {
      ...plan,
      work: [
        {
          memberId: "p",
          startDate,
          annualNetPay: 1680,
          annualPension: 120,
          pensionAccountId: "work",
        },
      ],
      savingPolicy: {
        ...policy,
        reserve: 0,
        targets: [
          { id: "work", cost: 40, pension: { memberId: "p", gross: 60 } },
        ],
      },
    };
    expect(fundingOptions({ plan: saving, today })).toMatchObject({
      problem: { locked: 1150, bridgeGap: 200 },
      redirected: {
        accessible: 200,
        worth: -100,
        firstGap: undefined,
        bridgeGap: 0,
      },
    });
  });
});
describe("retirement timing across saving choices", () => {
  const plan = {
    ...base,
    endDate: "2028-01-01",
    retirementDate: "2027-02-01",
    accounts: [...base.accounts, account("work", "pension")],
    work: [
      {
        memberId: "p",
        pensionAccountId: "work",
        startDate,
        annualNetPay: 2400,
        annualPension: 0,
      },
    ],
  };
  const request = {
    plan,
    start: "2026-01-15",
    cashIds,
    reserve: 100,
    budget: 100,
    minimumSuccess: 100,
    options: [
      { id: "work", quote: () => ({ memberId: "p", gross: 200 }) },
      { id: "isa", isa },
      { id: "unavailable", quote: () => undefined },
    ],
    paths: [[]],
  };
  it("holds the surplus in cash for a year and replays the same spending, shock and reserve for every option", async () => {
    const result = await rankSavingChoices(request, [], false, async () => {});
    // 24 months of £100 spending, £100 opening cash. Cash requires 12
    // paydays, the pension needs 8, or 10 after a 25% drop. At £110 bills
    // the £90 surplus cannot fund a £100 payroll instruction.
    expect(result).toMatchObject({
      delay: "2027-02-01",
      unavailable: ["unavailable"],
      rows: [
        {
          id: "work",
          now: "2026-10-01",
          shock: "2026-12-01",
          higherSpending: "2027-03-01",
          wait: { date: "2027-02-01", wealth: -1200, accessible: -1200 },
        },
        { kind: "cash", now: "2027-02-01", higherSpending: "2027-03-01" },
        { id: "isa", now: "2027-02-01", wait: { wealth: 0, accessible: 0 } },
      ],
    });
  });
  it("keeps a split in the comparison and never proposes early retirement on inaccessible money", async () => {
    const locked = {
      ...plan,
      accounts: plan.accounts.map((a) =>
        a.kind === "pension" ? { ...a, accessibleFrom: "2040-01-01" } : a,
      ),
    };
    const result = await rankSavingChoices(
      { ...request, plan: locked },
      [{ id: "isa", cost: 50, isa }],
      false,
      async () => {},
    );
    expect(result.rows.map((r) => r.kind)).toContain("split");
    expect(result.rows.find((r) => r.id === "work")).toMatchObject({
      now: "2028-01-01",
      wait: { date: "2027-02-01", accessible: 1200 },
    });
  });
});

describe("retiring in the same month", () => {
  const choices = [
    {key:"stocks", plan:{...base, work:[], accounts:[account("isa","isa",700)]}},
    {key:"cash", plan:{...base, work:[], accounts:[account("bank","cash",700)],savingPolicy:{...policy,reserve:750,targets:[]}}},
    {key:"locked", plan:{...base, work:[], accounts:[
      account("bank","cash",100),
      {...account("pension","pension",1000), accessibleFrom:"2026-05-01"},
    ]}},
  ];
  it("pairs gains and losses with the reference and distinguishes missing bridge income from a shortfall before retirement", async () => {
    const paths = [[0],[-0.5],[0.5]];
    const test = (date:string, ref:string) => compareRetirementMonth(choices, ref, date, paths, async()=>{});
    // Seven £100 payments. Cash covers the last exactly, stocks fail in
    // the crash and the pension cannot fund the second bill in March.
    const first = await test("2026-02-01","cash");
    expect(first.rows).toMatchObject([
      {key:"cash",rate:100,gained:0,lost:0,belowReserve:3},
      {key:"stocks",rate:100*2/3,gained:0,lost:1},
      {key:"locked",rate:0,beforeAccess:3,beforeRetirement:0},
    ]);
    const second = await test("2026-04-01","stocks");
    expect(second.rows.find(r=>r.key==="cash")).toMatchObject({gained:1,lost:0});
    expect(second.rows.find(r=>r.key==="locked")).toMatchObject({beforeAccess:0,beforeRetirement:3});
    await expect(test(startDate,"cash")).rejects.toThrow(/within the projection/);
  });
});

describe("work and retirement search", () => {
  // £700 spending less £100 opening cash needs two £300 or three £200 paydays.
  // At half hours the latter uses just 1.5 months of the original workload.
  const grid = {
    plan:base, cashIds, reserve:400, minimumSuccess:90, paths:[[]], validationPaths:[[],[]],
    dates:["2026-05-01","2026-03-01","2026-04-01"], patterns:[100,50],
    project(hours:number, date:string){
      const work=[{startDate,annualNetPay:hours===100 ? 3600 : 2400,annualPension:0,endDate:date}];
      return {plan:{...base,work,retirementDate:date},workMonths:(Number(date.slice(5,7))-2)*hours/100};
    },
  };
  it.each([
    ["earliest",400,100,"2026-04-01",500],
    ["leastWork",400,50,"2026-05-01",400],
    ["leastWork",401,100,"2026-04-01",500],
  ] as const)("ranks by %s with a £%i reserve",async(objective,reserve,pattern,date,cash)=>{
    const result=await optimiseWork({...grid,objective,reserve},async()=>{});
    expect(result.rows[0]).toMatchObject({pattern,date,cash,rate:100});
    expect(result.check?.chosen).toMatchObject({trials:2,rate:100});
  });
});

describe("dated monthly saving", () => {
  const dated = {
    ...base,
    periods: [
      { date: "2026-02-28", flows: [{ date: "2026-02-10", label: "Bill", amount: -140 }] },
      { date: "2026-03-31", flows: [{ date: "2026-03-31", label: "Bill", amount: -20 }] },
      { date: "2026-04-05", flows: [] },
      { date: "2026-05-06", flows: [] },
    ],
  };
  it("keeps early gaps, pays same-day bills first and resets allowances after 5 April", () => {
    const trial = savingPlan({ plan: dated, ...policy, reserve: 0 },
      [{ id: "isa", cost: 100, isa: { owner: "a", room: { 2025: 90, 2026: 100 } } }]);
    const rows = projectHousehold(trial);
    expect(rows[1]).toMatchObject({ shortfall: 40, earnings: 200, balances: { bank: 100, isa: 0 } });
    expect(rows.slice(2).map(r => r.saving?.costs.isa)).toEqual([80, 10, 100]);
  });

  it("fills the cash reserve before investing even with an ISA first in the draw order", () => {
    const plan = { ...base, withdrawalOrder: ["isa","bank"], periods: [{date: "2026-02-28",flows:[]}] };
    const trial = savingPlan({ plan, ...policy },policy.targets);
    expect(projectHousehold(trial)[1]?.balances).toEqual({ bank:200, isa:0 });
  });

  it.each([true, false])("recalculates mortgage interest after overpayments with explicit interest %s", (explicit) => {
    const loan = { ...account("loan", "debt", -1000), isMortgage: true };
    const plan = { ...base, accounts: [...base.accounts, loan],
      periods: ["2026-02-28", "2026-03-31"].map((date,i) => ({
        date, spending: 0, flows: [{ date, label: "Loan", debtId: "loan", amount: -112, fees: 2, principal: 100+i, mortgageInterest: explicit ? 10-i : undefined }],
      })),
    };
    const trial = savingPlan({ plan, ...policy, reserve: 0 }, [{ id: "loan", cost: 50 }]);
    const rows = projectHousehold(trial);
    expect(rows[1]?.interest).toBe(10);
    expect(rows[2]?.interest).toBe(8.5);
    expect(rows[1]?.balances.loan).toBe(-850);
    expect(rows[2]?.balances.loan).toBe(-698.5);
    expect(mortgagePath(dated, loan)).toBeNull();
  });
});
