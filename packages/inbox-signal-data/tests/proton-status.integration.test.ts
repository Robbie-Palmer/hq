import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { createSecureContext, TLSSocket } from "node:tls";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { protonStatus, statusArguments } from "../../../homelab/hosts/vector-development/scripts/inbox-signal-status";
import { requestCounts, runStatus } from "../scripts/proton-status";

it("the socket handler rejects an unknown request without echoing it", () => {
  const script = new URL("../../../homelab/hosts/vector-development/scripts/inbox-signal-status.ts", import.meta.url);
  const result = spawnSync(process.execPath, [fileURLToPath(script)], {
    input: "synthetic-invalid-request\n",
    env: {},
    encoding: "utf8",
    timeout: 3000,
  });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("ERR\n");
  expect(result.stderr).toBe("");
});

async function viaSocket(directory: string, reply: (request: Buffer) => Promise<string>) {
  const path = join(directory, "status.sock");
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const chunks: Buffer[] = [];
    // Keep the write side open after EOF while the synthetic IMAP request runs.
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.once("end", async () => {
      socket.end(await reply(Buffer.concat(chunks)));
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, resolve);
    });
    return await runStatus(["--live-status"], () => requestCounts(path));
  } finally {
    server.close();
  }
}

it("never relays unexpected socket output or accepts impossible counts", async () => {
  const directory = mkdtempSync(join(tmpdir(), "inbox-socket-"));
  try {
    for (const response of ["OK 3 1\nprivate", "OK 1 3\n", "OK 4294967296 0\n", "x".repeat(64)]) {
      expect(await viaSocket(directory, async () => response)).toEqual({ error: "bridge_status_unavailable" });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function certificate(directory: string, name: string, san = "IP:127.0.0.1") {
  const cert = join(directory, name);
  const key = join(directory, "key.pem");
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
    "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", `subjectAltName=${san}`,
    "-keyout", key, "-out", cert,
  ], { stdio: "ignore" });
  return createSecureContext({ cert: readFileSync(cert), key: readFileSync(key) });
}

function listen(
  socket: Socket,
  context: ReturnType<typeof createSecureContext> | undefined,
  commands: string[],
) {
  const encrypted = socket instanceof TLSSocket;
  const offer = !encrypted && context ? " STARTTLS" : "";
  socket.on("error", () => socket.destroy());
  let pending = "";
  function receive(chunk: Buffer) {
    pending += chunk.toString();
    if (!pending.endsWith("\r\n")) return;
    const [tag, verb, ...args] = pending.trim().split(" ");
    pending = "";
    commands.push(`${encrypted ? "tls" : "plain"} ${verb}`);
    const ok = `${tag} OK done\r\n`;
    switch (verb) {
      case "CAPABILITY": {
        socket.write(`* CAPABILITY IMAP4rev1${offer}\r\n${ok}`);
        break;
      }
      case "STARTTLS":
        socket.off("data", receive);
        socket.write(ok);
        listen(new TLSSocket(socket, { isServer: true, secureContext: context }), context, commands);
        break;
      case "LOGIN":
        socket.write(encrypted && args.join(" ") === "fixture sample" ? ok : `${tag} NO denied\r\n`);
        break;
      case "STATUS":
        socket.write(args.join(" ") === "INBOX (MESSAGES UNSEEN)"
          ? `* STATUS INBOX (UNSEEN 3 MESSAGES 9)\r\n${ok}`
          : `${tag} BAD request\r\n`);
        break;
      case "LOGOUT":
        socket.end(`* BYE fixture\r\n${ok}`);
        break;
      default:
        socket.destroy();
    }
  }
  socket.on("data", receive);
}

async function fixture(mode: "trusted" | "untrusted" | "plaintext" | "wrong-pin" | "wrong-host") {
  const socketDirectory = mkdtempSync(join(tmpdir(), "bridge-imap-"));
  const directory = mkdtempSync(join(socketDirectory, "credentials-"));
  const commands: string[] = [];
  const server = createServer();
  try {
    writeFileSync(join(directory, "bridge.netrc"), "machine 127.0.0.1 login fixture password sample\n", { mode: 0o600 });
    writeFileSync(join(directory, "bridge.pem"), "", { mode: 0o600 });
    const trusted = certificate(directory, "bridge.pem", mode === "wrong-host" ? "DNS:localhost" : undefined);
    const context = mode === "untrusted" ? certificate(directory, "other.pem") : trusted;
    server.on("connection", (socket) => {
      socket.write("* OK fixture\r\n");
      listen(socket, mode === "plaintext" ? undefined : context, commands);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    chmodSync(join(directory, "bridge.pem"), 0o440);
    chmodSync(join(directory, "bridge.netrc"), 0o440);
    chmodSync(directory, 0o550);
    const args = statusArguments(directory, userInfo().uid);
    expect(args[0]).toBe("--disable");
    expect(args.at(-1)).toBe("imap://127.0.0.1:1143/");
    expect(args).toContain("--pinnedpubkey");
    if (mode === "wrong-pin") {
      // Keep the certificate trusted so that only the pin can reject it.
      args[args.indexOf("--pinnedpubkey") + 1] = `sha256//${Buffer.alloc(32).toString("base64")}`;
    }
    args[args.length - 1] = `imap://127.0.0.1:${address.port}/`;
    const result = await viaSocket(socketDirectory, (request) => protonStatus(request, {
      hostname: () => "vector-development",
      userInfo: () => ({ uid: 1000, username: "robbie" }),
      readStatus: async () => (await promisify(execFile)("curl", args, {
        env: { PATH: process.env.PATH }, timeout: 3000,
      })).stdout,
    }));
    return { commands, result };
  } finally {
    server.close();
    chmodSync(directory, 0o700);
    rmSync(socketDirectory, { recursive: true, force: true });
  }
}

it("authenticates after STARTTLS and requests only aggregate INBOX status", async () => {
  const { commands, result } = await fixture("trusted");
  expect(commands).toEqual([
    "plain CAPABILITY", "plain STARTTLS", "tls CAPABILITY", "tls LOGIN", "tls STATUS", "tls LOGOUT",
  ]);
  expect(result).toEqual({ provider: "proton_bridge", messages: 9, unseen: 3 });
});

it.each(["plaintext", "untrusted", "wrong-pin", "wrong-host"] as const)("refuses %s before authentication", async (mode) => {
  const { commands, result } = await fixture(mode);
  expect(commands[0]).toBe("plain CAPABILITY");
  expect(commands.every((command) => ["plain CAPABILITY", "plain STARTTLS", "plain LOGOUT"].includes(command))).toBe(true);
  expect(result).toEqual({ error: "bridge_status_unavailable" });
});
