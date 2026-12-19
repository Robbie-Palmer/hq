import { currencies } from "finance-money";
import { z } from "zod";

export const CurrencySchema = z.enum(currencies);
export type { Currency } from "finance-money";
