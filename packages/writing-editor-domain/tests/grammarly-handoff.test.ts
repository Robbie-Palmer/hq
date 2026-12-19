import { link, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import {
  createHandoffReceipt,
  formatTiming,
  renderRoundTripDiff,
  restoreSourceNewlines,
} from "../src/grammarly-handoff";
import {
  main as handoffCommand,
  openInDefaultBrowser,
  readFromClipboard,
  runBrowserOpener,
  runClipboardCommand,
  waitForEnter,
  writeToClipboard,
} from "../src/grammarly-handoff-cli";

function captureOutput(): { output: PassThrough; rendered: () => string } {
  const output = new PassThrough();
  let value = "";
  output.on("data", (chunk: Buffer) => {
    value += chunk.toString("utf8");
  });
  return { output, rendered: () => value };
}

describe("supervised Grammarly Docs handoff", () => {
  it("copies the source, opens the selected document, and prints a read-only diff", async () => {
    const directory = await mkdtemp(join(tmpdir(), "grammarly-handoff-"));
    try {
      const sourcePath = join(directory, "draft.md");
      const receiptPath = join(directory, "receipt.json");
      const source = "This are a test.\n";
      const revised = "This is a test.\n";
      await writeFile(sourcePath, source, "utf8");
      const { output, rendered } = captureOutput();
      const writeClipboard = vi.fn(async () => undefined);
      const readClipboard = vi.fn(async () => revised);
      const openBrowser = vi.fn(async () => undefined);
      const waitForReturn = vi.fn(async () => undefined);
      const times = [
        new Date("2026-11-30T12:00:00.000Z"),
        new Date("2026-11-30T12:01:30.000Z"),
      ];

      await handoffCommand([
        "--source",
        sourcePath,
        "--grammarly-url",
        "https://coda.grammarly.com/d/review_doc/page#section",
        "--manual-baseline-seconds",
        "120",
        "--receipt",
        receiptPath,
      ], {
        output,
        writeClipboard,
        readClipboard,
        openBrowser,
        waitForReturn,
        now: () => times.shift() ?? new Date("2026-11-30T12:01:30.000Z"),
      });

      expect(writeClipboard).toHaveBeenCalledWith(source);
      expect(openBrowser).toHaveBeenCalledWith(
        "https://coda.grammarly.com/d/review_doc/page#section",
      );
      expect(waitForReturn).toHaveBeenCalledOnce();
      expect(readClipboard).toHaveBeenCalledOnce();
      expect(rendered()).toContain("Paste the draft into Grammarly Docs");
      expect(rendered()).toContain("-This are a test.");
      expect(rendered()).toContain("+This is a test.");
      expect(rendered()).toContain("Reviewed draft discarded after diff.");
      expect(await readFile(sourcePath, "utf8")).toBe(source);
      const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
      expect(receipt).toMatchObject({
        recordType: "grammarly-docs-handoff-receipt",
        reviewSurface: "grammarly-docs",
        transferMethod: "clipboard",
        transferRetention: "discarded",
        outcome: "discarded",
        durationMs: 90_000,
        timeSavedMs: 30_000,
      });
      expect(JSON.stringify(receipt)).not.toContain(source.trim());
      expect(JSON.stringify(receipt)).not.toContain(revised.trim());
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("uses the Grammarly web editor by default and can skip opening it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "grammarly-handoff-"));
    try {
      const sourcePath = join(directory, "draft.md");
      await writeFile(sourcePath, "Draft\n", "utf8");
      const { output, rendered } = captureOutput();
      const openBrowser = vi.fn(async () => undefined);

      await handoffCommand(["--source", sourcePath, "--no-open"], {
        output,
        writeClipboard: async () => undefined,
        readClipboard: async () => "Draft\n",
        openBrowser,
        waitForReturn: async () => undefined,
        now: () => new Date("2026-11-30T12:00:00.000Z"),
      });

      expect(openBrowser).not.toHaveBeenCalled();
      expect(rendered()).toContain("Grammarly Docs: https://app.grammarly.com/");
      expect(rendered()).toContain("The clipboard draft is unchanged.");
      expect(await readFile(sourcePath, "utf8")).toBe("Draft\n");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects an empty returned clipboard without changing a nonempty source", async () => {
    const directory = await mkdtemp(join(tmpdir(), "grammarly-handoff-"));
    try {
      const sourcePath = join(directory, "draft.md");
      await writeFile(sourcePath, "Draft\n", "utf8");

      await expect(handoffCommand(["--source", sourcePath], {
        output: new PassThrough(),
        writeClipboard: async () => undefined,
        readClipboard: async () => "",
        openBrowser: async () => undefined,
        waitForReturn: async () => undefined,
        now: () => new Date("2026-11-30T12:00:00.000Z"),
      })).rejects.toThrow("clipboard is empty");

      expect(await readFile(sourcePath, "utf8")).toBe("Draft\n");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("restores source line endings after clipboard normalization", () => {
    const source = "# Draft\r\n\r\nOriginal.\r\n";
    expect(restoreSourceNewlines("# Draft\n\nRevised.\n", source)).toBe(
      "# Draft\r\n\r\nRevised.\r\n",
    );
    expect(restoreSourceNewlines("# Draft\n\nOriginal.\n", source)).toBe(source);
  });

  it("renders a Markdown diff and a non-content timing receipt", () => {
    const before = "# Heading\n\nThis are a test.\n";
    const after = "# Heading\n\nThis is a test.\n";
    expect(renderRoundTripDiff(before, after, "draft.md")).toContain("-This are a test.");
    expect(renderRoundTripDiff(before, after, "draft.md")).toContain("+This is a test.");

    const receipt = createHandoffReceipt({
      sourcePath: "draft.md",
      before,
      after,
      startedAt: new Date("2026-11-30T12:00:00.000Z"),
      completedAt: new Date("2026-11-30T12:01:30.000Z"),
      manualBaselineMs: 120_000,
      outcome: "discarded",
    });
    expect(receipt).not.toHaveProperty("before");
    expect(receipt).not.toHaveProperty("after");
    expect(formatTiming(receipt)).toContain("saved 30.0s");
  });

  it("formats timing without a baseline, at parity, and when review takes longer", () => {
    const receipt = createHandoffReceipt({
      sourcePath: "draft.md",
      before: "Draft",
      after: "Draft",
      startedAt: new Date("2026-11-30T12:00:00.000Z"),
      completedAt: new Date("2026-11-30T12:00:30.000Z"),
      outcome: "unchanged",
    });
    expect(formatTiming(receipt)).toBe(
      "Supervised Grammarly Docs review: 30.0s. No manual baseline was supplied.",
    );
    expect(formatTiming({ ...receipt, manualBaselineMs: 30_000, timeSavedMs: 0 })).toContain(
      "no measured difference",
    );
    expect(formatTiming({ ...receipt, manualBaselineMs: 20_000, timeSavedMs: -10_000 })).toContain(
      "added 10.0s",
    );
  });

  it("rejects receipt paths that alias the source", async () => {
    const directory = await mkdtemp(join(tmpdir(), "grammarly-handoff-"));
    try {
      const sourcePath = join(directory, "draft.md");
      await writeFile(sourcePath, "Draft\n", "utf8");
      for (const aliasType of ["symlink", "hardlink", "same-path"] as const) {
        const receiptPath = aliasType === "same-path"
          ? sourcePath
          : join(directory, `${aliasType}.json`);
        if (aliasType === "symlink") await symlink(sourcePath, receiptPath);
        if (aliasType === "hardlink") await link(sourcePath, receiptPath);
        await expect(handoffCommand([
          "--source",
          sourcePath,
          "--receipt",
          receiptPath,
        ], {
          output: new PassThrough(),
          writeClipboard: async () => undefined,
          readClipboard: async () => "Draft\n",
          openBrowser: async () => undefined,
          waitForReturn: async () => undefined,
          now: () => new Date("2026-11-30T12:00:00.000Z"),
        })).rejects.toThrow(/receipt path must not be a symbolic link|receipt must not overwrite/);
      }
      expect(await readFile(sourcePath, "utf8")).toBe("Draft\n");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { label: "missing source", args: [] },
    { label: "unknown option", args: ["--unknown", "value"] },
    { label: "missing value", args: ["--source"] },
    { label: "positional value", args: ["draft.md"] },
    { label: "duplicate option", args: ["--source", "one.md", "--source", "two.md"] },
    { label: "invalid baseline", args: ["--source", "draft.md", "--manual-baseline-seconds", "0"] },
    { label: "non-Grammarly URL", args: ["--source", "draft.md", "--grammarly-url", "https://example.com/"] },
    { label: "insecure Grammarly URL", args: ["--source", "draft.md", "--grammarly-url", "http://app.grammarly.com/"] },
  ])("rejects $label arguments before clipboard access", async ({ args }) => {
    const writeClipboard = vi.fn(async () => undefined);
    await expect(handoffCommand(args, {
      output: new PassThrough(),
      writeClipboard,
      readClipboard: async () => "",
      openBrowser: async () => undefined,
      waitForReturn: async () => undefined,
      now: () => new Date("2026-11-30T12:00:00.000Z"),
    })).rejects.toThrow();
    expect(writeClipboard).not.toHaveBeenCalled();
  });

  it("round-trips clipboard command input without shell interpolation", async () => {
    const value = "Draft with $HOME, `commands`, and Unicode café.\n";
    await expect(runClipboardCommand(process.execPath, [
      "-e",
      "process.stdin.pipe(process.stdout)",
    ], value)).resolves.toBe(value);
  });

  it("selects native clipboard commands without invoking a shell", async () => {
    const clipboardValue = "Grammarly’s café draft";
    const run = vi.fn(async () => clipboardValue);

    await writeToClipboard("draft", "darwin", run);
    await expect(readFromClipboard("darwin", run)).resolves.toBe(clipboardValue);
    await writeToClipboard(clipboardValue, "win32", run);
    await expect(readFromClipboard("win32", run)).resolves.toBe(clipboardValue);

    expect(run).toHaveBeenCalledWith("pbcopy", [], "draft");
    expect(run).toHaveBeenCalledWith("pbpaste", []);
    expect(run).toHaveBeenCalledWith(
      "powershell.exe",
      expect.arrayContaining([
        expect.stringContaining("[Console]::InputEncoding"),
        expect.stringContaining("Set-Clipboard -Value $text"),
      ]),
      clipboardValue,
    );
    expect(run).toHaveBeenCalledWith(
      "powershell.exe",
      expect.arrayContaining([
        expect.stringContaining("[Console]::OutputEncoding"),
        expect.stringContaining("[Console]::Out.Write"),
      ]),
    );
  });

  it("opens Windows review URLs without a command interpreter", async () => {
    const run = vi.fn(async () => undefined);
    const url = "https://app.grammarly.com/?x=1&calc.exe";

    await openInDefaultBrowser(url, "win32", run);

    expect(run).toHaveBeenCalledWith(
      "rundll32.exe",
      ["url.dll,FileProtocolHandler", url],
    );
  });

  it("falls back through Linux clipboard commands when a command is missing", async () => {
    const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
    const fallback = vi.fn(async (command: string) => {
      if (command === "wl-copy" || command === "wl-paste") throw missing;
      return command === "xclip" ? "clipboard value" : "";
    });

    await writeToClipboard("draft", "linux", fallback);
    await expect(readFromClipboard("linux", fallback)).resolves.toBe("clipboard value");
    expect(fallback).toHaveBeenCalledWith(
      "xclip",
      ["-selection", "clipboard", "-in"],
      "draft",
    );

    const failed = vi.fn(async (command: string) => {
      if (command === "wl-copy") throw new Error("display unavailable");
      throw missing;
    });
    await expect(writeToClipboard("draft", "linux", failed)).rejects.toThrow(
      "display unavailable",
    );
    expect(failed).toHaveBeenCalledTimes(3);

    const unavailable = vi.fn(async () => {
      throw missing;
    });
    await expect(readFromClipboard("linux", unavailable)).rejects.toThrow(
      "no supported clipboard command",
    );
  });

  it("falls back to X11 when Wayland clipboard commands cannot connect", async () => {
    const fallback = vi.fn(async (command: string) => {
      if (command === "wl-copy" || command === "wl-paste") {
        throw new Error("failed to connect to a Wayland server");
      }
      return command === "xclip" ? "clipboard value" : "";
    });

    await writeToClipboard("draft", "linux", fallback);
    await expect(readFromClipboard("linux", fallback)).resolves.toBe("clipboard value");
    expect(fallback).toHaveBeenCalledWith(
      "xclip",
      ["-selection", "clipboard", "-in"],
      "draft",
    );
    expect(fallback).toHaveBeenCalledWith(
      "xclip",
      ["-selection", "clipboard", "-out"],
      undefined,
    );
  });

  it("reports failed clipboard commands without exposing clipboard content", async () => {
    await expect(runClipboardCommand(process.execPath, [
      "-e",
      "process.stdin.resume(); process.stderr.write('clipboard unavailable'); process.exitCode = 7",
    ], "private draft")).rejects.toThrow("clipboard unavailable");
  });

  it("reports a clipboard command that exits before reading a large draft", async () => {
    const largeDraft = "private draft\n".repeat(300_000);

    await expect(runClipboardCommand(process.execPath, [
      "-e",
      "process.exit(7)",
    ], largeDraft)).rejects.toThrow(/clipboard command|EPIPE/);
  });

  it("reports a browser opener that cannot be started", async () => {
    await expect(runBrowserOpener("definitely-not-a-real-browser-command", [])).rejects.toThrow();
  });

  it("detaches after starting a browser opener", async () => {
    await expect(runBrowserOpener(process.execPath, [
      "-e",
      "setTimeout(() => undefined, 1000)",
    ])).resolves.toBeUndefined();
  });

  it("waits for a terminal newline", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    input.end("\n");
    await expect(waitForEnter(input, output)).resolves.toBeUndefined();
  });
});
