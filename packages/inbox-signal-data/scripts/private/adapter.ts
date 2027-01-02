import type { JWK } from "jose";
import { z } from "zod";
import { pinnedClient, type Source } from "../pinned-imap";
import { requireCondition as ensure } from "../rehearsal/content-policy";
import { limit, mailbox, now, signedRequest, policySchema, type Command } from "./protocol";

const result = z.strictObject({ last: z.int().nonnegative(), next: z.int().positive().nullable() });
type Send = (request: Request) => Promise<Response>;

// Scope is checked before IMAP login and again before each fetch. Never move
// past a disappeared UID, an oversized message or a rejected acknowledgement.
export async function sync(source: Source, scope: unknown, key: JWK, send: Send, clock = now) {
  const p = policySchema.parse(scope);
  ensure(p.uids.length && clock() < p.importUntil && mailbox(source.user) === p.mailbox);
  ensure(
    [source.user, source.pass].every(
      (value) => value && !value.startsWith("pass://") && !/[\r\n]/.test(value),
    ),
  );
  async function ask(command: Command) {
    const response = await send(await signedRequest(p, key, command, clock()));
    ensure(response.status === 200 && response.headers.get("cache-control") === "no-store");
    const cursor = result.parse(await response.json());
    const index = [p.after, ...p.uids].indexOf(cursor.last);
    ensure(index >= 0 && (p.uids[index] ?? null) === cursor.next);
    return cursor.next;
  }
  let uid = await ask({ action: "cursor" });
  if (uid === null) return;
  const client = pinnedClient(source);
  try {
    await client.connect();
    ensure(client.secureConnection);
    const folder = await client.mailboxOpen("INBOX", { readOnly: true });
    const valid = () =>
      client.mailbox !== false &&
      client.mailbox.readOnly &&
      client.mailbox.uidValidity === BigInt(p.uidValidity);
    ensure(folder.readOnly && valid());
    while (uid !== null) {
      ensure(valid() && clock() < p.importUntil);
      const response = await client.fetchOne(
        String(uid),
        { uid: true, size: true, source: true },
        { uid: true },
      );
      ensure(response !== false && response.source);
      const bytes = response.source;
      try {
        ensure(
          response.uid === uid &&
            valid() &&
            bytes.length > 0 &&
            bytes.length === response.size &&
            bytes.length <= limit,
        );
        const next = await ask({ action: "import", uid, source: bytes.toString("base64") });
        ensure(next === null ? uid === p.uids.at(-1) : next === p.uids[p.uids.indexOf(uid) + 1]);
        uid = next;
      } finally {
        bytes.fill(0);
      }
    }
  } finally {
    client.close();
  }
}
