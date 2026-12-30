import { z } from "zod";

const OwnershipShareSchema = z.object({
  memberId: z.string().trim().min(1).max(500),
  share: z
    .number()
    .max(1)
    .refine((share) => share > 0)
    .meta({ exclusiveMinimum: 0 }),
});

export const OwnershipSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("personal"),
    memberId: z.string().trim().min(1).max(500),
  }),
  z
    .object({
      kind: z.literal("shared"),
      shares: z.array(OwnershipShareSchema).min(2).max(100),
    })
    .superRefine(({ shares }, context) => {
      if (new Set(shares.map(({ memberId }) => memberId)).size !== shares.length) {
        context.addIssue({
          code: "custom",
          message: "Shared ownership must name each member once",
        });
      }
      const total = shares.reduce((sum, { share }) => sum + share, 0);
      if (Math.abs(total - 1) > 1e-6) {
        context.addIssue({
          code: "custom",
          message: "Shared ownership shares must total 100%",
        });
      }
    }),
]);
export type Ownership = z.infer<typeof OwnershipSchema>;
