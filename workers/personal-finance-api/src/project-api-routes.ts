import { PropertyProfileSchema } from "personal-finance-contracts/property";
import { CurrencySchema, HmrcMoneySchema } from "personal-finance-contracts/currency";
import {
  createHouseholdContract,
  accountOwnershipSchema,
  annualReturnSchema,
  assetTypeSchema,
  balanceRecordSchema,
  capitalFlowKindSchema,
  capitalFlowRecordSchema,
  dateSchema,
  externalIdSchema,
  hmrcLabelSchema,
  hmrcObservationSchema,
  hmrcPayeReferenceSchema,
  hmrcSourceSchema,
  hmrcTaxYearSchema,
  householdCommandResultSchema,
  householdListSchema,
  householdPersonSchema,
  householdSettingsSchema,
  incomeRecordSchema,
  liquiditySchema,
  positiveVersionSchema,
  recurringFlowConversionSchema,
  recurringFlowDefinitionBaseSchema,
  recurringFlowDefinitionSchema,
  recurringFlowSchema,
  revisionResultSchema,
  revisionSchema,
  transferSchema,
  uuidSchema,
} from "personal-finance-contracts/household-projection";
import { FundIsin, PersonalCatalogue, PersonalIsin, FundMarketSchema, PersonalDisclosure } from "personal-finance-contracts/fund-market";
import { fundMarket } from "./fund-market";
import { AccountWrapperSchema } from "personal-finance-contracts/account-wrapper";
import { PositionSchema, PositionChangeSchema } from "personal-finance-contracts/positions";
import { createRoute, z } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import { HouseholdRelationshipSchema, SetHouseholdRelationshipSchema } from "personal-finance-contracts/household-relationships";
import {
  readPersonalDisclosure,
  readPersonalCatalogue, savePersonalCatalogue,
  replacePersonalDisclosure,
  acceptHmrcImport,
  appendSalaryHistory,
  archiveHousehold,
  closeAccount,
  createAccount,
  createFounderHouseholdCommand,
  createRecurringFlow,
  deleteRecurringFlow,
  importAccountHistory,
  listAuthorizedHouseholds,
  loadHouseholdBalances,
  loadHouseholdAccounts,
  loadHouseholdCapitalFlowHistory,
  loadHouseholdIncomeHistory,
  loadHouseholdHmrcEmployment,
  loadHouseholdPlanning,
  loadHouseholdProjection,
  savePosition,
  loadHouseholdRecurringFlows,
  loadHouseholdSalaryHistory,
  loadHouseholdSettings,
  loadHouseholdTransfers,
  materializeRecurringFlow,
  recordBalance,
  recordTransfer,
  restoreHousehold,
  replaceBalanceHistory,
  replaceCapitalFlowHistory,
  replaceIncomeHistory,
  saveHouseholdPerson,
  saveHouseholdRelationship,
  saveHouseholdPlanning,
  updateAccountAssumptions,
  updateHouseholdSettings,
  voidAccountBalanceHistory,
  voidBalance,
  voidSalaryHistoryRecord,
} from "personal-finance-data";
import { requireAuthenticatedSession, type RuntimeApp } from "./runtime";

const {
  accountSchema,
  householdPlanningSchema,
  householdProjectionSchema,
  mortgageTermsSchema,
  salaryHistoryRecordSchema,
  savePlanningSchema,
} = createHouseholdContract((name, schema) => schema.openapi(name));

const errorSchema = z.object({
  error: z.object({
    code: z.string().min(1).max(100),
    message: z.string().min(1).max(500),
  }),
}).openapi("FinanceError");
const commandHeadersSchema = z.object({
  "idempotency-key": uuidSchema.meta({
    param: { in: "header", name: "idempotency-key" },
  }),
});
const householdPathSchema = z.object({
  householdId: uuidSchema.meta({
    param: { in: "path", name: "householdId" },
  }),
});

const accountCommandResultSchema = z.object({
  accountId: externalIdSchema,
  revision: positiveVersionSchema,
});

const balanceCommandResultSchema = z.object({
  recordId: uuidSchema,
  revision: positiveVersionSchema,
});

const historyImportId = uuidSchema.describe("Use a fresh UUID for each import. Reuse it only for an exact command retry.");
const historyRecordId = uuidSchema.describe(
  "Use a fresh UUID for each new or corrected row. Unchanged history rows and exact command retries may retain their ID.",
);

const historyCommandResultSchema = z.object({
  importId: uuidSchema,
  revision: positiveVersionSchema,
});

const salaryHistoryCommandResultSchema = z.object({
  batchId: uuidSchema,
  revision: positiveVersionSchema,
});

const requestErrors = {
  401: errorResponse("Authentication is required."),
  500: errorResponse("The request could not be completed."),
};
const householdReadErrors = {
  ...requestErrors,
  400: errorResponse("The household ID is invalid."),
  403: errorResponse("The user is not an active household member."),
};
const householdWriteErrors = {
  ...requestErrors,
  400: errorResponse("The command is invalid."),
  403: errorResponse("The user cannot edit this household."),
  409: errorResponse("The command is stale or conflicts with a recorded command."),
};

const getHmrcEmploymentRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/hmrc-employment",
  operationId: "getHouseholdHmrcEmployment",
  description: "Get normalized immutable HMRC employment observations, labels, and source provenance.",
  security: [{ sessionCookie: [] }],
  tags: ["HMRC employment"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Accepted HMRC employment records and the household revision they represent.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.hmrc,
        },
      },
    },
    ...householdReadErrors,
  },
});

const acceptHmrcImportRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/hmrc-imports",
  operationId: "acceptHouseholdHmrcImport",
  description: "Accept reviewed HMRC values into normalized immutable records without storing credentials or raw response bodies.",
  security: [{ sessionCookie: [] }],
  tags: ["HMRC employment"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            batchId: uuidSchema,
            expectedRevision: revisionSchema,
            labels: z.record(z.string(), z.string().trim().max(120)),
            rows: z.array(z.object({
              memberId: externalIdSchema,
              memberName: z.string().trim().min(1).max(200),
              observedIncomeTax: HmrcMoneySchema.optional(),
              observedTaxablePay: HmrcMoneySchema.optional(),
              payeReference: hmrcPayeReferenceSchema,
              sources: z.array(hmrcSourceSchema).min(1).max(10),
              taxYear: hmrcTaxYearSchema,
            }).refine(
              (row) => row.observedIncomeTax != null
                || row.observedTaxablePay != null,
              { message: "An HMRC row needs taxable pay or Income Tax" },
            ).openapi({
              anyOf: [{ required: ["observedIncomeTax"] }, { required: ["observedTaxablePay"] }],
            })).min(1).max(10_000),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "The HMRC import was accepted or its accepted result was replayed.",
      content: { "application/json": { schema: salaryHistoryCommandResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The reviewed HMRC import is invalid."),
    403: errorResponse("The user cannot edit this household."),
    409: errorResponse("The command is stale or conflicts with recorded history."),
  },
});

const getHouseholdSettingsRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/settings",
  operationId: "getHouseholdSettings",
  description: "Get the current versioned projection and valuation settings for an authorized household.",
  security: [{ sessionCookie: [] }],
  tags: ["settings"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Current household settings and the household revision they represent.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.settings,
        },
      },
    },
    ...householdReadErrors,
  },
});

const updateHouseholdSettingsRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/settings",
  operationId: "updateHouseholdSettings",
  description: "Create a new immutable version of the household projection and valuation settings.",
  security: [{ sessionCookie: [] }],
  tags: ["settings"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: householdSettingsSchema.omit({ version: true }).extend({
            expectedRevision: revisionSchema,
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The settings version was created or its accepted result was replayed.",
      content: {
        "application/json": {
          schema: z.object({
            revision: positiveVersionSchema,
            version: positiveVersionSchema,
          }),
        },
      },
    },
    ...householdWriteErrors,
  },
});

const recurringFlowCommandResultSchema = z.object({
  flowId: externalIdSchema,
  revision: positiveVersionSchema,
  version: positiveVersionSchema,
});

const listRecurringFlowsRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/recurring-flows",
  operationId: "listHouseholdRecurringFlows",
  description: "List current recurring cash-flow plan versions for an authorized household.",
  security: [{ sessionCookie: [] }],
  tags: ["recurring flows"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Current recurring flow plans and the household revision they represent.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.recurringFlows,
        },
      },
    },
    ...householdReadErrors,
  },
});

const createRecurringFlowRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/recurring-flows",
  operationId: "createHouseholdRecurringFlow",
  description: "Create the first immutable version of a recurring cash-flow plan.",
  security: [{ sessionCookie: [] }],
  tags: ["recurring flows"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: recurringFlowDefinitionSchema.extend({
            expectedRevision: revisionSchema,
            flowId: externalIdSchema,
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "The recurring flow was created or its accepted result was replayed.",
      content: { "application/json": { schema: recurringFlowCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("An account is unavailable on the flow start date."),
  },
});

const deleteRecurringFlowRoute = createRoute({
  method: "delete",
  path: "/api/v1/households/{householdId}/recurring-flows/{flowId}",
  operationId: "deleteHouseholdRecurringFlow",
  description: "Append a tombstone version for a recurring cash-flow plan.",
  security: [{ sessionCookie: [] }],
  tags: ["recurring flows"],
  request: {
    params: householdPathSchema.extend({
      flowId: externalIdSchema.meta({ param: { in: "path", name: "flowId" } }),
    }),
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({ expectedRevision: revisionSchema }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The tombstone was appended or its accepted result was replayed.",
      content: { "application/json": { schema: recurringFlowCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("The recurring flow was not found."),
  },
});

const getIncomeHistoryRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/income-history",
  operationId: "getHouseholdIncomeHistory",
  description: "Get the current correction-aware portfolio income history.",
  security: [{ sessionCookie: [] }],
  tags: ["income history"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Current income observations and the household revision they represent.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.income,
        },
      },
    },
    ...householdReadErrors,
  },
});

const replaceIncomeHistoryRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/income-history",
  operationId: "replaceHouseholdIncomeHistory",
  description: "Merge dated income or replace one member’s series. Omitting memberId targets the original primary series.",
  security: [{ sessionCookie: [] }],
  tags: ["income history"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            expectedRevision: revisionSchema,
            importId: historyImportId,
            memberId: externalIdSchema.optional(),
            mode: z.enum(["merge", "replace"]).optional(),
            income: z.array(incomeRecordSchema.omit({memberId:true}).extend({ recordId: historyRecordId }).strict()).max(10_000),
          }).superRefine((history, context) => {
            const dates = new Set<string>();
            const recordIds = new Set<string>();
            for (const row of history.income) {
              if (dates.has(row.date)) {
                context.addIssue({ code: "custom", message: "Income dates must be unique" });
              }
              if (recordIds.has(row.recordId)) {
                context.addIssue({ code: "custom", message: "Income record IDs must be unique" });
              }
              dates.add(row.date);
              recordIds.add(row.recordId);
            }
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The series was replaced or its accepted result was replayed.",
      content: { "application/json": { schema: historyCommandResultSchema } },
    },
    ...householdWriteErrors,
  },
});

const getCapitalFlowHistoryRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/capital-flow-history",
  operationId: "getHouseholdCapitalFlowHistory",
  description: "Get current correction-aware account capital flows.",
  security: [{ sessionCookie: [] }],
  tags: ["capital flow history"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Current classified capital flows and the household revision they represent.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.capitalFlows,
        },
      },
    },
    ...householdReadErrors,
  },
});

const replaceCapitalFlowHistoryRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/capital-flow-history",
  operationId: "replaceHouseholdCapitalFlowHistory",
  description: "Replace current capital flows using immutable corrections and void records.",
  security: [{ sessionCookie: [] }],
  tags: ["capital flow history"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            expectedRevision: revisionSchema,
            flows: z.array(capitalFlowRecordSchema.extend({ recordId: historyRecordId })).max(100_000),
            importId: historyImportId,
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The flows were replaced or their accepted result was replayed.",
      content: { "application/json": { schema: historyCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("An account is unavailable on a flow date."),
  },
});

const getSalaryHistoryRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/salary-history",
  operationId: "getHouseholdSalaryHistory",
  description: "Get the complete immutable salary and workplace-pension history for an authorized household.",
  security: [{ sessionCookie: [] }],
  tags: ["salary history"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Accepted salary facts, their corrections, provenance, and the household revision they represent.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.salary,
        },
      },
    },
    ...householdReadErrors,
  },
});

const appendSalaryHistoryRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/salary-history",
  operationId: "appendHouseholdSalaryHistory",
  description: "Atomically append normalized salary and workplace-pension facts, including corrections.",
  security: [{ sessionCookie: [] }],
  tags: ["salary history"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            batchId: uuidSchema,
            expectedRevision: revisionSchema,
            records: z.array(salaryHistoryRecordSchema).min(1).max(100_000),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "The salary batch was appended or its accepted result was replayed.",
      content: { "application/json": { schema: salaryHistoryCommandResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The salary batch is invalid."),
    403: errorResponse("The user cannot edit this household."),
    409: errorResponse("The command is stale or conflicts with recorded history."),
  },
});

const voidSalaryHistoryRecordRoute = createRoute({
  method: "delete",
  path: "/api/v1/households/{householdId}/salary-records/{recordId}",
  operationId: "voidHouseholdSalaryHistoryRecord",
  description: "Append immutable void records for a salary change and its paired prior-rate closure.",
  security: [{ sessionCookie: [] }],
  tags: ["salary history"],
  request: {
    params: householdPathSchema.extend({
      recordId: externalIdSchema.meta({
        param: { in: "path", name: "recordId" },
      }),
    }),
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            batchId: uuidSchema,
            expectedRevision: revisionSchema,
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The salary record pair was voided or its accepted result was replayed.",
      content: { "application/json": { schema: salaryHistoryCommandResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The command is invalid."),
    403: errorResponse("The user cannot edit this household."),
    404: errorResponse("The salary record was not found or is no longer current."),
    409: errorResponse("The command is stale or conflicts with recorded history."),
  },
});

const listTransfersRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/transfers",
  operationId: "listHouseholdTransfers",
  description: "List recorded transfers, external receipts, and external payments for an authorized household.",
  security: [{ sessionCookie: [] }],
  tags: ["transfers"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Recorded transfers and the household revision they represent.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.transfers,
        },
      },
    },
    ...householdReadErrors,
  },
});

// Restore keeps the saved fee and optional flow link. New transfers default
// to zero fees and get their flow link from the batch, never from an item.
const transferInputSchema = transferSchema.omit({ currency: true, receivedCurrency: true }).extend({
  conversionProvider: transferSchema.shape.conversionProvider.unwrap().optional(),
  flowId: externalIdSchema.optional(),
  fromAccountId: externalIdSchema.optional(),
  receivedAmount: transferSchema.shape.receivedAmount.unwrap().optional(),
  toAccountId: externalIdSchema.optional(),
});
// Keep the existing field order for commandMetadata and stored retry receipts.
const transferCommandSchema = z.object({
  amount: transferInputSchema.shape.amount,
  conversionProvider: transferInputSchema.shape.conversionProvider,
  date: transferInputSchema.shape.date,
  expectedRevision: revisionSchema,
  feeAmount: transferInputSchema.shape.feeAmount.default(0),
  fromAccountId: transferInputSchema.shape.fromAccountId,
  receivedAmount: transferInputSchema.shape.receivedAmount,
  toAccountId: transferInputSchema.shape.toAccountId,
  transferId: transferInputSchema.shape.transferId,
});
const batchItemSchema = transferCommandSchema.omit({ expectedRevision: true });

const transferRequirements = {
  anyOf: [{ required: ["fromAccountId"] }, { required: ["toAccountId"] }],
  description: "At least one account is required. A positive fee requires a source account.",
};

const materializeFlowRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/transfer-batches",
  operationId: "materializeHouseholdRecurringFlow",
  description: "Record due recurring flow occurrences and their account balance observations in one transaction.",
  security: [{ sessionCookie: [] }],
  tags: ["transfers"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: z.object({
        expectedRevision: revisionSchema,
        flowId: externalIdSchema,
        transfers: z.array(batchItemSchema.openapi(transferRequirements)).min(1).max(1000),
      }) } },
    },
  },
  responses: {
    201: {
      description: "The occurrences were recorded or the accepted command was replayed.",
      content: { "application/json": { schema: revisionResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The flow occurrences are invalid."),
    403: errorResponse("The user cannot edit this household."),
    404: errorResponse("The flow or an account was not found."),
    409: errorResponse("The command is stale or conflicts with a recorded command."),
  },
});

const recordTransferRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/transfers",
  operationId: "recordHouseholdTransfer",
  description: "Record a transfer and atomically derive the resulting account balance observations.",
  security: [{ sessionCookie: [] }],
  tags: ["transfers"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: transferCommandSchema.refine(
            (transfer) => transfer.fromAccountId != null
              || transfer.toAccountId != null,
            { message: "A transfer needs an account endpoint" },
          ).refine(
            (transfer) => transfer.fromAccountId !== transfer.toAccountId,
            { message: "Transfer endpoints must differ" },
          ).openapi(transferRequirements),
        },
      },
    },
  },
  responses: {
    201: {
      description: "The transfer was recorded or its accepted result was replayed.",
      content: {
        "application/json": {
          schema: z.object({
            revision: positiveVersionSchema,
            transferId: externalIdSchema,
          }),
        },
      },
    },
    ...householdWriteErrors,
    404: errorResponse("An account is unavailable on the transfer date."),
  },
});

const listBalancesRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/balances",
  operationId: "listHouseholdBalances",
  description: "List the current, correction-aware balance observations for an authorized household.",
  security: [{ sessionCookie: [] }],
  tags: ["balances"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Current balance observations and the household revision they represent.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.balances,
        },
      },
    },
    ...householdReadErrors,
  },
});

const balanceHistoryRoute = (method: "put" | "patch") => createRoute({
  method,
  path: "/api/v1/households/{householdId}/balance-history",
  operationId: method === "put" ? "replaceHouseholdBalanceHistory" : "mergeHouseholdBalanceHistory",
  description: method === "put"
    ? "Replace current balance observations using immutable corrections and void records."
    : "Merge observations by account and date in one revision. Omitted balances are unchanged.",
  security: [{ sessionCookie: [] }],
  tags: ["balances"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            balances: z.array(balanceRecordSchema.extend({ recordId: historyRecordId })).max(100_000),
            expectedRevision: revisionSchema,
            importId: historyImportId,
          }).superRefine((history, context) => {
            const keys = new Set<string>();
            const recordIds = new Set<string>();
            for (const balance of history.balances) {
              const key = `${balance.accountId}\0${balance.date}`;
              if (keys.has(key)) {
                context.addIssue({
                  code: "custom",
                  message: "Balance account and date pairs must be unique",
                });
              }
              if (recordIds.has(balance.recordId)) {
                context.addIssue({
                  code: "custom",
                  message: "Balance record IDs must be unique",
                });
              }
              keys.add(key);
              recordIds.add(balance.recordId);
            }
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: method === "put" ? "The history was replaced or its accepted result was replayed." : "The history was merged or replayed.",
      content: { "application/json": { schema: historyCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("An account is unavailable on an observation date."),
  },
});

const recordBalanceRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/accounts/{accountId}/balances/{date}",
  operationId: "recordHouseholdAccountBalance",
  description: "Append a balance observation or an immutable correction to the current observation for an account and date.",
  security: [{ sessionCookie: [] }],
  tags: ["balances"],
  request: {
    params: householdPathSchema.extend({
      accountId: externalIdSchema.meta({
        param: { in: "path", name: "accountId" },
      }),
      date: dateSchema.meta({ param: { in: "path", name: "date" } }),
    }),
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            balance: balanceRecordSchema.shape.balance,
            expectedRevision: revisionSchema,
            recordId: historyRecordId,
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "The balance was recorded or its accepted result was replayed.",
      content: { "application/json": { schema: balanceCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("The account is unavailable on the observation date."),
  },
});

const voidBalanceRoute = createRoute({
  method: "delete",
  path: "/api/v1/households/{householdId}/accounts/{accountId}/balances/{date}",
  operationId: "voidHouseholdAccountBalance",
  description: "Append an immutable void correction for the current account balance observation on a date.",
  security: [{ sessionCookie: [] }],
  tags: ["balances"],
  request: {
    params: householdPathSchema.extend({
      accountId: externalIdSchema.meta({
        param: { in: "path", name: "accountId" },
      }),
      date: dateSchema.meta({ param: { in: "path", name: "date" } }),
    }),
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            expectedRevision: revisionSchema,
            recordId: historyRecordId,
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The balance was voided or its accepted result was replayed.",
      content: { "application/json": { schema: balanceCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("The balance observation was not found."),
  },
});

const voidAccountBalanceHistoryRoute = createRoute({
  method: "delete",
  path: "/api/v1/households/{householdId}/accounts/{accountId}/balances",
  operationId: "voidHouseholdAccountBalanceHistory",
  description: "Atomically append immutable void corrections for every current balance observation on an account.",
  security: [{ sessionCookie: [] }],
  tags: ["balances"],
  request: {
    params: householdPathSchema.extend({
      accountId: externalIdSchema.meta({
        param: { in: "path", name: "accountId" },
      }),
    }),
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            expectedRevision: revisionSchema,
            recordId: uuidSchema.describe("Use a fresh UUID for each balance history deletion."),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The account balance history was voided or its accepted result was replayed.",
      content: { "application/json": { schema: balanceCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("The account was not found."),
  },
});

function errorResponse(description: string) {
  return {
    description,
    content: { "application/json": { schema: errorSchema } },
  };
}

const listPlanningRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/planning",
  operationId: "listHouseholdPlanning",
  description: "Read commitments, decisions, planning checklists, reserve versions, forecast assumptions, and spending baselines at a single household revision.",
  security: [{ sessionCookie: [] }],
  tags: ["planning"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "The household's saved planning records.",
      content: { "application/json": { schema: householdProjectionSchema.shape.planning } },
    },
    ...requestErrors,
    400: errorResponse("The household identifier is invalid."),
    403: errorResponse("The user cannot read this household."),
    404: errorResponse("The household state was not found."),
  },
});

const savePlanningRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/planning",
  operationId: "saveHouseholdPlanning",
  description: "Write future cash flows, checklists, reserve versions, forecast assumption sets, and spending baselines in one household transaction.",
  security: [{ sessionCookie: [] }],
  tags: ["planning"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      content: { "application/json": { schema: savePlanningSchema.refine(
        ({ expectedRevision: _, ...sections }) => Object.values(sections).some(value => value !== undefined),
        { message: "There is no planning data to save" },
      ).openapi({
        anyOf: Object.keys(savePlanningSchema.shape)
          .filter(field => field !== "expectedRevision")
          .map(field => ({ required: [field] })),
      }) } },
      required: true,
    },
  },
  responses: {
    200: {
      description: "The planning data was saved or the recorded result was replayed.",
      content: { "application/json": { schema: revisionResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The planning records or request are invalid."),
    403: errorResponse("The user cannot edit this household."),
    409: errorResponse("The command is stale or conflicts with a recorded command."),
    413: errorResponse("The request exceeds the planning request size limit."),
  },
});

const archiveHouseholdRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/archives",
  operationId: "archiveHousehold",
  description: "Archive the active household and create an empty replacement for the owner.",
  security: [{ sessionCookie: [] }],
  tags: ["households"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: { "application/json": { schema: z.object({
        expectedRevision: revisionSchema,
        replacementId: uuidSchema,
      }) } },
    },
  },
  responses: {
    201: {
      description: "The replacement household or the previously accepted result.",
      content: { "application/json": { schema: householdCommandResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The archive request is invalid."),
    403: errorResponse("The user is not the household owner."),
    404: errorResponse("The active household was not found."),
    409: errorResponse("The request conflicts with another household change."),
  },
});

const householdRestoreSchema = z.object({
  expectedRevision: revisionSchema,
  replacementId: uuidSchema,
  data: z.strictObject({
    positions: z.array(PositionSchema).max(1000).optional(),
    members: z.array(householdPersonSchema).min(1).max(100),
    relationships: z.array(HouseholdRelationshipSchema).max(1000).optional(),
    accounts: z.array(accountSchema.omit({ version: true, linkedAccountId: true }).extend({
      linkedAccountId: externalIdSchema.optional(),
    })).max(1000),
    balances: z.array(balanceRecordSchema.omit({ recordId: true })).max(4000),
    income: z.array(incomeRecordSchema.omit({ recordId: true })).max(4000),
    capitalFlows: z.array(capitalFlowRecordSchema.omit({ recordId: true })).max(4000),
    salary: z.array(salaryHistoryRecordSchema).max(4000),
    transfers: z.array(transferInputSchema.openapi(transferRequirements)).max(4000),
    recurringFlows: z.array(recurringFlowDefinitionBaseSchema.omit({ conversion: true }).extend({
      flowId: externalIdSchema,
      conversion: z.object({
        feeAmount: z.number().nonnegative().optional(),
        provider: recurringFlowConversionSchema.shape.provider,
        receivedAmount: recurringFlowConversionSchema.shape.received.shape.amount,
        receivedCurrency: CurrencySchema,
      }).optional(),
    })).max(1000),
    settings: householdSettingsSchema.omit({ version: true }),
    planning: householdPlanningSchema.omit({ revision: true }),
    hmrcObservations: z.array(hmrcObservationSchema).max(1000),
    hmrcLabels: z.array(hmrcLabelSchema).max(1000),
  }),
});

const restoreHouseholdRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/restores",
  operationId: "restoreHousehold",
  description: "Restore validated backup records into a replacement household and archive the previous household atomically.",
  tags: ["households"],
  security: [{ sessionCookie: [] }],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: { required: true, content: { "application/json": { schema: householdRestoreSchema } } },
  },
  responses: {
    201: {
      description: "The replacement household or the previously accepted result.",
      content: { "application/json": { schema: householdCommandResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The backup contains invalid or unsupported data."),
    403: errorResponse("The user is not the household owner."),
    404: errorResponse("The active household or a referenced record was not found."),
    409: errorResponse("The request conflicts with another household change."),
    413: errorResponse("The restore exceeds the allowed request size."),
  },
});

const listHouseholdsRoute = createRoute({
  method: "get",
  path: "/api/v1/households",
  operationId: "listHouseholds",
  description: "List the households for which the authenticated user has an active membership.",
  security: [{ sessionCookie: [] }],
  tags: ["households"],
  responses: {
    200: {
      description: "Households available to the authenticated user.",
      content: {
        "application/json": {
          schema: householdListSchema,
        },
      },
    },
    ...requestErrors,
  },
});

const createHouseholdRoute = createRoute({
  method: "post",
  path: "/api/v1/households",
  operationId: "createHousehold",
  description: "Create a founder-owned household with an idempotent command.",
  security: [{ sessionCookie: [] }],
  tags: ["households"],
  request: {
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            householdId: uuidSchema,
            name: z.string().trim().min(1).max(120),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "The founder household was created or its recorded result was replayed.",
      content: { "application/json": { schema: householdCommandResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The command is invalid."),
    409: errorResponse("The command conflicts with a recorded command or household."),
  },
});

const listAccountsRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/accounts",
  operationId: "listHouseholdAccounts",
  description: "List the current accounts in a household visible to the authenticated member.",
  security: [{ sessionCookie: [] }],
  tags: ["accounts"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "Current account plans for a household revision.",
      content: {
        "application/json": {
          schema: householdProjectionSchema.shape.accounts,
        },
      },
    },
    ...householdReadErrors,
  },
});

const positionRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/positions",
  operationId: "saveHouseholdPosition",
  description: "Save a loan or equity allocation, or remove it from current projections.",
  security: [{ sessionCookie: [] }],
  tags: ["households"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({ expectedRevision: revisionSchema, change: PositionChangeSchema }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Saved household position.",
      content: { "application/json": { schema: revisionResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("Invalid position."),
    403: errorResponse("Household write access is required."),
    409: errorResponse("Household revision changed."),
  },
});

const householdProjectionRoute = createRoute({
  method: "get",
  path: "/api/v1/households/{householdId}/projection",
  operationId: "getHouseholdProjection",
  description: "Read the finance application data for a household at one consistent revision.",
  security: [{ sessionCookie: [] }],
  tags: ["households"],
  request: { params: householdPathSchema },
  responses: {
    200: {
      description: "All sections read from the same database snapshot.",
      content: { "application/json": { schema: householdProjectionSchema } },
    },
    ...householdReadErrors,
  },
});

const createAccountBodySchema = z.object({
  accountId: externalIdSchema,
  assetType: assetTypeSchema,
  currency: CurrencySchema,
  expectedAnnualReturn: annualReturnSchema.optional(),
  expectedRevision: revisionSchema,
  linkedAccountId: externalIdSchema.optional(),
  taxWrapper: AccountWrapperSchema.nullish(),
  propertyProfile: PropertyProfileSchema.nullish(),
  liquidity: liquiditySchema,
  mortgageTerms: mortgageTermsSchema.optional(),
  name: z.string().trim().min(1).max(200),
  openedOn: dateSchema,
  ownership: accountOwnershipSchema.optional(),
  provider: z.string().trim().min(1).max(200),
});

const createAccountRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/accounts",
  operationId: "createHouseholdAccount",
  description: "Create an account when the supplied household revision is current.",
  security: [{ sessionCookie: [] }],
  tags: ["accounts"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: createAccountBodySchema,
        },
      },
    },
  },
  responses: {
    201: {
      description: "The account was created or its recorded result was replayed.",
      content: { "application/json": { schema: accountCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("The linked account was not found in this household."),
  },
});

const createAccountWithOpeningBalanceRoute = createRoute({
  ...createAccountRoute,
  path: "/api/v1/households/{householdId}/accounts/with-opening-balance",
  operationId: "createHouseholdAccountWithOpeningBalance",
  description: "Create an account and record its opening balance in one household revision.",
  request: {
    ...createAccountRoute.request,
    body: {
      ...createAccountRoute.request.body,
      content: {
        "application/json": {
          schema: createAccountBodySchema.extend({
            openingBalance: balanceRecordSchema.shape.balance,
          }),
        },
      },
    },
  },
});

const importAccountHistoryRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/accounts/{accountId}/history",
  operationId: "importAccountHistory",
  description: "Import balance and capital flow history for one account in a single household revision.",
  security: [{ sessionCookie: [] }],
  tags: ["accounts"],
  request: {
    params: householdPathSchema.extend({
      accountId: externalIdSchema.meta({ param: { in: "path", name: "accountId" } }),
    }),
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            expectedRevision: revisionSchema,
            balances: z.array(balanceRecordSchema.pick({ date: true, balance: true })).max(10_000),
            capitalFlows: z.array(capitalFlowRecordSchema.pick({ date: true, amount: true })).max(10_000),
            capitalFlowKind: capitalFlowKindSchema,
            replaceCapitalFlows: z.boolean(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The history was imported or its accepted result was replayed.",
      content: { "application/json": { schema: revisionResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("The account is unavailable on an imported date."),
    413: errorResponse("The request exceeds the import size limit."),
  },
});

const updateAccountAssumptionsRoute = createRoute({
  method: "patch",
  path: "/api/v1/households/{householdId}/accounts/{accountId}/assumptions",
  operationId: "updateHouseholdAccountAssumptions",
  description: "Update an account's planning assumptions at the current household revision.",
  security: [{ sessionCookie: [] }],
  tags: ["accounts"],
  request: {
    params: householdPathSchema.extend({
      accountId: externalIdSchema.meta({
        param: { in: "path", name: "accountId" },
      }),
    }),
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            expectedRevision: revisionSchema,
            expectedAnnualReturn: annualReturnSchema.optional(),
            linkedAccountId: externalIdSchema.nullable().optional(),
            taxWrapper: AccountWrapperSchema.nullish(),
    propertyProfile: PropertyProfileSchema.nullish(),
            liquidity: liquiditySchema.optional(),
            mortgageTerms: mortgageTermsSchema.optional(),
            ownership: accountOwnershipSchema.optional(),
            returnChange: z.object({
              effectiveFrom: dateSchema,
              rate: annualReturnSchema,
            }).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The assumptions were updated or the recorded result was replayed.",
      content: { "application/json": { schema: accountCommandResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("The account was not found."),
  },
});

const saveHouseholdRelationshipRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/relationships",
  operationId: "saveHouseholdRelationship",
  description: "Set or clear a relationship between two planning members without changing household access.",
  security: [{ sessionCookie: [] }],
  tags: ["households"],
  request: {
    params: householdPathSchema,
    headers: commandHeadersSchema,
    body: { required: true, content: { "application/json": {
      schema: SetHouseholdRelationshipSchema.safeExtend({ expectedRevision: revisionSchema }),
    } } },
  },
  responses: {
    200: {
      description: "The relationship was updated or the recorded result was replayed.",
      content: { "application/json": { schema: revisionResultSchema } },
    },
    ...householdWriteErrors,
    404: errorResponse("A household person was not found."),
  },
});

const saveHouseholdPersonRoute = createRoute({
  method: "put",
  path: "/api/v1/households/{householdId}/planning-members/{memberId}",
  operationId: "saveHouseholdPerson",
  description: "Create or rename a planning person without changing household access.",
  security: [{ sessionCookie: [] }],
  tags: ["accounts"],
  request: {
    params: householdPathSchema.extend({
      memberId: externalIdSchema.meta({ param: { in: "path", name: "memberId" } }),
    }),
    headers: commandHeadersSchema,
    body: { required: true, content: { "application/json": { schema: z.object({
      action: z.enum(["create", "rename"]),
      displayName: householdPersonSchema.shape.displayName,
      birthMonth: householdPersonSchema.shape.birthMonth.nullable(),
      statePension: householdPersonSchema.shape.statePension.nullable(),
      defaultCashAccountId: householdPersonSchema.shape.defaultCashAccountId.nullable(),
      expectedRevision: revisionSchema,
    }) } } },
  },
  responses: {
    200: {
      description: "The person was renamed or the recorded result was replayed.",
      content: { "application/json": { schema: z.object({ memberId: externalIdSchema, revision: revisionSchema }) } },
    },
    201: {
      description: "The person was created or the recorded result was replayed.",
      content: { "application/json": { schema: z.object({ memberId: externalIdSchema, revision: revisionSchema }) } },
    },
    ...householdWriteErrors,
    404: errorResponse("The person was not found."),
  },
});

const closeAccountRoute = createRoute({
  method: "post",
  path: "/api/v1/households/{householdId}/accounts/{accountId}/close",
  operationId: "closeHouseholdAccount",
  description: "Atomically close an account, optionally transfer its positive balance, and record its closing balance.",
  security: [{ sessionCookie: [] }],
  tags: ["accounts"],
  request: {
    params: householdPathSchema.extend({
      accountId: externalIdSchema.meta({
        param: { in: "path", name: "accountId" },
      }),
    }),
    headers: commandHeadersSchema,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({
            closedOn: dateSchema,
            expectedRevision: revisionSchema,
            transferId: externalIdSchema,
            transferToAccountId: externalIdSchema.optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "The account was closed or its accepted result was replayed.",
      content: { "application/json": { schema: accountCommandResultSchema } },
    },
    ...requestErrors,
    400: errorResponse("The close command is invalid."),
    403: errorResponse("The user cannot edit this household."),
    404: errorResponse("The account or transfer destination was not found."),
    409: errorResponse("The command is stale or conflicts with a recorded command."),
  },
});

// Keep the digest input in its original order so retries of pre-deploy
// requests still match their stored receipts.
async function commandMetadata<Operation extends string>(
  operation: Operation,
  headers: z.output<typeof commandHeadersSchema>,
  value: unknown,
) {
  const bytes = new TextEncoder().encode(JSON.stringify({ operation, value }));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const requestSha256 = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0")).join("");
  return { operation, idempotencyKey: headers["idempotency-key"], requestSha256 };
}

export type ProjectApiDependencies = typeof defaults;

const defaults = {
  acceptHmrcImport,
  appendSalaryHistory,
  archiveHousehold,
  closeAccount,
  createAccount,
  createFounderHousehold: createFounderHouseholdCommand,
  createRecurringFlow,
  deleteRecurringFlow,
  importAccountHistory,
  listAccounts: loadHouseholdAccounts,
  listBalances: loadHouseholdBalances,
  listHouseholds: listAuthorizedHouseholds,
  loadCapitalFlowHistory: loadHouseholdCapitalFlowHistory,
  loadIncomeHistory: loadHouseholdIncomeHistory,
  loadHmrcEmployment: loadHouseholdHmrcEmployment,
  loadPlanning: loadHouseholdPlanning,
  savePosition,
  loadProjection: loadHouseholdProjection,
  loadSalaryHistory: loadHouseholdSalaryHistory,
  listRecurringFlows: loadHouseholdRecurringFlows,
  loadSettings: loadHouseholdSettings,
  listTransfers: loadHouseholdTransfers,
  recordBalance,
  recordTransfer,
  restoreHousehold,
  materializeFlow: materializeRecurringFlow,
  replaceBalanceHistory,
  replaceCapitalFlowHistory,
  replaceIncomeHistory,
  saveHouseholdPerson,
  saveHouseholdRelationship,
  savePlanning: saveHouseholdPlanning,
  updateAccountAssumptions,
  updateSettings: updateHouseholdSettings,
  voidAccountBalanceHistory,
  voidBalance,
  voidSalaryHistoryRecord,
};

export function registerProjectApiRoutes(
  app: RuntimeApp,
  replacements: Partial<ProjectApiDependencies> = {},
): void {
  const dependencies = { ...defaults, ...replacements };

  app.openapi(createRoute({
    method: "get",
    path: "/api/v1/funds/{isin}",
    operationId: "getFundMarket",
    description: "Read dated GBP unit prices and disclosed weights for a supported share class.",
    security: [{ sessionCookie: [] }],
    tags: ["planning"],
    request: { params: z.object({ isin: FundIsin }) },
    responses: {
      200: {
        description: "Latest available observations and independent refresh states.",
        content: { "application/json": { schema: z.object(FundMarketSchema.shape).openapi("FundMarketResponse") } },
      },
      400: errorResponse("Unsupported share class."),
      401: errorResponse("Authentication is required."),
      500: errorResponse("The request could not be completed."),
    },
  }), async context => {
    const { user } = requireAuthenticatedSession(context);
    const { isin } = context.req.valid("param");
    context.header("cache-control", "private, no-store");
    // Gate the database read too. Previously downloaded quotes survive token removal.
    if (!context.env.FUND_MARKET_USER_ID || user.id !== context.env.FUND_MARKET_USER_ID) {
      return context.json(FundMarketSchema.parse({
        isin, priceStatus: "unconfigured", holdingsStatus: "unconfigured",
        prices: [], weights: [], holdingsDate: null,
      }), 200);
    }
    return context.json(await fundMarket(context.var.db, isin, context.env), 200);
  });

  const disclosureRevision = z.string().length(64).nullable()
    .describe("Opaque version of the disclosure. A clear returns a new version. Only a never-saved disclosure has a null version.");
  const disclosure = {
    path: "/api/v1/funds/{isin}/personal-disclosure",
    security: [{ sessionCookie: [] }],
    tags: ["planning"],
  };
  const params = z.object({ isin: PersonalIsin });
  const errors = {
    ...requestErrors,
    400: errorResponse("Invalid fund or disclosure."),
  };
  app.openapi(
    createRoute({
      ...disclosure,
      method: "get",
      operationId: "getPersonalFundDisclosure",
      description: "Read the signed-in user's own imported holdings.",
      request: { params },
      responses: {
        200: {
          description: "Latest personal disclosure or null.",
          content: {
            "application/json": { schema: z.object({ snapshot: PersonalDisclosure.nullable(), revision: disclosureRevision }) },
          },
        },
        ...errors,
      },
    }),
    async (context) => {
      const { user } = requireAuthenticatedSession(context);
      const result = await readPersonalDisclosure(context.var.db, user.id, context.req.valid("param").isin);
      context.header("cache-control", "private, no-store");
      return context.json(result, 200);
    },
  );
  app.use(
    "/api/v1/funds/:isin/personal-disclosure",
    bodyLimit({
      maxSize: 4 * 1024 * 1024,
      onError: (context) =>
        context.json({ error: { code: "REQUEST_TOO_LARGE", message: "Disclosure too large." } }, 413),
    }),
  );
  app.openapi(
    createRoute({
      ...disclosure,
      method: "put",
      operationId: "replacePersonalFundDisclosure",
      description: "Replace the signed-in user's private disclosure or clear it with null.",
      request: {
        params,
        body: {
          required: true,
          content: {
            "application/json": {
              schema: z
                .object({
                  expectedRevision: disclosureRevision,
                  snapshot: PersonalDisclosure.nullable(),
                })
                .strict(),
            },
          },
        },
      },
      responses: {
        200: {
          description: "Disclosure updated.",
          content: {
            "application/json": { schema: z.object({ saved: z.boolean(), revision: disclosureRevision }) },
          },
        },
        ...errors,
        413: errorResponse("Disclosure too large."),
      },
    }),
    async (context) => {
      const { user } = requireAuthenticatedSession(context);
      const { expectedRevision, snapshot } = context.req.valid("json");
      const revision = await replacePersonalDisclosure(
        context.var.db,
        user.id,
        context.req.valid("param").isin,
        expectedRevision,
        snapshot,
      );
      context.header("cache-control", "private, no-store");
      return context.json({ saved: true, revision }, 200);
    },
  );

  const catalogue = {
    path: "/api/v1/fund-catalogue",
    security: [{ sessionCookie: [] }],
    tags: ["planning"],
  };
  app.openapi(createRoute({
    ...catalogue,
    method: "get",
    operationId: "getPersonalFundCatalogue",
    description: "Read the current user's private fund list and exposure preferences.",
    responses: {
      200: { description: "Private catalogue.", content: { "application/json": { schema: PersonalCatalogue } } },
      ...errors,
    },
  }), async context => {
    const { user } = requireAuthenticatedSession(context);
    context.header("cache-control", "private, no-store");
    return context.json(await readPersonalCatalogue(context.var.db, user.id), 200);
  });
  app.use(catalogue.path, bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: context => context.json({ error: { code: "REQUEST_TOO_LARGE", message: "Catalogue too large." } }, 413),
  }));
  app.openapi(createRoute({
    ...catalogue,
    method: "put",
    operationId: "savePersonalFundCatalogue",
    description: "Replace private reference data and allocations at the supplied revision.",
    request: { body: { required: true, content: { "application/json": { schema: PersonalCatalogue } } } },
    responses: {
      200: { description: "Updated revision.", content: { "application/json": { schema: z.object({ revision: PersonalCatalogue.shape.revision }) } } },
      ...errors,
      413: errorResponse("Catalogue too large."),
    },
  }), async context => {
    const { user } = requireAuthenticatedSession(context);
    context.header("cache-control", "private, no-store");
    return context.json(await savePersonalCatalogue(context.var.db, user.id, context.req.valid("json")), 200);
  });
  app.openapi(listPlanningRoute, async (context) => {
    const { householdId } = context.req.valid("param");
    const session = requireAuthenticatedSession(context);
    const result = await dependencies.loadPlanning(context.var.db, householdId, session.user.id);
    context.header("cache-control", "private, no-store");
    return context.json(result, 200);
  });

  app.use("/api/v1/households/:householdId/planning", bodyLimit({
    maxSize: 4 * 1024 * 1024,
    onError: (context) => context.json({
      error: { code: "REQUEST_TOO_LARGE", message: "The planning request is too large." },
    }, 413),
  }));
  app.openapi(savePlanningRoute, async (context) => {
    const { householdId } = context.req.valid("param");
    const session = requireAuthenticatedSession(context);
    const body = context.req.valid("json");
    const headers = context.req.valid("header");
    const operation = "planning.save";
    const result = await dependencies.savePlanning(context.var.db, householdId, session.user.id, {
      ...body,
      ...await commandMetadata(operation, headers, body),
    });
    return context.json({ revision: result.revision }, 200);
  });

  app.openapi(archiveHouseholdRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const operation = "household.archive";
    const result = await dependencies.archiveHousehold(context.var.db, householdId, session.user.id, {
      ...body,
      ...await commandMetadata(operation, headers, { householdId, ...body }),
    });
    return context.json(result, 201);
  });

  app.use("/api/v1/households/:householdId/restores", bodyLimit({
    maxSize: 4 * 1024 * 1024,
    onError: (context) => context.json({
      error: { code: "REQUEST_TOO_LARGE", message: "The backup is too large to restore in the app." },
    }, 413),
  }));
  app.openapi(restoreHouseholdRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const operation = "household.restore";
    const result = await dependencies.restoreHousehold(context.var.db, householdId, session.user.id, {
      ...body,
      ...await commandMetadata(operation, headers, { householdId, ...body }),
    });
    return context.json(result, 201);
  });

  app.openapi(listHouseholdsRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const households = await dependencies.listHouseholds(
      context.var.db,
      session.user.id,
    );
    return context.json({ households }, 200);
  });

  app.openapi(createHouseholdRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const body = context.req.valid("json");
    const headers = context.req.valid("header");
    const result = await dependencies.createFounderHousehold(
      context.var.db,
      session.user.id,
      {
        householdId: body.householdId,
        name: body.name,
        ...await commandMetadata("household.create", headers, body),
      },
    );
    return context.json({
      householdId: result.householdId,
      revision: result.revision,
    }, 201);
  });

  app.openapi(positionRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const body = context.req.valid("json");
    const operation = "position.save";
    const result = await dependencies.savePosition(
      context.var.db,
      context.req.valid("param").householdId,
      session.user.id,
      {
        ...body,
        ...await commandMetadata(operation, context.req.valid("header"), body),
      },
    );
    return context.json({ revision: result.revision }, 200);
  });

  app.openapi(householdProjectionRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.loadProjection(context.var.db, householdId, session.user.id);
    context.header("cache-control", "private, no-store");
    return context.json(householdProjectionSchema.parse(result), 200);
  });

  app.openapi(listAccountsRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.listAccounts(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json({
      ...result,
      accounts: result.accounts.map((account) => accountSchema.parse(account)),
    }, 200);
  });

  async function createHouseholdAccount(
    db: Parameters<typeof createAccount>[0],
    householdId: string,
    actorUserId: string,
    headers: z.output<typeof commandHeadersSchema>,
    body: z.output<typeof createAccountBodySchema> & { openingBalance?: number },
  ) {
    const operation = "account.create";
    const { accountId, revision } = await dependencies.createAccount(db, householdId, actorUserId, {
      ...body,
      ...await commandMetadata(operation, headers, body),
    });
    return { accountId, revision };
  }

  app.openapi(createAccountRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    return context.json(await createHouseholdAccount(
      context.var.db, householdId, session.user.id, headers, body,
    ), 201);
  });

  app.openapi(createAccountWithOpeningBalanceRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    return context.json(await createHouseholdAccount(
      context.var.db, householdId, session.user.id, headers, body,
    ), 201);
  });

  app.use("/api/v1/households/:householdId/accounts/:accountId/history", bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (context) => context.json({
      error: { code: "REQUEST_TOO_LARGE", message: "The account history import is too large." },
    }, 413),
  }));
  app.openapi(importAccountHistoryRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { accountId, householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const operation = "account_history.import";
    const result = await dependencies.importAccountHistory(context.var.db, householdId, session.user.id, {
      ...body,
      accountId,
      ...await commandMetadata(operation, headers, { accountId, ...body }),
    });
    return context.json({ revision: result.revision }, 200);
  });

  app.openapi(updateAccountAssumptionsRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { accountId, householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const operation = "account_assumptions.update";
    const result = await dependencies.updateAccountAssumptions(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        accountId,
        ...await commandMetadata(operation, headers, { accountId, ...body }),
      },
    );
    return context.json({
      accountId: result.accountId,
      revision: result.revision,
    }, 200);
  });

  app.openapi(saveHouseholdRelationshipRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const operation = "household_relationship.set";
    const result = await dependencies.saveHouseholdRelationship(context.var.db, householdId, session.user.id, {
      ...body,
      ...await commandMetadata(operation, headers, body),
    });
    return context.json({ revision: result.revision }, 200);
  });

  app.openapi(saveHouseholdPersonRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId, memberId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const { action, ...body } = context.req.valid("json");
    const operation = action === "create" ? "household_person.create" : "household_person.rename";
    const result = await dependencies.saveHouseholdPerson(context.var.db, householdId, session.user.id, {
      ...body,
      memberId,
      ...await commandMetadata(operation, headers, { memberId, ...body }),
    });
    return context.json({ memberId: result.memberId, revision: result.revision }, action === "create" ? 201 : 200);
  });

  app.openapi(closeAccountRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { accountId, householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.closeAccount(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        accountId,
        ...await commandMetadata("account.close", headers, { accountId, ...body }),
      },
    );
    return context.json({
      accountId: result.accountId,
      revision: result.revision,
    }, 200);
  });

  app.openapi(listBalancesRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.listBalances(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json(result, 200);
  });

  for (const method of ["put", "patch"] as const) {
    const operation = method === "put" ? "balance_history.replace" : "balance_history.merge";
    app.openapi(balanceHistoryRoute(method), async (context) => {
      const session = requireAuthenticatedSession(context);
      const { householdId } = context.req.valid("param");
      const headers = context.req.valid("header");
      const body = context.req.valid("json");
      const result = await dependencies.replaceBalanceHistory(
        context.var.db,
        householdId,
        session.user.id,
        {
          ...body,
          ...await commandMetadata(operation, headers, body),
        },
      );
      return context.json({
        importId: result.importId,
        revision: result.revision,
      }, 200);
    });
  }

  app.openapi(recordBalanceRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { accountId, date, householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const digestInput = { accountId, date, ...body };
    const result = await dependencies.recordBalance(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        accountId,
        date,
        ...await commandMetadata("balance.record", headers, digestInput),
      },
    );
    return context.json({
      recordId: result.recordId,
      revision: result.revision,
    }, 201);
  });

  app.openapi(voidBalanceRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { accountId, date, householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const digestInput = { accountId, date, ...body };
    const result = await dependencies.voidBalance(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        accountId,
        date,
        ...await commandMetadata("balance.void", headers, digestInput),
      },
    );
    return context.json({
      recordId: result.recordId,
      revision: result.revision,
    }, 200);
  });

  app.openapi(voidAccountBalanceHistoryRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { accountId, householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.voidAccountBalanceHistory(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        accountId,
        ...await commandMetadata("balance_history.void", headers, { accountId, ...body }),
      },
    );
    return context.json({
      recordId: result.recordId,
      revision: result.revision,
    }, 200);
  });

  app.openapi(getHouseholdSettingsRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.loadSettings(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json(result, 200);
  });

  app.openapi(updateHouseholdSettingsRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.updateSettings(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        ...await commandMetadata("household_settings.update", headers, body),
      },
    );
    return context.json({
      revision: result.revision,
      version: result.version,
    }, 200);
  });

  app.openapi(listTransfersRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.listTransfers(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json({
      ...result,
      transfers: result.transfers.map((transfer) =>
        transferSchema.parse(transfer)),
    }, 200);
  });

  app.openapi(materializeFlowRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const operation = "transfer.materialize";
    const result = await dependencies.materializeFlow(context.var.db, householdId, session.user.id, {
      ...body,
      ...await commandMetadata(operation, headers, body),
    });
    return context.json({ revision: result.revision }, 201);
  });

  app.openapi(recordTransferRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.recordTransfer(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        ...await commandMetadata("transfer.record", headers, body),
      },
    );
    return context.json({
      revision: result.revision,
      transferId: result.transferId,
    }, 201);
  });

  app.openapi(getIncomeHistoryRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.loadIncomeHistory(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json({
      ...result,
      income: result.income.map((row) => incomeRecordSchema.parse(row)),
    }, 200);
  });

  app.openapi(replaceIncomeHistoryRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.replaceIncomeHistory(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        ...await commandMetadata("income_history.replace", headers, body),
      },
    );
    return context.json({
      importId: result.importId,
      revision: result.revision,
    }, 200);
  });

  app.openapi(getCapitalFlowHistoryRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.loadCapitalFlowHistory(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json({
      ...result,
      flows: result.flows.map((flow) => capitalFlowRecordSchema.parse(flow)),
    }, 200);
  });

  app.openapi(replaceCapitalFlowHistoryRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.replaceCapitalFlowHistory(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        ...await commandMetadata("capital_flow_history.replace", headers, body),
      },
    );
    return context.json({
      importId: result.importId,
      revision: result.revision,
    }, 200);
  });

  app.openapi(getSalaryHistoryRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.loadSalaryHistory(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json({
      ...result,
      records: result.records.map((record) =>
        salaryHistoryRecordSchema.parse(record)),
    }, 200);
  });

  app.openapi(appendSalaryHistoryRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.appendSalaryHistory(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        ...await commandMetadata("salary_history.append", headers, body),
      },
    );
    return context.json({
      batchId: result.batchId,
      revision: result.revision,
    }, 201);
  });

  app.openapi(voidSalaryHistoryRecordRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId, recordId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.voidSalaryHistoryRecord(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        recordId,
        ...await commandMetadata("salary_history.void", headers, { recordId, ...body }),
      },
    );
    return context.json({
      batchId: result.batchId,
      revision: result.revision,
    }, 200);
  });

  app.openapi(getHmrcEmploymentRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.loadHmrcEmployment(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json({
      ...result,
      labels: result.labels.map((label) => hmrcLabelSchema.parse(label)),
      observations: result.observations.map((observation) =>
        hmrcObservationSchema.parse(observation)),
    }, 200);
  });

  app.openapi(acceptHmrcImportRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.acceptHmrcImport(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...body,
        ...await commandMetadata("hmrc_import.accept", headers, body),
      },
    );
    return context.json({
      batchId: result.batchId,
      revision: result.revision,
    }, 201);
  });

  app.openapi(listRecurringFlowsRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const result = await dependencies.listRecurringFlows(
      context.var.db,
      householdId,
      session.user.id,
    );
    return context.json({
      ...result,
      recurringFlows: result.recurringFlows.map((flow) =>
        recurringFlowSchema.parse(flow)),
    }, 200);
  });

  app.openapi(createRecurringFlowRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const { conversion, ...definition } = body;
    const result = await dependencies.createRecurringFlow(
      context.var.db,
      householdId,
      session.user.id,
      {
        ...definition,
        ...(conversion == null
          ? {}
          : {
              conversion: {
                ...(conversion.fee == null
                  ? {}
                  : { feeAmount: conversion.fee.amount }),
                provider: conversion.provider,
                receivedAmount: conversion.received.amount,
                receivedCurrency: conversion.received.currency,
              },
            }),
        ...await commandMetadata("recurring_flow.create", headers, body),
      },
    );
    return context.json({
      flowId: result.flowId,
      revision: result.revision,
      version: result.version,
    }, 201);
  });

  app.openapi(deleteRecurringFlowRoute, async (context) => {
    const session = requireAuthenticatedSession(context);
    const { flowId, householdId } = context.req.valid("param");
    const headers = context.req.valid("header");
    const body = context.req.valid("json");
    const result = await dependencies.deleteRecurringFlow(
      context.var.db,
      householdId,
      session.user.id,
      {
        expectedRevision: body.expectedRevision,
        flowId,
        ...await commandMetadata("recurring_flow.delete", headers, { flowId, ...body }),
      },
    );
    return context.json({
      flowId: result.flowId,
      revision: result.revision,
      version: result.version,
    }, 200);
  });
}
