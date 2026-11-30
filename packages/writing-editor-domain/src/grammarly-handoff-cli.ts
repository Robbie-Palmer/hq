#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Writable } from "node:stream";

import {
  createHandoffReceipt,
  formatTiming,
  renderRoundTripDiff,
  startLocalReviewSession,
} from "./grammarly-handoff";

export async function main(
  args = process.argv.slice(2),
  dependencies?: {
    output: Writable;
    openBrowser: (url: string, signal?: AbortSignal) => Promise<void>;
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
    output: process.stdout,
    openBrowser: openInDefaultBrowser,
  };
  const session = await startLocalReviewSession({ source, displayPath });
  const submissionPromise = session.result;
  const browserController = new AbortController();

  try {
    io.output.write(`Local review page: ${session.url}\n`);
    if (!parsed.noOpen) {
      await Promise.race([
        io.openBrowser(session.url, browserController.signal),
        submissionPromise.then(() => undefined),
      ]);
    }
    io.output.write("Waiting for the supervised browser review. The source file is unchanged.\n");
    const submission = await submissionPromise;
    browserController.abort();
    if (submission.status === "aborted") {
      io.output.write("Review discarded. The source file is unchanged.\n");
      return;
    }

    const changed = submission.revised !== source;
    if (changed) io.output.write(`${renderRoundTripDiff(source, submission.revised, displayPath)}\n`);
    else io.output.write("The returned draft is unchanged.\n");

    const outcome = changed ? "discarded" : "unchanged";
    if (changed) io.output.write("Reviewed draft discarded after diff. The source file is unchanged.\n");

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
    browserController.abort();
    await session.close();
  }
}

async function assertDistinctReceiptPath(sourcePath: string, receiptPath: string): Promise<void> {
  const sourceStats = await stat(sourcePath);
  const receiptLinkStats = await lstatIfExists(receiptPath);
  if (receiptLinkStats?.isSymbolicLink()) {
    throw new Error("the receipt path must not be a symbolic link");
  }
  const receiptStats = await statIfExists(receiptPath);
  const sameFile = receiptStats?.dev === sourceStats.dev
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

export async function openInDefaultBrowser(url: string, signal?: AbortSignal): Promise<void> {
  let command = "xdg-open";
  if (process.platform === "darwin") command = "open";
  else if (process.platform === "win32") command = "cmd";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  await runBrowserOpener(command, args, signal);
}

export async function runBrowserOpener(
  command: string,
  args: string[],
  signal?: AbortSignal,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", detach);
      callback();
    };
    const detach = (): void => {
      child.stderr.destroy();
      child.unref();
      finish(resolve);
    };
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 4_096) stderr += chunk;
    });
    child.once("error", (error) => finish(() => reject(error)));
    child.once("close", (code) => {
      if (code === 0) {
        finish(resolve);
        return;
      }
      const detail = stderr.trim() || `exit code ${code ?? "unknown"}`;
      finish(() => reject(new Error(`could not open the local review page: ${detail}`)));
    });
    if (signal?.aborted) detach();
    else signal?.addEventListener("abort", detach, { once: true });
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
  if (manualBaselineMs !== undefined && (!Number.isSafeInteger(manualBaselineMs) || manualBaselineMs <= 0)) {
    throw new Error(usage());
  }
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
