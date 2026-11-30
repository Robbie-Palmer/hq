import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import { main as handoffCommand } from "../src/grammarly-handoff-cli";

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

  it("shows the diff before atomically applying the returned draft", async () => {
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
      const input = new PassThrough();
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
        setTimeout(() => input.end("y\n"), 10);
      });

      await handoffCommand([
        "--source",
        sourcePath,
        "--manual-baseline-seconds",
        "120",
        "--receipt",
        receiptPath,
      ], {
        input,
        output,
        openBrowser,
      });

      expect(openBrowser).toHaveBeenCalledOnce();
      expect(rendered).toContain("-This are a test.");
      expect(rendered).toContain("+This is a test.");
      expect(await readFile(sourcePath, "utf8")).toBe("This is a test.\n");
      const receipt = JSON.parse(await readFile(receiptPath, "utf8"));
      expect(receipt.outcome).toBe("applied");
      expect(JSON.stringify(receipt)).not.toContain("This is a test");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
