import { readFileSync } from "node:fs";

const input = new URL("../../../../infra/public-platform/terraform.tfvars", import.meta.url);
async function verify() {
  const account = readFileSync(input, "utf8").match(/^cloudflare_account_id\s*=\s*"([0-9a-f]{32})"/m)?.[1];
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) return false;
  const root = `https://api.cloudflare.com/client/v4/accounts/${account}`;
  const get = (path) => fetch(root + path, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  const verification = await get("/tokens/verify");
  if (!verification.ok) return false;
  const { success, result } = await verification.json();
  if (!success || result?.status !== "active") return false;
  const scripts = await get("/workers/scripts?per_page=1");
  await scripts.body?.cancel();
  return scripts.ok;
}

if (await verify().catch(() => false)) {
  console.log("Active account token and Workers API access verified");
} else {
  console.error("Inbox Signal deployment identity verification failed");
  process.exitCode = 1;
}
