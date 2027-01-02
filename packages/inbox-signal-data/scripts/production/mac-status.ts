import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { macCertificate, verifyStatus } from "./mac-bridge";

const agent = "/opt/homebrew/bin/proton-agent";
const title = "Proton Mail Bridge Mac";
const vault = "Agent access";
const reference = `pass://${vault}/${title}`;

export function uniqueLogin(value: unknown, expected = title) {
  if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items))
    return false;
  const matches = value.items.filter(
    (item) =>
      typeof item?.title === "string" && item.title.trim().toLowerCase() === expected.toLowerCase(),
  );
  return matches.length === 1 && matches[0].title === expected;
}

function authenticate(certificate: Buffer) {
  return withBridge(certificate, false);
}

export function withBridge(certificate: Buffer, ingest: boolean) {
  const home = userInfo().homedir;
  const directory = mkdtempSync(join(home, ".inbox-signal-"));
  try {
    return launchBridge(certificate, ingest, home, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function launchBridge(certificate: Buffer, ingest: boolean, home: string, directory: string) {
  const script = fileURLToPath(
    ingest ? new URL("../private/mac-import.ts", import.meta.url) : import.meta.url,
  );
  const signingLogin = "Inbox Signal Mac Import";
  const env = {
    HOME: home,
    PATH: "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin",
    TMPDIR: directory,
  };
  const options = { stdio: "pipe" as const, timeout: 30000, maxBuffer: 128 * 1024 };
  const list = execFileSync(
    agent,
    [
      "run",
      "Locate the Inbox Signal Mac Bridge login",
      "/opt/homebrew/bin/pass-cli",
      "item",
      "list",
      "--vault-name",
      vault,
      "--filter-type",
      "login",
      "--filter-state",
      "active",
      "--output",
      "json",
    ],
    { ...options, env },
  );
  const items = JSON.parse(list.toString());
  if (!uniqueLogin(items) || (ingest && !uniqueLogin(items, signingLogin))) return false;
  // Only references enter the launcher. The credential-bearing process
  // receives a public certificate and emits a fixed success marker.
  const result = execFileSync(
    agent,
    [
      "run",
      ingest
        ? "Run explicitly approved Inbox Signal import"
        : "Verify Inbox Signal Mac INBOX status once",
      process.execPath,
      "--import",
      "tsx",
      script,
      ingest ? "--credential-child" : "--status-child",
    ],
    {
      ...options,
      timeout: ingest ? 600000 : 30000,
      env: {
        ...env,
        ...(ingest && { IMPORT_KEY: `pass://${vault}/${signingLogin}/password` }),
        BRIDGE_CERT: certificate.toString("base64"),
        BRIDGE_USER: `${reference}/username`,
        BRIDGE_PASS: `${reference}/password`,
      },
    },
  );
  return result.toString().trim() === (ingest ? "IMPORT_OK" : "STATUS_OK");
}

export async function runMac(args: string[], certificate = macCertificate, login = authenticate) {
  if (args.length !== 1 || !["--preflight", "--live-status"].includes(args[0] ?? "")) return false;
  try {
    const pin = await certificate();
    return args[0] === "--preflight" || login(pin);
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--status-child") {
    try {
      const user = process.env.BRIDGE_USER ?? "";
      const pass = process.env.BRIDGE_PASS ?? "";
      delete process.env.BRIDGE_USER;
      delete process.env.BRIDGE_PASS;
      if (
        process.platform !== "darwin" ||
        !(await verifyStatus({
          port: 1143,
          certificate: Buffer.from(process.env.BRIDGE_CERT ?? "", "base64"),
          user,
          pass,
        }))
      )
        process.exitCode = 1;
      else console.log("STATUS_OK");
    } catch {
      process.exitCode = 1;
    }
  } else {
    const passed = await runMac(args);
    console.log(passed ? "PASS" : "FAIL");
    if (!passed) process.exitCode = 1;
  }
}
