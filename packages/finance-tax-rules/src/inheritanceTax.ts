export const inheritanceSources = {
  overview: "https://www.gov.uk/inheritance-tax",
  thresholds:
    "https://www.gov.uk/government/publications/inheritance-tax-thresholds/inheritance-tax-thresholds",
  home: "https://www.gov.uk/guidance/check-if-you-can-get-an-additional-inheritance-tax-threshold",
  pensions:
    "https://www.gov.uk/government/publications/inheritance-tax-on-pensions-technical-note/technical-note-inheritance-tax-on-pensions",
};

export type InheritanceScenario = "standard" | "descendants" | "exempt";

/**
 * Single UK estate, no lifetime transfers or inherited allowances. Input values
 * include all property and pensions, net of debts, in opening-date pounds.
 * Model ordinary discretionary DC pots only. No survivor or death-in-service cover.
 */
export function inheritanceTax(input: {
  openingDate: string;
  deathDate: string;
  annualInflation: number;
  netWealth: number;
  pensionPots: number;
  homeEquity: number;
  scenario: InheritanceScenario;
}) {
  const {
    openingDate,
    deathDate,
    netWealth,
    pensionPots,
    homeEquity,
    scenario,
  } = input;
  const includePensions = deathDate >= "2027-04-06";
  const estate = Math.max(0, netWealth - (includePensions ? 0 : pensionPots));
  // After the legislated freeze, assume the bands keep pace with inflation.
  const freezeEnd = deathDate < "2031-04-06" ? deathDate : "2031-04-06";
  const years =
    Math.max(0, Date.parse(freezeEnd) - Date.parse(openingDate)) /
    (365.2425 * 86_400_000);
  const scale = (1 + input.annualInflation) ** -years;
  const basic = 325_000 * scale;
  const taper = Math.max(0, estate - 2_000_000 * scale) / 2;
  const residence =
    scenario === "descendants"
      ? Math.max(0, Math.min(homeEquity, 175_000 * scale - taper))
      : 0;
  const tax =
    scenario === "exempt" ? 0 : Math.max(0, estate - basic - residence) * 0.4;
  return {
    includePensions,
    estate,
    basic,
    residence,
    tax,
    inherited: Math.max(0, netWealth - tax),
  };
}
