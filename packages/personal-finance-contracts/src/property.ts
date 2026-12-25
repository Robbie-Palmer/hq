import { z } from "zod";

const amount = z.number().min(0).max(1_000_000_000);
const key = z.string().trim().min(1).max(500);
export const propertyUses = ["home", "rental", "second", "vacant"] as const;
export const PropertyPeriodSchema = z.object({
  date: z.iso.date().max(10),
  use: z.enum(propertyUses),
  rent: amount,
  vacancy: z.number().min(0).max(100),
  management: z.number().min(0).max(100),
  repairs: amount,
  insurance: amount,
});
export type PropertyPeriod = z.infer<typeof PropertyPeriodSchema>;
export const PropertyProfileSchema = z
  .object({
    country: z.string().trim().min(1).max(100),
    region: z.string().trim().max(100),
    purchasePrice: amount.min(0.01),
    allowableCosts: amount,
    receiptId: key.optional(),
    expenseId: key.optional(),
    history: z.array(PropertyPeriodSchema).min(1).max(300),
  })
  .refine((p) => p.history.every((h, i) => !i || (p.history[i - 1]?.date ?? "") < h.date), {
    message: "Enter property uses in date order, starting on acquisition.",
  });
export type PropertyProfile = z.infer<typeof PropertyProfileSchema>;

export const PropertyChangeSchema = PropertyPeriodSchema.extend({
  propertyId: key,
  use: z.enum([...propertyUses, "sell"]),
  saleFees: amount,
});
export type PropertyChange = z.infer<typeof PropertyChangeSchema>;
