import type { PolicyQuote } from "personal-finance-contracts/planner-drafts";

type NumberKey = "premium" | "monthly" | "lump" | "wait" | "limit";
type Match = { source: string; value: number };
const labels: Record<NumberKey, string> = {
  premium: "Monthly premium",
  monthly: "Monthly benefit",
  lump: "Lump sum",
  wait: "Waiting period",
  limit: "Maximum months paid",
};
const moneyLabels: Record<"premium" | "monthly" | "lump", string[]> = {
  premium: ["monthly premium"],
  monthly: ["monthly benefit", "monthly cover", "monthly payment"],
  lump: ["lump sum", "sum assured", "life cover"],
};
const periodLabels: Record<"wait" | "limit", string[]> = {
  wait: ["deferred period", "waiting period"],
  limit: [
    "maximum benefit period",
    "maximum payment period",
    "maximum claim period",
    "benefit period",
    "payment period",
    "claim period",
  ],
};

function afterSeparator(source: string, from: number) {
  let index = from;
  while (source[index] === " ") index++;
  if (source[index] === ":" || source[index] === "–" || source[index] === "-")
    index++;
  while (source[index] === " ") index++;
  return index;
}

function occurrences(source: string, alternatives: string[]) {
  const lower = source.toLowerCase();
  return alternatives.flatMap((label) => {
    const found: { start: number; value: number }[] = [];
    let from = 0;
    while (from < lower.length) {
      const start = lower.indexOf(label, from);
      if (start < 0) break;
      const before = lower[start - 1];
      const after = lower[start + label.length];
      if (
        (!before || !/[a-z0-9]/i.test(before)) &&
        (!after || !/[a-z]/i.test(after))
      )
        found.push({
          start,
          value: afterSeparator(source, start + label.length),
        });
      from = start + label.length;
    }
    return found;
  });
}

function scanNumber(source: string, from: number) {
  let index = from;
  const start = index;
  while (index < source.length && "0123456789,".includes(source[index] ?? ""))
    index++;
  if (source[index] === ".") {
    index++;
    let decimals = 0;
    while (
      decimals < 2 &&
      index < source.length &&
      "0123456789".includes(source[index] ?? "")
    ) {
      index++;
      decimals++;
    }
    if (!decimals) return;
  }
  return { end: index, raw: source.slice(start, index) };
}

function validGroupedNumber(raw: string) {
  const integer = raw.split(".")[0]!;
  const groups = integer.split(",");
  const grouped =
    groups.length === 1 ||
    (groups[0]!.length >= 1 &&
      groups[0]!.length <= 3 &&
      groups.slice(1).every((group) => group.length === 3));
  const digits = groups.every((group) =>
    [...group].every((character) => "0123456789".includes(character)),
  );
  return !!raw && grouped && digits;
}

function forbiddenMoneySuffix(source: string, end: number) {
  const next = source[end];
  if (next && "0123456789.,%".includes(next)) return true;
  const suffix = source.slice(end).trimStart().toLowerCase();
  return (
    suffix.startsWith("per year") ||
    suffix.startsWith("per week") ||
    suffix.startsWith("per annum") ||
    suffix.startsWith("annually") ||
    suffix.startsWith("yearly") ||
    suffix.startsWith("weekly") ||
    suffix.startsWith("/yr") ||
    suffix.startsWith("/year") ||
    suffix.startsWith("/annum") ||
    suffix.startsWith("/wk") ||
    suffix.startsWith("/week")
  );
}

function currencyNumber(source: string, from: number) {
  let start = from;
  if (source[start] !== "£") return;
  start++;
  while (source[start] === " ") start++;
  const scanned = scanNumber(source, start);
  if (
    !scanned ||
    !validGroupedNumber(scanned.raw) ||
    forbiddenMoneySuffix(source, scanned.end)
  )
    return;
  return {
    end: scanned.end,
    value: Number(scanned.raw.replaceAll(",", "")),
  };
}

function moneyMatches(source: string, alternatives: string[]): Match[] {
  return occurrences(source, alternatives).flatMap(({ start, value }) => {
    const amount = currencyNumber(source, value);
    return amount
      ? [{ source: source.slice(start, amount.end), value: amount.value }]
      : [];
  });
}

function periodMatches(source: string, alternatives: string[]): Match[] {
  return occurrences(source, alternatives).flatMap(({ start, value }) => {
    let end = value;
    while (end < source.length && "0123456789".includes(source[end] ?? ""))
      end++;
    if (end === value) return [];
    const amount = Number(source.slice(value, end));
    while (source[end] === " ") end++;
    const unitStart = end;
    while (/[a-z]/i.test(source[end] ?? "")) end++;
    const unit = source.slice(unitStart, end).toLowerCase();
    if (!["month", "months", "year", "years"].includes(unit)) return [];
    return [
      {
        source: source.slice(start, end),
        value: amount * (unit.startsWith("year") ? 12 : 1),
      },
    ];
  });
}

// Only suggest explicitly labelled amounts. Avoid treating an annual premium,
// percentage, example or a weekly payment as a monthly figure.
export function readPolicyTerms(text: string) {
  const source = text.replace(/\s+/g, " ");
  const suggestions: {
    key: NumberKey;
    label: string;
    value: number;
    source: string;
  }[] = [];
  const conflicts: string[] = [];
  function record(key: NumberKey, matches: Match[]) {
    const values = matches.map((match) => match.value);
    const value = values[0];
    if (value == null) return;
    if (
      new Set(values).size !== 1 ||
      value > (["wait", "limit"].includes(key) ? 1440 : 1e9)
    )
      conflicts.push(labels[key]);
    else
      suggestions.push({
        key,
        label: labels[key],
        value,
        source: matches[0]!.source,
      });
  }
  record("premium", moneyMatches(source, moneyLabels.premium));
  record("monthly", moneyMatches(source, moneyLabels.monthly));
  record("lump", moneyMatches(source, moneyLabels.lump));
  record("wait", periodMatches(source, periodLabels.wait));
  record("limit", periodMatches(source, periodLabels.limit));
  return { suggestions, conflicts };
}

export function approvedTerms(
  review: ReturnType<typeof readPolicyTerms>,
  checked: string[],
): Partial<PolicyQuote> {
  return Object.fromEntries(
    review.suggestions
      .filter((suggestion) => checked.includes(suggestion.key))
      .map((suggestion) => [suggestion.key, suggestion.value]),
  );
}
