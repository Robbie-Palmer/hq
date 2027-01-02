import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { importJWK, jwtVerify, SignJWT, type JWK } from "jose";
import { z } from "zod";
import { requireCondition as ensure } from "../rehearsal/content-policy";

export const endpoint = "https://inbox-signal.internal/v1/archive";
export const limit = 1024 * 1024;
export const hash = (input: string | Uint8Array) =>
  createHash("sha256").update(input).digest("hex");
export const mailbox = (user: string) => hash(`proton-bridge:INBOX:${user.trim().toLowerCase()}`);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.uuidv4();
const uid = z.int().min(1).max(0xffffffff);
const time = z.int().nonnegative();
const pub = z.strictObject({
  kty: z.literal("EC"),
  crv: z.literal("P-256"),
  x: z.base64url().length(43),
  y: z.base64url().length(43),
});
export const policySchema = z
  .strictObject({
    account: id,
    mailbox: digest,
    owner: id,
    adapter: id,
    revision: uid,
    ownerKey: pub,
    adapterKey: pub,
    uidValidity: uid,
    after: uid.or(z.literal(0)),
    uids: z.array(uid).max(10),
    importUntil: time,
  })
  .refine(
    (p) =>
      p.adapter !== p.owner &&
      p.ownerKey.x !== p.adapterKey.x &&
      p.uids.every((v, i) => v > (p.uids[i - 1] ?? p.after)),
  );
export type Policy = z.infer<typeof policySchema>;
const target = { uid, revision: uid };
export const commandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("cursor") }),
  z.strictObject({
    action: z.literal("import"),
    uid,
    source: z
      .base64()
      .min(4)
      .max(Math.ceil(limit / 3) * 4),
  }),
  z.strictObject({ action: z.literal("inspect"), uid }),
  z.strictObject({ action: z.literal("read"), ...target, object: id }),
  z.strictObject({ action: z.literal("revoke"), ...target }),
  z.strictObject({
    action: z.literal("hold"),
    ...target,
    reason: z.enum(["legal", "contract", "tax", "warranty", "dispute", "security"]),
  }),
  z.strictObject({ action: z.literal("release"), ...target }),
  z.strictObject({ action: z.literal("request"), ...target, manifest: digest }),
  z.strictObject({ action: z.literal("restore"), ...target, operation: id }),
  z.strictObject({
    action: z.literal("confirm"),
    ...target,
    operation: id,
    deadline: time,
    manifest: digest,
  }),
  z.strictObject({ action: z.literal("recover"), uid, operation: id }),
]);
export type Command = z.infer<typeof commandSchema>;
const issuer = "inbox-signal-private-v1";
export const now = () => Math.floor(Date.now() / 1000);
export function isWriter(action: string) {
  return action === "cursor" || action === "import";
}
const claims = z.strictObject({
  sub: id,
  iss: z.literal(issuer),
  aud: z.literal(endpoint),
  jti: id,
  iat: time,
  exp: time,
  account: id,
  mailbox: digest,
  uidValidity: uid,
  revision: uid,
  scope: digest,
  body: digest,
});
export async function signedRequest(policy: Policy, key: JWK, command: Command, issued = now()) {
  const body = JSON.stringify(commandSchema.parse(command));
  const token = await new SignJWT({
    sub: isWriter(command.action) ? policy.adapter : policy.owner,
    account: policy.account,
    mailbox: policy.mailbox,
    uidValidity: policy.uidValidity,
    revision: policy.revision,
    scope: hash(JSON.stringify(policySchema.parse(policy))),
    body: hash(body),
  })
    .setIssuer(issuer)
    .setAudience(endpoint)
    .setJti(crypto.randomUUID())
    .setIssuedAt(issued)
    .setExpirationTime(issued + 60)
    .setProtectedHeader({ alg: "ES256", typ: "inbox-private+jwt" })
    .sign(await importJWK(key, "ES256"));
  return new Request(endpoint, {
    method: "POST",
    body,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    redirect: "error",
    cache: "no-store",
  });
}

async function bodyBytes(request: Request) {
  const reader = request.body?.getReader();
  ensure(reader);
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    ensure(length <= Math.ceil(limit / 3) * 4 + 512);
    parts.push(value);
  }
  return Buffer.concat(parts);
}
export async function authorize(request: Request, policy: Policy, clock: () => number) {
  ensure(
    request.method === "POST" &&
      request.url === endpoint &&
      request.headers.get("content-type") === "application/json",
  );
  const bearer = request.headers.get("authorization");
  ensure(typeof bearer === "string" && bearer.startsWith("Bearer ") && bearer.length <= 2048);
  const bytes = await bodyBytes(request);
  const cmd = commandSchema.parse(JSON.parse(bytes.toString("utf8")));
  const writer = isWriter(cmd.action);
  const { payload } = await jwtVerify(
    bearer.slice(7),
    await importJWK(writer ? policy.adapterKey : policy.ownerKey, "ES256"),
    {
      issuer,
      audience: endpoint,
      subject: writer ? policy.adapter : policy.owner,
      typ: "inbox-private+jwt",
      algorithms: ["ES256"],
      currentDate: new Date(clock() * 1000),
    },
  );
  const grant = claims.parse(payload);
  ensure(
    grant.exp - grant.iat <= 60 &&
      grant.iat <= clock() &&
      grant.exp > clock() &&
      grant.account === policy.account &&
      grant.mailbox === policy.mailbox &&
      grant.uidValidity === policy.uidValidity &&
      grant.revision === policy.revision &&
      grant.scope === hash(JSON.stringify(policy)) &&
      grant.body === hash(bytes),
  );
  if (writer)
    ensure(
      clock() < policy.importUntil &&
        policy.uids.length &&
        (cmd.action === "cursor" || (cmd.action === "import" && policy.uids.includes(cmd.uid))),
    );
  return { cmd, grant };
}
export type Authorized = Awaited<ReturnType<typeof authorize>>;
