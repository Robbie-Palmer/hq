#!/usr/bin/env node

import { spawn } from "node:child_process";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";

import {
  createHandoffReceipt,
  formatTiming,
  renderRoundTripDiff,
  startLocalReviewSession,
} from "./grammarly-handoff";

export async function main(
  args = process.argv.slice(2),
  dependencies?: {
    input: Readable;
    output: Writable;
    openBrowser: (url: string) => Promise<void>;
  },
): Promise<void> {
  const parsed = parseArgs(args);
  const sourcePath = resolve(parsed.sourcePath);
  const displayPath = relative(process.cwd(), sourcePath) || parsed.sourcePath;
  const source = await readFile(sourcePath, "utf8");
  const io = dependencies ?? {
    input: process.stdin,
    output: process.stdout,
    openBrowser: openInDefaultBrowser,
  };
  const session = await startLocalReviewSession({ source, displayPath });
  const prompts = createInterface({ input: io.input, output: io.output });

  try {
    io.output.write(`Local review page: ${session.url}\n`);
    if (!parsed.noOpen) await io.openBrowser(session.url);
    io.output.write("Waiting for the supervised browser review. The source file is unchanged.\n");
    const submission = await session.result;
    if (submission.status === "aborted") {
      io.output.write("Review discarded. The source file is unchanged.\n");
      return;
    }

    const changed = submission.revised !== source;
    if (changed) io.output.write(`${renderRoundTripDiff(source, submission.revised, displayPath)}\n`);
    else io.output.write("The returned draft is unchanged.\n");

    let outcome: "applied" | "discarded" | "unchanged" = changed ? "discarded" : "unchanged";
    if (changed && await confirmApply(prompts)) {
      await writeIfUnchanged(sourcePath, source, submission.revised);
      outcome = "applied";
      io.output.write(`Applied the reviewed draft to ${displayPath}.\n`);
    } else if (changed) {
      io.output.write("Reviewed draft discarded. The source file is unchanged.\n");
    }

    const receipt = createHandoffReceipt({
      sourcePath: displayPath,
      before: source,
      after: submission.revised,
      startedAt: session.startedAt,
      completedAt: submission.completedAt,
      ...(parsed.manualBaselineMs === undefined
        ? {}
        : { manualBaselineMs: parsed.manualBaselineMs }),
      outcome,
    });
    io.output.write(`${formatTiming(receipt)}\n`);
    if (parsed.receiptPath) {
      const receiptPath = resolve(parsed.receiptPath);
      if (receiptPath === sourcePath) throw new Error("the receipt must not overwrite the source");
      await mkdir(dirname(receiptPath), { recursive: true });
      await writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      io.output.write(`Non-content receipt: ${receiptPath}\n`);
    }
  } finally {
    prompts.close();
    await session.close();
  }
}

async function confirmApply(prompts: ReturnType<typeof createInterface>): Promise<boolean> {
  for (;;) {
    const answer = (await prompts.question("Apply this exact diff to the repository file? [y/N] ")).trim().toLowerCase();
    if (answer === "y" || answer === "yes") return true;
    if (answer === "" || answer === "n" || answer === "no") return false;
  }
}

async function writeIfUnchanged(path: string, before: string, after: string): Promise<void> {
  const current = await readFile(path, "utf8");
  if (current !== before) {
    throw new Error("the source changed during review; the returned draft was not written");
  }
  const sourceStats = await stat(path);
  const temporaryPath = `${path}.grammarly-handoff-${process.pid}.tmp`;
  await writeFile(temporaryPath, after, { encoding: "utf8", mode: sourceStats.mode });
  await rename(temporaryPath, path);
}

async function openInDefaultBrowser(url: string): Promise<void> {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

type ParsedArgs = {
  sourcePath: string;
  receiptPath?: string;
  manualBaselineMs?: number;
  noOpen: boolean;
};

function parseArgs(args: string[]): ParsedArgs {
  const { values, noOpen } = parseRawArgs(args);
  const allowed = new Set(["--source", "--receipt", "--manual-baseline-seconds"]);
  const unknown = [...values.keys()].find((argument) => !allowed.has(argument));
  if (unknown) throw new Error(`unknown argument ${unknown}\n${usage()}`);
  const sourcePath = values.get("--source");
  if (!sourcePath) throw new Error(usage());
  const receiptPath = values.get("--receipt");
  const baselineValue = values.get("--manual-baseline-seconds");
  const baselineSeconds = baselineValue === undefined ? undefined : Number(baselineValue);
  if (baselineSeconds !== undefined && (!Number.isFinite(baselineSeconds) || baselineSeconds <= 0)) {
    throw new Error(usage());
  }
  const manualBaselineMs = baselineSeconds === undefined ? undefined : Math.round(baselineSeconds * 1000);
  return {
    sourcePath,
    ...(receiptPath ? { receiptPath } : {}),
    ...(manualBaselineMs === undefined ? {} : { manualBaselineMs }),
    noOpen,
  };
}

function parseRawArgs(args: string[]): { values: Map<string, string>; noOpen: boolean } {
  const values = new Map<string, string>();
  let noOpen = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--no-open") {
      noOpen = true;
      continue;
    }
    const value = args[index + 1];
    if (!argument?.startsWith("--") || !value || value.startsWith("--")) {
      throw new Error(usage());
    }
    if (values.has(argument)) throw new Error(`duplicate argument ${argument}`);
    values.set(argument, value);
    index += 1;
  }
  return { values, noOpen };
}

function usage(): string {
  return "usage: mise //packages/writing-editor-domain:grammarly-handoff -- --source <file> [--manual-baseline-seconds <seconds>] [--receipt <receipt.json>] [--no-open]";
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
