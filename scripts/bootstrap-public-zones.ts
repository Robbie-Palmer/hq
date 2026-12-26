import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { conformCloudflareAccountTokenAuthority } from "../packages/project-generator/src/cloudflare-account-token.js";
import { parseSecretBootstrapPlan } from "../packages/project-generator/src/secret-bootstrap.js";
import {
  type CloudflareTokenMigrationManifest,
  loadCloudflareTokenMigrationManifest,
  validateCloudflareTokenMigrationManifest,
} from "./check-cloudflare-token-migration.js";

type Credential = CloudflareTokenMigrationManifest["credentials"][number];
const zoneScope = "com.cloudflare.api.account.zone";
const policy = z.strictObject({
  id: z.string().optional(),
  effect: z.literal("allow"),
  resources: z.record(z.string(), z.unknown()),
  permission_groups: z.array(z.strictObject({ id: z.string(), name: z.string().optional() })),
});
const liveGroup = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  is_selectable: z.boolean().optional(),
});

// Never add a zone to an existing policy. Its other permissions (e.g. cache
// or transform rules) must stay scoped to their original zones.
export function missingZoneGrants(
  target: Credential,
  policies: z.infer<typeof policy>[],
  available: z.infer<typeof liveGroup>[],
) {
  if (!target.zone_grants) throw new Error("Missing public-platform zone grants");
  return Object.entries(target.zone_grants).flatMap(([zone, grant]) => {
    const resource = `${zoneScope}.${grant.id}`;
    return grant.permissions.flatMap((name) => {
      const group = target.permission_groups.find((item) =>
        item.name === name && item.scope === "zone",
      );
      const live = available.find((item) => item.id === group?.id);
      if (!live?.is_selectable || live.name !== name || !live.scopes.includes(zoneScope)) {
        throw new Error(`Cloudflare zone permission changed: ${name}`);
      }
      const granted = policies.some((entry) =>
        entry.resources[resource] === "*" &&
        entry.permission_groups.some(({ id }) => id === live.id),
      );
      if (granted) return [];
      return [{
        zone, name,
        policy: {
          effect: "allow" as const,
          resources: { [resource]: "*" },
          permission_groups: [{ id: live.id }],
        },
      }];
    });
  });
}

async function tokenClient(account: string, root: string) {
  const plan = parseSecretBootstrapPlan(await readFile(
    path.join(root, "infra/account-foundation/cloudflare-token-plans/token-provisioner.yaml"),
    "utf8",
  ));
  const identity = plan.identities.cloudflare_token_provisioner;
  if (!identity || process.env[identity.account_id_env] !== account) {
    throw new Error("Unexpected Cloudflare account");
  }
  await conformCloudflareAccountTokenAuthority({ plan, environment: process.env });
  const token = process.env[identity.token_env];
  return async (suffix: string, body?: unknown) => {
    const url = `https://api.cloudflare.com/client/v4/accounts/${account}/tokens${suffix}`;
    const response = await fetch(url, {
      method: body ? "PUT" : "GET",
      redirect: "error",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error(`Cloudflare token operation failed with status ${response.status}`);
    return (await response.json() as { result: unknown }).result;
  };
}

export async function bootstrapPublicZones(args: string[]) {
  if (args.length && (args.length !== 1 || args[0] !== "--apply")) {
    throw new Error("Expected no arguments or --apply");
  }
  const root = path.resolve(import.meta.dirname, "..");
  const manifest = await loadCloudflareTokenMigrationManifest(root);
  const errors = validateCloudflareTokenMigrationManifest(manifest);
  if (errors.length) throw new Error(errors.join("\n"));
  const target = manifest.credentials.find(({ id }) => id === "public-platform-terraform");
  if (target?.current_group !== "personal-site-terraform") throw new Error("Unexpected token name");
  const request = await tokenClient(manifest.cloudflare_account_id, root);
  const permissions = z.array(liveGroup).parse(await request("/permission_groups"));
  const tokens = z.array(z.object({ id: z.string().regex(/^[0-9a-f]{32}$/), name: z.string() }))
    .parse(await request(`?name=${target.current_group}&per_page=100`))
    .filter(({ name }) => name === target.current_group);
  const [match] = tokens;
  if (!match || tokens.length !== 1) throw new Error("Expected one public-platform token");
  const endpoint = `/${match.id}`;
  // Fail closed on an unfamiliar policy or token constraint before sending a PUT.
  const details = z.strictObject({
    id: z.literal(match.id),
    name: z.literal(target.current_group),
    status: z.literal("active"),
    policies: z.array(policy),
    issued_on: z.string(),
    modified_on: z.string(),
    last_used_on: z.string().optional(),
    expires_on: z.string().optional(),
    not_before: z.string().optional(),
    condition: z.record(z.string(), z.unknown()).optional(),
  });
  const current = details.parse(await request(endpoint));
  const missing = missingZoneGrants(target, current.policies, permissions);
  console.log("Missing grants:", missing.map(({ zone, name }) => `${zone} / ${name}`).join(", ") || "none");
  if (!args.length || !missing.length) return;

  const policies = current.policies.map(({ effect, resources, permission_groups }) => ({
    effect, resources, permission_groups: permission_groups.map(({ id }) => ({ id })),
  }));
  policies.push(...missing.map((grant) => grant.policy));
  const { name, status, condition, expires_on, not_before } = current;
  await request(endpoint, { name, status, condition, expires_on, not_before, policies });
  const updated = details.parse(await request(endpoint));
  if (missingZoneGrants(target, updated.policies, permissions).length) {
    throw new Error("Cloudflare did not retain the declared zone grants");
  }
  console.log("Verified public-platform zone grants.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await bootstrapPublicZones(process.argv.slice(2));
}
