#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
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
  const requestedSourcePath = resolve(parsed.sourcePath);
  const sourcePath = await realpath(requestedSourcePath);
  const displayPath = relative(process.cwd(), requestedSourcePath) || parsed.sourcePath;
  const receiptPath = parsed.receiptPath ? resolve(parsed.receiptPath) : undefined;
  if (receiptPath) await assertDistinctReceiptPath(sourcePath, receiptPath);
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
    if (receiptPath) {
      await writeReceipt(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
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

type SourceWriteDependencies = {
  beforeFinalCheck?: () => Promise<void>;
  replace?: typeof rename;
};

export async function writeIfUnchanged(
  path: string,
  before: string,
  after: string,
  dependencies: SourceWriteDependencies = {},
): Promise<void> {
  const initial = await readSourceSnapshot(path);
  assertSourceUnchanged(initial, before);
  const temporaryPath = temporarySibling(path, "grammarly-handoff");
  try {
    const handle = await open(temporaryPath, "wx", initial.mode);
    try {
      await handle.writeFile(after, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await dependencies.beforeFinalCheck?.();
    const final = await readSourceSnapshot(path);
    assertSourceUnchanged(final, before, initial);
    await (dependencies.replace ?? rename)(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function readSourceSnapshot(path: string): Promise<{
  content: string;
  dev: number;
  ino: number;
  mode: number;
  mtimeMs: number;
  size: number;
}> {
  const handle = await open(path, "r");
  try {
    const fileStats = await handle.stat();
    const content = await handle.readFile("utf8");
    return {
      content,
      dev: fileStats.dev,
      ino: fileStats.ino,
      mode: fileStats.mode,
      mtimeMs: fileStats.mtimeMs,
      size: fileStats.size,
    };
  } finally {
    await handle.close();
  }
}

function assertSourceUnchanged(
  current: Awaited<ReturnType<typeof readSourceSnapshot>>,
  expectedContent: string,
  expectedIdentity?: Awaited<ReturnType<typeof readSourceSnapshot>>,
): void {
  const sameIdentity = !expectedIdentity || (
    current.dev === expectedIdentity.dev
    && current.ino === expectedIdentity.ino
    && current.mtimeMs === expectedIdentity.mtimeMs
    && current.size === expectedIdentity.size
  );
  if (current.content !== expectedContent || !sameIdentity) {
    throw new Error("the source changed during review; the returned draft was not written");
  }
}

async function assertDistinctReceiptPath(sourcePath: string, receiptPath: string): Promise<void> {
  const sourceStats = await stat(sourcePath);
  const receiptLinkStats = await lstatIfExists(receiptPath);
  if (receiptLinkStats?.isSymbolicLink()) {
    throw new Error("the receipt path must not be a symbolic link");
  }
  const receiptStats = await statIfExists(receiptPath);
  const sameFile = receiptStats
    && receiptStats.dev === sourceStats.dev
    && receiptStats.ino === sourceStats.ino;
  const canonicalReceiptPath = await canonicalTargetPath(receiptPath);
  if (sameFile || canonicalReceiptPath === sourcePath) {
    throw new Error("the receipt must not overwrite the source");
  }
}

async function writeReceipt(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = temporarySibling(path, "receipt");
  try {
    const handle = await open(temporaryPath, "wx", 0o600);
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporaryPath, path);
  } finally {
    await rm(temporaryPath, { force: true });
  }
}

async function canonicalTargetPath(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isNotFound(error)) throw error;
    const parent = dirname(path);
    if (parent === path) return path;
    return join(await canonicalTargetPath(parent), basename(path));
  }
}

async function lstatIfExists(path: string): Promise<Awaited<ReturnType<typeof lstat>> | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function statIfExists(path: string): Promise<Awaited<ReturnType<typeof stat>> | undefined> {
  try {
    return await stat(path);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function temporarySibling(path: string, label: string): string {
  const nonce = randomBytes(8).toString("hex");
  return join(dirname(path), `.${basename(path)}.${label}-${process.pid}-${nonce}.tmp`);
}

export async function openInDefaultBrowser(url: string): Promise<void> {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  await runBrowserOpener(command, args);
}

export async function runBrowserOpener(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 4_096) stderr += chunk;
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      const detail = stderr.trim() || `exit code ${code ?? "unknown"}`;
      reject(new Error(`could not open the local review page: ${detail}`));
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
