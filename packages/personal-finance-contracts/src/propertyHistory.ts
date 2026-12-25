import { PropertyValueHistoryInputSchema } from "finance-housing-indices/browser";
import { z } from "zod";
const AccountIdSchema = z.string().min(1).max(500);

export const PropertyValueSelectionSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("automatic-index") }),
  z.object({
    mode: z.literal("recorded-value"),
    valuationId: z.string().min(1).max(500),
  }),
]);
export type PropertyValueSelection = z.infer<typeof PropertyValueSelectionSchema>;

export const SetPropertyValueSelectionInputSchema = z.object({
  accountId: AccountIdSchema,
  anchorValuationId: z.string().min(1).max(500),
  valueSelection: PropertyValueSelectionSchema,
});
export type SetPropertyValueSelectionInput = z.infer<typeof SetPropertyValueSelectionInputSchema>;

export const PropertyIndexHistoryDefinitionSchema = z
  .object({
    accountId: AccountIdSchema,
    datasetVersion: z.string().min(1).max(500),
    input: PropertyValueHistoryInputSchema,
    valueSelection: PropertyValueSelectionSchema.default({
      mode: "automatic-index",
    }),
  })
  .superRefine((definition, context) => {
    const selection = definition.valueSelection;
    if (!definition.input.recordedValuations.some(({ id }) => id === definition.input.anchorValuationId)) {
      context.addIssue({
        code: "custom",
        message: "The anchor valuation must be recorded in the history",
        path: ["input", "anchorValuationId"],
      });
    }
    if (
      selection.mode === "recorded-value" &&
      !definition.input.recordedValuations.some(({ id }) => id === selection.valuationId)
    ) {
      context.addIssue({
        code: "custom",
        message: "The selected property valuation must be recorded in the history",
        path: ["valueSelection", "valuationId"],
      });
    }
  });
export type PropertyIndexHistoryDefinition = z.infer<typeof PropertyIndexHistoryDefinitionSchema>;
