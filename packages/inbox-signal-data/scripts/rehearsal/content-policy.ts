import { z } from "zod";
import { encryptedContentClasses, expiresAt } from "../../src/object-storage";

export const day = 86400;
const time = z.int().nonnegative();
const id = z.uuidv4();
const reason = z.enum(["legal", "contract", "tax", "warranty", "dispute", "security"]);
const identity = {
  accountId: id,
  objectId: id,
  objectVersion: z.int().positive(),
  contentClass: z.enum(encryptedContentClasses),
};
export const grantSchema = z.strictObject({
  ...identity,
  iss: z.literal("inbox-signal-owner"),
  sub: id,
  aud: z.literal("inbox-signal-rehearsal"),
  iat: time,
  exp: time,
  jti: id,
  revision: z.int().positive(),
  action: z.enum(["read", "revoke", "hold", "release", "request", "restore", "confirm"]),
  operation: id.optional(),
  deadline: time.optional(),
  reason: reason.optional(),
});
export type Grant = z.infer<typeof grantSchema>;

const request = z.strictObject({ operation: id, requestedAt: time, deadline: time });
const hold = z.strictObject({ reason, owner: id, started: time, reviewBy: time });
const envelope = z.strictObject({
  ...identity,
  envelopeVersion: z.literal(1),
  keyVersion: z.enum(["fixture-v1", "content-v1"]),
  ciphertextAlgorithm: z.literal("AES-256-GCM"),
  keyWrapAlgorithm: z.literal("AES-256-KW"),
  nonceBase64: z.string(),
  wrappedDataKeyBase64: z.string(),
});
const record = {
  revision: z.int().positive(),
  owner: id,
  metadata: envelope,
  createdAt: time,
  writtenAt: time,
};

// Only the object checkpoint lives here. Other stores must verify their own
// deletion before an archive-wide receipt can be committed.
export const checkpoint = z.discriminatedUnion("state", [
  z.strictObject({ ...record, state: z.literal("retained"), hold: hold.optional() }),
  z.strictObject({ ...record, state: z.literal("pending"), request }),
  z.strictObject({
    ...record,
    state: z.literal("committed"),
    request,
    confirmation: id,
    approvedAt: time,
  }),
  z.strictObject({ ...record, state: z.literal("expired"), operation: id }),
  z.strictObject({ state: z.literal("absent"), operation: id, completedAt: time }),
]);
export type Checkpoint = z.infer<typeof checkpoint>;
export type Live = Exclude<Checkpoint, { state: "absent" }>;

export function requireCondition(ok: unknown): asserts ok {
  if (!ok) throw new Error("Content operation denied");
}
export function due(item: Live, now: number) {
  const expires = expiresAt(item.metadata.contentClass, new Date(item.createdAt * 1000));
  return expires !== null && now * 1000 >= expires.getTime();
}
function deadline(item: Live, requestedAt: number) {
  const locked = ["raw_mime", "retained_document"].includes(item.metadata.contentClass);
  return Math.max(requestedAt + 30 * day, locked ? item.writtenAt + 7 * day : 0);
}
export function verifyCommit(item: Extract<Live, { state: "committed" }>, now: number) {
  const req = item.request;
  requireCondition(
    req.operation !== item.confirmation &&
      req.requestedAt >= item.createdAt &&
      req.deadline >= deadline(item, req.requestedAt) &&
      item.approvedAt >= req.deadline &&
      item.approvedAt <= now,
  );
}

function base(item: Live) {
  const { owner, createdAt, writtenAt, metadata, revision } = item;
  return { owner, createdAt, writtenAt, metadata, revision: revision + 1 };
}

export function transition(item: Live, grant: Grant, now: number): Live {
  requireCondition(item.state === "retained" || item.state === "pending");
  const next = base(item);
  switch (grant.action) {
    case "revoke":
      return { ...item, revision: next.revision };
    case "hold":
      requireCondition(grant.reason && expiresAt(item.metadata.contentClass, new Date(0)) === null);
      return {
        ...next,
        state: "retained",
        hold: { reason: grant.reason, owner: item.owner, started: now, reviewBy: now + 365 * day },
      };
    case "release":
      requireCondition(item.state === "retained" && item.hold && item.hold.owner === grant.sub);
      return { ...next, state: "retained" };
    case "request":
      requireCondition(
        item.state === "retained" &&
          !item.hold &&
          grant.deadline !== undefined &&
          grant.deadline >= deadline(item, now),
      );
      return {
        ...next,
        state: "pending",
        request: { operation: grant.jti, requestedAt: now, deadline: grant.deadline },
      };
    case "restore":
      requireCondition(item.state === "pending" && grant.operation === item.request.operation);
      return { ...next, state: "retained" };
    case "confirm": {
      requireCondition(
        item.state === "pending" &&
          grant.operation === item.request.operation &&
          grant.deadline === item.request.deadline &&
          grant.iat >= item.request.deadline,
      );
      const committed = {
        ...next,
        state: "committed" as const,
        request: item.request,
        confirmation: grant.jti,
        approvedAt: now,
      };
      verifyCommit(committed, now);
      return committed;
    }
    default:
      throw new Error("Invalid transition");
  }
}
