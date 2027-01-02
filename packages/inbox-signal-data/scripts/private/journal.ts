import { Buffer } from "node:buffer";
import PostalMime from "postal-mime";
import { z } from "zod";
import {
  encryptedObjectKey,
  validateEnvelopeMetadata,
  type EncryptedEnvelopeMetadata,
} from "../../src/object-storage";
import { encrypt, parameters, unwrap } from "../rehearsal/envelope";
import { requireCondition as ensure } from "../rehearsal/content-policy";
import type { Storage } from "../production/inventory";
import { hash, limit, type Policy } from "./protocol";

const uuid = z.uuidv4(),
  time = z.int().nonnegative();
const sha = z.string().regex(/^[0-9a-f]{64}$/);
const part = z.strictObject({ id: uuid, digest: sha, length: time.max(limit) });
const manifest = z.strictObject({
  id: uuid,
  revision: z.int().positive(),
  parts: z.array(part).min(1).max(17),
  written: time,
});
const request = z.strictObject({
  approval: uuid,
  operation: uuid,
  requested: time,
  deadline: time,
  manifest: sha,
  owner: uuid,
});
const retained = manifest.extend({
  state: z.literal("retained"),
  hold: z
    .strictObject({
      reason: z.enum(["legal", "contract", "tax", "warranty", "dispute", "security"]),
      owner: uuid,
      started: time,
      reviewBy: time,
    })
    .optional(),
});
const journal = z.discriminatedUnion("state", [
  manifest.extend({ state: z.literal("writing") }),
  retained,
  manifest.extend({ state: z.literal("pending"), request }),
  manifest.extend({ state: z.literal("deleting"), request, confirmation: uuid, approved: time }),
  z.strictObject({
    state: z.literal("absent"),
    id: uuid,
    ids: z.array(uuid).min(1).max(17),
    operation: uuid,
    completed: time,
  }),
]);
export type RecordState = z.infer<typeof journal>;
export type Live = Exclude<RecordState, { state: "absent" }>;
export type Part = Live["parts"][number];
export type StoredPart = Part & { metadata: EncryptedEnvelopeMetadata };
export const reference = (policy: Policy, uid: number) =>
  hash([policy.account, "INBOX", policy.uidValidity, uid].join(":"));
export function object(accountId: string, id: string, index: number) {
  return {
    accountId,
    objectId: id,
    contentClass: index === 0 ? ("raw_mime" as const) : ("attachment" as const),
    objectVersion: 1,
  };
}
export const fingerprint = (item: Live) => hash(JSON.stringify([item.id, item.parts]));
export function entry(bucket: Storage, policy: Policy, uid: number) {
  const ref = reference(policy, uid);
  const key = `proton-journal/v1/${ref}`;
  let etag: string | undefined;
  async function load() {
    const data = await bucket.get(key);
    if (!data) return null;
    etag = data.etag;
    return journal.parse(JSON.parse(Buffer.from(await data.arrayBuffer()).toString()));
  }
  async function save(value: RecordState) {
    const raw = JSON.stringify(journal.parse(value));
    ensure(
      await bucket.put(key, raw, {
        onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" },
      }),
    );
    ensure(JSON.stringify(await load()) === raw);
  }
  return { ref, load, save };
}

export async function split(source: string) {
  const raw = Buffer.from(source, "base64");
  ensure(
    raw.length > 0 &&
      raw.length <= limit &&
      raw.toString("base64") === source &&
      raw.includes("\r\n\r\n"),
  );
  const mail = await PostalMime.parse(raw, {
    forceRfc822Attachments: true,
    maxHeadersSize: 65536,
    maxNestingDepth: 12,
    maxPartCount: 64,
  });
  ensure(mail.headers.length && mail.attachments.length <= 16);
  const attachments = mail.attachments.map(({ content }) => {
    ensure(typeof content !== "string");
    return Buffer.from(new Uint8Array(content));
  });
  ensure(attachments.reduce((n, b) => n + b.length, 0) <= limit);
  return [raw, ...attachments];
}

// Save each envelope independently before its ciphertext. A lost acknowledgment
// can be retried without replacing a locked object or reusing a nonce.
export async function storePart(
  bucket: Storage,
  kek: CryptoKey,
  account: string,
  part: Part,
  index: number,
  bytes: Buffer<ArrayBuffer>,
) {
  const identity = object(account, part.id, index);
  const key = encryptedObjectKey(identity);
  const envelope = `proton-envelopes/v1/${part.id}`;
  ensure(bytes.length === part.length && hash(bytes) === part.digest);
  const existing = await bucket.get(key);
  if (!existing) {
    const encrypted = await encrypt(account, identity.contentClass, bytes, kek, part.id);
    const prior = await bucket.get(envelope);
    if (prior) await prior.arrayBuffer();
    ensure(
      await bucket.put(
        envelope,
        JSON.stringify({ ...encrypted.metadata, keyVersion: "content-v1" }),
        {
          onlyIf: prior ? { etagMatches: prior.etag } : { etagDoesNotMatch: "*" },
        },
      ),
    );
    ensure(await bucket.put(key, encrypted.bytes, { onlyIf: { etagDoesNotMatch: "*" } }));
  }
  const metadata = await loadEnvelope(bucket, account, part.id, index);
  const restored = await decrypt(bucket, kek, metadata, part, existing);
  try {
    ensure(restored.equals(bytes));
  } finally {
    restored.fill(0);
  }
  return { ...part, metadata };
}

export async function loadEnvelope(bucket: Storage, account: string, id: string, index: number) {
  const stored = await bucket.get(`proton-envelopes/v1/${id}`);
  ensure(stored);
  const metadata: unknown = JSON.parse(Buffer.from(await stored.arrayBuffer()).toString());
  validateEnvelopeMetadata(metadata);
  ensure(
    metadata.keyVersion === "content-v1" &&
      encryptedObjectKey(metadata) === encryptedObjectKey(object(account, id, index)),
  );
  return metadata;
}
export async function decrypt(
  bucket: Storage,
  kek: CryptoKey,
  metadata: EncryptedEnvelopeMetadata,
  part: Part,
  existing?: Awaited<ReturnType<Storage["get"]>>,
) {
  const stored = existing ?? (await bucket.get(encryptedObjectKey(metadata)));
  ensure(stored);
  const bytes = Buffer.from(
    await crypto.subtle.decrypt(
      parameters(metadata),
      await unwrap(metadata, kek),
      await stored.arrayBuffer(),
    ),
  );
  ensure(bytes.length === part.length && hash(bytes) === part.digest);
  return bytes;
}
