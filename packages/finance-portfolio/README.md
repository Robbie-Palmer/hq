# Portfolio modelling

The package takes dated balances, movements and explicit assumptions. It has no browser, database or network
dependency.

- `finance-portfolio` projects household statements and retirement funding, including access dates, taxes,
  work and State Pension income.
- `/ledger` reconciles movements against balances and settles funded withdrawals. Observed pay periods keep
  their real boundaries. The residual of a period with estimated deposits is uncertain.
- `/history` reconstructs account balances between observations and builds the expected path from the opening
  observation.
- `/returns` measures performance from valuations and dated flows.
- `/mortgage` owns payment dates, rate changes and amortisation.

Convert currencies and select the relevant owners before posting. Use one price basis per statement. In
household forecasts, transfers post both legs together. A debt balance is negative and principal paid
increases net worth on that account. The corresponding cash payment reduces the source balance.

Keep statutory rules, source data, spreadsheet mapping and persistence in their own packages. Pass their
results into the portfolio model.

Use [finance-money](../finance-money/README.md) for monetary arithmetic and settlement.
Run `mise //:finance:benchmark` to compare projection and retirement search timings.

## Testing

Prefer a hand-calculated journey through the public APIs, with a table for cases that change one assumption.
Assert the opening state, intermediate movements, closing balances and any shortfall. Keep focused tests for
boundaries such as a change of rate or the first month a pension is accessible.

### Property-based tests

Across finance-portfolio, finance-tax-rules and finance-imports, put generated checks in
`tests/*.property.test.ts`. Import `parameters` from `scripts/testing/financeProperties.ts`
and pass it to `fc.assert`. Use synthetic inputs and an independent calculation or an
invariant. Keep a named example for each real defect, especially at rounding boundaries.

- `mise //:finance:check` runs reference scenarios, type checks and 100 cases per property with a fixed seed.
- `FC_SEED=20261215 mise //:finance:test:fuzz` reproduces the PR run of 2,000 cases per property.
- `FC_RUNS=20000 mise //:finance:test:fuzz` runs the nightly sample with fresh random seeds.
  Use the individual package's `test:fuzz` task to narrow a run.

Fast-check shrinks failures and prints the counterexample, seed and path. On the same revision,
replace the seed and path below and select only the failed property by name.

```sh
FC_SEED=20261215 FC_PATH=0 mise //packages/finance-portfolio:test -- tests/household.property.test.ts -t 'closes a loan'
```

### Mutation testing

`mise //packages/finance-portfolio:test:mutation` runs Stryker against the shared ledger
and monthly household reconciliation. Nightly and manual runs require a score of at least 90%.
Inspect surviving changes in `reports/mutation/mutation.html` inside the package.
When consolidating tests, compare the individual mutations detected on the same source lines.
A higher score alone can hide a lost check.

#### Ledger mutation review

After moving monetary arithmetic to finance-money, nine of 255 ledger mutations survived.
The score covers ledger.ts and householdLedger.ts. Arithmetic inside finance-money has separate
tests. Revisit these assumptions if the input contracts change.

- Three date changes compare a full ISO date with a `YYYY-MM` cutoff. The left side of `<` or
  `>=` sorts the same way with or without the day, including within the cutoff month.
- The access check also rejects a missing date through the comparison with an ISO date.
  Keep the explicit null check so the rule is clear.
- Two ownership changes affect defensive checks. A successful lookup already identifies a share.
  A failed lookup would add zero to the cumulative share and allocate zero pennies either way.
- The finiteness check on the difference also passes for the sum at ordinary balance sizes.
  The next check still compares the difference.
- Two checks affect the tolerance on historical reconciliation. The calculation infers investment
  gains from the closing balance, then uses those gains to reconstruct that balance. Agreement can
  detect arithmetic drift but cannot independently verify the gain. Use a statement or an independently
  priced projection to check attribution.
