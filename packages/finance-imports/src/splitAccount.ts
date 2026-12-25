import { minorUnits } from "finance-money";
import { wholeBalance } from "./accountColumns";
import { asOf } from "./asOf";
import type { PastedHistoryRow } from "./pastedHistory";

function pence(value: number) {
  const amount = minorUnits(value);
  if (!Number.isSafeInteger(amount) || amount / 100 !== value)
    throw new Error("Expected a finite balance in whole pennies");
  return amount;
}

/** The bundle contains one owner's share. The other owner's recorded share is
 * already counted separately. No movements or extra joint observations are invented.
 */
export function splitBundledAccount(
  bundle: readonly PastedHistoryRow[],
  recordedShare: readonly PastedHistoryRow[],
  fraction: number,
  maxAgeDays?: number,
) {
  if (!bundle.length || !recordedShare.length) throw new Error("Both histories are required");
  const totalAt = asOf(bundle);
  const shareAt = asOf(recordedShare);
  const full = recordedShare
    .map(({ date, value }) => {
      const amount = wholeBalance(value, fraction);
      pence(value);
      pence(amount);
      return { date, value: amount };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  const dates = new Set([...bundle, ...full].map((r) => r.date));
  const remainder = [];
  const pending = [];
  for (const date of [...dates].sort((a, b) => a.localeCompare(b))) {
    const total = totalAt(date, { maxAgeDays });
    const share = shareAt(date, { maxAgeDays });
    if (!total || !share) {
      pending.push(date);
      continue;
    }
    const value =
      (pence(total.value) - pence(wholeBalance(share.value, fraction)) + pence(share.value)) / 100;
    pence(value);
    remainder.push({
      date,
      value,
      bundleDate: total.date,
      shareDate: share.date,
      estimated: total.date !== date || share.date !== date,
    });
  }
  return { full, remainder, pending };
}
