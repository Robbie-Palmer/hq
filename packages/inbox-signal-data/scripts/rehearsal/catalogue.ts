import { fixtureBytes } from "./fixture";
import { createHash } from "node:crypto";
import { databaseStores } from "../../src/store-inventory";
import { encryptedContentClasses, type EncryptedEnvelopeMetadata } from "../../src/object-storage";
import { encrypt } from "./envelope";
import { check, type Database } from "./stores";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export async function message(
  account: string,
  thread: string,
  marker: string,
  original: CryptoKey,
  purge: boolean,
) {
  const id = crypto.randomUUID();
  const objects = [];
  for (const kind of encryptedContentClasses) {
    if (!purge && kind !== "raw_mime" && kind !== "attachment") continue;
    const data = fixtureBytes(kind, id, thread, marker, purge);
    const encrypted = await encrypt(account, kind, data, original);
    objects.push({ ...encrypted, digest: hash(data), length: data.length });
  }
  return {
    id,
    account,
    thread,
    objects,
    media: purge ? "application/octet-stream" : "text/plain",
    action: purge ? "archive_delete" : "mailbox_delete",
  };
}
export type Message = Awaited<ReturnType<typeof message>>;
export type Item = Message["objects"][number];

// SQL templates here accept only locally generated UUIDs, digests, base64 and constants.
// No provider response, CLI argument or mail payload is ever interpolated.
export async function seed(db: Database, account: string) {
  const event = crypto.randomUUID();
  await db.exec(`
    INSERT INTO mailbox_account (id,provider,provider_account_id) VALUES ('${account}','microsoft_graph','${account}');
    INSERT INTO provider_sync_state (account_id,resource_kind,cursor) VALUES ('${account}','messages','synthetic');
    INSERT INTO audit_event (id,event_type,actor_type,subject_type,subject_id,payload,event_hash,occurred_at)
      VALUES ('${event}','started','system','rehearsal','${event}','{}','${hash(event)}',now());
  `);
}

export async function record(db: Database, m: Message) {
  const { id, account, objects } = m;
  const raw = objects.find((o) => o.metadata.contentClass === "raw_mime");
  const attachment = objects.find((o) => o.metadata.contentClass === "attachment");
  check(raw && attachment, "fixture coverage");
  const deliver = (
    deliveryId: string,
  ) => `INSERT INTO mail_message (id,account_id,provider_message_id,provider_thread_id,raw_object_id,observed_at)
    VALUES ('${deliveryId}','${account}','${id}','${m.thread}','${raw.metadata.objectId}',now())
    ON CONFLICT (account_id,provider_message_id) DO NOTHING;`;
  await db.exec(`${objects
    .map(
      ({ metadata: o, key, digest, length }) => `
    INSERT INTO content_hash (id,account_id,digest,byte_length) VALUES ('${o.objectId}','${account}','${digest}',${length});
    INSERT INTO content_object (id,account_id,content_hash_id,content_class,object_key,key_version,nonce_base64,wrapped_data_key_base64)
      VALUES ('${o.objectId}','${account}','${o.objectId}','${o.contentClass}','${key}','${o.keyVersion}','${o.nonceBase64}','${o.wrappedDataKeyBase64}');`,
    )
    .join("")}
    ${deliver(id)}
    ${deliver(crypto.randomUUID())}
    INSERT INTO mail_attachment (id,account_id,message_id,provider_attachment_id,content_object_id,media_type,byte_length)
      VALUES ('${id}','${account}','${id}','${id}','${attachment.metadata.objectId}','${m.media}',${attachment.length});
    INSERT INTO evidence (account_id,message_id,attachment_id,content_object_id,kind,locator,content_digest,captured_at)
      VALUES ('${account}','${id}','${id}','${raw.metadata.objectId}','classification','{"source":"${id}"}','${raw.digest}',now());
    INSERT INTO action_proposal (id,account_id,proposal_type,state,idempotency_key,summary,rationale)
      VALUES ('${id}','${account}','${m.action}','approved','${id}','synthetic','rehearsal');
    INSERT INTO action_manifest (id,proposal_id,version,digest,operations)
      VALUES ('${id}','${id}',1,'${hash(id)}','[{"target":"${id}"}]');
    INSERT INTO approval (proposal_id,manifest_id,sequence,decision,decided_by,decided_at)
      VALUES ('${id}','${id}',1,'approved','fixture',now());
  `);
}

// Capture a reversible action or simulated provider effect. Never issue a purge receipt here.
export async function executeOnce(db: Database, m: Message, manifest: string = m.id) {
  const { id, account } = m;
  const rows = await db.rows(`
    WITH claimed AS (
      INSERT INTO idempotency_key (account_id,scope,key,request_digest,result,completed_at)
        VALUES ('${account}','${m.action}','${id}','${hash(id)}','{"target":"${id}"}',now())
        ON CONFLICT DO NOTHING RETURNING key
    )
    INSERT INTO action_outcome (proposal_id,manifest_id,attempt,state,details,started_at,finished_at)
      SELECT '${id}','${manifest}',1,'succeeded','{}',now(),now() FROM claimed RETURNING attempt`);
  return rows.length === 1;
}

export async function verifyEnvelope(db: Database, item: Item, meta: EncryptedEnvelopeMetadata) {
  const result =
    await db.rows(`SELECT 1 FROM content_object c JOIN content_hash h ON h.id=c.content_hash_id
    WHERE c.id='${meta.objectId}' AND c.account_id='${meta.accountId}' AND object_key='${item.key}'
    AND content_class='${meta.contentClass}' AND object_version=${meta.objectVersion}
    AND key_version='${meta.keyVersion}' AND wrapped_data_key_base64='${meta.wrappedDataKeyBase64}'
    AND nonce_base64='${meta.nonceBase64}' AND envelope_version=${meta.envelopeVersion}
    AND ciphertext_algorithm='${meta.ciphertextAlgorithm}' AND key_wrap_algorithm='${meta.keyWrapAlgorithm}'
    AND digest='${item.digest}'`);
  check(result.length === 1, "stored envelope");
}

export const scope = (m: Message) =>
  `id IN (${m.objects.map((o) => `'${o.metadata.objectId}'`).join(",")})`;

export async function erase(db: Database, m: Message) {
  const id = m.id;
  await db.exec(`BEGIN;
    DELETE FROM action_outcome WHERE proposal_id='${id}';
    DELETE FROM approval WHERE proposal_id='${id}';
    DELETE FROM action_manifest WHERE proposal_id='${id}';
    DELETE FROM action_proposal WHERE id='${id}';
    DELETE FROM idempotency_key WHERE key='${id}';
    DELETE FROM evidence WHERE message_id='${id}';
    DELETE FROM mail_attachment WHERE message_id='${id}';
    DELETE FROM mail_message WHERE id='${id}';
    DELETE FROM content_object WHERE ${scope(m)};
    DELETE FROM content_hash h WHERE ${scope(m)} AND NOT EXISTS (SELECT 1 FROM content_object WHERE content_hash_id=h.id);
    COMMIT;`);
}

export async function integrity(
  db: Database,
  retained: Message,
  target: Message,
  marker: string,
  purged: boolean,
) {
  const rows = await db.rows(`SELECT m.id FROM mail_message m
    JOIN mail_attachment a ON a.message_id=m.id
    JOIN evidence e ON e.message_id=m.id AND e.attachment_id=a.id AND e.content_object_id=m.raw_object_id
    JOIN content_object raw ON raw.id=m.raw_object_id
    JOIN content_object doc ON doc.id=a.content_object_id
    JOIN action_manifest act ON act.proposal_id=m.id
    JOIN action_outcome outcome ON outcome.manifest_id=act.id
    JOIN idempotency_key k ON k.key=m.id::text
    WHERE m.provider_thread_id='${retained.thread}' AND raw.archive_state=doc.archive_state`);
  check(
    rows.length === (purged ? 1 : 2) &&
      rows.some((r) => r.id === retained.id) &&
      rows.some((r) => r.id === target.id) === !purged,
    "archive integrity",
  );
  const forbidden = [
    target.id,
    hash(target.id),
    ...target.objects.flatMap((o) => [
      o.metadata.objectId,
      o.digest,
      o.metadata.wrappedDataKeyBase64,
    ]),
  ];
  for (const table of databaseStores.flatMap((store) => store.tables)) {
    const records = await db.rows(`SELECT * FROM "${table}"`);
    const text = JSON.stringify(records);
    check(records.length > 0 && !text.includes(marker), "inventory coverage");
    if (purged) check(!forbidden.some((value) => text.includes(value)), "catalogue purge");
  }
}
