import type { Metadata } from "next";
import { AssetTrackerIncome } from "@/personal-finance-app/routes/income";

export const metadata: Metadata = { title: "Income" };

export default function AssetTrackerIncomePage() {
  return <AssetTrackerIncome />;
}
