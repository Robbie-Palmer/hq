import { parseDelimitedText } from "./delimitedText";
import { type HistoryLayout, type HistoryReview, mapHistory, reviewSheets, text } from "./historySheet";
import { normaliseDate, parsePastedHistory } from "./pastedHistory";
import type { Sheet } from "./sheetRanges";

function delimitedSheets(source: string, fileName: string): Sheet[] {
  const tabular = /\.tsv$/i.test(fileName) && source.includes("\t");
  const data = parseDelimitedText(source, tabular ? "\t" : undefined);
  const original = [{ sheet: "Data", data }];
  if (source.includes("\t") || !data.some((row) => row.length > 2)) return original;

  // Only offer a grouped interpretation when the complete legacy history parses.
  // Explicit column headings and individually quoted fields keep their original boundaries.
  const lines = source.split(/\r?\n/);
  const separate = data.some(
    (row, index) => row.length > 2 && (!normaliseDate(text(row[0])) || lines[index]?.includes('"')),
  );
  if (separate || parsePastedHistory(source).issues.length > 0) return original;

  const grouped = data.map((row) => (row.length > 2 ? [row[0], row.slice(1).join(",")] : row));
  return [
    { sheet: "Commas group thousands", data: grouped, groupedAmounts: true },
    { sheet: "Commas separate columns", data },
  ];
}

export async function readHistoryFile(
  file: {
    name: string;
    text(signal?: AbortSignal): Promise<string>;
    layout?: HistoryLayout;
  },
  signal: AbortSignal,
): Promise<HistoryReview> {
  const fileName = file.name;
  if (file.layout) return { fileName, layout: file.layout, result: mapHistory(file.layout) };
  let sheets: Sheet[];
  if (/\.xlsx$/i.test(fileName)) {
    const { default: read } = await import("read-excel-file/browser");
    sheets = await read(file as File);
  } else {
    const source = await file.text(signal);
    sheets = delimitedSheets(source, fileName);
  }
  signal.throwIfAborted();
  return reviewSheets(fileName, sheets, { checkAllSheets: true });
}
