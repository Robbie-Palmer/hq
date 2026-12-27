# Finance imports

Use this package from Asset Tracker and from local TypeScript scripts. Reading, reviewing
and transforming files here has no database side effects.

## Inspect a balance export

Run from the workspace root with an absolute path. The command reports table numbers,
observation counts, issues and total checks. It omits names and amounts. A nonzero
exit means the file needs review or could not be read.

```sh
mise //packages/finance-imports:inspect -- "$HOME/Downloads/balances.csv"
```

## Write a one-off script

Save the example in `packages/finance-imports/local/review.ts`. The `local/` directory
is ignored by Git. Pass private inputs as file paths and keep them outside the repository.

```ts
import { balanceColumns, checkSheetTotals } from "finance-imports"
import { balanceFrame, op } from "finance-imports/frame"
import { readWorkbook } from "finance-imports/node"

const { layout } = await readWorkbook(process.argv[2]!)
const columns = balanceColumns(layout)
const totals = checkSheetTotals(layout, columns)
if (totals?.differences.length || totals?.ambiguous) throw Error("Review totals")
const frame = balanceFrame(layout, columns)
console.table(frame.groupby("index").rollup({ count: op.count() }).objects())
```

```sh
mise //packages/finance-imports:script -- local/review.ts "$HOME/Downloads/balances.xlsx"
```

Use `suggestLayout(layout.sheets, index)` to select another detected table. Indices
are zero-based. The browser adapter `readHistoryFile` in `finance-imports/browser`
uses the same layout and review functions. A blank amount stays missing. Correct
a reviewed source value with `amendCell(layout, row, index, value)` and rerun the
checks. The original file is unchanged. A missing total check means there was no
usable reported total.

## Work with other tables

`readSheets` returns the original worksheets. `sheetFrame` accepts a sheet, an optional
starting row and column names. Delimited text stays as strings, preserving leading
zeros. Convert units and validate data types before doing arithmetic. The separate
`frame` entry point provides Arquero operations without loading the library in
the app's ordinary import path.

```ts
import { readSheets } from "finance-imports/node"
import { sheetFrame } from "finance-imports/frame"

const [sheet] = await readSheets(process.argv[2]!)
if (!sheet) throw Error("Missing worksheet")
const data = sheetFrame(sheet, { start: 1 })
const tidy = data.fold(["North", "South"], { as: ["region", "units"] })
```

## Reconcile dates

`asOf(series)` accepts unique ISO dates in any order. Its lookup returns the
original row on or before a date, or undefined. Pass `{ exact: false }` to require
a strictly earlier observation, or `{ maxAgeDays: 31 }` to limit carry-forward.

For a two-owner account, use `splitBundledAccount(bundle, recordedShare, 0.5, 31)`
when one owner's share was bundled into another total and the other owner's half
was tracked independently. Both series contain `{ date, value }` in pounds.
The fraction refers to the separately recorded share. The output includes full
balances on observed dates, remainders with both source dates and an estimate
flag, and pending dates without a suitable pair. Omitting the age limit allows
indefinite carry-forward. Review estimates before saving. Never run the split on
an already separated balance.
