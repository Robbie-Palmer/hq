import { currencies, Decimal } from "finance-money";
import { z } from "zod";

export const CurrencySchema = z.enum(currencies);
export type { Currency } from "finance-money";

// Binary multiplication can turn £0.29 into 28.999999999999996 pence.
// Validate the decimal input without rounding a fractional penny into range.
export const HmrcMoneySchema = z.number().nonnegative().refine((value) => {
  const pence = new Decimal(value).times(100);
  return pence.isInteger() && pence.lte(Number.MAX_SAFE_INTEGER);
}, "HMRC amounts must be safe numbers with no more than two decimal places").describe(
  "Amount in pounds, with at most two decimal places and a safe integer number of pence.",
);
