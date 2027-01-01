import type { Metadata } from "next";
import { ReadinessWorkflow } from "@/app/_projects/wedding-planner/routes/feature-workflows";

export const metadata: Metadata = { title: "Milestone settings" };

export default function WeddingReadinessPage() {
  return <ReadinessWorkflow settings />;
}
