import {
  addMonths,
  differenceInCalendarMonths,
  format,
  parseISO,
} from "date-fns";
import { settle as roundMoney, sumAmounts } from "finance-money";
import {
  type HouseholdMonth,
  type HouseholdPlan,
  type HousingRelease,
  type PlanAccount,
  type PlanFlow,
  projectHousehold,
} from "finance-portfolio";
import { taxTreatmentWrapper } from "personal-finance-contracts/account-wrapper";
import { z } from "zod";
import {
  type Account,
  type AccountAccessPolicy,
  accountLiquidity,
  firstWithdrawalDate,
  forecastAccessPolicy,
  isLiability,
  type TaxWrapper,
  type WithdrawalTaxTreatment,
} from "./account";
import type { PlannedMovement } from "./plannedMovements";
import {
  projectRetirementIncome,
  type RetirementIncomeOverride,
  RetirementIncomeOverrideSchema,
  type RetirementIncomeProjection,
  type RetirementIncomeStream,
  RetirementIncomeStreamSchema,
} from "./retirementIncome";
import { reserveForShortfalls } from "./retirementReserve";

export type RetirementCapitalAccount = Pick<
  Account,
  | "id"
  | "name"
  | "provider"
  | "assetType"
  | "liquidity"
  | "taxWrapper"
  | "lifetimeIsaAccessDate"
  | "accessPolicy"
  | "expectedAnnualReturn"
  | "expectedReturnChanges"
> & {
  balance: number;
  ownerId?: PlanAccount["ownerId"];
  fundTax?: PlanAccount["fundTax"];
};

export type RetirementHousingRelease = HousingRelease;

export type ProjectedMortgagePayment = {
  accountId?: string;
  date: string;
  principal: number;
  interest: number;
  fees: number;
};

export type RetirementCapitalContribution = {
  id: string;
  label: string;
  accountId: string;
  kind: "employee-gross" | "employer";
  annualAmount: number;
  startDate: string;
  endDate?: string;
};

export type RetirementCapitalScenario = {
  /** Treat the start date as a valuation, with the first payment one month later. */
  openingSnapshot?: boolean;
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  annualSpending: number;
  /** Annual nominal change in spending after the forecast starts. */
  annualSpendingGrowthRate?: number;
  accounts: RetirementCapitalAccount[];
  /** Only listed accounts may fund spending, in this exact order. */
  withdrawalOrder: string[];
  housingReleases?: RetirementHousingRelease[];
  /** Instalments are additional to spending and replace accrued interest from the first payment. */
  mortgagePayments?: readonly ProjectedMortgagePayment[];
  plannedFlows?: readonly PlannedMovement[];
  contributions?: RetirementCapitalContribution[];
  incomeStreams?: RetirementIncomeStream[];
  incomeOverrides?: RetirementIncomeOverride[];
  /** Fund-tax employment boundary for the selected work path. */
  retirementDate?: string;
  /** Zero-pay owner windows let linked funds select working tax assumptions. */
  work?: HouseholdPlan["work"];
};

export type RetirementWithdrawal = {
  accountId: string;
  accountName: string;
  taxWrapper: TaxWrapper;
  grossWithdrawal: number;
  tax: number;
  fee: number;
  netSpendingCash: number;
};

export type RetirementCapitalRestriction = {
  accountId: string;
  accountName: string;
  reason:
    | "not-selected"
    | "ordinary-spending-disabled"
    | "access-date-required"
    | "not-yet-accessible"
    | "unsupported-tax-treatment";
  detail: string;
};

export type AppliedHousingRelease = RetirementHousingRelease & {
  netReleasedCapital: number;
};

export type AppliedRetirementContribution = RetirementCapitalContribution & {
  amount: number;
};

export type RetirementCapitalForecastPoint = {
  statement: Pick<
    HouseholdMonth,
    | "balances"
    | "withdrawals"
    | "deposits"
    | "returns"
    | "principal"
    | "transfers"
    | "unallocated"
  > & {
    movements: HouseholdMonth["ledger"]["movements"];
  };
  openingSnapshot?: boolean;
  date: string;
  spendingRequired: number;
  retirementIncome: RetirementIncomeProjection;
  portfolioSpendingRequired: number;
  withdrawals: RetirementWithdrawal[];
  grossWithdrawal: number;
  tax: number;
  fees: number;
  netSpendingCash: number;
  spendingShortfall: number;
  liquidWithdrawalCapital: number;
  accessibleCapital: number;
  restrictedPensionCapital: number;
  retainedHomeEquity: number;
  otherRestrictedCapital: number;
  liabilities: number;
  restrictedCapital: number;
  totalNetWorth: number;
  restrictions: RetirementCapitalRestriction[];
  housingReleases: AppliedHousingRelease[];
  contributions: AppliedRetirementContribution[];
};

export type RetirementWithdrawalOrderItem = {
  accountId: string;
  accountName: string;
  taxWrapper: TaxWrapper;
};

export type RetirementCapitalForecast = {
  accounts: readonly Pick<
    PlanAccount,
    "id" | "name" | "kind" | "balance" | "accessibleFrom"
  >[];
  scenarioId: string;
  label: string;
  openingNetWorth: number;
  openingAccessibleCapital: number;
  openingRestrictedPensionCapital: number;
  openingRetainedHomeEquity: number;
  openingOtherRestrictedCapital: number;
  openingLiabilities: number;
  openingRestrictedCapital: number;
  withdrawalOrder: RetirementWithdrawalOrderItem[];
  points: RetirementCapitalForecastPoint[];
  accessibleCapitalExhaustionDate: string | null;
  endingNetWorth: number;
};

type ResolvedAccess = {
  accessible: boolean;
  restriction: RetirementCapitalRestriction | null;
  taxRate: number;
  feeRate: number;
};

type ResolvedAccountAccessPolicy = AccountAccessPolicy & {
  taxTreatment: WithdrawalTaxTreatment;
  canFundOrdinarySpending: boolean;
};

function taxWrapper(account: RetirementCapitalAccount): TaxWrapper {
  return taxTreatmentWrapper(account.taxWrapper) ?? "taxable";
}

function defaultAccessPolicy(
  account: RetirementCapitalAccount,
): ResolvedAccountAccessPolicy {
  const wrapper = taxWrapper(account);
  const taxTreatment: WithdrawalTaxTreatment =
    wrapper === "isa"
      ? { kind: "tax-free" }
      : {
          kind: "unsupported",
          reason: `${wrapper} withdrawal tax has not been configured`,
        };
  return {
    accessDelayMonths: 0,
    withdrawalFeeRate: 0,
    taxTreatment,
    canFundOrdinarySpending:
      !isLiability(account.assetType) &&
      account.assetType !== "property" &&
      accountLiquidity(account) !== "illiquid",
  };
}

function accountAccessPolicy(
  account: RetirementCapitalAccount,
): ResolvedAccountAccessPolicy {
  const defaults = defaultAccessPolicy(account);
  const policy = forecastAccessPolicy(account);
  return {
    ...defaults,
    ...policy,
    taxTreatment: policy?.taxTreatment ?? defaults.taxTreatment,
    canFundOrdinarySpending:
      policy?.canFundOrdinarySpending ?? defaults.canFundOrdinarySpending,
  };
}

function restriction(
  account: RetirementCapitalAccount,
  reason: RetirementCapitalRestriction["reason"],
  detail: string,
): RetirementCapitalRestriction {
  return {
    accountId: account.id,
    accountName: account.name,
    reason,
    detail,
  };
}

function resolveAccess(
  account: RetirementCapitalAccount,
  selectedAccountIds: ReadonlySet<string>,
  scenarioStartDate: string,
  date: string,
): ResolvedAccess {
  const policy = accountAccessPolicy(account);
  if (!selectedAccountIds.has(account.id)) {
    return {
      accessible: false,
      restriction: restriction(
        account,
        "not-selected",
        "The selected withdrawal order does not include this account",
      ),
      taxRate: 0,
      feeRate: policy.withdrawalFeeRate,
    };
  }
  if (!policy.canFundOrdinarySpending || isLiability(account.assetType)) {
    return {
      accessible: false,
      restriction: restriction(
        account,
        "ordinary-spending-disabled",
        "This account cannot fund ordinary spending",
      ),
      taxRate: 0,
      feeRate: policy.withdrawalFeeRate,
    };
  }
  if (taxWrapper(account) === "pension" && policy.accessibleFromDate == null) {
    return {
      accessible: false,
      restriction: restriction(
        account,
        "access-date-required",
        "A pension access date is required before the balance can fund spending",
      ),
      taxRate: 0,
      feeRate: policy.withdrawalFeeRate,
    };
  }
  const accessibleFromDate = firstWithdrawalDate(policy, scenarioStartDate);
  if (date < accessibleFromDate) {
    return {
      accessible: false,
      restriction: restriction(
        account,
        "not-yet-accessible",
        `Available from ${accessibleFromDate}`,
      ),
      taxRate: 0,
      feeRate: policy.withdrawalFeeRate,
    };
  }
  if (policy.taxTreatment.kind === "unsupported") {
    return {
      accessible: false,
      restriction: restriction(
        account,
        "unsupported-tax-treatment",
        policy.taxTreatment.reason,
      ),
      taxRate: 0,
      feeRate: policy.withdrawalFeeRate,
    };
  }
  return {
    accessible: true,
    restriction: null,
    taxRate:
      policy.taxTreatment.kind === "fixed-rate" ? policy.taxTreatment.rate : 0,
    feeRate: policy.withdrawalFeeRate,
  };
}

function validateHousingRelease(
  release: RetirementHousingRelease,
  accountsById: ReadonlyMap<string, RetirementCapitalAccount>,
  scenario: RetirementCapitalScenario,
): void {
  const property = accountsById.get(release.sourcePropertyAccountId);
  const destination = accountsById.get(release.destinationAccountId);
  if (property?.assetType !== "property") {
    throw new Error(
      `Housing release "${release.id}" needs a property source account`,
    );
  }
  if (destination == null || isLiability(destination.assetType)) {
    throw new Error(
      `Housing release "${release.id}" needs an asset destination account`,
    );
  }
  const hasInvalidSettlement = release.liabilitySettlements.some(
    (settlement) =>
      !Number.isFinite(settlement.amount) ||
      settlement.amount < 0 ||
      !isLiability(accountsById.get(settlement.accountId)?.assetType ?? "cash"),
  );
  const amounts = [
    release.grossProceeds,
    release.retainedHousingValue,
    release.tax,
    release.fees,
  ];
  if (
    release.date < scenario.startDate ||
    statementDateFor(release.date, scenario) == null
  ) {
    throw new Error(
      `Housing release "${release.id}" needs a payment date within the forecast`,
    );
  }
  if (
    amounts.some((amount) => !Number.isFinite(amount) || amount < 0) ||
    hasInvalidSettlement
  ) {
    throw new Error(`Housing release "${release.id}" has invalid amounts`);
  }
}

function statementDateFor(
  eventDate: string,
  scenario: RetirementCapitalScenario,
): string | null {
  const start = parseISO(scenario.startDate);
  let month = Math.max(
    differenceInCalendarMonths(parseISO(eventDate), start),
    scenario.openingSnapshot ? 1 : 0,
  );
  let forecastDate = format(addMonths(start, month), "yyyy-MM-dd");
  if (forecastDate < eventDate) {
    month += 1;
    forecastDate = format(addMonths(start, month), "yyyy-MM-dd");
  }
  return forecastDate <= scenario.endDate ? forecastDate : null;
}

function validateContributions(
  scenario: RetirementCapitalScenario,
  accountsById: ReadonlyMap<string, RetirementCapitalAccount>,
): void {
  const contributionIds = new Set<string>();
  for (const contribution of scenario.contributions ?? []) {
    const account = accountsById.get(contribution.accountId);
    if (contributionIds.has(contribution.id)) {
      throw new Error("Retirement contribution IDs must be unique");
    }
    contributionIds.add(contribution.id);
    if (
      account == null ||
      isLiability(account.assetType) ||
      account.assetType === "property"
    ) {
      throw new Error(
        `Retirement contribution "${contribution.id}" needs an investment account`,
      );
    }
    if (
      !Number.isFinite(contribution.annualAmount) ||
      contribution.annualAmount < 0 ||
      contribution.startDate < scenario.startDate ||
      (contribution.endDate != null &&
        contribution.endDate < contribution.startDate)
    ) {
      throw new Error(
        `Retirement contribution "${contribution.id}" has invalid dates or amounts`,
      );
    }
  }
}

function validateScenario(scenario: RetirementCapitalScenario) {
  if (scenario.endDate < scenario.startDate) {
    throw new Error(
      "Retirement forecast end date must not precede its start date",
    );
  }
  if (
    !Number.isFinite(scenario.annualSpending) ||
    scenario.annualSpending < 0
  ) {
    throw new Error("Annual retirement spending must be a non-negative number");
  }
  if (
    !Number.isFinite(scenario.annualSpendingGrowthRate ?? 0) ||
    (scenario.annualSpendingGrowthRate ?? 0) <= -1
  ) {
    throw new Error("Annual retirement spending growth must be above -100%");
  }
  const accountsById = new Map(
    scenario.accounts.map((account) => [account.id, account]),
  );
  if (accountsById.size !== scenario.accounts.length) {
    throw new Error("Retirement forecast account IDs must be unique");
  }
  const selected = new Set(scenario.withdrawalOrder);
  if (selected.size !== scenario.withdrawalOrder.length) {
    throw new Error("Retirement withdrawal order cannot contain duplicates");
  }
  for (const accountId of scenario.withdrawalOrder) {
    if (!accountsById.has(accountId)) {
      throw new Error(`Unknown retirement withdrawal account "${accountId}"`);
    }
  }
  for (const release of scenario.housingReleases ?? []) {
    validateHousingRelease(release, accountsById, scenario);
  }
  validateContributions(scenario, accountsById);
  validateRetirementIncome(scenario);
  return { accountsById, selectedAccountIds: selected };
}

function validateRetirementIncome(scenario: RetirementCapitalScenario): void {
  const incomeStreamIds = new Set<string>();
  for (const stream of scenario.incomeStreams ?? []) {
    RetirementIncomeStreamSchema.parse(stream);
    if (incomeStreamIds.has(stream.id)) {
      throw new Error("Retirement income stream IDs must be unique");
    }
    incomeStreamIds.add(stream.id);
  }
  const overriddenStreamIds = new Set<string>();
  for (const override of scenario.incomeOverrides ?? []) {
    RetirementIncomeOverrideSchema.parse(override);
    if (!incomeStreamIds.has(override.streamId)) {
      throw new Error(
        `Unknown retirement income stream override "${override.streamId}"`,
      );
    }
    if (overriddenStreamIds.has(override.streamId)) {
      throw new Error(
        `Retirement income stream "${override.streamId}" has more than one override`,
      );
    }
    overriddenStreamIds.add(override.streamId);
  }
}

function assetKind(account: RetirementCapitalAccount): PlanAccount["kind"] {
  if (isLiability(account.assetType)) return "debt";
  if (account.assetType === "property") return "property";
  if (account.taxWrapper === "pension") return "pension";
  if (account.assetType === "cash") return "cash";
  return taxWrapper(account);
}

export function retirementPlanAccount(
  account: RetirementCapitalAccount,
  startDate: string,
  selected: ReadonlySet<string>,
  firstInstalment: string | undefined,
): PlanAccount {
  const first = firstWithdrawalDate(accountAccessPolicy(account), startDate);
  const access = resolveAccess(account, selected, startDate, first);
  const returnChanges = (account.expectedReturnChanges ?? [])
    .filter(({ date }) => !firstInstalment || date < firstInstalment)
    .map(({ date, rate }) => ({ date, annualRealReturn: rate }))
    .sort((a, b) => a.date.localeCompare(b.date));
  // From the first instalment onward, the schedule supplies the loan interest.
  if (firstInstalment)
    returnChanges.push({ date: firstInstalment, annualRealReturn: 0 });
  return {
    id: account.id,
    name: account.name,
    kind: assetKind(account),
    excludeFromSurplus:
      account.taxWrapper === "lifetime-isa" || account.assetType === "property",
    balance: account.balance,
    annualRealReturn: account.expectedAnnualReturn,
    returnChanges,
    accessibleFrom: access.accessible ? first : null,
    allowPropertyWithdrawals:
      account.assetType === "property" && access.accessible,
    taxRate: account.fundTax ? 0 : access.taxRate,
    ownerId: account.ownerId,
    fundTax: account.fundTax,
    feeRate: access.feeRate,
    isMortgage: account.assetType === "mortgage",
    accrueInterest: true,
  };
}

type CapitalCategory =
  | "liquidWithdrawalCapital"
  | "restrictedPensionCapital"
  | "retainedHomeEquity"
  | "otherRestrictedCapital"
  | "liabilities"
  | "none";

function classifyCapital(input: {
  account: RetirementCapitalAccount;
  balance: number;
  selectedAccountIds: ReadonlySet<string>;
  scenarioStartDate: string;
  date: string;
}): {
  category: CapitalCategory;
  amount: number;
  restriction: RetirementCapitalRestriction | null;
} {
  const { account, balance } = input;
  if (balance < 0 && isLiability(account.assetType)) {
    return {
      category: "liabilities",
      amount: Math.abs(balance),
      restriction: null,
    };
  }
  if (balance <= 0) {
    return { category: "none", amount: 0, restriction: null };
  }
  const access = resolveAccess(
    account,
    input.selectedAccountIds,
    input.scenarioStartDate,
    input.date,
  );
  if (account.assetType === "property") {
    return {
      category: "retainedHomeEquity",
      amount: balance,
      restriction: access.restriction,
    };
  }
  if (access.accessible) {
    return {
      category: "liquidWithdrawalCapital",
      amount: balance * (1 - access.taxRate - access.feeRate),
      restriction: null,
    };
  }
  return {
    category:
      taxWrapper(account) === "pension"
        ? "restrictedPensionCapital"
        : "otherRestrictedCapital",
    amount: balance,
    restriction: access.restriction,
  };
}

function capitalPosition(
  accountsById: ReadonlyMap<string, RetirementCapitalAccount>,
  balances: Readonly<Record<string, number>>,
  selectedAccountIds: ReadonlySet<string>,
  scenarioStartDate: string,
  date: string,
): {
  liquidWithdrawalCapital: number;
  accessibleCapital: number;
  restrictedPensionCapital: number;
  retainedHomeEquity: number;
  otherRestrictedCapital: number;
  liabilities: number;
  restrictedCapital: number;
  totalNetWorth: number;
  restrictions: RetirementCapitalRestriction[];
} {
  const amounts: Record<Exclude<CapitalCategory, "none">, number> = {
    liquidWithdrawalCapital: 0,
    restrictedPensionCapital: 0,
    retainedHomeEquity: 0,
    otherRestrictedCapital: 0,
    liabilities: 0,
  };
  const totalNetWorth = sumAmounts(...Object.values(balances));
  const restrictions: RetirementCapitalRestriction[] = [];
  for (const [id, balance] of Object.entries(balances)) {
    const account = accountsById.get(id) as RetirementCapitalAccount;
    const classification = classifyCapital({
      account,
      balance,
      selectedAccountIds,
      scenarioStartDate,
      date,
    });
    if (classification.category !== "none") {
      amounts[classification.category] += classification.amount;
    }
    if (classification.restriction != null) {
      restrictions.push(classification.restriction);
    }
  }
  const restrictedCapital =
    amounts.restrictedPensionCapital +
    amounts.retainedHomeEquity +
    amounts.otherRestrictedCapital;
  return {
    liquidWithdrawalCapital: roundMoney(
      Math.max(amounts.liquidWithdrawalCapital, 0),
    ),
    accessibleCapital: roundMoney(Math.max(amounts.liquidWithdrawalCapital, 0)),
    restrictedPensionCapital: roundMoney(amounts.restrictedPensionCapital),
    retainedHomeEquity: roundMoney(amounts.retainedHomeEquity),
    otherRestrictedCapital: roundMoney(amounts.otherRestrictedCapital),
    liabilities: roundMoney(amounts.liabilities),
    restrictedCapital: roundMoney(restrictedCapital),
    totalNetWorth: roundMoney(totalNetWorth),
    restrictions,
  };
}

function withdrawalsForMonth(
  row: HouseholdMonth,
  accounts: ReadonlyMap<string, RetirementCapitalAccount>,
  order: readonly string[],
) {
  const withdrawals: RetirementWithdrawal[] = [];
  // Later income may be saved even when earlier bills needed withdrawals.
  let portfolioSpendingRequired = row.shortfall;
  for (const accountId of order) {
    const charges = row.ledger.withdrawalCosts[accountId];
    const gross = row.withdrawals[accountId];
    if (!charges || !gross) continue;
    const account = accounts.get(accountId) as RetirementCapitalAccount;
    const { tax, fee } = charges;
    const net = sumAmounts(gross, -tax, -fee);
    portfolioSpendingRequired = sumAmounts(portfolioSpendingRequired, net);
    withdrawals.push({
      accountId,
      accountName: account.name,
      taxWrapper: taxWrapper(account),
      grossWithdrawal: roundMoney(gross),
      tax: roundMoney(tax),
      fee: roundMoney(fee),
      netSpendingCash: roundMoney(net),
    });
  }
  return {
    withdrawals,
    portfolioSpendingRequired: roundMoney(portfolioSpendingRequired),
  };
}

function sumWithdrawals(
  withdrawals: readonly RetirementWithdrawal[],
  field: "grossWithdrawal" | "tax" | "fee" | "netSpendingCash",
): number {
  return roundMoney(
    withdrawals.reduce((sum, withdrawal) => sum + withdrawal[field], 0),
  );
}

const paymentDate = z.iso.date();

function mortgageFlow(
  payment: ProjectedMortgagePayment,
  loans: ReadonlySet<string>,
): PlanFlow {
  const { accountId, principal, interest, fees, date } = payment;
  const debtId = accountId ?? (loans.size === 1 ? [...loans][0] : undefined);
  if (!debtId || !loans.has(debtId))
    throw new Error("A scheduled payment needs a matching mortgage account.");
  if (
    ![principal, interest, fees].every(Number.isFinite) ||
    principal < 0 ||
    fees < 0 ||
    interest < -principal
  )
    throw new Error("A scheduled mortgage payment has invalid amounts.");
  return {
    date,
    label: "Mortgage",
    debtId,
    amount: -sumAmounts(principal, interest, fees),
    mortgageInterest: interest,
    principal,
    fees,
  };
}

function plannedEvents(scenario: RetirementCapitalScenario) {
  const events: PlanFlow[] = [];
  const accounts = new Set(scenario.accounts.map((account) => account.id));
  for (const { date, amount, accountId, label } of scenario.plannedFlows ??
    []) {
    if (!paymentDate.safeParse(date).success || !Number.isFinite(amount))
      throw new Error(
        `Planned movement "${label}" needs a valid date and amount.`,
      );
    if (date <= scenario.startDate || date > scenario.endDate) continue;
    if (amount > 0 && !accounts.has(accountId))
      throw new Error(
        `Add an opening balance for the account receiving "${label}" or choose another account.`,
      );
    // A receipt has a destination. Bills use the scenario's withdrawal order.
    events.push({
      date,
      amount,
      label,
      accountId: amount > 0 ? accountId : undefined,
    });
  }
  return events;
}

function eventSchedule(scenario: RetirementCapitalScenario) {
  const loans = new Set(
    scenario.accounts
      .filter((a) => a.assetType === "mortgage")
      .map((a) => a.id),
  );
  const events: PlanFlow[] = (scenario.housingReleases ?? []).map(
    (release) => ({
      date: release.date,
      label: release.id,
      amount: 0,
      housingRelease: release,
    }),
  );
  const planned = plannedEvents(scenario);
  events.push(...planned.filter((flow) => flow.amount > 0));
  for (const payment of scenario.mortgagePayments ?? []) {
    if (!paymentDate.safeParse(payment.date).success)
      throw new Error("A scheduled mortgage payment needs a valid date.");
    if (payment.date < scenario.startDate || payment.date > scenario.endDate)
      continue;
    events.push(mortgageFlow(payment, loans));
  }
  events.push(...planned.filter((flow) => flow.amount < 0));
  return statementEvents(scenario, events);
}

function statementEvents(
  scenario: RetirementCapitalScenario,
  events: PlanFlow[],
) {
  const firstInstalments = new Map<string, string>();
  // Stable ordering keeps sales and receipts ahead of same-day bills.
  const byDate = new Map<string, PlanFlow[]>();
  for (const event of events.sort((a, b) => a.date.localeCompare(b.date))) {
    const statementDate = statementDateFor(event.date, scenario);
    if (!statementDate) continue;
    if (event.debtId && !firstInstalments.has(event.debtId))
      firstInstalments.set(event.debtId, event.date);
    const flows = byDate.get(statementDate) ?? [];
    // The ledger checks withdrawal access on the event date.
    flows.push(event);
    byDate.set(statementDate, flows);
  }
  return { firstInstalments, byDate };
}

function stressPeriods(
  scenario: RetirementCapitalScenario,
  events: Map<string, PlanFlow[]>,
) {
  const periods = [];
  const start = parseISO(scenario.startDate);
  const finalMonth = differenceInCalendarMonths(
    parseISO(scenario.endDate),
    start,
  );
  for (let i = scenario.openingSnapshot ? 1 : 0; i <= finalMonth; i++) {
    const date = format(addMonths(start, i), "yyyy-MM-dd");
    if (date > scenario.endDate) break;
    const retirementIncome = projectRetirementIncome({
      date,
      streams: scenario.incomeStreams ?? [],
      overrides: scenario.incomeOverrides,
    });
    // Check the anchored statement date so a short February cannot shift the cutoff.
    const contributions = (scenario.contributions ?? [])
      .filter(
        (c) => c.startDate <= date && (c.endDate == null || date <= c.endDate),
      )
      .map((c) => ({ ...c, amount: roundMoney(c.annualAmount / 12) }));
    const flows: PlanFlow[] = contributions.map(
      ({ accountId, label, amount }) => ({ date, accountId, label, amount }),
    );
    flows.push(...(events.get(date) ?? []));
    // A contribution is available on the statement date, including for a same-day bill.
    flows.sort((a, b) => a.date.localeCompare(b.date));
    periods.push({
      date,
      flows,
      netIncome: retirementIncome.netAmount,
      surplusIncome: "save" as const,
      retirementIncome,
      contributions,
    });
  }
  return periods;
}

function householdPlan(
  scenario: RetirementCapitalScenario,
  selected: ReadonlySet<string>,
) {
  const { firstInstalments, byDate } = eventSchedule(scenario);
  const periods = stressPeriods(scenario, byDate);
  const accounts = scenario.accounts.map((a) =>
    retirementPlanAccount(
      a,
      scenario.startDate,
      selected,
      firstInstalments.get(a.id),
    ),
  );
  return {
    startDate: scenario.startDate,
    endDate: scenario.endDate,
    retirementDate: scenario.retirementDate ?? scenario.startDate,
    accounts,
    withdrawalOrder: scenario.withdrawalOrder,
    work: scenario.work ?? [],
    flows: [],
    periods,
    annualSpending: scenario.annualSpending,
    annualSpendingGrowth: scenario.annualSpendingGrowthRate,
    annualInflation: 0,
    withdrawalRate: 0,
  } satisfies HouseholdPlan;
}

export function retirementStatementPlan(scenario: RetirementCapitalScenario) {
  return householdPlan(scenario, validateScenario(scenario).selectedAccountIds);
}

export function projectRetirementReserve(
  scenario: RetirementCapitalScenario,
  annualInflation: number,
) {
  const plan = retirementStatementPlan(scenario);
  // Settle missed principal on time so it cannot inflate a later instalment
  // or a home sale settlement. Only the new gaps are drawn from the reserve.
  const rows = projectHousehold({ ...plan, shortfallBorrowingRate: 0 });
  return reserveForShortfalls(rows, annualInflation);
}

export class HousingReleaseDeficitError extends Error {
  constructor(id: string) {
    super(
      `Housing release "${id}" has invalid amounts. Sale proceeds cannot cover the outstanding debt, costs and retained home value.`,
    );
    this.name = "HousingReleaseDeficitError";
  }
}

function forecastPoints(
  scenario: RetirementCapitalScenario,
  accountsById: ReadonlyMap<string, RetirementCapitalAccount>,
  selected: ReadonlySet<string>,
) {
  const plan = householdPlan(scenario, selected);
  const { accounts, periods } = plan;
  const rows = projectHousehold(plan);
  const points = rows.map((row, index) => {
    const period = periods[index - (scenario.openingSnapshot ? 1 : 0)];
    const retirementIncome =
      period?.retirementIncome ??
      projectRetirementIncome({ date: row.date, streams: [] });
    const spending = sumAmounts(
      row.spending,
      row.instalments ?? 0,
      ...row.ledger.movements
        .filter((m) => m.kind === "payment")
        .map((m) => -m.amount),
    );
    const { withdrawals, portfolioSpendingRequired } = withdrawalsForMonth(
      row,
      accountsById,
      scenario.withdrawalOrder,
    );
    // The actual payoff can be smaller than the original settlement limit.
    const deficit = row.releases?.find((r) => r.netReleasedCapital < 0);
    if (deficit) throw new HousingReleaseDeficitError(deficit.id);
    return {
      date: row.date,
      openingSnapshot: row.openingSnapshot,
      statement: {
        balances: row.balances,
        deposits: row.deposits,
        withdrawals: row.withdrawals,
        returns: row.returns,
        principal: row.principal,
        transfers: row.transfers,
        unallocated: row.unallocated,
        movements: row.ledger.movements,
      },
      spendingRequired: roundMoney(spending),
      retirementIncome,
      portfolioSpendingRequired,
      withdrawals,
      grossWithdrawal: sumWithdrawals(withdrawals, "grossWithdrawal"),
      tax: sumWithdrawals(withdrawals, "tax"),
      fees: sumWithdrawals(withdrawals, "fee"),
      netSpendingCash: sumWithdrawals(withdrawals, "netSpendingCash"),
      spendingShortfall: roundMoney(row.shortfall),
      ...capitalPosition(
        accountsById,
        row.balances,
        selected,
        scenario.startDate,
        row.date,
      ),
      housingReleases: row.releases ?? [],
      contributions: period?.contributions ?? [],
    };
  });
  return { accounts, points };
}

export function projectRetirementCapital(
  scenario: RetirementCapitalScenario,
): RetirementCapitalForecast {
  const { accountsById, selectedAccountIds } = validateScenario(scenario);
  const balances = Object.fromEntries(
    scenario.accounts.map((a) => [a.id, a.balance]),
  );
  const opening = capitalPosition(
    accountsById,
    balances,
    selectedAccountIds,
    scenario.startDate,
    scenario.startDate,
  );
  const { accounts, points } = forecastPoints(
    scenario,
    accountsById,
    selectedAccountIds,
  );
  const accessibleCapitalExhaustionDate =
    points.find((point) => point.spendingShortfall > 0)?.date ?? null;

  return {
    accounts,
    scenarioId: scenario.id,
    label: scenario.label,
    openingNetWorth: opening.totalNetWorth,
    openingAccessibleCapital: opening.accessibleCapital,
    openingRestrictedPensionCapital: opening.restrictedPensionCapital,
    openingRetainedHomeEquity: opening.retainedHomeEquity,
    openingOtherRestrictedCapital: opening.otherRestrictedCapital,
    openingLiabilities: opening.liabilities,
    openingRestrictedCapital: opening.restrictedCapital,
    withdrawalOrder: scenario.withdrawalOrder.map((accountId) => {
      const account = accountsById.get(accountId) as RetirementCapitalAccount;
      return {
        accountId,
        accountName: account.name,
        taxWrapper: taxWrapper(account),
      };
    }),
    points,
    accessibleCapitalExhaustionDate,
    endingNetWorth: points.at(-1)?.totalNetWorth ?? opening.totalNetWorth,
  };
}

export function compareRetirementCapitalScenarios(
  scenarios: readonly RetirementCapitalScenario[],
): RetirementCapitalForecast[] {
  return scenarios.map(projectRetirementCapital);
}
