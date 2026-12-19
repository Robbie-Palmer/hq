import { parse } from "csv-parse/browser/esm/sync";

export function parseDelimitedText(source: string, delimiter?: "," | "\t" | ";"): string[][] {
  const header = source.split(/\r?\n/, 1)[0] ?? "";
  const separator =
    delimiter ?? (header.includes("\t") ? "\t" : header.includes(";") && !header.includes(",") ? ";" : ",");
  const rows: string[][] = parse(source, {
    delimiter: separator,
    bom: true,
    relax_column_count: true,
    skip_empty_lines: false,
  });
  return rows;
}
