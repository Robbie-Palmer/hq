import { z } from "zod";

export const ACCOUNT_WRAPPERS = ["taxable", "isa", "lifetime-isa", "pension"] as const;
export const AccountWrapperSchema = z.enum(ACCOUNT_WRAPPERS);
export type AccountWrapper = z.infer<typeof AccountWrapperSchema>;

export function taxTreatmentWrapper(wrapper: AccountWrapper | undefined) {
  return wrapper === "lifetime-isa" ? "isa" : wrapper;
}
