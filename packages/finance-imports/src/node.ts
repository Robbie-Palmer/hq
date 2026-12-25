import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseDelimitedText } from "./delimitedText";
import { reviewSheets } from "./historySheet";
import type { Sheet } from "./sheetRanges";

/** Original worksheets without date detection, reshaping or type inference on delimited text. */
export async function readSheets(path: string): Promise<Sheet[]> {
  if (/\.xlsx$/i.test(path)) {
    const { default: read } = await import("read-excel-file/node");
    return read(path);
  }
  if (!/\.(csv|tsv)$/i.test(path)) throw new Error("Choose a CSV, TSV, or Excel .xlsx file");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
  return [{ sheet: "Data", data: parseDelimitedText(text) }];
}

export async function readWorkbook(path: string) {
  return reviewSheets(basename(path), await readSheets(path));
}
