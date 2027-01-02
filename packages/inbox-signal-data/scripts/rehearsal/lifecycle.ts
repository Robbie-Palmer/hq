import { fixtureMarker } from "./fixture";
import { createHash } from "node:crypto";
import { archiveReads, expireEncryptedObject } from "../../src/archive-access";
import { encryptedObjectKey, purgeAndVerifyEncryptedObject } from "../../src/object-storage";
import {
  erase,
  executeOnce,
  integrity,
  message,
  record,
  scope,
  seed,
  verifyEnvelope,
  type Item,
  type Message,
} from "./catalogue";
import { sampleStore, type Remote } from "./dvc";
import { encrypt, generateWrappingKey, parameters, rewrap, unwrap } from "./envelope";
import { check, migrate, type Archive, type Database, type Environment } from "./stores";

async function read(bucket: Archive, item: Item, key: CryptoKey) {
  const bytes = await bucket.get(item.key);
  if (bytes === null) return null;
  check(Buffer.from(bytes).equals(Buffer.from(item.bytes)), "ciphertext mismatch");
  const dataKey = await unwrap(item.metadata, key);
  const data = await crypto.subtle.decrypt(
    parameters(item.metadata),
    dataKey,
    new Uint8Array(bytes),
  );
  check(createHash("sha256").update(Buffer.from(data)).digest("hex") === item.digest, "decryption");
  return Buffer.from(data);
}

async function pending(db: Database, m: Message, retry: boolean) {
  await db.exec(`UPDATE content_object SET archive_state='pending_archive_deletion',
    deletion_requested_at=now(),recovery_until=now()+interval '${retry ? "1 second" : "30 days"}' WHERE ${scope(m)}`);
  await verifyPending(db, m);
}

async function verifyPending(db: Database, m: Message) {
  const rows = await db.rows(`SELECT id FROM content_object WHERE ${scope(m)}
    AND archive_state='pending_archive_deletion' AND recovery_until>deletion_requested_at`);
  check(rows.length === m.objects.length, "archive pending");
}

async function approve(db: Database, m: Message, manifest: string = m.id) {
  await db.exec(`INSERT INTO approval (proposal_id,manifest_id,sequence,decision,decided_by,decided_at)
    VALUES ('${m.id}','${manifest}',2,'approved','fixture',now())`);
}

// Only isolated fixture branches use this shortened recovery period.
// Bind the second request to its own immutable manifest and database deadline.
async function requestPurge(db: Database, m: Message, operation: string) {
  await pending(db, m, true);
  const [row] =
    await db.rows(`SELECT DISTINCT (extract(epoch from recovery_until)*1000000)::bigint::text AS deadline
    FROM content_object WHERE ${scope(m)}`);
  const deadline = String(row?.deadline);
  check(/^\d+$/.test(deadline), "recovery clock");
  const operations = JSON.stringify([{ operation, deadline, keys: m.objects.map((o) => o.key) }]);
  const digest = createHash("sha256").update(operations).digest("hex");
  await db.exec(`INSERT INTO action_manifest (id,proposal_id,version,digest,operations)
      VALUES ('${operation}','${m.id}',2,'${digest}','${operations}');
    INSERT INTO approval (proposal_id,manifest_id,sequence,decision,decided_by,decided_at)
      VALUES ('${m.id}','${operation}',1,'approved','fixture',now())`);
  return async (version: number) => {
    const result = await db.rows(`SELECT c.object_key FROM content_object c
      JOIN action_proposal p ON p.id='${m.id}' AND p.account_id=c.account_id
      JOIN action_manifest a ON a.proposal_id=p.id AND a.id='${operation}'
      JOIN approval first_vote ON first_vote.manifest_id=a.id AND first_vote.proposal_id=p.id AND first_vote.sequence=1
      JOIN approval final_vote ON final_vote.manifest_id=a.id AND final_vote.proposal_id=p.id AND final_vote.sequence=2
      WHERE c.account_id='${m.account}' AND c.object_version=${version}
        AND p.state='approved' AND p.proposal_type='archive_delete' AND (p.expires_at IS NULL OR p.expires_at>now())
        AND a.version=2 AND a.digest='${digest}' AND a.operations='${operations}'::jsonb
        AND c.archive_state='pending_archive_deletion' AND c.recovery_until<=now()
        AND extract(epoch from c.recovery_until)*1000000=${deadline}
        AND first_vote.decision='approved' AND first_vote.decided_at>=c.deletion_requested_at
        AND first_vote.decided_at<c.recovery_until AND final_vote.decision='approved'
        AND final_vote.decided_at>=c.recovery_until AND final_vote.decided_at<=now()
        AND NOT EXISTS (SELECT 1 FROM approval WHERE proposal_id=p.id AND sequence>2)
        AND c.id IN (${m.objects.map((o) => `'${o.metadata.objectId}'`).join(",")})`);
    return (
      result.length === m.objects.length &&
      m.objects.every((item) =>
        result.some(
          (r) => r.object_key === encryptedObjectKey(item.metadata) && item.key === r.object_key,
        ),
      )
    );
  };
}

async function rehearseProvider(
  db: Database,
  bucket: Archive,
  retained: Message,
  target: Message,
  replacement: CryptoKey,
) {
  // A synthetic mailbox with a logical recovery clock. There is no provider client.
  const provider = new Map([
    [retained.id, { state: "active", version: 1, deadline: 0 }],
    [target.id, { state: "active", version: 1, deadline: 0 }],
  ]);
  provider.set(retained.id, {
    state: "pending_mailbox_deletion",
    version: 2,
    deadline: 1,
  });
  async function deleteProvider(now: number, version: number) {
    const entry = provider.get(retained.id);
    if (
      entry?.state !== "pending_mailbox_deletion" ||
      now < entry.deadline ||
      version !== entry.version
    )
      return false;
    const decisions = await db.rows(
      `SELECT sequence FROM approval WHERE manifest_id='${retained.id}' AND decision='approved'`,
    );
    if (decisions.length !== 2 || !(await executeOnce(db, retained))) return false;
    provider.delete(retained.id);
    await db.exec(`UPDATE action_proposal SET state='executed' WHERE id='${retained.id}'`);
    return true;
  }
  check(!(await deleteProvider(1, 2)), "unapproved provider purge");
  await approve(db, retained);
  check(!(await deleteProvider(0, 2)) && !(await deleteProvider(1, 1)), "provider preconditions");
  check(
    (await deleteProvider(1, 2)) &&
      !(await executeOnce(db, retained)) &&
      !provider.has(retained.id),
    "provider replay",
  );
  for (const item of retained.objects)
    check(await read(bucket, item, replacement), "provider independence");
  return provider;
}

async function rehearseRetry(
  bucket: Archive,
  target: Message,
  owned: Set<string>,
  authorized: (version: number) => Promise<boolean>,
  cache: ReturnType<typeof archiveReads>,
  cachedRead: (item: Item) => Promise<Uint8Array | null>,
) {
  async function purge(store: Archive) {
    for (const item of target.objects) {
      check(owned.has(item.key) && (await authorized(1)), "archive approval changed");
      cache.invalidate(item.metadata);
      await purgeAndVerifyEncryptedObject(store, item.key);
    }
  }
  // Simulate a lost acknowledgement after R2 accepted the first delete.
  let interrupted = false;
  try {
    await purge({
      ...bucket,
      async delete(key) {
        await bucket.delete(key);
        interrupted = true;
        throw new Error("simulated interruption");
      },
    });
  } catch (error) {
    if (!interrupted) throw error;
  }
  check(interrupted && (await authorized(1)), "partial purge");
  for (const item of target.objects) check(!(await cachedRead(item)), "partial purge read");
  await purge(bucket);
}

export type InventoryCheck = (input: {
  operation: string;
  retained: Message;
  target: Message;
}) => Promise<void>;

export async function rehearse(
  { db, bucket, checkpoint }: Environment,
  operation = crypto.randomUUID(),
  remote?: Omit<Remote, "bucket">,
  inventoryCheck?: InventoryCheck,
) {
  check(
    /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(operation),
    "operation",
  );
  const schema = await migrate(db);
  const account = crypto.randomUUID();
  const thread = crypto.randomUUID();
  const marker = fixtureMarker(operation);
  const original = await generateWrappingKey();
  const replacement = await generateWrappingKey();
  const retained = await message(account, thread, marker, original, false);
  const target = await message(account, thread, marker, original, true);
  const all = [...retained.objects, ...target.objects];
  const owned = new Set<string>();
  const dvc = sampleStore(remote && { ...remote, bucket });
  const cache = archiveReads(account, async (object) => {
    const rows = await db.rows(`SELECT 1 FROM content_object WHERE account_id='${account}'
      AND object_key='${encryptedObjectKey(object)}' AND object_version=${object.objectVersion}
      AND archive_state='retained' AND purged_at IS NULL`);
    return rows.length === 1;
  });
  const derived = new Map([
    [retained.id, "retained"],
    [target.id, "purge"],
  ]);
  const events: string[] = [];
  const telemetry = { uploaded: 0, purged: 0 };
  async function cachedRead(item: Item) {
    return cache.read(item.metadata, () => read(bucket, item, replacement));
  }
  try {
    await seed(db, account);
    for (const m of [retained, target]) await record(db, m);
    for (const item of all) {
      const { key, bytes, metadata } = item;
      check((await bucket.get(key)) === null, "object collision");
      owned.add(key);
      await bucket.put(key, new Uint8Array(bytes));
      check(
        (await bucket.list({ prefix: key })).objects.some((o) => o.key === key),
        "listing before purge",
      );
      check(!Buffer.from(bytes).includes(marker), "plaintext marker");
      await verifyEnvelope(db, item, metadata);
      check(await read(bucket, item, original), "original key");
      telemetry.uploaded++;
    }
    // Prove explicit deletion at the exact deadline using a synthetic clock.
    const temp = await encrypt(account, "temporary_work", Buffer.from(marker), original);
    check((await bucket.get(temp.key)) === null, "expiry collision");
    owned.add(temp.key);
    await bucket.put(temp.key, new Uint8Array(temp.bytes));
    const created = new Date();
    const due = created.getTime() + 86400000;
    check(
      !(await expireEncryptedObject(bucket, temp.metadata, created, new Date(due - 1))) &&
        (await bucket.get(temp.key)),
      "premature expiry",
    );
    check(
      await expireEncryptedObject(bucket, temp.metadata, created, new Date(due)),
      "explicit expiry",
    );
    events.push("uploaded");
    for (const item of all) {
      const rotated = await rewrap(item.metadata, original, replacement);
      await db.exec(`UPDATE content_object SET key_version='${rotated.keyVersion}',
        wrapped_data_key_base64='${rotated.wrappedDataKeyBase64}' WHERE id='${rotated.objectId}'`);
      item.metadata = rotated;
      await verifyEnvelope(db, item, rotated);
      check(await cachedRead(item), "rotated key");
    }
    const sample = target.objects.find((o) => o.metadata.contentClass === "evaluation_sample");
    check(sample, "sample coverage");
    await dvc.stage(new Uint8Array(sample.bytes));
    const provider = await rehearseProvider(db, bucket, retained, target, replacement);
    events.push("mailbox_purged");
    await pending(db, target, false);
    for (const item of target.objects) check(!(await cachedRead(item)), "pending warm read");
    await db.exec(`UPDATE content_object SET archive_state='retained',deletion_requested_at=NULL,recovery_until=NULL
      WHERE ${scope(target)} AND archive_state='pending_archive_deletion'`);
    check(
      (
        await db.rows(
          `SELECT id FROM content_object WHERE ${scope(target)} AND archive_state='retained' AND recovery_until IS NULL`,
        )
      ).length === target.objects.length,
      "undo",
    );
    for (const item of target.objects) check(await cachedRead(item), "archive recovery");
    // The restored request cannot authorize the new deletion.
    await db.exec(`DELETE FROM approval WHERE manifest_id='${target.id}'`);
    const authorized = await requestPurge(db, target, operation);
    check(await executeOnce(db, target, operation), "archive request");
    await db.rows("SELECT pg_sleep(1.05)");
    check(!(await authorized(1)), "missing approval");
    await approve(db, target, operation);
    check(!(await authorized(2)) && (await authorized(1)), "archive preconditions");
    check(!(await executeOnce(db, target, operation)), "archive replay");
    await integrity(db, retained, target, marker, false);
    const restore = await checkpoint();
    await rehearseRetry(bucket, target, owned, authorized, cache, cachedRead);
    telemetry.purged = target.objects.length;
    await erase(db, target);
    for (const item of target.objects) check(!(await cachedRead(item)), "cold read after purge");
    derived.delete(target.id);
    await dvc.purge();
    check(
      !derived.has(target.id) && derived.has(retained.id) && provider.has(target.id),
      "independent deletion",
    );
    await integrity(db, retained, target, marker, true);
    for (const item of retained.objects)
      check(await read(bucket, item, replacement), "surviving archive");
    events.push("archive_purged");
    const restored = await restore();
    try {
      await verifyPending(restored, target);
      await integrity(restored, retained, target, marker, false);
      for (const item of all) await verifyEnvelope(restored, item, item.metadata);
      // Reconcile the later purge before any restored state can be used.
      await erase(restored, target);
      await integrity(restored, retained, target, marker, true);
    } finally {
      await restored.close();
    }
    events.push("restore_reconciled");
    const diagnostics = JSON.stringify({ events, telemetry });
    check(
      ![
        marker,
        account,
        thread,
        target.id,
        retained.id,
        ...all.map((o) => o.metadata.objectId),
      ].some((value) => diagnostics.includes(value)),
      "diagnostics",
    );
    await inventoryCheck?.({ operation, retained, target });
    return schema;
  } finally {
    cache.close();
    try {
      const cleanup = await Promise.allSettled(
        [...owned].map((key) => purgeAndVerifyEncryptedObject(bucket, key)),
      );
      check(
        cleanup.every((result) => result.status === "fulfilled"),
        "object cleanup",
      );
    } finally {
      await dvc.dispose();
    }
  }
}
