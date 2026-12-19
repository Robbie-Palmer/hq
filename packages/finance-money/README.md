# Monetary arithmetic

Use `Money` while amounts may have different currencies. Addition and subtraction
require matching currencies. Convert explicitly using units of the target currency
per source unit. The caller selects the rate and valuation date.

```ts
import { Money } from "finance-money";

const proceeds = new Money("USD", "100.10").convert("GBP", "0.805");
const net = proceeds.minus(new Money("GBP", "1.70"));
net.amount.toString(); // "78.8805"
net.toMinorUnits(); // 7888
```

## Precision and payment boundaries

- Pass database decimal strings directly when available. The shared decimal.js
  constructor uses 40 significant digits. Once a number loses precision, converting
  it to a decimal cannot recover the missing digits.
- Keep fractions during valuation, interest accrual and forecasting. Settle a
  payment once. GBP, USD and EUR settle to two decimal places with ties away
  from zero. Adding another currency requires checking its minor unit scale.
- Use `minorUnits` for integer payroll and reconciliation inputs. It rejects
  unsafe integers. Use `applyBasisPoints` only when rounding to the nearest
  minor unit is appropriate. Explicit tax floors and allocation rules take priority.
- The household ledger works in a single base currency and price basis. Use
  `sumAmounts` and `scaleAmount` there. Use a Decimal chain for intermediate
  amounts that must retain precision through several operations.
- The existing API, chart data and projection rows use JavaScript numbers.
  Rates, time fractions and return solvers also use numbers. Keep Decimal and
  Money objects inside the domain and convert explicitly at those boundaries.

## Verification

Run `mise //:finance:check` and `mise //:finance:test:fuzz`. Run
`mise //:finance:benchmark` on an otherwise idle machine to compare changes
to the forecast engine. It reports median timings for five runs after warmup
using a fixed seed and synthetic households.

The library comparison replays the same postings at eight decimal places
using decimal.js, Dinero BigInt and integer reference sums. It excludes input
parsing. Only the production engine runs the full projections and retirement
search. Dinero is a development dependency of the benchmark.

## Retirement comparisons

The household projection has one monthly posting order and one set of ledger
checks. `projectHousehold` uses decimal arithmetic for money and returns
numeric rows for display. Use it for individual forecasts, selected trials and
withdrawal tax calculations. Payroll, mortgage terms, ownership and transfer
settlement keep their existing decimal or integer rules.

`simulateHousehold` and `householdFundingTest(plan, "simulation")` use native
number arithmetic for batches such as risk bands and heatmaps. A shortfall
within 0.0000001 of the half-penny funding boundary triggers a decimal replay.
The normal funding test confirms successful candidates in decimal. The earliest
retirement search checks both the candidate and its predecessor in decimal
and repeats the search in decimal if they disagree. Keep simulated rows out of
saved records.
