import { createHash } from "node:crypto";

import { createTwoFilesPatch } from "diff";
import { z } from "zod";

export const GrammarlyHandoffReceiptSchema = z.object({
  recordType: z.literal("grammarly-docs-handoff-receipt"),
  sourcePath: z.string().trim().min(1),
  sourceBeforeSha256: z.string().regex(/^[a-f0-9]{64}$/),
  sourceAfterSha256: z.string().regex(/^[a-f0-9]{64}$/),
  startedAt: z.iso.datetime({ offset: true }),
  completedAt: z.iso.datetime({ offset: true }),
  durationMs: z.number().int().nonnegative(),
  manualBaselineMs: z.number().int().positive().optional(),
  timeSavedMs: z.number().int().optional(),
  reviewSurface: z.literal("grammarly-docs"),
  transferMethod: z.literal("clipboard"),
  transferRetention: z.literal("discarded"),
  outcome: z.enum(["discarded", "unchanged"]),
}).strict();

export type GrammarlyHandoffReceipt = z.infer<typeof GrammarlyHandoffReceiptSchema>;

export function renderRoundTripDiff(before: string, after: string, path: string): string {
  return createTwoFilesPatch(
    `a/${path}`,
    `b/${path}`,
    before,
    after,
    "before Grammarly review",
    "after supervised review",
    { context: 3 },
  );
}

export function restoreSourceNewlines(value: string, source: string): string {
  const normalized = value.replace(/\r\n?/g, "\n");
  const normalizedSource = source.replace(/\r\n?/g, "\n");
  if (normalized === normalizedSource) return source;
  const sourceUsesOnlyCrLf = source.includes("\r\n") && !/(^|[^\r])\n/.test(source);
  return sourceUsesOnlyCrLf ? normalized.replaceAll("\n", "\r\n") : normalized;
}

export function createHandoffReceipt(options: {
  sourcePath: string;
  before: string;
  after: string;
  startedAt: Date;
  completedAt: Date;
  manualBaselineMs?: number;
  outcome: GrammarlyHandoffReceipt["outcome"];
}): GrammarlyHandoffReceipt {
  const durationMs = Math.max(0, options.completedAt.getTime() - options.startedAt.getTime());
  return GrammarlyHandoffReceiptSchema.parse({
    recordType: "grammarly-docs-handoff-receipt",
    sourcePath: options.sourcePath,
    sourceBeforeSha256: sha256(options.before),
    sourceAfterSha256: sha256(options.after),
    startedAt: options.startedAt.toISOString(),
    completedAt: options.completedAt.toISOString(),
    durationMs,
    ...(options.manualBaselineMs === undefined
      ? {}
      : {
        manualBaselineMs: options.manualBaselineMs,
        timeSavedMs: options.manualBaselineMs - durationMs,
      }),
    reviewSurface: "grammarly-docs",
    transferMethod: "clipboard",
    transferRetention: "discarded",
    outcome: options.outcome,
  });
}

export function formatTiming(receipt: GrammarlyHandoffReceipt): string {
  const duration = formatSeconds(receipt.durationMs);
  if (receipt.manualBaselineMs === undefined || receipt.timeSavedMs === undefined) {
    return `Supervised Grammarly Docs review: ${duration}. No manual baseline was supplied.`;
  }
  const baseline = formatSeconds(receipt.manualBaselineMs);
  const absoluteDifference = formatSeconds(Math.abs(receipt.timeSavedMs));
  if (receipt.timeSavedMs === 0) {
    return `Supervised Grammarly Docs review: ${duration}; manual baseline: ${baseline}; no measured difference.`;
  }
  const direction = receipt.timeSavedMs > 0 ? "saved" : "added";
  return `Supervised Grammarly Docs review: ${duration}; manual baseline: ${baseline}; ${direction} ${absoluteDifference}.`;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function formatSeconds(milliseconds: number): string {
  return `${(milliseconds / 1000).toFixed(1)}s`;
}
