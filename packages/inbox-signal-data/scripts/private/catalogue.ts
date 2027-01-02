import { encryptedObjectKey } from "../../src/object-storage";
import { requireCondition as ensure } from "../rehearsal/content-policy";
import type { Policy } from "./protocol";
import { object, type Live, type StoredPart } from "./journal";

export type Query = (sql: string, values?: string[]) => Promise<Record<string, unknown>[]>;
export type Transaction = <T>(fn: (query: Query) => Promise<T>) => Promise<T>;
// Provider disconnection stops imports. Owner recovery must survive cursor
// removal and scrubbing of the provider account identifier.
export async function lockArchive(query: Query, policy: Policy) {
  const rows = await query(
    "SELECT id FROM mailbox_account WHERE id=$1 AND provider='proton_bridge' AND archive_state='retained' FOR UPDATE",
    [policy.account],
  );
  ensure(rows.length === 1);
}
export async function lockWriter(query: Query, policy: Policy) {
  const row = await query(
    `SELECT id FROM mailbox_account WHERE id=$1 AND provider='proton_bridge'
  AND provider_account_id=$2 AND provider_state='active' AND archive_state='retained' FOR UPDATE`,
    [policy.account, policy.mailbox],
  );
  ensure(row.length === 1);
  const state = await query(
    "SELECT cursor FROM provider_sync_state WHERE account_id=$1 AND resource_kind='INBOX' FOR UPDATE",
    [policy.account],
  );
  ensure(state.length === 1);
  const match = String(state[0]?.cursor).match(/^(\d+):(\d+)$/);
  ensure(match && Number(match[1]) === policy.uidValidity);
  return Number(match[2]);
}
export async function audit(
  q: Query,
  type: "ingestion" | "archive_purge",
  event: "started" | "completed" | "blocked" | "failed",
  actor: "operator" | "system",
) {
  await q(
    `INSERT INTO audit_event (id,event_type,actor_type,subject_type,subject_id,payload,event_hash,occurred_at)
 VALUES ($1::uuid,$2,$3,$4,($1::uuid)::text,'{}',encode(sha256(convert_to(($1::uuid)::text,'UTF8')),'hex'),now())`,
    [crypto.randomUUID(), event, actor, type],
  );
}
export async function commit(
  q: Query,
  p: Policy,
  uid: number,
  ref: string,
  item: Live,
  parts: StoredPart[],
) {
  for (const part of parts) {
    const m = part.metadata;
    await q(
      `INSERT INTO content_hash(account_id,digest,byte_length) VALUES ($1,$2,$3)
   ON CONFLICT (account_id,algorithm,digest) DO NOTHING`,
      [p.account, part.digest, String(part.length)],
    );
    const inserted = await q(
      `INSERT INTO content_object (id,account_id,content_hash_id,content_class,object_key,key_version,nonce_base64,wrapped_data_key_base64)
    SELECT $1,$2,id,$3,$4,$5,$6,$7 FROM content_hash WHERE account_id=$2 AND algorithm='sha256' AND digest=$8 AND byte_length=$9 RETURNING id`,
      [
        part.id,
        p.account,
        m.contentClass,
        encryptedObjectKey(m),
        m.keyVersion,
        m.nonceBase64,
        m.wrappedDataKeyBase64,
        part.digest,
        String(part.length),
      ],
    );
    ensure(inserted.length === 1);
  }
  const raw = parts[0];
  ensure(raw);
  await q(
    `INSERT INTO mail_message(id,account_id,provider_message_id,raw_object_id,observed_at) VALUES($1,$2,$3,$4,now())`,
    [item.id, p.account, ref, raw.id],
  );
  for (const a of parts.slice(1)) {
    await q(
      `INSERT INTO mail_attachment(id,account_id,message_id,provider_attachment_id,content_object_id,byte_length)
    VALUES($1,$2,$3,$4,$1,$5)`,
      [a.id, p.account, item.id, `${ref}:${a.id}`, String(a.length)],
    );
  }
  const updated = await q(
    `UPDATE provider_sync_state SET cursor=$2,last_successful_at=now(),updated_at=now()
  WHERE account_id=$1 AND resource_kind='INBOX' RETURNING id`,
    [p.account, `${p.uidValidity}:${uid}`],
  );
  ensure(updated.length === 1);
  await audit(q, "ingestion", "completed", "system");
}

export async function checkLinks(
  q: Query,
  account: string,
  ref: string,
  id: string,
  ids: string[],
  allowMissing = false,
) {
  const params = [account, id];
  const messages = await q(
    "SELECT raw_object_id,provider_message_id FROM mail_message WHERE account_id=$1 AND id=$2",
    params,
  );
  if (!messages.length && allowMissing) {
    const orphan = await q(
      `SELECT 1 FROM content_object WHERE account_id=$1 AND id=ANY($2::uuid[])`,
      [account, `{${ids.join(",")}}`],
    );
    ensure(!orphan.length);
    return;
  }
  ensure(
    messages.length === 1 &&
      messages[0]?.raw_object_id === ids[0] &&
      messages[0]?.provider_message_id === ref,
  );
  const links = await q(
    "SELECT content_object_id FROM mail_attachment WHERE account_id=$1 AND message_id=$2",
    params,
  );
  ensure(
    links.length === ids.length - 1 &&
      ids.slice(1).every((key) => links.some((row) => row.content_object_id === key)),
  );
  const rows = await q(
    "SELECT id,object_key,object_version FROM content_object WHERE account_id=$1 AND id=ANY($2::uuid[])",
    [account, `{${ids.join(",")}}`],
  );
  ensure(
    rows.length === ids.length &&
      ids.every((key, i) =>
        rows.some(
          (row) =>
            row.id === key &&
            row.object_version === 1 &&
            row.object_key === encryptedObjectKey(object(account, key, i)),
        ),
      ),
  );
}

export async function checkReadable(q: Query, account: string, part: StoredPart) {
  const meta = part.metadata;
  const rows = await q(
    `SELECT 1 FROM content_object o JOIN content_hash h ON o.content_hash_id=h.id AND o.account_id=h.account_id
   WHERE o.account_id=$1 AND o.id=$2 AND o.archive_state='retained' AND o.content_class=$3 AND o.envelope_version=$4
   AND o.key_version=$5 AND o.nonce_base64=$6 AND o.wrapped_data_key_base64=$7
   AND h.algorithm='sha256' AND h.digest=$8 AND h.byte_length=$9`,
    [
      account,
      part.id,
      meta.contentClass,
      String(meta.envelopeVersion),
      meta.keyVersion,
      meta.nonceBase64,
      meta.wrappedDataKeyBase64,
      part.digest,
      String(part.length),
    ],
  );
  ensure(rows.length === 1);
}

// The first release creates no other copies, proposals or derived data.
// An unrecognized dependency blocks deletion before any ciphertext is removed.
export async function checkScope(q: Query, account: string, id: string, ids: string[]) {
  const extra = await q(
    `SELECT 1 WHERE EXISTS(SELECT 1 FROM evidence WHERE account_id=$1 AND
    (message_id=$2 OR content_object_id=ANY($3::uuid[]) OR attachment_id=ANY($3::uuid[])))
  OR EXISTS(SELECT 1 FROM action_proposal WHERE account_id=$1)
  OR EXISTS(SELECT 1 FROM content_object WHERE account_id=$1 AND content_class NOT IN ('raw_mime','attachment'))
  OR EXISTS(SELECT 1 FROM mail_message WHERE raw_object_id=ANY($3::uuid[]) AND id<>$2)
  OR EXISTS(SELECT 1 FROM mail_attachment WHERE content_object_id=ANY($3::uuid[]) AND message_id<>$2)`,
    [account, id, `{${ids.join(",")}}`],
  );
  ensure(extra.length === 0);
}
export async function pending(q: Query, account: string, item: Live) {
  const ids = `{${item.parts.map((p) => p.id).join(",")}}`;
  const args = [account, ids];
  if (item.state === "pending") {
    await q(
      `UPDATE content_object SET archive_state='pending_archive_deletion', deletion_requested_at=to_timestamp($3),recovery_until=to_timestamp($4)
    WHERE account_id=$1 AND id=ANY($2::uuid[])`,
      [...args, String(item.request.requested), String(item.request.deadline)],
    );
  } else {
    await q(
      `UPDATE content_object SET archive_state='retained',deletion_requested_at=NULL,recovery_until=NULL
    WHERE account_id=$1 AND id=ANY($2::uuid[])`,
      args,
    );
  }
}

export async function erase(q: Query, account: string, id: string, ids: string[]) {
  const scope = [account, id],
    objects = [account, `{${ids.join(",")}}`];
  await q("DELETE FROM mail_attachment WHERE account_id=$1 AND message_id=$2", scope);
  await q("DELETE FROM mail_message WHERE account_id=$1 AND id=$2", scope);
  const hashes = await q(
    "DELETE FROM content_object WHERE account_id=$1 AND id=ANY($2::uuid[]) RETURNING content_hash_id",
    objects,
  );
  for (const row of hashes) {
    await q(
      `DELETE FROM content_hash h WHERE account_id=$1 AND h.id=$2 AND NOT EXISTS(SELECT 1 FROM content_object WHERE content_hash_id=h.id)`,
      [account, String(row.content_hash_id)],
    );
  }
  const remains = await q(
    `SELECT 1 WHERE EXISTS(SELECT 1 FROM mail_message WHERE account_id=$1 AND id=$2)
    OR EXISTS(SELECT 1 FROM mail_attachment WHERE account_id=$1 AND message_id=$2)
    OR EXISTS(SELECT 1 FROM content_object WHERE account_id=$1 AND id=ANY($3::uuid[]))
    OR EXISTS(SELECT 1 FROM content_hash h WHERE account_id=$1 AND NOT EXISTS(SELECT 1 FROM content_object WHERE content_hash_id=h.id))`,
    [...scope, objects[1] as string],
  );
  ensure(!remains.length);
}
