import { readFileSync } from "node:fs";

const name = "inbox-signal-content";
const script = `/workers/scripts/${name}`;

async function verify() {
  const account = readFileSync("../../infra/public-platform/terraform.tfvars", "utf8").match(
    /^cloudflare_account_id\s*=\s*"([0-9a-f]{32})"/m,
  )?.[1];
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) return false;
  async function read(path: string) {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}${path}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      },
    );
    if (!response.ok) throw new Error();
    const body = await response.json();
    if (body.success !== true) throw new Error();
    return body.result;
  }
  const [domains, routes, host, schedule, settings, diagnostics, secrets, deployment] =
    await Promise.all([
      read(`/workers/domains/records?service=${name}&environment=production`),
      read(`${script}/routes?show_zonename=true`),
      read(`${script}/subdomain`),
      read(`${script}/schedules`),
      read(`${script}/settings`),
      read(`${script}/script-settings`),
      read(`${script}/secrets`),
      read(`${script}/deployments`),
    ]);
  const versions = deployment.deployments[0].versions;
  const logs = diagnostics.observability;
  const bindings: { name: string; type: string; bucket_name?: string }[] = settings.bindings;
  const archive = bindings.find((b) => b.name === "ARCHIVE");
  const secret = bindings.find((b) => b.name === "INBOX_SIGNAL_KEK_V1");
  const privateWorker =
    domains.length === 0 &&
    routes.length === 0 &&
    host.enabled === false &&
    host.previews_enabled === false &&
    schedule.schedules.length === 0;
  const noLogging =
    diagnostics.logpush === false &&
    settings.logpush === false &&
    settings.tail_consumers.length === 0 &&
    (logs === null || (logs.enabled === false && !logs.logs?.enabled && !logs.traces?.enabled));
  const bound =
    bindings.length === 2 &&
    archive?.type === "r2_bucket" &&
    archive.bucket_name === "inbox-signal-production" &&
    secret?.type === "secret_text" &&
    secrets.length === 1 &&
    secrets[0].name === secret.name &&
    secrets[0].type === secret.type;
  return (
    privateWorker &&
    noLogging &&
    bound &&
    versions.length === 1 &&
    versions[0].percentage === 100 &&
    Boolean(versions[0].version_id)
  );
}

if (await verify().catch(() => false)) {
  console.log("Private deployment, bindings, disabled logging and absence of triggers verified");
} else {
  console.error("Inbox Signal Worker verification failed");
  process.exitCode = 1;
}
