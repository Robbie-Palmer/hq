import { balanceColumns, checkSheetTotals, suggestLayout } from "finance-imports";
import { balanceFrame, op } from "finance-imports/frame";
import { readWorkbook } from "finance-imports/node";

const path = process.argv[2];
if (!path) throw new Error("Supply a CSV, TSV or XLSX path");
async function inspect(path: string) {
  const {
    layout: { sheets },
  } = await readWorkbook(path);
  for (const [sheet, source] of sheets.entries()) {
    if (source.wholeSheet) continue;
    const layout = suggestLayout(sheets, sheet);
    const columns = balanceColumns(layout);
    const check = checkSheetTotals(layout, columns);
    const issues = columns.flatMap((c) => c.issues.map((i) => ({ index: c.index, line: i.line })));
    const valid = columns.filter((c) => !c.issues.length);
    const counts = balanceFrame(layout, valid)
      .groupby("index")
      .rollup({ observations: op.count() })
      .objects();
    console.log(
      JSON.stringify({
        sheet: sheet + 1,
        across: layout.across,
        counts,
        issues,
        totals: check && {
          ambiguous: check.ambiguous,
          matched: check.matched,
          skipped: check.skipped,
          differences: check.differences.length,
        },
      }),
    );
    if (issues.length || check?.ambiguous || check?.differences.length) process.exitCode = 1;
  }
}
try {
  await inspect(path);
} catch {
  // Parser exceptions can include raw fields or entire records.
  console.error("Unable to inspect the file. Check the file format, quoting and date columns.");
  process.exitCode = 2;
}
