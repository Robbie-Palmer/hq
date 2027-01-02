import { isDeepStrictEqual } from "node:util";
import { currentEnvelopeVersion } from "../../src/object-storage";
import { check } from "../rehearsal/stores";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const day = 86400000;
type Listing = {
  success: boolean;
  result: { key: string; size: number; last_modified: string }[];
  result_info?: { cursor?: string; is_truncated?: boolean };
};

// Restricted to the synthetic-only Worker. Do not fetch unknown objects,
// log provider responses or accept new fields without a retention review.
export async function verifyDiagnostics(get: (path: string) => Promise<unknown>, now: number) {
  const operations = (await get("/objects?prefix=operations%2F&limit=100")) as Listing;
  check(
    operations.success === true &&
      Array.isArray(operations.result) &&
      !operations.result_info?.cursor &&
      !operations.result_info?.is_truncated,
    "incomplete diagnostics inventory",
  );
  let freshReceipts = 0;
  let telemetry = 0;
  const seen = new Set<string>();
  for (const item of operations.result) {
    const [prefix, kind, id, ...extra] = item.key.split("/");
    check(
      prefix === "operations" &&
        (kind === "receipts" || kind === "telemetry") &&
        id &&
        uuid.test(id) &&
        extra.length === 0 &&
        !seen.has(item.key) &&
        item.size > 0 &&
        item.size <= 1024,
      "unexpected diagnostic object",
    );
    seen.add(item.key);
    const age = now - Date.parse(item.last_modified);
    check(age >= 0 && age < (kind === "receipts" ? 400 : 30) * day, "diagnostic retention");
    const value = await get(`/objects/${encodeURIComponent(item.key)}`);
    if (kind === "telemetry") {
      check(isDeepStrictEqual(value, { canaryPassed: 1 }), "telemetry shape");
      telemetry++;
      continue;
    }
    check(
      typeof value === "object" &&
        value !== null &&
        "started" in value &&
        typeof value.started === "string" &&
        "completed" in value &&
        typeof value.completed === "string" &&
        "operation" in value,
      "receipt fields",
    );
    const start = Date.parse(value.started);
    const end = Date.parse(value.completed);
    check(
      typeof value.operation === "string" &&
        uuid.test(value.operation) &&
        Number.isFinite(start) &&
        start <= end &&
        end <= now &&
        now - start < 400 * day &&
        isDeepStrictEqual(value, {
          operation: value.operation,
          started: new Date(start).toISOString(),
          completed: new Date(end).toISOString(),
          envelope: currentEnvelopeVersion,
          synthetic: "passed",
          privateIngestionAllowed: false,
        }),
      "receipt shape",
    );
    if (now - end < 30 * day) freshReceipts++;
  }
  check(freshReceipts > 0 && freshReceipts === telemetry, "recent synthetic evidence");
  const temporary = (await get(
    "/objects?prefix=inbox-signal%2Fv1%2Ftemporary_work%2F&limit=1",
  )) as Listing;
  check(
    temporary.success === true &&
      Array.isArray(temporary.result) &&
      !temporary.result.length &&
      !temporary.result_info?.cursor &&
      !temporary.result_info?.is_truncated,
    "temporary object cleanup",
  );
}
