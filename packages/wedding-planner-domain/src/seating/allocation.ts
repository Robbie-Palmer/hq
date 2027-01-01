import { z } from "zod";

const seatSchema = z.object({
  index: z.int().nonnegative(),
  guest_id: z.string().optional(),
  accessible: z.boolean(),
  high_chair: z.boolean(),
  locked: z.boolean(),
});

export const tableAllocationSchema = z.object({
  status: z.enum(["optimal", "provisional"]),
  score: z.object({ earned: z.number(), possible: z.number() }),
  tables: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      capacity: z.int().positive().max(100),
      guest_ids: z.array(z.string()),
      fixed_guests: z.array(z.string()),
      seats: z.array(seatSchema),
      locked: z.boolean(),
    }),
  ),
  preferences_met: z.int().nonnegative(),
  preferences_total: z.int().nonnegative(),
  unmet_preferences: z.array(z.tuple([z.string(), z.string()])),
  unsatisfied_preferences: z.array(
    z.object({
      guest_ids: z.array(z.string()),
      description: z.string(),
      weight: z.number(),
    }),
  ),
  explanations: z.array(
    z.object({
      guest_id: z.string(),
      table_id: z.string(),
      seat_index: z.int().nonnegative(),
      factors: z.array(z.string()),
    }),
  ),
  warnings: z.array(z.string()).default([]),
});

export type TableAllocation = z.infer<typeof tableAllocationSchema>;
