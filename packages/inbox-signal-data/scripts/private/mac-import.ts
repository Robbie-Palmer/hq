import { homedir } from "node:os";
import { join } from "node:path";
import { constants, openSync, fstatSync, readFileSync, closeSync } from "node:fs";
import { macCertificate } from "../production/mac-bridge";
import { withBridge } from "../production/mac-status";
import { sync } from "./adapter";
import { policySchema } from "./protocol";

function scope() {
  const file = join(homedir(), "Library/Application Support/Inbox Signal/import.json");
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (
      !st.isFile() ||
      st.uid !== process.getuid?.() ||
      st.nlink !== 1 ||
      st.size > 8192 ||
      (st.mode & 0o777) !== 0o600
    )
      throw Error();
    return policySchema.parse(JSON.parse(readFileSync(fd, "utf8")));
  } finally {
    closeSync(fd);
  }
}

export async function launch(args: string[]) {
  if (process.platform !== "darwin" || args.length !== 1 || args[0] !== "--import-approved")
    return false;
  const policy = scope();
  if (!policy.uids.length || policy.importUntil * 1000 <= Date.now()) return false;
  return withBridge(await macCertificate(), true);
}
export async function importChild() {
  if (process.platform !== "darwin") throw Error();
  const key = JSON.parse(process.env.IMPORT_KEY ?? "");
  const source = {
    user: process.env.BRIDGE_USER ?? "",
    pass: process.env.BRIDGE_PASS ?? "",
    certificate: Buffer.from(process.env.BRIDGE_CERT ?? "", "base64"),
    port: 1143,
  };
  delete process.env.IMPORT_KEY;
  delete process.env.BRIDGE_USER;
  delete process.env.BRIDGE_PASS;
  await sync(source, scope(), key, (request) =>
    fetch(request, { redirect: "error", signal: AbortSignal.timeout(45000) }),
  );
}

if (import.meta.main) {
  try {
    if (process.argv.length === 3 && process.argv[2] === "--credential-child") {
      await importChild();
      console.log("IMPORT_OK");
    } else if (await launch(process.argv.slice(2))) console.log("PASS");
    else throw Error();
  } catch {
    console.error("FAIL");
    process.exitCode = 1;
  }
}
