import { z } from "zod";

const key = z.string().trim().min(1).max(500);
const Entry = z
  .object({
    date: z.iso.date().max(10),
    kind: z.enum(["balance", "advance", "repayment"]),
    amountPence: z.number().int().nonnegative().max(1_000_000_000_000).meta({ format: "int64" }),
    accountKey: key.optional(),
    transferKey: key.optional(),
  })
  .strict();

export type PositionEntry = z.infer<typeof Entry>;

export function runningBalances(entries: readonly PositionEntry[]) {
  let outstanding = 0;
  return entries.map((entry) => {
    if (entry.kind === "balance") outstanding = entry.amountPence;
    else outstanding += entry.kind === "advance" ? entry.amountPence : -entry.amountPence;
    return { date: entry.date, outstanding };
  });
}

type Issue = (message: string) => void;
function validateEntry(entry: PositionEntry, kind: Position["kind"], balances: Set<string>, issue: Issue) {
  if (entry.kind === "balance") {
    if (balances.has(entry.date)) issue("Use a single recorded balance per date.");
    balances.add(entry.date);
    if (entry.transferKey || entry.accountKey)
      issue("A balance is an observation. Link payments to advances or repayments.");
  } else if (!entry.amountPence || kind === "equity")
    issue("Use positive amounts for loan payments and recorded balances for equity.");
}

function validateEntries(entries: PositionEntry[], kind: Position["kind"], issue: Issue) {
  const linked = new Set<string>();
  const balances = new Set<string>();
  let prior = "";
  for (const entry of entries) {
    if (entry.date < prior) issue("Enter the events in date order.");
    prior = entry.date;
    validateEntry(entry, kind, balances, issue);
    if (entry.transferKey) {
      if (linked.has(entry.transferKey) || entry.accountKey)
        issue("Link a transfer only once, without a separate account.");
      linked.add(entry.transferKey);
    }
  }
}

export const PositionSchema = z
  .object({
    positionId: z.uuid().max(36),
    name: z.string().trim().min(1).max(160),
    kind: z.enum(["loan", "equity"]),
    creditor: key.optional(),
    debtor: key.optional(),
    outsideParty: key.optional(),
    propertyKey: key.optional(),
    entries: z.array(Entry).min(1).max(5000),
  })
  .strict()
  .superRefine((p, ctx) => {
    function issue(message: string) {
      ctx.addIssue({ code: "custom", message });
    }
    if (p.creditor === p.debtor || Boolean(p.outsideParty) !== (!p.creditor || !p.debtor))
      issue("Select two different parties, including at least one household member.");
    if ((p.kind === "equity") !== Boolean(p.propertyKey) || (p.propertyKey && p.outsideParty))
      issue("Allocate equity between two members against a household property.");
    validateEntries(p.entries, p.kind, issue);
    if (runningBalances(p.entries).some((r) => r.outstanding < 0))
      issue("A repayment exceeds the outstanding amount.");
  });
export type Position = z.infer<typeof PositionSchema>;
export const PositionChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), position: PositionSchema }).strict(),
  z.object({ action: z.literal("remove"), positionId: z.uuid().max(36) }).strict(),
]);
export type PositionChange = z.infer<typeof PositionChangeSchema>;
