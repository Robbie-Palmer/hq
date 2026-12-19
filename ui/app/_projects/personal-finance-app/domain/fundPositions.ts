import {
  globalAllCap,
  PersonalPosition,
} from "personal-finance-contracts/fund-market";
import { reviewVanguard } from "./vanguardStatement";

export function statementPosition(
  raw: string,
  account: { householdId: string; sourceId: string },
  wrapper: "pension" | "isa",
) {
  const report = reviewVanguard(raw, "").report;
  const product = report?.parts.find((p) => p.wrapper === wrapper);
  const holding = product?.positions[0];
  if (
    !report ||
    !product ||
    product.positions.length !== 1 ||
    !holding?.units ||
    !/^Vanguard FTSE Global All Cap Index Fund Accumulation$/i.test(
      holding.fund ?? "",
    )
  ) {
    throw new Error(
      "Choose a reconciled regular statement with only Global All Cap Accumulation and cash in this product.",
    );
  }
  return {
    difference: report.difference,
    position: PersonalPosition.parse({
      ...account,
      isin: globalAllCap.isin,
      date: report.through,
      units: Number(holding.units.replaceAll(",", "")),
      cashMinor: product.cash,
      closingMinor: product.closing,
    }),
  };
}
