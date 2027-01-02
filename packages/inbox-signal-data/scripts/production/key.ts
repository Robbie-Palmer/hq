import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { check, RehearsalError } from "../rehearsal/stores";
import { dopplerEnv, dopplerPath } from "./doppler";

const config = "ops_inbox_signal_production";
const project = "personal-site";
const key = "INBOX_SIGNAL_KEK_V1";

function doppler(args: string[], input?: string) {
  return execFileSync(
    dopplerPath(),
    [...args, "--project", project, "--json", "--no-check-version"],
    {
      env: dopplerEnv,
      input,
      encoding: "utf8",
      stdio: "pipe",
      timeout: 30000,
    },
  );
}
function provisioned() {
  const info = JSON.parse(doppler(["configs", "get", config]));
  check(
    info.project === project &&
      info.name === config &&
      info.environment === "ops" &&
      info.inheritable === false &&
      info.inherits.length === 0 &&
      info.inheritedBy.length === 0,
    "content config isolation",
  );
  const names = Object.keys(
    JSON.parse(doppler(["secrets", "--config", config, "--only-names"])),
  ).filter((name) => !["DOPPLER_CONFIG", "DOPPLER_PROJECT", "DOPPLER_ENVIRONMENT"].includes(name));
  check(
    names.every((name) => name === key),
    "unexpected content config entries",
  );
  return names.includes(key);
}

try {
  const mode = process.argv[2];
  check(process.argv.length === 3 && (mode === "verify" || mode === "initialize"), "key mode");
  if (!provisioned() && mode === "initialize") {
    // Send only over stdin. Never request an existing key or write one to disk.
    const material = randomBytes(32);
    try {
      doppler(
        ["secrets", "set", key, "--config", config, "--visibility", "masked", "--silent"],
        JSON.stringify({
          version: 1,
          status: "active",
          activatedAt: new Date().toISOString(),
          key: material.toString("base64"),
        }),
      );
    } finally {
      material.fill(0);
    }
  }
  check(provisioned(), "content key missing");
  console.log("Isolated content config and key presence verified");
} catch (error) {
  console.error(
    "Content key check failed",
    error instanceof RehearsalError ? error.message : "Doppler operation",
  );
  process.exitCode = 1;
}
