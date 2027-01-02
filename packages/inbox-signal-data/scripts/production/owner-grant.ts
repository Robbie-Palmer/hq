import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { z } from "zod";
import { encryptedContentClasses } from "../../src/object-storage";
import { requireCondition } from "../rehearsal/content-policy";

export const namespace = "inbox-signal-content.synthetic-inventory.v1";
export const prefix = "inbox-signal/v1/temporary_work/owner-verification/";
export const command = `${prefix}command`;
export const digest = (bytes: string | Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const uuid = z.uuidv4();
const item = z.strictObject({ id: uuid, digest: z.string().regex(/^[a-f0-9]{64}$/) });
const message = z.strictObject({ id: uuid, objects: z.array(item) });
export const manifestSchema = z
  .strictObject({
    operation: uuid,
    account: uuid,
    thread: uuid,
    retained: message,
    target: message,
  })
  .refine(({ retained, target }) => {
    const ids = [
      retained.id,
      target.id,
      ...[...retained.objects, ...target.objects].map((o) => o.id),
    ];
    return (
      retained.objects.length === 2 &&
      target.objects.length === encryptedContentClasses.length &&
      new Set(ids).size === ids.length
    );
  });
export type Manifest = z.infer<typeof manifestSchema>;
export const planSchema = z.strictObject({
  audience: z.literal(namespace),
  issued: z.int().positive(),
  slot: z.int().positive(),
  phase: z.enum(["prepare", "reconcile"]),
  manifest: manifestSchema,
});
export type Plan = z.infer<typeof planSchema>;

function field(value: string | Buffer) {
  const bytes = Buffer.from(value);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

// Accept only OpenSSH's v1 SSHSIG encoding with an unadorned Ed25519 key,
// the exact application namespace, no reserved fields, and SHA-512.
export async function verifyCommand(raw: string, pin: string, scheduled: number, now: number) {
  requireCondition(raw.length <= 4096);
  const { plan, proof } = z
    .strictObject({
      plan: planSchema,
      proof: z.base64().max(512),
    })
    .parse(JSON.parse(raw));
  requireCondition(
    plan.issued <= now &&
      plan.issued <= plan.slot &&
      plan.slot === scheduled &&
      now >= plan.slot &&
      now - plan.issued < 600 &&
      now - scheduled < 120,
  );
  const bytes = Buffer.from(proof, "base64");
  const blob = bytes.subarray(14, 65);
  const key = blob.subarray(19);
  const signature = bytes.subarray(-64);
  const fields = Buffer.concat([field(namespace), field(""), field("sha512")]);
  const algorithm = field("ssh-ed25519");
  const magic = Buffer.from("SSHSIG");
  requireCondition(
    digest(blob) === pin &&
      blob.equals(Buffer.concat([algorithm, field(key)])) &&
      bytes.equals(
        Buffer.concat([
          magic,
          Buffer.from([0, 0, 0, 1]),
          field(blob),
          fields,
          field(Buffer.concat([algorithm, field(signature)])),
        ]),
      ),
  );
  const hash = createHash("sha512").update(JSON.stringify(plan)).digest();
  const publicKey = await crypto.subtle.importKey("raw", new Uint8Array(key), "Ed25519", false, [
    "verify",
  ]);
  requireCondition(
    await crypto.subtle.verify(
      "Ed25519",
      publicKey,
      new Uint8Array(signature),
      Buffer.concat([magic, fields, field(hash)]),
    ),
  );
  return plan;
}
