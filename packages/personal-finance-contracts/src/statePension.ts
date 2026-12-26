import { z } from "zod";

const annualAmount = z.number().nonnegative().max(9999999).multipleOf(0.01);

// No years means a fixed personal forecast. For earlier NI records, the
// personal accrued amount replaces the simple qualifying-years fraction.
export const SavedStatePensionSchema = z.object({
  startDate: z.iso.date().max(10),
  asOfDate: z.iso.date().max(10),
  source: z.string().trim().min(1).max(120),
  annualNet: annualAmount.min(0.01),
  qualifyingYears: z.number().int().min(0).max(60).meta({format:"int32"}).optional(),
  accruedNet: annualAmount.optional(),
}).strict().refine(f => f.accruedNet == null || f.qualifyingYears != null, {
  message: "Enter qualifying years with accrued pension income.",
});
export type SavedStatePension = z.infer<typeof SavedStatePensionSchema>;
