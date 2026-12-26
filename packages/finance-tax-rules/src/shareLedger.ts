import { Decimal } from "finance-money";
import { z } from "zod";

const pence = z.number().int().min(0).max(100_000_000_000).meta({format:"int64"});
export const brokerEntry = z.object({
  ref: z.string().trim().min(1).max(120),
  date: z.iso.date().max(10),
  kind: z.enum(["opening", "buy", "sell", "accumulation", "equalisation", "statement"]),
  units: z.string().max(25).regex(/^\d{1,12}(\.\d{1,12})?$/),
  amount: pence,
  fees: pence,
}).strict().superRefine((r,ctx) => {
  if(!/^\d+(\.\d+)?$/.test(r.units)) return;
  const quantity = new Decimal(r.units);
  const trade = r.kind === "buy" || r.kind === "sell";
  const adjust = r.kind === "accumulation" || r.kind === "equalisation";
  if ((trade || r.kind === "opening") && !quantity.gt(0) || adjust && !quantity.isZero() ||
      !trade && r.fees || r.kind === "sell" && r.fees > r.amount ||
      (trade || adjust) && !r.amount)
    ctx.addIssue({code:"custom",message:"Check units, gross amount and dealing fees for this entry."});
});
export type BrokerEntry = z.infer<typeof brokerEntry>;
type Position = { id:string; entries?: BrokerEntry[] };
const zero = () => new Decimal(0);
function day(date:string) {
  return {date, buys:zero(), sales:zero(), cost:zero(), proceeds:zero(), adjustment:0, matched:zero()};
}
type Day = ReturnType<typeof day>;
function add(d:Day, r:BrokerEntry) {
  if (r.kind === "buy") {
    d.buys = d.buys.plus(r.units);
    d.cost = d.cost.plus(r.amount + r.fees);
  } else if (r.kind === "sell") {
    d.sales = d.sales.plus(r.units);
    d.proceeds = d.proceeds.plus(r.amount - r.fees);
  } else if (r.kind === "accumulation" || r.kind === "equalisation")
    d.adjustment += r.kind === "accumulation" ? r.amount : -r.amount;
}

function openingBalance(rows:BrokerEntry[]) {
  if (new Set(rows.map(r=>r.ref)).size !== rows.length) throw new Error("Duplicate broker reference.");
  const openings = rows.filter(r=>r.kind==="opening");
  if (openings.length>1 || openings[0] && openings[0].date!==rows[0]?.date)
    throw new Error("Use one opening balance before trading starts.");
  return openings[0];
}

function brokerPosition(p:Position, days:Map<string, Day>) {
  if (!p.entries?.length) throw new Error("Include history for every linked account holding this ISIN.");
  let units = zero();
  let confirmed="";
  const sorted = [...p.entries].sort((a,b) => a.date.localeCompare(b.date) ||
    Number(a.kind === "statement") - Number(b.kind === "statement"));
  const opening = openingBalance(sorted);
  for (const r of sorted) {
    if (r.kind === "statement") {
      if (!units.eq(r.units)) throw new Error(`Statement mismatch on ${r.date}. Expected ${units.toFixed()} units, found ${r.units}.`);
      confirmed = r.date;
    } else {
      const d = days.get(r.date) ?? day(r.date);
      add(d,r);
      days.set(r.date,d);
      units = r.kind === "sell" ? units.minus(r.units) : units.plus(r.units);
    }
  }
  if (confirmed !== sorted.at(-1)?.date) throw new Error("Include a closing statement with the final unit count for each account.");
  return {id:p.id, units, opening, confirmed};
}

function costOfUnits(cost: Decimal, units: Decimal, sold: Decimal) {
  if (sold.isZero()) return zero();
  return sold.eq(units) ? cost : cost.mul(sold).div(units);
}

function match(sale:Day, buy:Day) {
  if (sale.sales.eq(0) || buy.buys.eq(0)) return;
  const n = Decimal.min(sale.sales, buy.buys);
  const cost = costOfUnits(buy.cost, buy.buys, n);
  sale.sales = sale.sales.minus(n);
  sale.matched = sale.matched.plus(cost);
  buy.buys = buy.buys.minus(n);
  buy.cost = buy.cost.minus(cost);
}

// UK resident, one investor and share class. Same-day matches take priority
// even if an earlier sale could also claim the purchase within 30 days.
function matchTrades(days:Day[], confirmed:string) {
  for (const d of days) match(d,d);
  for (const [i,d] of days.entries()) {
    if (d.sales.eq(0)) continue;
    const limit = Date.parse(d.date) + 30 * 86400000;
    for (let j=i+1; j<days.length && d.sales.gt(0); j++) {
      const next = days[j];
      if (!next || Date.parse(next.date)>limit) break;
      match(d,next);
    }
    if (d.sales.gt(0) && Date.parse(confirmed)<limit)
      throw new Error(`Sale on ${d.date} is provisional. Include a statement through ${new Date(limit).toISOString().slice(0,10)} or later.`);
  }
}

function auditUnits(entries:BrokerEntry[]) {
  let units = zero();
  const changes = new Map<string,Decimal>();
  for (const r of entries) {
    const n = new Decimal(r.units);
    const change = r.kind === "sell" ? n.neg() : n;
    changes.set(r.date, (changes.get(r.date) ?? zero()).plus(r.kind === "statement" ? 0 : change));
  }
  for (const date of [...changes.keys()].sort((a, b) => a.localeCompare(b))) {
    units = units.plus(changes.get(date) ?? 0);
    if (units.lt(0)) throw new Error(`Missing purchase or opening units on ${date}.`);
  }
}

function initialPool(days:Day[],accounts:ReturnType<typeof brokerPosition>[]) {
  let cost = zero();
  let units = zero();
  for (const {opening} of accounts) {
    if (!opening) continue;
    if (opening.date !== days[0]?.date || days[0]?.buys.gt(0) || days[0]?.sales.gt(0))
      throw new Error("Use a common opening date before the first trade.");
    cost = cost.plus(opening.amount);
    units = units.plus(opening.units);
  }
 return {cost, units};
}
function calculatePool(days:Day[],accounts:ReturnType<typeof brokerPosition>[], confirmed:string) {
  let {cost,units} = initialPool(days,accounts);
  matchTrades(days,confirmed);
  const disposals = [];
  for (const d of days) {
    if (d.sales.gt(units)) throw new Error(`Missing pooled units on ${d.date}.`);
    const pooled = costOfUnits(cost, units, d.sales);
    units = units.minus(d.sales).plus(d.buys);
    cost = cost.minus(pooled).plus(d.cost).plus(d.adjustment);
    if (cost.lt(0) || (units.eq(0) && !cost.eq(0)))
      throw new Error(`Check the tax adjustments on ${d.date}.`);
    if (d.proceeds.gt(0) || d.matched.gt(0) || d.sales.gt(0))
      disposals.push({date:d.date, gain:d.proceeds.minus(d.matched).minus(pooled).round().toNumber()});
  }
 return {cost, units, disposals};
}

export function reconstructHolding(positions:Position[]) {
  if (new Set(positions.map(p => p.id)).size !== positions.length)
    throw new Error("Duplicate account ID in holding.");
  const daily = new Map<string,Day>();
  const accounts = positions.map(p => brokerPosition(p,daily)).sort((a,b)=>a.id.localeCompare(b.id));
  const confirmed = accounts[0]?.confirmed;
  if (!confirmed || accounts.some(a=>a.confirmed!==confirmed))
    throw new Error("Use the same closing statement date across brokers.");
  for (const p of positions) auditUnits(p.entries ?? []);
  const days = [...daily.values()].sort((a,b)=>a.date.localeCompare(b.date));
 const {cost,units,disposals}=calculatePool(days,accounts,confirmed);
  // Split one pool by current units, rounding cumulative shares once.
  let allocated = 0;
  let running = zero();
  const costs = new Map<string,number>();
  for (const a of accounts) {
    running = running.plus(a.units);
    const total = units.eq(0) ? 0 : cost.mul(running).div(units).round().toNumber();
    costs.set(a.id,total-allocated);
    allocated=total;
  }
  if (!running.eq(units)) throw new Error("Pooled and broker units differ.");
  return {costs, confirmed, units: units.toFixed(), cost:allocated, disposals};
}
