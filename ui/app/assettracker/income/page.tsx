import type { Metadata } from "next";
import { AssetTrackerIncome } from "@/app/_projects/personal-finance-app/routes/income";

export const metadata: Metadata = { title: "Income" };

export default function AssetTrackerIncomePage() {
  return <AssetTrackerIncome />;
}
