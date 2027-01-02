import { execFile } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { lstatSync, readFileSync, readSync, writeSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

// systemd can use a named ACL for the service UID. The group bits then
// represent the ACL mask. Neither the group nor others may write.
function privateFile(path: string, uid: number) {
  const file = lstatSync(path);
  if (
    !file.isFile() || file.uid !== uid || file.nlink !== 1 ||
    ![0o400, 0o440].includes(file.mode & 0o777) || file.size === 0 || file.size > 16384
  ) {
    throw new Error("Invalid Bridge file");
  }
  return path;
}

export function statusArguments(directory: string, uid: number) {
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || dir.uid !== uid || ![0o500, 0o550].includes(dir.mode & 0o777)) {
    throw new Error("Invalid Bridge directory");
  }
  const netrc = privateFile(join(directory, "bridge.netrc"), uid);
  const ca = privateFile(join(directory, "bridge.pem"), uid);
  const key = new X509Certificate(readFileSync(ca)).publicKey;
  const pin = createHash("sha256")
    .update(key.export({ type: "spki", format: "der" }))
    .digest("base64");

  // Vector Bridge certifies the loopback IP. Use it for TLS and netrc matching.
  return [
    "--disable",
    "--silent",
    "--noproxy", "*",
    "--proto", "=imap",
    "--connect-timeout", "5",
    "--max-time", "15",
    "--ssl-reqd",
    "--tlsv1.2",
    "--cacert", ca,
    "--pinnedpubkey", `sha256//${pin}`,
    "--netrc-file", netrc,
    "--request", "STATUS INBOX (MESSAGES UNSEEN)",
    "imap://127.0.0.1:1143/",
  ];
}

async function readStatus() {
  const directory = process.env.CREDENTIALS_DIRECTORY;
  if (!directory || !/^\/run\/credentials\/vector-inbox-signal@[^/]+\.service$/.test(directory)) {
    throw new Error("Missing service credentials");
  }
  const args = statusArguments(directory, 0);
  const { stdout } = await promisify(execFile)("curl", args, {
    env: { PATH: process.env.PATH },
    maxBuffer: 4096,
    timeout: 20_000,
  });
  return stdout;
}

function parseStatus(response: string) {
  const match = /^\* STATUS (?:INBOX|"INBOX") \((MESSAGES|UNSEEN) ([0-9]{1,10}) (MESSAGES|UNSEEN) ([0-9]{1,10})\)\r?\n?$/i.exec(response);
  if (!match || match[1]?.toUpperCase() === match[3]?.toUpperCase()) {
    throw new Error("Invalid STATUS");
  }
  const firstIsTotal = match[1]?.toUpperCase() === "MESSAGES";
  const messages = Number(match[firstIsTotal ? 2 : 4]);
  const unseen = Number(match[firstIsTotal ? 4 : 2]);
  if (messages > 0xffffffff || unseen > messages) {
    throw new Error("Invalid counts");
  }
  return `OK ${messages} ${unseen}\n`;
}

export async function protonStatus(
  request: Buffer,
  system: {
    hostname: () => string;
    userInfo: () => { username: string; uid: number };
    readStatus: () => Promise<string>;
  } = { hostname, userInfo, readStatus },
) {
  if (!request.equals(statusRequest)) return "ERR\n";
  try {
    const operator = system.userInfo();
    if (system.hostname() !== "vector-development" || operator.username !== "robbie" || operator.uid <= 0) {
      return "ERR\n";
    }
    return parseStatus(await system.readStatus());
  } catch {
    // Child errors can include the entire server response. Never forward them.
    return "ERR\n";
  }
}

const statusRequest = Buffer.from("INBOX-COUNTS/1\n");

// systemd passes one connected, blocking Unix socket on stdin and stdout.
// Require EOF after the exact request. RuntimeMaxSec bounds a stalled caller.
function readRequest() {
  const buffer = Buffer.alloc(statusRequest.length + 1);
  let size = 0;
  while (size < buffer.length) {
    const count = readSync(0, buffer, size, buffer.length - size, null);
    if (!count) break;
    size += count;
  }
  return buffer.subarray(0, size);
}

if (import.meta.main) {
  try {
    writeSync(1, await protonStatus(readRequest()));
  } catch {
    // An early disconnect must not emit request data or diagnostics.
    process.exitCode = 1;
  }
}
