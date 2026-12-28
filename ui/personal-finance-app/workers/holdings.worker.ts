import { readSheet } from "read-excel-file/web-worker";
import {
  parseFundHoldings,
  parseVanguardHoldings,
} from "../domain/vanguardHoldings";

self.onmessage = async (
  event: MessageEvent<{ file: File; fund: { isin: string; name: string } }>,
) => {
  try {
    const { file, fund } = event.data;
    const today = new Date().toISOString().slice(0, 10);
    self.postMessage(
      file.name.toLowerCase().endsWith(".csv")
        ? parseFundHoldings(await file.text(), today, fund.isin)
        : parseVanguardHoldings(await readSheet(file), today, fund),
    );
  } catch (e) {
    self.postMessage({
      error: e instanceof Error ? e.message : "Cannot read the holdings file.",
    });
  }
};
