import { expect, it } from "vitest";
import { exportJWK, generateKeyPair } from "jose";
import { authorize, mailbox, now, policySchema, signedRequest } from "../scripts/private/protocol";
import { catalogue } from "../scripts/private/neon";
import { split } from "../scripts/private/journal";
import { sync } from "../scripts/private/adapter";
import { exercise } from "./imap-fixture";

async function credentials() {
  const a = await generateKeyPair("ES256", { extractable: true }),
    o = await generateKeyPair("ES256");
  const policy = policySchema.parse({
    owner: crypto.randomUUID(),
    adapter: crypto.randomUUID(),
    account: crypto.randomUUID(),
    mailbox: mailbox("fixture"),
    revision: 1,
    ownerKey: await exportJWK(o.publicKey),
    adapterKey: await exportJWK(a.publicKey),
    uidValidity: 37,
    after: 0,
    uids: [7, 8],
    importUntil: now() + 600,
  });
  return { policy, key: await exportJWK(a.privateKey) };
}

it("binds the writer grant to the full batch and exact body", async () => {
  const { policy, key } = await credentials();
  const req = await signedRequest(policy, key, { action: "cursor" });
  for (const change of [
    { uids: [7] },
    { uidValidity: 38 },
    { revision: 2 },
    { account: crypto.randomUUID() },
  ])
    await expect(authorize(req.clone(), { ...policy, ...change }, now)).rejects.toThrow();
  const substituted = new Request(req.url, {
    method: "POST",
    headers: req.headers,
    body: JSON.stringify({ action: "import", uid: 7, source: "YWJj" }),
  });
  await expect(authorize(substituted, policy, now)).rejects.toThrow();
  await expect(authorize(req, policy, now)).resolves.toMatchObject({ cmd: { action: "cursor" } });
  for (const uids of [[7, 7], [9, 8], [0], Array.from({ length: 11 }, (_, i) => i + 1)])
    expect(policySchema.safeParse({ ...policy, uids }).success).toBe(false);
  expect(policySchema.safeParse({ ...policy, ownerKey: policy.adapterKey }).success).toBe(false);
});
it("rejects an expired batch, a different mailbox and a reset before fetching any mail", async () => {
  const { policy, key } = await credentials();
  let calls = 0;
  const send = async () => {
    calls++;
    return Response.json({ last: 0, next: 7 }, { headers: { "cache-control": "no-store" } });
  };
  const trace = await exercise("ok", false, async (source) => {
    for (const change of [{ mailbox: mailbox("other") }, { importUntil: 0 }, { uidValidity: 38 }])
      await expect(sync(source, { ...policy, ...change }, key, send)).rejects.toThrow();
  });
  expect(calls).toBe(1);
  expect(trace.verbs).toContain("EXAMINE");
  expect(trace.verbs).not.toContain("UID");
});
it("refuses malformed MIME, a non-canonical payload or an oversized input", async () => {
  for (const raw of ["YWJj", "abc!", Buffer.alloc(1024 * 1024 + 1).toString("base64")])
    await expect(split(raw)).rejects.toThrow();
});
it("refuses an administrator, other database or non-Neon target", () => {
  for (const url of [
    "postgresql://inbox_signal_owner:x@synthetic.neon.tech/inbox_signal_production",
    "postgresql://inbox_signal_content:x@synthetic.neon.tech/other",
    "postgresql://inbox_signal_content:x@other.invalid/inbox_signal_production",
  ])
    expect(() => catalogue(url)).toThrow();
});
