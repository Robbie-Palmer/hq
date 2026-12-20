"use client";

import { useState } from "react";
import {
  type Currency,
  CurrencySchema,
} from "@/app/_projects/personal-finance-app/domain";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAssetTracker } from "./asset-tracker-provider";
import { selectAssetTrackerFields } from "./asset-tracker-selectors";
import { HistoricalCurrencyDisclosure } from "./historical-currency-disclosure";
import { NetWorthChart } from "./net-worth-chart";

const selectNetWorthHistory = selectAssetTrackerFields(
  "netWorthDataByCurrency",
  "baseCurrency",
);

export function NetWorthHistory() {
  const { netWorthDataByCurrency, baseCurrency } = useAssetTracker(
    selectNetWorthHistory,
  );
  const [selectedCurrency, setSelectedCurrency] = useState<Currency | null>(
    null,
  );
  const currencies = CurrencySchema.options.filter((currency) =>
    netWorthDataByCurrency[currency].some(({ total }) => total != null),
  );
  const defaultCurrency = currencies.includes(baseCurrency)
    ? baseCurrency
    : (currencies[0] ?? baseCurrency);
  const currency =
    selectedCurrency && currencies.includes(selectedCurrency)
      ? selectedCurrency
      : defaultCurrency;
  const data = netWorthDataByCurrency[currency];
  return (
    <div className="space-y-3">
      <NetWorthChart
        key={currency}
        data={data}
        currency={currency}
        baseCurrencyData={netWorthDataByCurrency[baseCurrency]}
        householdBaseCurrency={baseCurrency}
        currencyControl={
          currencies.length > 0 ? (
            <Select
              disabled={currencies.length === 1}
              value={currency}
              onValueChange={(value) =>
                setSelectedCurrency(CurrencySchema.parse(value))
              }
            >
              <SelectTrigger
                className="w-24"
                aria-label="Historical target currency"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {currencies.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : undefined
        }
      />
      <HistoricalCurrencyDisclosure data={data} currency={currency} />
    </div>
  );
}
