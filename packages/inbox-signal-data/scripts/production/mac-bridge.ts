import { execFile, execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { pinnedClient, type Source } from "../pinned-imap";

const endpoint = "127.0.0.1:1143";
const requirement =
  'anchor apple generic and identifier "bridge" and certificate leaf[subject.OU] = "2SB5Z68H26"';

export function peerProcess(output: string, probe: number, uid: number) {
  const rows = output
    .split(/^p/m)
    .slice(1)
    .map((block) => block.trim().split("\n"));
  const client = rows.find((row) => row[0] === String(probe) && row.includes(`u${uid}`));
  const local = client
    ?.find((field) => /^n127\.0\.0\.1:\d+->127\.0\.0\.1:1143$/.test(field))
    ?.split("->")[0]
    ?.slice(1);
  const peers = rows.filter(
    (row) => local && row.includes(`u${uid}`) && row.includes(`n${endpoint}->${local}`),
  );
  const pid = peers[0]?.[0];
  if (peers.length !== 1 || !pid || !/^[1-9]\d*$/.test(pid) || pid === String(probe))
    throw Error("Unknown peer");
  return pid;
}

// Bind the certificate to the other end of this exact TCP connection. The
// unauthenticated probe sends no login and never supplies a system trust root.
export async function macCertificate() {
  const uid = process.getuid?.();
  if (process.platform !== "darwin" || !uid) throw Error("Mac operator required");
  const options = {
    env: { PATH: "/usr/bin:/usr/sbin:/bin" },
    timeout: 5000,
    maxBuffer: 65536,
    encoding: "utf8" as const,
  };
  const child = execFile(
    "/usr/bin/openssl",
    ["s_client", "-starttls", "imap", "-connect", endpoint, "-showcerts"],
    options,
  );
  let data = "";
  child.stdout?.on("data", (chunk) => {
    if (data.length < 65536) data += chunk;
  });
  child.on("error", () => child.kill());
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      await wait(50);
      if (child.exitCode !== null || !child.pid) break;
      const pem = data.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/)?.[0];
      if (!pem) continue;
      const sockets = execFileSync(
        "/usr/sbin/lsof",
        ["-nP", "-a", "-iTCP:1143", "-sTCP:ESTABLISHED", "-Fpnu"],
        options,
      );
      const pid = peerProcess(sockets, child.pid, uid);
      execFileSync("/usr/bin/codesign", ["--verify", `-R=${requirement}`, pid], {
        ...options,
        stdio: "pipe",
      });
      const cert = new X509Certificate(pem);
      if (
        !cert.checkIP("127.0.0.1") ||
        Date.parse(cert.validFrom) > Date.now() ||
        Date.parse(cert.validTo) <= Date.now()
      )
        break;
      return Buffer.from(`${pem}\n`);
    }
    throw Error("Bridge certificate unavailable");
  } finally {
    child.kill();
  }
}

export async function verifyStatus(source: Source) {
  if (
    !source.user ||
    !source.pass ||
    [source.user, source.pass].some((value) => value.startsWith("pass://") || /[\r\n]/.test(value))
  )
    return false;
  const client = pinnedClient(source);
  try {
    await client.connect();
    if (!client.secureConnection) return false;
    const result = await client.status("INBOX", { messages: true, unseen: true });
    if (result === false || result.path !== "INBOX") return false;
    const { messages, unseen } = result;
    return (
      typeof messages === "number" &&
      typeof unseen === "number" &&
      Number.isInteger(messages) &&
      Number.isInteger(unseen) &&
      unseen >= 0 &&
      unseen <= messages &&
      messages <= 0xffffffff
    );
  } catch {
    return false;
  } finally {
    client.close();
  }
}
