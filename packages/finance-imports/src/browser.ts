import { parseDelimitedText } from "./delimitedText";
import { type HistoryLayout, type HistoryReview, mapHistory, reviewSheets } from "./historySheet";
import type { Sheet } from "./sheetRanges";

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
    const tabular = /\.tsv$/i.test(fileName) && source.includes("\t");
    const data = parseDelimitedText(source, tabular ? "\t" : undefined);
    sheets = [{ sheet: "Data", data }];
  }
  signal.throwIfAborted();
  return reviewSheets(fileName, sheets);
}
