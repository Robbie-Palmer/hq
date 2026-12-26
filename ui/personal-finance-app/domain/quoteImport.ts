import type { PolicyQuote } from "personal-finance-contracts/planner-drafts";

type NumberKey = "premium" | "monthly" | "lump" | "wait" | "limit";
const labels: Record<NumberKey, string> = {
  premium: "Monthly premium",
  monthly: "Monthly benefit",
  lump: "Lump sum",
  wait: "Waiting period",
  limit: "Maximum months paid",
};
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
  function read(key: NumberKey, pattern: RegExp) {
    const matches = [...source.matchAll(pattern)];
    const values = matches.map(
      (m) =>
        Number(m[1]?.replaceAll(",", "")) *
        (m[2]?.toLowerCase().startsWith("year") ? 12 : 1),
    );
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
        source: matches[0]![0],
      });
  }
  const money = String.raw`\s*[:–-]?\s*£\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?![\d.,%]|\s*(?:per (?:year|week)|annually|\/yr))`;
  read("premium", new RegExp("\\bmonthly premium" + money, "gi"));
  read(
    "monthly",
    new RegExp("\\bmonthly (?:benefit|cover|payment)" + money, "gi"),
  );
  read(
    "lump",
    new RegExp("\\b(?:lump sum|sum assured|life cover)" + money, "gi"),
  );
  read(
    "wait",
    /\b(?:deferred|waiting) period\s*[:–-]?\s*(\d+)\s*(months?|years?)\b/gi,
  );
  read(
    "limit",
    /\b(?:maximum )?(?:benefit|payment|claim) period\s*[:–-]?\s*(\d+)\s*(months?|years?)\b/gi,
  );
  return { suggestions, conflicts };
}
export function approvedTerms(
  review: ReturnType<typeof readPolicyTerms>,
  checked: string[],
): Partial<PolicyQuote> {
  return Object.fromEntries(
    review.suggestions
      .filter((s) => checked.includes(s.key))
      .map((s) => [s.key, s.value]),
  );
}
