import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createHandoffReceipt,
  formatTiming,
  renderRoundTripDiff,
  startLocalReviewSession,
} from "../src/grammarly-handoff";
import {
  main as handoffCommand,
  runBrowserOpener,
} from "../src/grammarly-handoff-cli";

const sessions: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map(({ close }) => close()));
});

describe("supervised Grammarly extension handoff", () => {
  it("serves the draft only on a tokenized loopback page and accepts a supervised revision", async () => {
    const times = [
      new Date("2026-10-24T12:00:00.000Z"),
      new Date("2026-10-24T12:01:30.000Z"),
    ];
    const session = await startLocalReviewSession({
      source: "# Draft\n\nA & B are <distinct>.\n",
      displayPath: "draft.md",
      now: () => times.shift() ?? new Date("2026-10-24T12:01:30.000Z"),
    });
    sessions.push(session);
    const page = await fetch(session.url);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    const html = await page.text();
    expect(html).toContain("A &amp; B are &lt;distinct&gt;.");
    expect(html).toContain('name="extensionObserved"');
    expect(await fetch(new URL("/", session.url)).then((response) => response.status)).toBe(404);

    const token = new URL(session.url).pathname.slice(1);
    const response = await fetch(`${session.url}/submit`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: new URL(session.url).origin,
      },
      body: new URLSearchParams({
        token,
        revised: "# Draft\r\n\r\nA and B are distinct.\r\n",
        extensionObserved: "yes",
        action: "return",
      }),
    });

    expect(response.status).toBe(200);
    await expect(session.result).resolves.toEqual({
      status: "submitted",
      revised: "# Draft\n\nA and B are distinct.\n",
      extensionObserved: true,
      completedAt: new Date("2026-10-24T12:01:30.000Z"),
    });
  });

  it("rejects cross-origin and unattested submissions without completing the session", async () => {
    const session = await startLocalReviewSession({ source: "Draft", displayPath: "draft.md" });
    sessions.push(session);
    const token = new URL(session.url).pathname.slice(1);
    const wrongOrigin = await fetch(`${session.url}/submit`, {
      method: "POST",
      headers: { Origin: "https://example.com" },
      body: new URLSearchParams({ token, revised: "Changed", action: "return" }),
    });
    expect(wrongOrigin.status).toBe(403);
    const unattested = await fetch(`${session.url}/submit`, {
      method: "POST",
      headers: { Origin: new URL(session.url).origin },
      body: new URLSearchParams({ token, revised: "Changed", action: "return" }),
    });
    expect(unattested.status).toBe(400);

    const aborted = await fetch(`${session.url}/submit`, {
      method: "POST",
      headers: { Origin: new URL(session.url).origin },
      body: new URLSearchParams({ token, action: "abort" }),
    });
    expect(aborted.status).toBe(200);
    await expect(session.result).resolves.toMatchObject({ status: "aborted" });
  });

  it("preserves a leading newline under textarea parsing rules", async () => {
    const source = "\n# Draft\n";
    const session = await startLocalReviewSession({ source, displayPath: "draft.md" });
    sessions.push(session);
    const html = await fetch(session.url).then((response) => response.text());
    const rawTextareaValue = html.match(/<textarea[^>]*>([\s\S]*?)<\/textarea>/)?.[1];
    expect(rawTextareaValue).toBeDefined();
    const browserInitialValue = rawTextareaValue?.startsWith("\n")
      ? rawTextareaValue.slice(1)
      : rawTextareaValue;
    expect(browserInitialValue).toBe(source);
  });

  it("restores CRLF line endings after browser form normalization", async () => {
    const source = "# Draft\r\n\r\nOriginal.\r\n";
    const session = await startLocalReviewSession({ source, displayPath: "draft.md" });
    sessions.push(session);
    const token = new URL(session.url).pathname.slice(1);
    const response = await fetch(`${session.url}/submit`, {
      method: "POST",
      headers: { Origin: new URL(session.url).origin },
      body: new URLSearchParams({
        token,
        revised: "# Draft\n\nRevised.\n",
        extensionObserved: "yes",
        action: "return",
      }),
    });

    expect(response.status).toBe(200);
    await expect(session.result).resolves.toMatchObject({
      revised: "# Draft\r\n\r\nRevised.\r\n",
    });
  });

  it("renders an exact Markdown diff and a non-content timing receipt", () => {
    const before = "# Heading\n\nThis are a test.\n";
    const after = "# Heading\n\nThis is a test.\n";
    expect(renderRoundTripDiff(before, after, "draft.md")).toContain("-This are a test.");
    expect(renderRoundTripDiff(before, after, "draft.md")).toContain("+This is a test.");

    const receipt = createHandoffReceipt({
      sourcePath: "draft.md",
      before,
      after,
      startedAt: new Date("2026-10-24T12:00:00.000Z"),
      completedAt: new Date("2026-10-24T12:01:30.000Z"),
      manualBaselineMs: 120_000,
      outcome: "applied",
    });
    expect(receipt).not.toHaveProperty("before");
    expect(receipt).not.toHaveProperty("after");
    expect(receipt.durationMs).toBe(90_000);
    expect(receipt.timeSavedMs).toBe(30_000);
    expect(formatTiming(receipt)).toContain("saved 30.0s");
  });

  it("shows the diff and receipt without changing the source", async () => {
    const directory = await mkdtemp(join(tmpdir(), "grammarly-handoff-"));
    try {
      const sourcePath = join(directory, "draft.md");
      const receiptPath = join(directory, "receipt.json");
      await writeFile(sourcePath, "This are a test.\n", "utf8");
      const output = new PassThrough();
      let rendered = "";
      output.on("data", (chunk: Buffer) => {
        rendered += chunk.toString("utf8");
      });
      const openBrowser = vi.fn(async (url: string) => {
        const token = new URL(url).pathname.slice(1);
        const response = await fetch(`${url}/submit`, {
          method: "POST",
          headers: { Origin: new URL(url).origin },
          body: new URLSearchParams({
            token,
            revised: "This is a test.\n",
            extensionObserved: "yes",
            action: "return",
          }),
        });
        expect(response.status).toBe(200);
      });

      await handoffCommand([
        "--source",
        sourcePath,
        "--manual-baseline-seconds",
        "120",
        "--receipt",
        receiptPath,
      ], {
        output,
        openBrowser,
      });

      expect(openBrowser).toHaveBeenCalledOnce();
      expect(rendered).toContain("-This are a test.");
      expect(rendered).toContain("+This is a test.");
      expect(rendered).toContain("Reviewed draft discarded after diff.");
      expect(await readFile(sourcePath, "utf8")).toBe("This are a test.\n");
      const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
      expect(receipt.outcome).toBe("discarded");
      expect(JSON.stringify(receipt)).not.toContain("This is a test");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("rejects a receipt symlink to the source before opening the browser", async () => {
    const directory = await mkdtemp(join(tmpdir(), "grammarly-handoff-"));
    try {
      const sourcePath = join(directory, "draft.md");
      const receiptPath = join(directory, "receipt.json");
      await writeFile(sourcePath, "Draft\n", "utf8");
      await symlink(sourcePath, receiptPath);
      const openBrowser = vi.fn(async () => undefined);

      await expect(handoffCommand([
        "--source",
        sourcePath,
        "--receipt",
        receiptPath,
      ], {
        output: new PassThrough(),
        openBrowser,
      })).rejects.toThrow("receipt path must not be a symbolic link");

      expect(openBrowser).not.toHaveBeenCalled();
      expect(await readFile(sourcePath, "utf8")).toBe("Draft\n");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each(["0.0001", "1e20", "1e306"])(
    "rejects invalid converted baseline %s before opening the browser",
    async (baseline) => {
      const directory = await mkdtemp(join(tmpdir(), "grammarly-handoff-"));
      try {
        const sourcePath = join(directory, "draft.md");
        await writeFile(sourcePath, "Draft\n", "utf8");
        const openBrowser = vi.fn(async () => undefined);

        await expect(handoffCommand([
          "--source",
          sourcePath,
          "--manual-baseline-seconds",
          baseline,
        ], {
          output: new PassThrough(),
          openBrowser,
        })).rejects.toThrow("usage:");

        expect(openBrowser).not.toHaveBeenCalled();
        expect(await readFile(sourcePath, "utf8")).toBe("Draft\n");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("reports a browser opener that exits unsuccessfully", async () => {
    await expect(runBrowserOpener(process.execPath, [
      "-e",
      "process.stderr.write('no browser configured'); process.exit(7)",
    ])).rejects.toThrow("could not open the local review page: no browser configured");
  });
});
