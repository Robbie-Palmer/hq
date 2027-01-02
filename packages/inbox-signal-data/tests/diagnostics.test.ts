import { expect, it, vi } from "vitest";
import { verifyDiagnostics } from "../scripts/production/diagnostics";

const now = Date.now();
const time = new Date(now - 5000).toISOString();

function fixture() {
  const receipt = {
    operation: crypto.randomUUID(),
    started: time,
    completed: time,
    synthetic: "passed",
    envelope: 1,
    privateIngestionAllowed: false,
  };
  const telemetry = { canaryPassed: 1 };
  const objects = ["receipts", "telemetry"].map((kind) => ({
    key: `operations/${kind}/${crypto.randomUUID()}`,
    last_modified: time,
    size: 180,
  }));
  const listing = {
    success: true,
    result: objects,
    result_info: { is_truncated: false },
  };
  const temp = { success: true, result: [] as unknown[] };
  const get = vi.fn(async (path: string) => {
    if (path.startsWith("/objects?prefix=operations")) return listing;
    if (path.startsWith("/objects?prefix=inbox-signal")) return temp;
    if (path.startsWith("/objects/operations%2Freceipts%2F")) return receipt;
    if (path.startsWith("/objects/operations%2Ftelemetry%2F")) return telemetry;
    throw new Error("unexpected request");
  });
  return { get, listing, receipt, telemetry, temp };
}

it("requires recent synthetic evidence and no temporary ciphertext", async () => {
  const { get } = fixture();
  await verifyDiagnostics(get, now);
  expect(get).toHaveBeenCalledTimes(4);
});

it("never fetches content from unexpected prefixes", async () => {
  const { get, listing } = fixture();
  if (!listing.result[0]) throw new Error("missing test object");
  listing.result[0].key = `operations/logs/${crypto.randomUUID()}`;
  await expect(verifyDiagnostics(get, now)).rejects.toThrow();
  expect(get).toHaveBeenCalledOnce();
});

it.each(["extra", "stale", "partial", "private", "leftover", "missing", "future"])(
  "rejects unsafe or incomplete diagnostics (%s)",
  async (problem) => {
    const { get, listing, receipt, telemetry, temp } = fixture();
    if (problem === "extra") Object.assign(telemetry, { address: "synthetic" });
    if (problem === "stale" && listing.result[1])
      listing.result[1].last_modified = new Date(0).toISOString();
    if (problem === "partial") listing.result_info.is_truncated = true;
    if (problem === "private") receipt.privateIngestionAllowed = true;
    if (problem === "leftover") temp.result.push({});
    if (problem === "missing") listing.result.pop();
    if (problem === "future") receipt.completed = new Date(now + 1000).toISOString();
    await expect(verifyDiagnostics(get, now)).rejects.toThrow();
  },
);
