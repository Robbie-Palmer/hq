import type { Source } from "../scripts/pinned-imap";
import { verifyStatus } from "../scripts/production/mac-bridge";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Socket } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";
import { randomUUID } from "node:crypto";

import { readFixture } from "../scripts/rehearsal/imap-reader";

function generateCertificate() {
  // Linux cannot reopen Node's child-process socket through /dev/stdin.
  const directory = mkdtempSync(join(tmpdir(), "imap-fixture-"));
  const path = join(directory, "key.pem");
  try {
    const certificate = execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        path,
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const key = readFileSync(path);
    try {
      return { ctx: createSecureContext({ key, cert: certificate }), certificate };
    } finally {
      key.fill(0);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
const { ctx, certificate } = generateCertificate();
const otherCertificate = generateCertificate().certificate;
const fixture = Buffer.from(
  `Message-ID: <${randomUUID()}@example.invalid>\r\nContent-Type: multipart/mixed; boundary=test\r\n\r\n--test\r\nContent-Type: text/plain\r\n\r\n${randomUUID()}\r\n--test\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\n\r\nAP8A\r\n--test--\r\n`,
);

function fetchReply(problem: string, ok: string, uid: string) {
  const literal = Buffer.from(
    `* 1 FETCH (UID ${problem === "wrongUid" ? 8 : uid} RFC822.SIZE ${fixture.length + (problem === "size" ? 1 : 0)} BODY[] {${fixture.length}}\r\n`,
  );
  return Buffer.concat([literal, fixture, Buffer.from(`)\r\n${ok}`)]);
}

function validFetch(args: string[]) {
  const query = args.join(" ");
  return (
    /^FETCH [78] /.test(query) &&
    query.includes("BODY.PEEK[]") &&
    query.includes("RFC822.SIZE") &&
    !query.includes("BODY[]")
  );
}

function reply(
  problem: string,
  secure: boolean,
  tag: string,
  verb: string,
  ok: string,
  uid: string,
) {
  switch (verb) {
    case "CAPABILITY":
      return `* CAPABILITY IMAP4rev1${secure || problem === "downgrade" ? "" : " STARTTLS"}\r\n${ok}`;
    case "LOGIN":
      return secure && problem !== "login" ? ok : `${tag} NO denied\r\n`;
    case "LSUB":
      return ok;
    case "LIST":
      return `* LIST () "/" "INBOX"\r\n${ok}`;
    case "STATUS":
      return `* STATUS INBOX (MESSAGES 4 UNSEEN ${problem === "invalidStatus" ? 5 : 1})\r\n${ok}`;
    case "EXAMINE":
      return `* 1 EXISTS\r\n* OK [UIDVALIDITY 37] session\r\n${tag} OK [${problem === "writable" ? "READ-WRITE" : "READ-ONLY"}] done\r\n`;
    case "UID":
      return fetchReply(problem, ok, uid);
    default:
      return null;
  }
}

function allowed(secure: boolean, verb: string, args: string[]) {
  if (!secure) return verb === "CAPABILITY";
  if (verb === "STATUS") return args.join(" ") === "INBOX (MESSAGES UNSEEN)";
  if (verb === "UID") return validFetch(args);
  if (verb === "EXAMINE") return /^"?INBOX"?$/.test(args.join(" "));
  return true;
}

function serve(socket: Socket, problem: string, trace: { verbs: string[]; unsafe: boolean }) {
  const secure = socket instanceof TLSSocket;
  socket.on("error", () => socket.destroy());
  let pending = "";
  function command(bytes: Buffer) {
    pending += bytes.toString();
    if (!pending.endsWith("\r\n")) return;
    const [tag, verb, ...args] = pending.trim().split(" ");
    pending = "";
    const ok = `${tag} OK done\r\n`;
    if (!tag || !verb) return socket.destroy();
    trace.verbs.push(verb);
    if (verb === "STARTTLS" && !secure) {
      socket.off("data", command);
      socket.write(ok);
      serve(new TLSSocket(socket, { isServer: true, secureContext: ctx }), problem, trace);
      return;
    }
    if (verb === "LOGOUT") return socket.end(`* BYE closing\r\n${ok}`);
    const response = reply(problem, secure, tag, verb, ok, args[1] ?? "");
    if (!response || !allowed(secure, verb, args)) {
      trace.unsafe = true;
      return socket.destroy();
    }
    socket.write(response);
  }
  socket.on("data", command);
}

export async function exercise(
  problem: string,
  statusOnly = false,
  run?: (source: Source, raw: Buffer) => Promise<void>,
) {
  const trace = { verbs: [] as string[], unsafe: false };
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.write("* OK ready\r\n");
    serve(socket, problem, trace);
  });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const location = server.address();
    if (!location || typeof location === "string") throw Error("fixture unavailable");
    const source = {
      port: location.port,
      certificate: problem === "untrusted" ? otherCertificate : certificate,
      user: "fixture",
      pass: randomUUID(),
    };
    if (run) {
      await run(source, fixture);
      return { accepted: true, bytes: null, exact: false, ...trace };
    }
    if (statusOnly)
      return { accepted: await verifyStatus(source), bytes: null, exact: false, ...trace };
    const bytes = await readFixture(source, {
      uid: 7,
      uidValidity: problem === "reset" ? 38n : 37n,
    });
    return {
      bytes,
      accepted: bytes !== null,
      exact: bytes?.equals(fixture) ?? false,
      ...trace,
    };
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
  }
}
