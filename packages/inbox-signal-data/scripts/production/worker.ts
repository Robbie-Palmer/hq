import { archiveRequest, deny } from "../private/archive";
import { catalogue } from "../private/neon";
import { endpoint, policySchema } from "../private/protocol";
import { command, prefix, verifyCommand } from "./owner-grant";
import { signingPin } from "./owner-pin";
import { runInventory, type Storage } from "./inventory";
import { Buffer } from "node:buffer";
import {
  purgeAndVerifyEncryptedObject,
  type EncryptedObjectBucket,
} from "../../src/object-storage";
import { encrypt, generateWrappingKey, parameters, rewrap, unwrap } from "../rehearsal/envelope";

type Bucket = Omit<EncryptedObjectBucket, "get"> & {
  put(key: string, data: ArrayBuffer | string): Promise<unknown>;
  get(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
};
type Bindings = {
  ARCHIVE: Bucket;
  INBOX_SIGNAL_KEK_V1: string;
  INBOX_SIGNAL_PRIVATE_POLICY?: string;
  INBOX_SIGNAL_CATALOGUE?: string;
};

async function activeKey(value: string) {
  const entry = JSON.parse(value);
  const activated = Date.parse(entry.activatedAt);
  const expiry = new Date(activated);
  expiry.setUTCFullYear(expiry.getUTCFullYear() + 1);
  if (
    entry.status !== "active" ||
    entry.version !== 1 ||
    !Number.isFinite(activated) ||
    activated > Date.now() ||
    expiry.getTime() <= Date.now() ||
    !/^[A-Za-z0-9+/]{43}=$/.test(entry.key)
  ) {
    throw new Error("Inactive key");
  }
  const raw = Buffer.from(entry.key, "base64");
  try {
    return await crypto.subtle.importKey("raw", raw, "AES-KW", false, ["wrapKey", "unwrapKey"]);
  } finally {
    raw.fill(0);
  }
}

// No caller-selected keys, payloads, destinations or read capability.
// A canary always starts with an ephemeral key, then rewraps into the active version.
async function canary({ ARCHIVE: bucket }: Bindings, active: CryptoKey) {
  const temporary = await generateWrappingKey();
  const fixture = Buffer.from(crypto.randomUUID());
  const item = await encrypt(crypto.randomUUID(), "temporary_work", fixture, temporary);
  if (await bucket.get(item.key)) throw new Error("Collision");
  try {
    await bucket.put(item.key, item.bytes);
    const rotated = {
      ...(await rewrap(item.metadata, temporary, active)),
      keyVersion: "content-v1",
    };
    const stored = await bucket.get(item.key);
    if (!stored) throw new Error("Missing canary");
    const bytes = await stored.arrayBuffer();
    if (Buffer.from(bytes).includes(fixture)) throw new Error("Unexpected plaintext");
    const restored = await crypto.subtle.decrypt(
      parameters(rotated),
      await unwrap(rotated, active),
      bytes,
    );
    if (!Buffer.from(restored).equals(fixture)) throw new Error("Read mismatch");
  } finally {
    await purgeAndVerifyEncryptedObject(bucket, item.key);
  }
}

export async function serveArchive(
  request: Request,
  env: Bindings,
  connect: typeof catalogue,
  clock?: () => number,
) {
  try {
    if (request.url !== endpoint || !env.INBOX_SIGNAL_PRIVATE_POLICY || !env.INBOX_SIGNAL_CATALOGUE)
      return deny();
    return await archiveRequest(
      request,
      {
        policy: policySchema.parse(JSON.parse(env.INBOX_SIGNAL_PRIVATE_POLICY)),
        transaction: connect(env.INBOX_SIGNAL_CATALOGUE),
        bucket: env.ARCHIVE as Storage,
        kek: await activeKey(env.INBOX_SIGNAL_KEK_V1),
      },
      clock,
    );
  } catch {
    return deny();
  }
}

export default {
  async fetch(request: Request, env: Bindings) {
    return serveArchive(request, env, catalogue);
  },
  async scheduled(_event: unknown, env: Bindings) {
    if (env.INBOX_SIGNAL_PRIVATE_POLICY || env.INBOX_SIGNAL_CATALOGUE)
      throw Error("Canary disabled");
    const started = new Date().toISOString();
    let failure: "authorization" | "inventory" | undefined;
    try {
      const active = await activeKey(env.INBOX_SIGNAL_KEK_V1);
      const job = await env.ARCHIVE.get(command);
      let operation: string = crypto.randomUUID();
      if (job) {
        failure = "authorization";
        const scheduled = (_event as { scheduledTime: number }).scheduledTime;
        const plan = await verifyCommand(
          Buffer.from(await job.arrayBuffer()).toString(),
          signingPin,
          Math.floor(scheduled / 60000) * 60,
          Math.floor(Date.now() / 1000),
        );
        failure = "inventory";
        await runInventory(env.ARCHIVE as Storage, active, plan);
        if (plan.phase === "prepare") return;
        operation = plan.manifest.operation;
      } else {
        await canary(env, active);
      }
      const completed = new Date().toISOString();
      await env.ARCHIVE.put(
        `operations/telemetry/${operation}`,
        JSON.stringify({ canaryPassed: 1 }),
      );
      await env.ARCHIVE.put(
        `operations/receipts/${operation}`,
        JSON.stringify({
          operation,
          started,
          completed,
          synthetic: "passed",
          envelope: 1,
          privateIngestionAllowed: false,
        }),
      );
    } catch {
      if (failure) await env.ARCHIVE.put(`${prefix}failure`, failure);
      throw new Error("Content canary failed");
    }
  },
};
