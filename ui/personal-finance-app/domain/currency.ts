import { currencies } from "finance-money";
import { CurrencyCodeSchema } from "iso-codes";
import type { Currency } from "personal-finance-contracts/currency";

export const SUPPORTED_CURRENCIES = currencies;

for (const currency of SUPPORTED_CURRENCIES) {
  CurrencyCodeSchema.parse(currency);
}

export {
  type Currency,
  CurrencySchema,
} from "personal-finance-contracts/currency";

export const DEFAULT_BASE_CURRENCY: Currency = "GBP";
