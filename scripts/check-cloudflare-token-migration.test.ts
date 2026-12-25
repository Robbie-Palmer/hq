import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bootstrapPublicZones, missingZoneGrants } from "./bootstrap-public-zones.js";
import {
  loadCloudflareTokenMigrationManifest,
  parseCloudflareTokenMigrationManifest,
  validateCloudflareTokenMigrationManifest,
  validateCloudflareTokenMigrationRepositoryReferences,
  validateWorkerSecretHandoffBoundaries,
} from "./check-cloudflare-token-migration.js";

const repositoryRoot = path.resolve(import.meta.dirname, "..");

describe("Cloudflare token migration manifest", () => {
  it("covers every known config and consumer", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    expect(validateCloudflareTokenMigrationManifest(manifest)).toEqual([]);
    expect(
      await validateCloudflareTokenMigrationRepositoryReferences(manifest, repositoryRoot),
    ).toEqual([]);
  });

  it("rejects a config without an owned migration entry", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials.find(
      ({ id }) => id === "public-platform-terraform",
    );
    if (!credential) throw new Error("Missing public-platform credential fixture");
    credential.source_locations = credential.source_locations.filter(
      ({ config }) => config !== "dev_infra",
    );

    expect(validateCloudflareTokenMigrationManifest(manifest)).toContain(
      "Source location 'personal-site/dev_infra/CLOUDFLARE_API_TOKEN' must appear exactly once; found 0",
    );
  });

  it("rejects a consumer without an owned migration entry", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials.find(
      ({ id }) => id === "recipe-production-deploy",
    );
    if (!credential) throw new Error("Missing Recipe production credential fixture");
    credential.destinations = credential.destinations.filter(
      (destination) =>
        destination.kind !== "github-environment" ||
        destination.environment !== "production-recipe-ingest",
    );

    expect(validateCloudflareTokenMigrationManifest(manifest)).toContain(
      "GitHub consumer 'production-recipe-ingest/CLOUDFLARE_API_TOKEN' must appear exactly once; found 0",
    );
  });

  it("requires every source to retain a Doppler destination", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials.find(
      ({ id }) => id === "ai-review-staging-deploy",
    );
    if (!credential) throw new Error("Missing AI review staging fixture");
    credential.destinations = [];

    expect(validateCloudflareTokenMigrationManifest(manifest)).toContain(
      "ai-review-staging-deploy: source 'ai-review/stg/CLOUDFLARE_API_TOKEN' lacks its Doppler destination",
    );
  });

  it("rejects duplicate credential ids and rotation orders", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    manifest.credentials[1].id = manifest.credentials[0].id;
    manifest.credentials[1].rotation_order = manifest.credentials[0].rotation_order;

    expect(validateCloudflareTokenMigrationManifest(manifest)).toEqual(
      expect.arrayContaining([
        `Duplicate credential id '${manifest.credentials[0].id}'`,
        `Duplicate rotation order '${manifest.credentials[0].rotation_order}'`,
      ]),
    );
  });

  it("requires repeated source locations to describe a shared credential", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials.find(
      ({ source_locations }) => source_locations.length > 1,
    );
    if (!credential) throw new Error("Missing shared credential fixture");
    credential.repeated_name_relation = "distinct";

    expect(validateCloudflareTokenMigrationManifest(manifest)).toContain(
      `${credential.id}: multiple source locations must declare a shared credential`,
    );
  });

  it("requires the audited account and exact zones for scoped permissions", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials.find(({ permission_groups }) =>
      permission_groups.some(({ scope }) => scope === "zone"),
    );
    if (!credential) throw new Error("Missing zone-scoped credential fixture");
    credential.resources = credential.resources.filter(
      (resource) =>
        resource !== `account:${manifest.cloudflare_account_id}` &&
        !resource.startsWith("zone:"),
    );

    expect(validateCloudflareTokenMigrationManifest(manifest)).toEqual(
      expect.arrayContaining([
        `${credential.id}: resources must name the audited Cloudflare account`,
        `${credential.id}: zone permissions require an exact zone resource`,
      ]),
    );
  });

  it("rejects source locations and consumers outside the audited set", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials[0];
    credential.source_locations[0].config = "unknown";
    const githubDestination = credential.destinations.find(
      (destination) => destination.kind === "github-environment",
    );
    if (!githubDestination) throw new Error("Missing GitHub destination fixture");
    githubDestination.environment = "unknown";

    expect(validateCloudflareTokenMigrationManifest(manifest)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Unknown source location /),
        expect.stringMatching(/^Unknown github consumer /),
      ]),
    );
  });

  it("rejects verification tasks that do not exist", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials[0];
    credential.consumer_verification[0] = "mise //:missing-cloudflare-task";

    expect(
      await validateCloudflareTokenMigrationRepositoryReferences(manifest, repositoryRoot),
    ).toContain(
      `${credential.id}: verification task '//:missing-cloudflare-task' does not exist`,
    );
  });

  it("rejects missing recovery files and anchors", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const missingFileCredential = manifest.credentials[0];
    const missingAnchorCredential = manifest.credentials[1];
    missingFileCredential.recovery_path = "docs/runbooks/missing.md#recovery";
    missingAnchorCredential.recovery_path =
      "docs/runbooks/project-secret-bootstrap.md#missing-anchor";

    expect(
      await validateCloudflareTokenMigrationRepositoryReferences(manifest, repositoryRoot),
    ).toEqual(
      expect.arrayContaining([
        `${missingFileCredential.id}: recovery file 'docs/runbooks/missing.md' does not exist`,
        `${missingAnchorCredential.id}: recovery anchor '#missing-anchor' does not exist in 'docs/runbooks/project-secret-bootstrap.md'`,
      ]),
    );
  });

  it("requires committed bootstrap plans to exist", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials[0];
    credential.bootstrap_plan_status = "committed";
    credential.bootstrap_plan_path =
      "infra/account-foundation/cloudflare-token-plans/missing.yaml";

    expect(
      await validateCloudflareTokenMigrationRepositoryReferences(manifest, repositoryRoot),
    ).toContain(
      `${credential.id}: committed bootstrap plan '${credential.bootstrap_plan_path}' does not exist`,
    );
  });

  it("keeps the Worker secret handoff out of routine workflows and Terraform", () => {
    const dedicatedWorkflow =
      ".github/workflows/cloudflare-token-bootstrap.yml";
    expect(
      validateWorkerSecretHandoffBoundaries({
        workflows: {
          [dedicatedWorkflow]:
            `token: \${{ secrets.CLOUDFLARE_BOOTSTRAP_TOKEN }}`,
        },
        terraform: { "infra/example/main.tf": "resource \"example\" \"this\" {}" },
      }),
    ).toEqual([]);

    expect(
      validateWorkerSecretHandoffBoundaries({
        workflows: {
          [dedicatedWorkflow]: "name: missing-secret",
          ".github/workflows/deploy.yml": "env: CLOUDFLARE_BOOTSTRAP_TOKEN",
        },
        terraform: {
          "infra/example/variables.tf":
            "variable \"CLOUDFLARE_BOOTSTRAP_TOKEN\" {}",
        },
      }),
    ).toEqual([
      "Worker secret handoff credential must not enter routine workflow '.github/workflows/deploy.yml'",
      "Dedicated workflow '.github/workflows/cloudflare-token-bootstrap.yml' must read the masked handoff secret",
      "Worker secret handoff credential must not enter Terraform file 'infra/example/variables.tf'",
    ]);
  });

  it("rejects inventory records without an owner or migration ticket", async () => {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const credential = manifest.credentials[0] as Partial<
      (typeof manifest.credentials)[number]
    >;
    delete credential.owner_root;
    delete credential.migration_ticket;

    expect(() => parseCloudflareTokenMigrationManifest(manifest)).toThrow(
      /owner_root.*migration_ticket/,
    );
  });
});

describe("public-platform zone grants", () => {
  async function fixture() {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const target = manifest.credentials.find(({ id }) => id === "public-platform-terraform");
    if (!target?.zone_grants) throw new Error("Missing public zone fixture");
    const available = target.permission_groups.map(({ id, name }) => ({
      id, name, scopes: ["com.cloudflare.api.account.zone"], is_selectable: true,
    }));
    return { manifest, target, available };
  }

  it("isolates each zone and only adds missing grants", async () => {
    const { target, available } = await fixture();
    const grants = missingZoneGrants(target, [], available);
    expect(grants.map(({ zone, name }) => [zone, name])).toEqual([
      ["robbiepalmer.me", "DNS Write"],
      ["thelongsum.com", "DNS Write"],
      ["thelongsum.com", "Dynamic URL Redirects Write"],
    ]);
    const policies = grants.map(({ policy }) => policy);
    expect(policies[2]).toEqual({
      effect: "allow",
      resources: { "com.cloudflare.api.account.zone.2d194057d41d53817fe5cea848d7e12b": "*" },
      permission_groups: [{ id: "74e1036f577a48528b78d2413b40538d" }],
    });
    expect(missingZoneGrants(target, policies.slice(0, 2), available)).toEqual(grants.slice(2));
    expect(missingZoneGrants(target, policies, available)).toEqual([]);
  });

  it("rejects undeclared zones and unavailable or account-scoped permissions", async () => {
    const { manifest, target, available } = await fixture();
    target.resources = target.resources.filter((item) => item !== "zone:thelongsum.com");
    expect(validateCloudflareTokenMigrationManifest(manifest)).toContain(
      "public-platform-terraform: grant requires an explicit zone resource for thelongsum.com",
    );
    expect(() => missingZoneGrants(target, [], [])).toThrow("permission changed");
    expect(() => missingZoneGrants(target, [], available.map((group) => ({
      ...group, scopes: ["com.cloudflare.api.account"],
    })))).toThrow("permission changed");
  });
});

describe("public-platform token bootstrap", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  async function mockAccount() {
    const manifest = await loadCloudflareTokenMigrationManifest(repositoryRoot);
    const account = manifest.cloudflare_account_id;
    const name = "personal-site-terraform";
    const id = "a".repeat(32);
    const target = manifest.credentials.find((entry) => entry.current_group === name);
    if (!target) throw new Error("Missing token fixture");
    const accountResource = { [`com.cloudflare.api.account.${account}`]: "*" };
    const admin = { id: "b".repeat(32), name: "Account API Tokens Write" };
    const token = {
      id, name, status: "active", issued_on: "2026-01-01", modified_on: "2026-01-02",
      expires_on: "2028-01-01", condition: { request_ip: { in: ["192.0.2.0/24"] } },
      policies: [{ effect: "allow", resources: accountResource, permission_groups: [{ id: "pages" }] }],
    };
    const writes: typeof token[] = [];
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", account);
    vi.stubEnv("CLOUDFLARE_TOKEN_PROVISIONER_TOKEN", "fixture");
    const reply = (result: unknown) => Response.json({ result });
    vi.stubGlobal("fetch", async (url: URL | string, init: RequestInit) => {
      const parsed = new URL(url);
      expect(parsed.origin).toBe("https://api.cloudflare.com");
      const base = `/client/v4/accounts/${account}/tokens`;
      switch (parsed.pathname) {
        case `${base}/permission_groups`:
          return reply([admin, ...target.permission_groups.map((group) => ({
            ...group, scopes: ["com.cloudflare.api.account.zone"], is_selectable: true,
          }))].map((group) => ({ scopes: ["com.cloudflare.api.account"], ...group })));
        case `${base}/verify`:
          return reply({ id: "admin", status: "active" });
        case `${base}/admin`:
          return reply({ policies: [{ effect: "allow", resources: accountResource, permission_groups: [admin] }] });
        case base:
          return reply([{ id, name }]);
        case `${base}/${id}`:
          if (init.method === "PUT") writes.push(JSON.parse(String(init.body)));
          return reply({ ...token, ...writes.at(-1) });
        default:
          throw new Error("Unexpected Cloudflare request");
      }
    });
    return { token, writes };
  }

  it("plans without writes and preserves unrelated policies and constraints across retries", async () => {
    const { token, writes } = await mockAccount();
    await bootstrapPublicZones([]);
    expect(writes).toHaveLength(0);
    await bootstrapPublicZones(["--apply"]);
    await bootstrapPublicZones(["--apply"]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      name: token.name, status: token.status, expires_on: token.expires_on, condition: token.condition,
    });
    expect(writes[0]?.policies).toHaveLength(4);
    expect(writes[0]?.policies[0]).toEqual(token.policies[0]);
  });

  it("refuses unknown options and unexpected token restrictions before writing", async () => {
    const { token, writes } = await mockAccount();
    await expect(bootstrapPublicZones(["--force"])).rejects.toThrow("Expected no arguments");
    Object.assign(token, { unknown_constraint: true });
    await expect(bootstrapPublicZones(["--apply"])).rejects.toThrow("unknown_constraint");
    expect(writes).toHaveLength(0);
  });
});
