import {
  ForecastAssumptionSchema,
  ForecastAssumptionSetSchema,
  SpendingBaselineSchema,
} from "personal-finance-contracts/forecast-inputs";
import { z } from "zod";
import { AccountIdSchema } from "./account";
import { OwnershipSchema } from "./household";

// Local workspaces and portable backups predate the API size limits. Keep
// their fields intact while retaining the shared date and amount refinements.
const text = z.string().trim().min(1);
const storedVersion = {
  id: text,
  seriesId: text,
  supersedesId: text.optional(),
  version: z.number().int().positive(),
  createdAt: z.iso.datetime({ offset: true }),
};
const storedSource = {
  ownership: OwnershipSchema,
  sourceNotes: text.optional(),
};
const storedAssumption = ForecastAssumptionSchema.safeExtend({
  ...storedSource,
  id: text,
  name: text,
  accountId: AccountIdSchema.optional(),
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("manual-take-home") }),
    z.object({ kind: z.literal("manual") }),
    z.object({
      kind: z.literal("tax-derived"),
      taxYear: text,
      calculationVersion: text,
      ruleDatasetVersion: text,
    }),
  ]),
});

export const StoredForecastAssumptionSetSchema =
  ForecastAssumptionSetSchema.safeExtend({
    ...storedVersion,
    name: text,
    assumptions: z.array(storedAssumption).default([]),
  });

export const StoredSpendingBaselineSchema = SpendingBaselineSchema.safeExtend({
  ...storedVersion,
  ...storedSource,
});
