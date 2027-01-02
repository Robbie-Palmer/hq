import { Buffer } from "node:buffer";
import { purgeAndVerifyObject } from "object-storage";
import { encryptedObjectKey, purgeAndVerifyEncryptedObject } from "../../src/object-storage";
import { day, requireCondition as ensure } from "../rehearsal/content-policy";
import type { Storage } from "../production/inventory";
import {
  audit,
  checkReadable,
  checkLinks,
  checkScope,
  commit,
  erase,
  lockArchive,
  lockWriter,
  pending,
  type Transaction,
  type Query,
} from "./catalogue";
import {
  decrypt,
  entry,
  fingerprint,
  loadEnvelope,
  object,
  split,
  storePart,
  type RecordState,
  type Live,
} from "./journal";
import { authorize, hash, now, type Authorized, type Policy } from "./protocol";

type Environment = {
  bucket: Storage;
  kek: CryptoKey;
  policy: Policy;
  transaction: Transaction;
  clock: () => number;
};
type Context = Environment & Authorized & { q: Query };
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
function cursor(policy: Policy, last: number) {
  const order = [policy.after, ...policy.uids];
  const current = order.indexOf(last);
  ensure(current >= 0);
  return { last, next: order[current + 1] ?? null };
}
async function ingest(c: Context, last: number) {
  const { bucket, kek, policy, cmd, q, clock } = c;
  ensure(cmd.action === "import");
  const journal = entry(bucket, policy, cmd.uid);
  let state = await journal.load();
  ensure(last === cmd.uid || cursor(policy, last).next === cmd.uid);
  const buffers = await split(cmd.source);
  try {
    if (last === cmd.uid) {
      ensure(
        state?.state === "retained" && buffers[0] && state.parts[0]?.digest === hash(buffers[0]),
      );
      await checkLinks(
        q,
        policy.account,
        journal.ref,
        state.id,
        state.parts.map((o) => o.id),
      );
      return json(cursor(policy, last));
    }

    if (!state) {
      state = {
        id: crypto.randomUUID(),
        revision: 1,
        state: "writing",
        written: clock(),
        parts: buffers.map((bytes) => ({
          id: crypto.randomUUID(),
          length: bytes.length,
          digest: hash(bytes),
        })),
      };
      await journal.save(state);
    }
    ensure(
      (state.state === "writing" || (state.state === "retained" && state.revision === 1)) &&
        state.parts.length === buffers.length,
    );
    const stored = [];
    for (const [i, part] of state.parts.entries()) {
      const data = buffers[i];
      ensure(data);
      stored.push(await storePart(bucket, kek, policy.account, part, i, data));
    }
    if (state.state === "writing") {
      state = { ...state, state: "retained", written: clock() };
      await journal.save(state);
    }
    ensure(clock() < c.grant.exp && clock() < policy.importUntil);
    await commit(q, policy, cmd.uid, journal.ref, state, stored);
    return json(cursor(policy, cmd.uid));
  } finally {
    for (const bytes of buffers) bytes.fill(0);
  }
}

type Pending = Extract<Live, { state: "pending" }>;
function decide(c: Context, item: Live): Live {
  const { cmd, grant, policy, clock } = c;
  const at = clock(),
    revision = item.revision + 1;
  ensure(item.state === "pending" || item.state === "retained");
  const base = { id: item.id, parts: item.parts, written: item.written, revision };
  switch (cmd.action) {
    case "hold":
      return {
        ...base,
        state: "retained",
        hold: { reason: cmd.reason, owner: policy.owner, started: at, reviewBy: at + 365 * day },
      };
    case "release":
      ensure(item.state === "retained" && item.hold?.owner === policy.owner);
      return { ...base, state: "retained" };
    case "revoke":
      return { ...item, revision };
    case "restore":
      ensure(item.state === "pending" && cmd.operation === item.request.operation);
      return { ...base, state: "retained" };
    case "request":
      ensure(item.state === "retained" && !item.hold && cmd.manifest === fingerprint(item));
      return {
        ...base,
        state: "pending",
        request: {
          operation: crypto.randomUUID(),
          approval: grant.jti,
          manifest: cmd.manifest,
          owner: policy.owner,
          requested: at,
          deadline: Math.max(at + 30 * day, item.written + 7 * day),
        },
      };
    case "confirm":
      ensure(item.state === "pending");
      verifyConfirmation(item, c);
      return {
        ...base,
        state: "deleting",
        request: item.request,
        confirmation: grant.jti,
        approved: at,
      };
    default:
      throw Error();
  }
}
function verifyConfirmation(item: Pending, c: Context) {
  const { cmd, grant } = c;
  const r = item.request;
  ensure(
    cmd.action === "confirm" &&
      cmd.manifest === fingerprint(item) &&
      cmd.manifest === r.manifest &&
      c.policy.owner === r.owner &&
      cmd.operation === r.operation &&
      cmd.deadline === r.deadline &&
      grant.iat >= r.deadline &&
      grant.jti !== r.approval,
  );
}

function summary(state: RecordState) {
  if (state.state === "absent") return { state: state.state, operation: state.operation };
  return {
    state: state.state,
    revision: state.revision,
    lockedUntil: state.written + 7 * day,
    classes: { raw_mime: 1, attachment: state.parts.length - 1 },
    manifest: fingerprint(state),
    objects: state.parts.map((p) => p.id),
    hold: state.state === "retained" ? state.hold : undefined,
    request: "request" in state ? state.request : undefined,
  };
}

async function owner(c: Context) {
  const { policy, cmd, q, bucket, clock, kek } = c;
  ensure("uid" in cmd);
  const journal = entry(bucket, policy, cmd.uid);
  const item = await journal.load();
  ensure(item);
  if (cmd.action === "inspect") return json(summary(item));
  ensure(
    "revision" in cmd &&
      (item.state === "retained" || item.state === "pending") &&
      item.revision === cmd.revision,
  );
  const ids = item.parts.map((p) => p.id);
  await checkLinks(q, policy.account, journal.ref, item.id, ids);
  ensure(clock() < c.grant.exp);
  if (cmd.action === "read") {
    ensure(item.state === "retained");
    const index = ids.indexOf(cmd.object);
    const part = item.parts[index];
    ensure(part);
    const meta = await loadEnvelope(bucket, policy.account, part.id, index);
    await checkReadable(q, policy.account, { ...part, metadata: meta });
    const bytes = await decrypt(bucket, kek, meta, part);
    try {
      const latest = await journal.load();
      ensure(
        latest?.state === "retained" && latest.revision === cmd.revision && clock() < c.grant.exp,
      );
      return new Response(new Uint8Array(bytes), {
        headers: { ...headers, "Content-Type": "application/octet-stream" },
      });
    } finally {
      bytes.fill(0);
    }
  }
  const next = decide(c, item);
  if (next.state === "deleting" || next.state === "pending")
    await checkScope(q, policy.account, item.id, ids);
  await journal.save(next);
  if (next.state !== "deleting") await pending(q, policy.account, next);
  await audit(q, "archive_purge", "started", "operator");
  return json(summary(next), next.state === "deleting" ? 202 : 200);
}

type Terminal = Extract<RecordState, { state: "absent" | "deleting" }>;
function validatePurge(
  state: RecordState | null,
  operation: string,
  at: number,
): asserts state is Terminal {
  ensure(state?.state === "absent" || state?.state === "deleting");
  if (state.state === "absent") {
    ensure(state.operation === operation);
    return;
  }
  const r = state.request;
  ensure(
    r.operation === operation &&
      r.approval !== state.confirmation &&
      r.requested >= state.written &&
      r.manifest === fingerprint(state) &&
      r.deadline >= r.requested + 30 * day &&
      r.deadline >= state.written + 7 * day &&
      state.approved >= r.deadline &&
      state.approved <= at,
  );
}

// The R2 decision outlives a database rollback. Never write a terminal
// receipt until the SQL transaction has committed and absence is rechecked.
async function recover(env: Environment, uid: number, operation: string, expires: number) {
  const { transaction, bucket, policy, clock } = env;
  const account = policy.account;
  const journal = entry(bucket, policy, uid);
  const completed = await transaction(async (q) => {
    await lockArchive(q, policy);
    ensure(clock() < expires);
    const state = await journal.load();
    validatePurge(state, operation, clock());
    ensure(state.state === "absent" || state.request.owner === policy.owner);
    const ids = state.state === "absent" ? state.ids : state.parts.map((p) => p.id);
    await checkScope(q, account, state.id, ids);
    await checkLinks(q, account, journal.ref, state.id, ids, true);
    for (const [index, id] of ids.entries()) {
      await purgeAndVerifyEncryptedObject(bucket, encryptedObjectKey(object(account, id, index)));
      await purgeAndVerifyObject(bucket, `proton-envelopes/v1/${id}`, "proton-envelopes/v1/");
    }
    await erase(q, account, state.id, ids);
    if (state.state === "deleting") await audit(q, "archive_purge", "completed", "system");
    return { state, ids };
  });
  const { state, ids } = completed;
  if (state.state === "deleting") {
    const at = clock();
    const receipt = {
      operation,
      requested: new Date(state.request.requested * 1000).toISOString(),
      completed: new Date(at * 1000).toISOString(),
      classes: { raw_mime: 1, attachment: ids.length - 1 },
      provider: "unchanged",
      failedStores: [],
    };
    const path = `operations/receipts/${operation}`;
    const saved = await bucket.put(path, JSON.stringify(receipt), {
      onlyIf: { etagDoesNotMatch: "*" },
    });
    if (!saved) {
      const prior = await bucket.get(path);
      ensure(prior);
      const old = JSON.parse(Buffer.from(await prior.arrayBuffer()).toString());
      ensure(JSON.stringify({ ...old, completed: receipt.completed }) === JSON.stringify(receipt));
    }
    ensure(await bucket.get(path));
    await journal.save({ state: "absent", id: state.id, ids, operation, completed: at });
  }
  return json({ state: "absent", operation });
}

async function execute(env: Environment, auth: Authorized) {
  const { cmd } = auth;
  if (cmd.action === "recover") return recover(env, cmd.uid, cmd.operation, auth.grant.exp);
  return env.transaction(async (q) => {
    const writing = cmd.action === "cursor" || cmd.action === "import";
    const last = writing ? await lockWriter(q, env.policy) : 0;
    if (!writing) await lockArchive(q, env.policy);
    ensure(env.clock() < auth.grant.exp);
    const context = { ...env, ...auth, q };
    if (cmd.action === "cursor") return json(cursor(env.policy, last));
    if (cmd.action === "import") return ingest(context, last);
    return owner(context);
  });
}

export const deny = () => new Response(null, { status: 403, headers });
export async function archiveRequest(
  request: Request,
  env: Omit<Environment, "clock">,
  clock = now,
) {
  try {
    const auth = await authorize(request, env.policy, clock);
    try {
      return await execute({ ...env, clock }, auth);
    } catch {
      // Do not let an aborted transaction discard a signed failure outcome.
      // Unsigned requests never open a database connection.
      if (
        auth.cmd.action === "import" ||
        auth.cmd.action === "recover" ||
        auth.cmd.action === "confirm"
      ) {
        const writer = auth.cmd.action === "import";
        await env.transaction((q) =>
          audit(
            q,
            writer ? "ingestion" : "archive_purge",
            "failed",
            writer ? "system" : "operator",
          ),
        );
      }
      return deny();
    }
  } catch {
    return deny();
  }
}
