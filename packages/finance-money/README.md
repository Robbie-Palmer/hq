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

Run `mise //packages/finance-money:check` to typecheck and test the library.
Run `mise //packages/finance-tax-rules:check` and
`mise //packages/finance-tax-rules:test:fuzz` to exercise payroll calculations.
