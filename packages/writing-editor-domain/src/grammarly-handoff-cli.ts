#!/usr/bin/env node

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import { pathToFileURL } from "node:url";

import {
  createHandoffReceipt,
  formatTiming,
  renderRoundTripDiff,
  restoreSourceNewlines,
} from "./grammarly-handoff";

const DEFAULT_GRAMMARLY_URL = "https://app.grammarly.com/";

type HandoffDependencies = {
  output: Writable;
  writeClipboard: (value: string) => Promise<void>;
  readClipboard: () => Promise<string>;
  openBrowser: (url: string) => Promise<void>;
  waitForReturn: () => Promise<void>;
  now: () => Date;
};

type ClipboardRunner = (
  command: string,
  args: string[],
  input?: string,
) => Promise<string>;

export async function main(
  args = process.argv.slice(2),
  dependencies?: HandoffDependencies,
): Promise<void> {
  const parsed = parseArgs(args);
  const requestedSourcePath = resolve(parsed.sourcePath);
  const sourcePath = await realpath(requestedSourcePath);
  const displayPath = relative(process.cwd(), requestedSourcePath) || parsed.sourcePath;
  const receiptPath = parsed.receiptPath ? resolve(parsed.receiptPath) : undefined;
  if (receiptPath) await assertDistinctReceiptPath(sourcePath, receiptPath);
  const source = await readFile(sourcePath, "utf8");
  const io = dependencies ?? defaultDependencies();
  const startedAt = io.now();

  await io.writeClipboard(source);
  io.output.write(`Copied ${displayPath} to the clipboard.\n`);
  io.output.write(`Grammarly Docs: ${parsed.grammarlyUrl}\n`);
  if (!parsed.noOpen) await io.openBrowser(parsed.grammarlyUrl);
  io.output.write(
    "Paste the draft into Grammarly Docs, review every suggestion, then copy the full edited draft.\n",
  );
  io.output.write("Return to this terminal and press Enter when the edited draft is on the clipboard.\n");
  await io.waitForReturn();

  const clipboardValue = await io.readClipboard();
  if (clipboardValue.length === 0 && source.length > 0) {
    throw new Error("the clipboard is empty; the source file is unchanged");
  }
  const revised = restoreSourceNewlines(clipboardValue, source);
  const completedAt = io.now();
  const changed = revised !== source;
  if (changed) io.output.write(`${renderRoundTripDiff(source, revised, displayPath)}\n`);
  else io.output.write("The clipboard draft is unchanged.\n");
  if (changed) io.output.write("Reviewed draft discarded after diff. The source file is unchanged.\n");

  const receipt = createHandoffReceipt({
    sourcePath: displayPath,
    before: source,
    after: revised,
    startedAt,
    completedAt,
    ...(parsed.manualBaselineMs === undefined
      ? {}
      : { manualBaselineMs: parsed.manualBaselineMs }),
    outcome: changed ? "discarded" : "unchanged",
  });
  io.output.write(`${formatTiming(receipt)}\n`);
  if (receiptPath) {
    await writeReceipt(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
    io.output.write(`Non-content receipt: ${receiptPath}\n`);
  }
}

function defaultDependencies(): HandoffDependencies {
  return {
    output: process.stdout,
    writeClipboard: writeToClipboard,
    readClipboard: readFromClipboard,
    openBrowser: openInDefaultBrowser,
    waitForReturn: () => waitForEnter(process.stdin, process.stdout),
    now: () => new Date(),
  };
}

export async function waitForEnter(input: Readable, output: Writable): Promise<void> {
  const prompt = createInterface({ input, output, terminal: Boolean(process.stdout.isTTY) });
  try {
    await prompt.question("");
  } finally {
    prompt.close();
  }
}

export async function writeToClipboard(
  value: string,
  platform: NodeJS.Platform = process.platform,
  run: ClipboardRunner = runClipboardCommand,
): Promise<void> {
  if (platform === "darwin") {
    await run("pbcopy", [], value);
    return;
  }
  if (platform === "win32") {
    await run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); $text = [Console]::In.ReadToEnd(); Set-Clipboard -Value $text",
    ], value);
    return;
  }
  await runFirstAvailable([
    { command: "wl-copy", args: [] },
    { command: "xclip", args: ["-selection", "clipboard", "-in"] },
    { command: "xsel", args: ["--clipboard", "--input"] },
  ], run, value);
}

export async function readFromClipboard(
  platform: NodeJS.Platform = process.platform,
  run: ClipboardRunner = runClipboardCommand,
): Promise<string> {
  if (platform === "darwin") return run("pbpaste", []);
  if (platform === "win32") {
    return run("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::Out.Write([string](Get-Clipboard -Raw))",
    ]);
  }
  return runFirstAvailable([
    { command: "wl-paste", args: ["--no-newline"] },
    { command: "xclip", args: ["-selection", "clipboard", "-out"] },
    { command: "xsel", args: ["--clipboard", "--output"] },
  ], run);
}

async function runFirstAvailable(
  candidates: Array<{ command: string; args: string[] }>,
  run: ClipboardRunner,
  input?: string,
): Promise<string> {
  let firstOperationalFailure: { error: unknown } | undefined;
  for (const candidate of candidates) {
    try {
      return await run(candidate.command, candidate.args, input);
    } catch (error) {
      if (!isCommandMissing(error)) firstOperationalFailure ??= { error };
    }
  }
  if (firstOperationalFailure) throw firstOperationalFailure.error;
  throw new Error("no supported clipboard command is installed");
}

export async function runClipboardCommand(
  command: string,
  args: string[],
  input?: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", reject);
    child.stdin.once("error", (error) => {
      reject(new Error(
        `clipboard command ${command} closed before receiving clipboard input`,
        { cause: error },
      ));
    });
    child.once("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdout).toString("utf8"));
        return;
      }
      const detail = Buffer.concat(stderr).toString("utf8").trim();
      const detailSuffix = detail ? `: ${detail}` : "";
      reject(new Error(
        `clipboard command ${command} failed with exit code ${code ?? "unknown"}${detailSuffix}`,
      ));
    });
    child.stdin.end(input);
  });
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

function isCommandMissing(error: unknown): boolean {
  return isNotFound(error);
}

function temporarySibling(path: string, label: string): string {
  const nonce = randomBytes(8).toString("hex");
  return join(dirname(path), `.${basename(path)}.${label}-${process.pid}-${nonce}.tmp`);
}

export async function openInDefaultBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
  run: (command: string, args: string[]) => Promise<void> = runBrowserOpener,
): Promise<void> {
  let command = "xdg-open";
  if (platform === "darwin") command = "open";
  else if (platform === "win32") command = "rundll32.exe";
  const args = platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  await run(command, args);
}

export async function runBrowserOpener(command: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore" });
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
  grammarlyUrl: string;
  noOpen: boolean;
};

function parseArgs(args: string[]): ParsedArgs {
  const { values, noOpen } = parseRawArgs(args);
  const allowed = new Set([
    "--source",
    "--receipt",
    "--manual-baseline-seconds",
    "--grammarly-url",
  ]);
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
  const grammarlyUrl = validateGrammarlyUrl(
    values.get("--grammarly-url") ?? DEFAULT_GRAMMARLY_URL,
  );
  return {
    sourcePath,
    ...(receiptPath ? { receiptPath } : {}),
    ...(manualBaselineMs === undefined ? {} : { manualBaselineMs }),
    grammarlyUrl,
    noOpen,
  };
}

function validateGrammarlyUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`invalid Grammarly Docs URL\n${usage()}`);
  }
  const allowedHosts = new Set(["app.grammarly.com", "coda.grammarly.com"]);
  if (url.protocol !== "https:" || !allowedHosts.has(url.hostname)) {
    throw new Error(`the Grammarly Docs URL must use app.grammarly.com or coda.grammarly.com\n${usage()}`);
  }
  return url.href;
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
  return "usage: mise //packages/writing-editor-domain:grammarly-handoff -- --source <file> [--grammarly-url <https://coda.grammarly.com/...>] [--manual-baseline-seconds <seconds>] [--receipt <receipt.json>] [--no-open]";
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
