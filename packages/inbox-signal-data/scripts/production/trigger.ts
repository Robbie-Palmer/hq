import { readFileSync } from "node:fs";

// Separate process. Only this helper receives the deployment token.
function target() {
  const [, , action, value] = process.argv;
  const time = Number(value) * 1000;

  if (!Number.isSafeInteger(time) || time % 60000 || Math.abs(time - Date.now()) > 1800000)
    throw Error();
  const slots = [time, time + 240000].map((instant) => {
    const date = new Date(instant);
    return {
      cron: [
        date.getUTCMinutes(),
        date.getUTCHours(),
        date.getUTCDate(),
        date.getUTCMonth() + 1,
        "*",
      ].join(" "),
    };
  });
  const matches = (actual: { cron: string }[]) =>
    actual.length === slots.length &&
    slots.every((slot) => actual.some((entry) => slot.cron === entry.cron));
  const account = readFileSync("../../infra/public-platform/terraform.tfvars", "utf8").match(
    /^cloudflare_account_id\s*=\s*"([0-9a-f]{32})"/m,
  )?.[1];
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!account || !token) throw Error();
  return { slots, matches, token, account, action, time };
}
async function trigger() {
  const { slots, matches, token, account, action, time } = target();
  async function api(update?: { cron: string }[]) {
    const response = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/" +
        account +
        "/workers/scripts/inbox-signal-content/schedules",
      {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        method: update ? "PUT" : "GET",
        body: update ? JSON.stringify(update) : undefined,
      },
    );
    if (!response.ok) throw Error();
    const body = await response.json();
    if (!body.success) throw Error();
    if (update) return [];
    if (!Array.isArray(body.result.schedules)) throw Error();
    return body.result.schedules;
  }
  const existing = await api();
  if (action === "install" && existing.length === 0 && time > Date.now() + 30000) {
    await api(slots);
    const installed = await api();
    if (matches(installed)) return;
  } else if (action === "remove") {
    if (existing.length === 0) return;
    if (matches(existing)) {
      await api([]);
      if (!(await api()).length) return;
    }
  }
  throw Error();
}
await trigger().catch(() => {
  process.exitCode = 1;
});
