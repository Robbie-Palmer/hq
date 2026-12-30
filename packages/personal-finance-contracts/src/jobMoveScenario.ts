import { z } from "zod";
import { CurrencySchema } from "./currency";
import { workplacePensionEmployerPolicySchema } from "finance-tax-rules/workplace-pension";
const AccountIdSchema = z.string().min(1).max(500);
const SalaryPayFrequencySchema = z.enum([
  "weekly",
  "fortnightly",
  "fourWeekly",
  "monthly",
  "quarterly",
  "annual",
  "irregular",
]);
const PensionMethodSchema = z.enum(["salarySacrifice", "netPay", "reliefAtSource"]);

export const EmploymentRoleFactsSchema = z
  .object({
    employer: z.string().trim().min(1, "Current employer is required").max(4000),
    annualTakeHomePay: z.number().nonnegative(),
    baseGrossPay: z.number().nonnegative().optional(),
    variableGrossPay: z.number().nonnegative().optional(),
    annualEmployeePensionContribution: z.number().nonnegative(),
    annualEmployerPensionContribution: z.number().nonnegative(),
    currency: CurrencySchema,
    jurisdiction: z.string().trim().min(1).max(4000),
    activeFrom: z.iso.date().max(10),
    activeTo: z.iso.date().max(10),
  })
  .refine((role) => role.activeTo >= role.activeFrom, {
    message: "Current role end must be on or after its start",
    path: ["activeTo"],
  });
export type EmploymentRoleFacts = z.infer<typeof EmploymentRoleFactsSchema>;

export const MAX_CONSULTANCY_DAY_RATE = 100_000;

export const ConsultancyComparisonSchema = z.object({
  salariedRole: z.enum(["current", "prospective"]),
  salariedWeeksOff: z.number().min(0).max(52),
  contractorWeeksOff: z.number().min(0).max(52).optional(),
  workingDaysPerWeek: z.number().min(0.01).max(7),
  dayRate: z.number().min(0.01).max(MAX_CONSULTANCY_DAY_RATE),
  annualCosts: z.number().nonnegative().max(10_000_000),
  directorSalary: z.number().nonnegative().max(10_000_000),
  companyPension: z.number().nonnegative().max(10_000_000).optional(),
});
export type ConsultancyComparison = z.infer<typeof ConsultancyComparisonSchema>;

const JobMoveScenarioBaseSchema = z.object({
  name: z.string().trim().min(1, "Scenario name is required").max(4000),
  /** Household member whose employment income changes in this scenario. */
  householdMemberId: z.string().trim().min(1).max(4000).optional(),
  employmentStatus: z.enum(["employed", "unemployed"]),
  /** First day the current-role forecast no longer applies. */
  transitionDate: z.iso.date().max(10),
  /** First day of the prospective role. The gap is the time between both dates. */
  roleStartDate: z.iso.date().max(10).optional(),
  employer: z.string().trim().min(1).max(4000).optional(),
  baseGrossPay: z.number().nonnegative().default(0),
  variableGrossPay: z.number().nonnegative().default(0),
  payFrequency: SalaryPayFrequencySchema.default("monthly"),
  currency: CurrencySchema,
  jurisdiction: z.string().trim().min(1).max(4000).default("England"),
  employeePensionRate: z.number().min(0).max(1).default(0),
  employeePensionMethod: PensionMethodSchema.default("salarySacrifice"),
  employeePensionBasis: z.enum(["grossPay", "qualifyingEarnings", "pensionablePay"]).optional(),
  employerPensionRate: z.number().min(0).max(1).default(0),
  employerPensionBasis: z.enum(["grossPay", "qualifyingEarnings", "pensionablePay"]).optional(),
  employerPensionPolicy: workplacePensionEmployerPolicySchema.optional(),
  annualPensionablePay: z.number().nonnegative().optional(),
  variablePayPensionTreatment: z.enum(["singlePayment", "spreadEvenly"]).optional(),
  annualEmployeePensionOverride: z.number().nonnegative().optional(),
  annualEmployerPensionOverride: z.number().nonnegative().optional(),
  annualEmployerNationalInsuranceSaving: z.number().nonnegative().optional(),
  annualEmployerNationalInsuranceSavingContribution: z.number().nonnegative().optional(),
  /** Annual take-home pay supplied when reviewed tax rules cannot calculate it. */
  annualTakeHomeOverride: z.number().nonnegative().optional(),
  /** Optional annual spending used only for this hypothetical path. */
  annualSpendingOverride: z
    .number()
    .refine((value) => value > 0)
    .meta({ exclusiveMinimum: 0 })
    .optional(),
  /** Explicit facts for the role being left. Older saved scenarios may omit them. */
  currentRole: EmploymentRoleFactsSchema.optional(),
  consultancyComparison: ConsultancyComparisonSchema.optional(),
  destinationAccountId: AccountIdSchema.optional(),
  pensionAccountId: AccountIdSchema.optional(),
  /** Generic receipts and payments that belong only to this path. */
  includedFutureCashFlowIds: z.array(z.string().trim().min(1).max(4000)).max(4000).optional(),
  replacedRecurringFlowIds: z
    .array(z.string().min(1).max(500))
    .min(1, "Choose at least one current-role cash flow to replace")
    .max(4000),
});

type JobMoveScenarioBase = z.infer<typeof JobMoveScenarioBaseSchema>;

function validateEmployerNationalInsurance(scenario: JobMoveScenarioBase, context: z.RefinementCtx) {
  const saving = scenario.annualEmployerNationalInsuranceSaving ?? 0;
  const shared = scenario.annualEmployerNationalInsuranceSavingContribution ?? 0;
  if (shared > saving) {
    context.addIssue({
      code: "custom",
      path: ["annualEmployerNationalInsuranceSavingContribution"],
      message: "The employer NI saving added to the pension cannot exceed the stated saving",
    });
  }
  if (saving > 0 && scenario.employeePensionMethod !== "salarySacrifice") {
    context.addIssue({
      code: "custom",
      path: ["annualEmployerNationalInsuranceSaving"],
      message: "Employer NI savings only apply to salary sacrifice",
    });
  }
}

function validateJobMoveScenario(
  scenario: z.infer<typeof JobMoveScenarioBaseSchema>,
  context: z.RefinementCtx,
) {
  validateEmployerNationalInsurance(scenario, context);
  const sharedEmployerNationalInsuranceSaving =
    scenario.annualEmployerNationalInsuranceSavingContribution ?? 0;
  if (scenario.currentRole != null && scenario.currentRole.activeTo !== scenario.transitionDate) {
    context.addIssue({
      code: "custom",
      path: ["currentRole", "activeTo"],
      message: "Current role end must match the income stop date",
    });
  }
  if (scenario.employmentStatus === "unemployed") return;
  if (scenario.roleStartDate == null) {
    context.addIssue({
      code: "custom",
      path: ["roleStartDate"],
      message: "A prospective role needs a start date",
    });
  } else if (scenario.roleStartDate < scenario.transitionDate) {
    context.addIssue({
      code: "custom",
      path: ["roleStartDate"],
      message: "The new role cannot start before the current role ends",
    });
  }
  if (scenario.employer == null) {
    context.addIssue({
      code: "custom",
      path: ["employer"],
      message: "Employer is required for a prospective role",
    });
  }
  if (scenario.baseGrossPay + scenario.variableGrossPay <= 0) {
    context.addIssue({
      code: "custom",
      path: ["baseGrossPay"],
      message: "Gross compensation must be greater than zero",
    });
  }
  if (scenario.destinationAccountId == null) {
    context.addIssue({
      code: "custom",
      path: ["destinationAccountId"],
      message: "Choose the account that receives take-home pay",
    });
  }
  if (
    (scenario.employeePensionRate + scenario.employerPensionRate > 0 ||
      (scenario.annualEmployeePensionOverride ?? 0) > 0 ||
      (scenario.annualEmployerPensionOverride ?? 0) > 0 ||
      sharedEmployerNationalInsuranceSaving > 0 ||
      (scenario.employerPensionPolicy != null && scenario.employerPensionPolicy.kind !== "none")) &&
    scenario.pensionAccountId == null
  ) {
    context.addIssue({
      code: "custom",
      path: ["pensionAccountId"],
      message: "Choose the account that receives pension contributions",
    });
  }
}

export const JobMoveScenarioInputSchema = JobMoveScenarioBaseSchema.superRefine(validateJobMoveScenario);
export type JobMoveScenarioInput = z.input<typeof JobMoveScenarioInputSchema>;

export const JobMoveScenarioSchema = z
  .object({
    id: z.string().trim().min(1).max(4000),
    createdAt: z.iso.datetime({ offset: true }).max(64),
    updatedAt: z.iso.datetime({ offset: true }).max(64),
    ...JobMoveScenarioBaseSchema.shape,
  })
  .superRefine(validateJobMoveScenario);
export type JobMoveScenario = z.infer<typeof JobMoveScenarioSchema>;

export const SaveJobMoveScenarioInputSchema = z.object({
  id: z.string().trim().min(1).max(4000).optional(),
  scenario: JobMoveScenarioInputSchema,
});
export type SaveJobMoveScenarioInput = z.input<typeof SaveJobMoveScenarioInputSchema>;

export const JobMoveScenarioIdInputSchema = z.object({
  id: z.string().trim().min(1).max(4000),
});
export type JobMoveScenarioIdInput = z.infer<typeof JobMoveScenarioIdInputSchema>;
