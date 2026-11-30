import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";

import { createTwoFilesPatch } from "diff";
import { z } from "zod";

const MAX_REQUEST_BYTES = 10 * 1024 * 1024;

export const GrammarlyHandoffReceiptSchema = z.object({
  recordType: z.literal("grammarly-extension-handoff-receipt"),
  sourcePath: z.string().trim().min(1),
  sourceBeforeSha256: z.string().regex(/^[a-f0-9]{64}$/),
  sourceAfterSha256: z.string().regex(/^[a-f0-9]{64}$/),
  startedAt: z.iso.datetime({ offset: true }),
  completedAt: z.iso.datetime({ offset: true }),
  durationMs: z.number().int().nonnegative(),
  manualBaselineMs: z.number().int().positive().optional(),
  timeSavedMs: z.number().int().optional(),
  extensionObserved: z.literal(true),
  transferRetention: z.literal("discarded"),
  outcome: z.enum(["applied", "discarded", "unchanged"]),
}).strict();

export type GrammarlyHandoffReceipt = z.infer<typeof GrammarlyHandoffReceiptSchema>;

export type HandoffSubmission =
  | {
    status: "submitted";
    revised: string;
    extensionObserved: true;
    completedAt: Date;
  }
  | { status: "aborted"; completedAt: Date };

export type LocalReviewSession = {
  url: string;
  startedAt: Date;
  result: Promise<HandoffSubmission>;
  close: () => Promise<void>;
};

export async function startLocalReviewSession(options: {
  source: string;
  displayPath: string;
  now?: () => Date;
}): Promise<LocalReviewSession> {
  const token = randomBytes(24).toString("base64url");
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  let settle: ((submission: HandoffSubmission) => void) | undefined;
  const result = new Promise<HandoffSubmission>((resolve) => {
    settle = resolve;
  });
  const context: RequestContext = {
    expectedOrigin: "",
    settled: false,
    source: options.source,
    displayPath: options.displayPath,
    token,
    now,
    settle: (submission) => settle?.(submission),
  };
  const server = createServer((request, response) => {
    void handleReviewRequest(request, response, context).catch((error: unknown) => {
      sendText(response, requestBodyStatus(error), requestBodyMessage(error));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    await closeServer(server);
    throw new Error("the local review server did not expose a TCP port");
  }
  context.expectedOrigin = `http://127.0.0.1:${address.port}`;

  return {
    url: `${context.expectedOrigin}/${token}`,
    startedAt,
    result,
    close: () => closeServer(server),
  };
}

type RequestContext = {
  expectedOrigin: string;
  settled: boolean;
  source: string;
  displayPath: string;
  token: string;
  now: () => Date;
  settle: (submission: HandoffSubmission) => void;
};

async function handleReviewRequest(
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  context: RequestContext,
): Promise<void> {
  setSecurityHeaders(response);
  const requestUrl = new URL(request.url ?? "/", context.expectedOrigin);
  if (request.method === "GET" && requestUrl.pathname === `/${context.token}`) {
    sendHtml(response, 200, renderReviewPage(context));
    return;
  }
  if (request.method === "POST" && requestUrl.pathname === `/${context.token}/submit`) {
    await handleSubmission(request, response, context);
    return;
  }
  sendText(response, 404, "Not found");
}

async function handleSubmission(
  request: import("node:http").IncomingMessage,
  response: import("node:http").ServerResponse,
  context: RequestContext,
): Promise<void> {
  if (request.headers.origin !== context.expectedOrigin) {
    sendText(response, 403, "The review submission did not come from this local session.");
    return;
  }
  const fields = new URLSearchParams(await readRequestBody(request));
  if (fields.get("token") !== context.token) {
    sendText(response, 403, "The review session token is invalid.");
    return;
  }
  if (context.settled) {
    sendText(response, 409, "This review session is already complete.");
    return;
  }
  context.settled = true;
  const completedAt = context.now();
  if (fields.get("action") === "abort") {
    sendHtml(response, 200, renderCompletionPage("Review discarded", "The repository file was not changed."));
    context.settle({ status: "aborted", completedAt });
    return;
  }
  if (fields.get("extensionObserved") !== "yes") {
    sendText(response, 400, "Confirm that the Grammarly extension was visible before returning the draft.");
    context.settled = false;
    return;
  }
  const revised = fields.get("revised");
  if (revised === null) {
    sendText(response, 400, "The revised draft is missing.");
    context.settled = false;
    return;
  }
  sendHtml(response, 200, renderCompletionPage(
    "Draft returned",
    "Return to the terminal to inspect the diff. The repository file has not changed yet.",
  ));
  context.settle({
    status: "submitted",
    revised: restoreSourceNewlines(revised, context.source),
    extensionObserved: true,
    completedAt,
  });
}

function setSecurityHeaders(response: import("node:http").ServerResponse): void {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Content-Type-Options", "nosniff");
}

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
    recordType: "grammarly-extension-handoff-receipt",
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
    extensionObserved: true,
    transferRetention: "discarded",
    outcome: options.outcome,
  });
}

export function formatTiming(receipt: GrammarlyHandoffReceipt): string {
  const duration = formatSeconds(receipt.durationMs);
  if (receipt.manualBaselineMs === undefined || receipt.timeSavedMs === undefined) {
    return `Supervised extension review: ${duration}. No manual baseline was supplied.`;
  }
  const baseline = formatSeconds(receipt.manualBaselineMs);
  const absoluteDifference = formatSeconds(Math.abs(receipt.timeSavedMs));
  if (receipt.timeSavedMs === 0) {
    return `Supervised extension review: ${duration}; manual baseline: ${baseline}; no measured difference.`;
  }
  const direction = receipt.timeSavedMs > 0 ? "saved" : "added";
  return `Supervised extension review: ${duration}; manual baseline: ${baseline}; ${direction} ${absoluteDifference}.`;
}

function renderReviewPage(options: {
  source: string;
  displayPath: string;
  token: string;
}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Supervised Grammarly review</title>
  <style>
    :root { color-scheme: light dark; font-family: ui-sans-serif, system-ui, sans-serif; }
    body { margin: 0 auto; max-width: 70rem; padding: 2rem; }
    h1 { margin-bottom: 0.25rem; }
    .meta, .notice { color: #6b7280; }
    .notice { border-left: 0.25rem solid #64748b; padding-left: 1rem; }
    textarea { box-sizing: border-box; font: 1rem/1.55 ui-monospace, SFMono-Regular, Consolas, monospace; min-height: 32rem; padding: 1rem; resize: vertical; width: 100%; }
    fieldset { border: 0; margin: 1rem 0; padding: 0; }
    .actions { display: flex; gap: 0.75rem; }
    button { cursor: pointer; font: inherit; padding: 0.65rem 1rem; }
  </style>
</head>
<body>
  <main>
    <h1>Supervised Grammarly review</h1>
    <p class="meta">${escapeHtml(options.displayPath)}</p>
    <p class="notice">Review the Markdown in this field with the Grammarly browser extension. Keep the session supervised. The page runs on loopback, stores nothing, and sends the revision only to the waiting local command.</p>
    <form method="post" action="/${options.token}/submit" autocomplete="off">
      <input type="hidden" name="token" value="${options.token}">
      <label for="revised">Markdown draft</label>
      <textarea id="revised" name="revised" spellcheck="true" required>\n${escapeHtml(options.source)}</textarea>
      <fieldset>
        <label><input type="checkbox" name="extensionObserved" value="yes" required> I saw Grammarly active in the editor and supervised every accepted change.</label>
      </fieldset>
      <div class="actions">
        <button type="submit" name="action" value="return">Return draft for diff</button>
        <button type="submit" name="action" value="abort" formnovalidate>Discard session</button>
      </div>
    </form>
  </main>
</body>
</html>`;
}

function renderCompletionPage(title: string, detail: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>:root{color-scheme:light dark;font-family:ui-sans-serif,system-ui,sans-serif}body{margin:4rem auto;max-width:42rem;padding:0 2rem}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p><p>You can close this tab.</p></main></body></html>`;
}

async function readRequestBody(request: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > MAX_REQUEST_BYTES) throw new RequestBodyError(413, "The revised draft is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function restoreSourceNewlines(value: string, source: string): string {
  const normalized = value.replace(/\r\n?/g, "\n");
  const normalizedSource = source.replace(/\r\n?/g, "\n");
  if (normalized === normalizedSource) return source;
  const sourceUsesOnlyCrLf = source.includes("\r\n") && !/(^|[^\r])\n/.test(source);
  return sourceUsesOnlyCrLf ? normalized.replaceAll("\n", "\r\n") : normalized;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function formatSeconds(milliseconds: number): string {
  return `${(milliseconds / 1000).toFixed(1)}s`;
}

function sendHtml(response: import("node:http").ServerResponse, status: number, body: string): void {
  response.writeHead(status, { "Content-Type": "text/html; charset=utf-8" });
  response.end(body);
}

function sendText(response: import("node:http").ServerResponse, status: number, body: string): void {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(body);
}

function closeServer(server: Server): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

class RequestBodyError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function requestBodyStatus(error: unknown): number {
  return error instanceof RequestBodyError ? error.status : 400;
}

function requestBodyMessage(error: unknown): string {
  return error instanceof Error ? error.message : "The review submission could not be read.";
}
