import { readFile } from "node:fs/promises";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { parseTemplateRegistry } from "../src/contracts.js";
import {
  projectPlanFromBlueprint,
  requirePinnedTemplate,
} from "../src/profile-plan.js";
import {
  parseProjectProfile,
  parseProjectProfileContracts,
  projectProfileSchema,
  resolveProjectProfile,
  serializeResolvedBlueprint,
} from "../src/profile.js";

const platformRoot = new URL(
  "../../../ui/content/projects/personal-engineering-platform/",
  import.meta.url,
);
const profileUrl = new URL(
  "../../../ui/content/projects/personal-finance-app/project-profile.yaml",
  import.meta.url,
);
const effectiveAt = "2026-10-30T00:00:00Z";
const repositoryRoot = new URL("../../../", import.meta.url);

async function productionBlueprint() {
  const [profileSource, layout, platform, nix, opentelemetry, deploymentMaturity] =
    await Promise.all([
      readFile(profileUrl, "utf8"),
      readFile(new URL("repository-layout.yaml", platformRoot), "utf8"),
      readFile(new URL("platform.yaml", platformRoot), "utf8"),
      readFile(new URL("nix-flake-contract.yaml", platformRoot), "utf8"),
      readFile(new URL("opentelemetry-contract.yaml", platformRoot), "utf8"),
      readFile(new URL("deployment-maturity.yaml", platformRoot), "utf8"),
    ]);
  const profile = parseProjectProfile(profileSource);
  const contracts = parseProjectProfileContracts({
    layout,
    platform,
    nix,
    opentelemetry,
    deploymentMaturity,
  });
  return {
    blueprint: resolveProjectProfile(profile, contracts, effectiveAt),
    contracts,
  };
}

describe("Personal Finance production profile", () => {
  it("requires a task namespace only for standalone UI components", async () => {
    const profile = parseProjectProfile(await readFile(profileUrl, "utf8"));
    const { components } = profile;
    for (const kind of ["standalone-ui", "typescript-package"]) {
      const invalid = components.map((component) =>
        component.kind === kind
          ? { ...component, task_namespace: kind === "standalone-ui" ? undefined : "finance" }
          : component,
      );
      expect(() => projectProfileSchema.parse({ ...profile, components: invalid }))
        .toThrow("task_namespace");
    }
  });

  it("resolves the current project boundary deterministically", async () => {
    const first = await productionBlueprint();
    const second = await productionBlueprint();

    expect(serializeResolvedBlueprint(first.blueprint)).toBe(
      serializeResolvedBlueprint(second.blueprint),
    );
    expect(
      first.blueprint.components.map(({ id, kind, path, mount_path }) => ({
        id,
        kind,
        path,
        ...(mount_path === undefined ? {} : { mount_path }),
      })),
    ).toEqual([
      {
        id: "finance-housing-indices",
        kind: "typescript-package",
        path: "packages/finance-housing-indices",
      },
      {
        id: "finance-imports",
        kind: "typescript-package",
        path: "packages/finance-imports",
      },
      {
        id: "finance-inflation-indices",
        kind: "typescript-package",
        path: "packages/finance-inflation-indices",
      },
      {
        id: "finance-money",
        kind: "typescript-package",
        path: "packages/finance-money",
      },
      {
        id: "finance-portfolio",
        kind: "typescript-package",
        path: "packages/finance-portfolio",
      },
      {
        id: "finance-tax-monitor",
        kind: "worker",
        path: "workers/finance-tax-monitor",
      },
      {
        id: "finance-tax-rules",
        kind: "typescript-package",
        path: "packages/finance-tax-rules",
      },
      {
        id: "personal-finance",
        kind: "terraform-root",
        path: "infra/personal-finance",
      },
      {
        id: "personal-finance-api",
        kind: "worker",
        path: "workers/personal-finance-api",
      },
      {
        id: "personal-finance-contracts",
        kind: "typescript-package",
        path: "packages/personal-finance-contracts",
      },
      {
        id: "personal-finance-data",
        kind: "typescript-package",
        path: "packages/personal-finance-data",
      },
      {
        id: "planning-case-domain",
        kind: "typescript-package",
        path: "packages/planning-case-domain",
      },
      {
        id: "publication",
        kind: "project-content",
        path: "ui/content/projects/personal-finance-app",
      },
      {
        id: "web",
        kind: "standalone-ui",
        path: "ui/personal-finance-app",
      },
    ]);
    expect(first.blueprint.components.find(({ id }) => id === "web")?.tasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "build", target: "//ui:finance:build" }),
        expect.objectContaining({ name: "test", target: "//ui:finance:test" }),
        expect.objectContaining({ name: "install", target: "//ui:install" }),
      ]),
    );
    expect(first.blueprint.nix).toEqual({ enabled: false });
    expect(first.blueprint.opentelemetry).toMatchObject({
      enabled: true,
      runtime: "typescript-worker",
      data_policy: {
        mode: "default-deny",
        unsafe_record_action: "drop",
      },
    });
    expect(
      first.blueprint.components
        .filter(({ template_ownership }) =>
          template_ownership === "structure-only",
        )
        .map(({ id, kind }) => ({ id, kind })),
    ).toEqual([
      { id: "personal-finance-api", kind: "worker" },
      { id: "personal-finance-contracts", kind: "typescript-package" },
      { id: "personal-finance-data", kind: "typescript-package" },
    ]);
    expect(
      first.blueprint.components.find(({ id }) => id === "personal-finance"),
    ).toMatchObject({ template_ownership: "project" });
    expect(
      first.blueprint.selections
        .filter(({ layer }) =>
          [
            "web-app",
            "backend-api",
            "database",
            "observability",
            "storage",
          ].includes(layer),
        )
        .map(({ slot }) => slot),
    ).toEqual(
      expect.arrayContaining([
        "web-app.host",
        "backend-api.runtime",
        "backend-api.relational-connection",
        "database.relational-engine",
        "database.relational-host",
        "database.backup-restore",
        "observability.telemetry-protocol",
        "observability.application-telemetry",
        "storage.object-store",
      ]),
    );
    expect(first.blueprint.rollout).toMatchObject({
      operational_checks: [
        {
          id: "browser-export-recovery",
          command:
            "mise //ui:finance:unit -- personal-finance-app/tests/domain/assetTrackerBackup.test.ts personal-finance-app/tests/api/assettracker.test.ts",
        },
        {
          id: "compiled-provider-boundary",
          command: "mise //infra/project-modules:check",
        },
        {
          id: "copier-profile-conformance",
          command: "mise //packages/project-generator:check",
        },
      ],
      migration_checkpoints: [
        expect.objectContaining({
          id: "export-browser-state-before-import",
          status: "pending",
        }),
        expect.objectContaining({
          id: "preserve-browser-recovery-during-dual-read",
          status: "pending",
        }),
        expect.objectContaining({
          id: "prove-relational-restore-before-cutover",
          status: "pending",
        }),
      ],
      stateful_operations: {
        preview: {
          github_environment: "preview-personal-finance",
          secret_config_ref:
            "doppler://personal-finance-operations/preview",
        },
        production: {
          github_environment: "production-personal-finance",
          plan_github_environment: "production-personal-finance-plan",
          plan_secret_config_ref: "doppler://personal-finance/ops",
          apply_secret_config_ref: "doppler://personal-finance/apply",
        },
        backup: {
          github_environment: "production-personal-finance-backup",
          secret_config_ref: "doppler://personal-finance/backup",
        },
        alerting: {
          github_environment: "production-personal-finance-alerting",
          secret_config_ref:
            "doppler://personal-finance-operations/alerts",
        },
      },
    });
  });

  it("preserves paths recorded by the existing Copier receipt during migration", async () => {
    const [{ blueprint }, receiptSource] = await Promise.all([
      productionBlueprint(),
      readFile(
        new URL(".copier/projects/personal-finance-app.yml", repositoryRoot),
        "utf8",
      ),
    ]);
    const receipt = parse(receiptSource) as {
      blueprint: {
        components: Array<{ id: string; path: string; stable_id: string }>;
        repository_paths: typeof blueprint.repository_paths;
      };
    };

    expect(blueprint.components).toMatchObject(
      receipt.blueprint.components.map(({ id, path, stable_id }) => ({
        id,
        path,
        stable_id,
      })),
    );
    expect(blueprint.repository_paths).toEqual(
      receipt.blueprint.repository_paths,
    );
  });

  it("resolves target technology paths under final enforcement", async () => {
    const { blueprint, contracts } = await productionBlueprint();
    if (contracts.layout.schema_version !== 2) {
      throw new Error("Expected layout v2");
    }
    const profile = parseProjectProfile(await readFile(profileUrl, "utf8"));
    const target = resolveProjectProfile(
      profile,
      {
        ...contracts,
        layout: { ...contracts.layout, enforcement: "final" },
      },
      effectiveAt,
    );

    expect(blueprint.components.find(({ id }) => id === "web")?.path).toBe(
      "ui/personal-finance-app",
    );
    expect(target.components).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "web",
          path: "typescript/apps/site-ui/sites/personal-finance-app",
        }),
        expect.objectContaining({
          id: "personal-finance-api",
          path: "typescript/apps/personal-finance-api",
        }),
        expect.objectContaining({
          id: "personal-finance",
          path: "terraform/roots/personal-finance",
        }),
      ]),
    );
    expect(target.repository_paths.project_index).toBe(
      "content/projects/personal-finance-app/index.mdx",
    );
    expect(
      blueprint.components
        .find(({ id }) => id === "web")
        ?.tasks.find(({ name }) => name === "typecheck-or-compile"),
    ).toMatchObject({ disposition: "delegated", target: "//ui:finance:typecheck" });
    expect(
      target.components
        .find(({ id }) => id === "web")
        ?.tasks.find(({ name }) => name === "typecheck-or-compile"),
    ).toMatchObject({
      disposition: "delegated",
      target: "//typescript/apps/site-ui:finance:typecheck",
    });
  });

  it("pins the production template and inherits local task applicability", async () => {
    const [{ blueprint, contracts }, registrySource] = await Promise.all([
      productionBlueprint(),
      readFile(new URL("project-template-sources.yaml", platformRoot), "utf8"),
    ]);
    const registry = parseTemplateRegistry(registrySource);
    const selected = registry.templates.find(
      ({ id }) => id === "monorepo-project",
    );
    expect(selected).toBeDefined();
    if (!selected) throw new Error("Production template is missing");
    const template = requirePinnedTemplate(selected);
    const plan = projectPlanFromBlueprint({ blueprint, contracts, template });

    expect(template).toMatchObject({
      id: "monorepo-project",
      source: "https://github.com/Robbie-Palmer/hq.git",
      revision: "4f4ae9c888cf4a6af0d4dc41d243ea48dd0243f4",
    });
    expect(plan.owned_paths).toEqual([
      "infra/personal-finance",
      "packages/finance-housing-indices",
      "packages/finance-imports",
      "packages/finance-inflation-indices",
      "packages/finance-money",
      "packages/finance-portfolio",
      "packages/finance-tax-rules",
      "packages/personal-finance-contracts",
      "packages/personal-finance-data",
      "packages/planning-case-domain",
      "ui/content/projects/personal-finance-app",
      "ui/personal-finance-app",
      "workers/finance-tax-monitor",
      "workers/personal-finance-api",
    ]);
    expect(plan.shared_manifest_edits).toContainEqual({
      kind: "pnpm_lockfile",
    });
    expect(
      blueprint.components.flatMap(({ id, tasks }) =>
        tasks
          .filter(({ disposition }) => disposition === "not-applicable")
          .map(({ name }) => `${id}:${name}`),
      ),
    ).toEqual([]);
    expect(
      blueprint.components
        .filter(({ id }) => id !== "web" && id !== "publication")
        .flatMap(({ tasks }) => tasks)
        .every(({ disposition }) => disposition === "inherited"),
    ).toBe(true);
    expect(
      blueprint.components
        .find(({ id }) => id === "web")
        ?.tasks.every(({ disposition }) => disposition === "delegated"),
    ).toBe(true);
  });

  it("renders parseable structure-only backend boundaries", async () => {
    const componentPaths = [
      "workers/personal-finance-api/generated-component.yaml",
      "packages/personal-finance-contracts/generated-component.yaml",
      "packages/personal-finance-data/generated-component.yaml",
    ];
    const [rolloutSource, ...componentSources] = await Promise.all([
      readFile(
        new URL("infra/personal-finance/generated-rollout.yaml", repositoryRoot),
        "utf8",
      ),
      ...componentPaths.map((componentPath) =>
        readFile(new URL(componentPath, repositoryRoot), "utf8"),
      ),
    ]);

    expect(componentSources.map((source) => parse(source))).toMatchObject([
      {
        component: {
          id: "personal-finance-api",
          kind: "worker",
          path: "workers/personal-finance-api",
        },
        ownership: {
          template_files: [
            "generated-component.yaml",
            "mise.toml",
            "package.json",
            "openapi.json",
            "src/auth.ts",
            "src/authorization.ts",
            "src/index.ts",
            "src/runtime.ts",
            "wrangler.toml",
          ],
          product_logic: "project",
          secrets: "external",
        },
      },
      {
        component: {
          id: "personal-finance-contracts",
          kind: "typescript-package",
          path: "packages/personal-finance-contracts",
        },
        ownership: {
          template_files: ["generated-component.yaml", "mise.toml"],
          product_logic: "project",
          secrets: "external",
        },
      },
      {
        component: {
          id: "personal-finance-data",
          kind: "typescript-package",
          path: "packages/personal-finance-data",
        },
        ownership: {
          template_files: [
            "generated-component.yaml",
            "mise.toml",
            "drizzle.config.ts",
            "drizzle/0000_create_authenticated_runtime.sql",
            "drizzle/meta/0000_snapshot.json",
            "package.json",
            "src/connection.ts",
            "src/index.ts",
            "src/runtime-schema.ts",
            "src/schema.ts",
            "tests/runtime-schema.test.ts",
          ],
          product_logic: "project",
          secrets: "external",
        },
      },
    ]);
    expect(parse(rolloutSource)).toMatchObject({
      project: "project:personal-finance-app",
      operational_checks: [
        { id: "browser-export-recovery" },
        { id: "compiled-provider-boundary" },
        { id: "copier-profile-conformance" },
      ],
      migration_checkpoints: [
        { id: "export-browser-state-before-import", status: "pending" },
        {
          id: "preserve-browser-recovery-during-dual-read",
          status: "pending",
        },
        { id: "prove-relational-restore-before-cutover", status: "pending" },
      ],
    });
    for (const source of [rolloutSource, ...componentSources]) {
      expect(source.endsWith("\n")).toBe(true);
      expect(source.endsWith("\n\n")).toBe(false);
    }
    const terraformSource = await readFile(
      new URL("infra/personal-finance/generated-project.tf", repositoryRoot),
      "utf8",
    );
    expect(terraformSource).toContain('module "cloudflare_worker"');
    expect(terraformSource).toContain('module "cloudflare_access"');
    expect(terraformSource).toContain('module "cloudflare_r2"');
    expect(terraformSource).toContain('module "neon"');
    expect(terraformSource).toContain('module "telemetry"');
    expect(terraformSource).toContain('module "posthog_alerts"');
    expect(terraformSource).toContain(`provider "posthog" {
  host       = var.posthog_alerting.host
  project_id = var.posthog_alerting.project_id
}`);
    expect(terraformSource).not.toMatch(
      /NEON_DATABASE_URL|R2_SECRET_ACCESS_KEY|POSTHOG_KEY/,
    );
    expect(rolloutSource).not.toMatch(
      /NEON_DATABASE_URL|R2_SECRET_ACCESS_KEY|POSTHOG_KEY/,
    );
  });
});

describe("Engineering platform adoption", () => {
  it("rejects legacy directory names on generated components", async () => {
    const profile = parseProjectProfile(
      await readFile(new URL("project-profile.yaml", platformRoot), "utf8"),
    );
    const components = profile.components.map((item) =>
      item.migration_name ? { ...item, template_ownership: "structure-only" } : item,
    );
    expect(() => projectProfileSchema.parse({ ...profile, components }))
      .toThrow("Only project-owned components can adopt a legacy directory name");
  });

  it("keeps stable IDs, catalog annotations and project-owned roots across layouts", async () => {
    const { contracts } = await productionBlueprint();
    const profile = parseProjectProfile(
      await readFile(new URL("project-profile.yaml", platformRoot), "utf8"),
    );
    const receipt = parse(await readFile(
      new URL(".copier/projects/personal-engineering-platform.yml", repositoryRoot),
      "utf8",
    ));
    receipt.blueprint.effective_at = new Date(receipt.blueprint.effective_at).toISOString().replace(".000Z", "Z");
    const blueprint = resolveProjectProfile(profile, contracts, receipt.blueprint.effective_at);
    expect(blueprint).toEqual(receipt.blueprint);
    expect(blueprint.ownership.owned_paths).not.toContain("ui/content/projects/personal-engineering-platform");
    expect(profile.source_groups).toHaveLength(4);
    for (const group of profile.source_groups) {
      const id = `component:personal-engineering-platform/${group.id}`;
      expect(blueprint.catalog.components).toContainEqual(expect.objectContaining({
        id, source_paths: expect.arrayContaining(group.paths),
      }));
      expect(blueprint.catalog.system.source_paths).toEqual(expect.arrayContaining(group.paths));
      expect(blueprint.components.some((item) => item.stable_id === id)).toBe(false);
      for (const source of group.paths) expect(blueprint.ownership.owned_paths).not.toContain(source);
    }
    expect(blueprint.catalog.components).toContainEqual(expect.objectContaining({
      id: "component:personal-engineering-platform/project-generator",
      decision_refs: expect.arrayContaining(["personal-engineering-platform:028-copier-monorepo-scaffolding"]),
    }));
    const final = resolveProjectProfile(profile, {
      ...contracts, layout: { ...contracts.layout, enforcement: "final" },
    }, receipt.blueprint.effective_at);
    for (const [id, current, target] of [
      ["bootstrap-infrastructure", "infra/bootstrap", "terraform/roots/bootstrap-infrastructure"],
      ["project-infrastructure-modules", "infra/project-modules", "terraform/modules/project-infrastructure-modules"],
      ["data-artifacts", "packages/data-artifacts", "python/packages/data-artifacts"],
    ] as const) {
      const stableId = `component:personal-engineering-platform/${id}`;
      expect(blueprint.components).toContainEqual(expect.objectContaining({ stable_id: stableId, path: current }));
      expect(final.components).toContainEqual(expect.objectContaining({ stable_id: stableId, path: target }));
      expect(final.catalog.system.source_paths).not.toContain(current);
    }
    const selected = parseTemplateRegistry(
      await readFile(new URL("project-template-sources.yaml", platformRoot), "utf8"),
    ).templates.find(({ id }) => id === "monorepo-project");
    if (!selected) throw new Error("Missing project template");
    const template = requirePinnedTemplate(selected);
    const plan = projectPlanFromBlueprint({ blueprint, contracts, template });
    expect(plan.shared_manifest_edits).not.toContainEqual({
      kind: "pnpm_workspace_package", value: "packages/data-artifacts",
    });
  });
});

async function verifyAdoptionReceipt(project: string) {
  const { contracts } = await productionBlueprint();
  const publication = `ui/content/projects/${project}`;
  const profile = parseProjectProfile(await readFile(
    new URL(`${publication}/project-profile.yaml`, repositoryRoot),
    "utf8",
  ));
  const receipt = parse(await readFile(
    new URL(`.copier/projects/${project}.yml`, repositoryRoot),
    "utf8",
  ));
  const instant = new Date(receipt.blueprint.effective_at).toISOString().replace(".000Z", "Z");
  const blueprint = resolveProjectProfile(profile, contracts, instant);
  expect(blueprint).toEqual({ ...receipt.blueprint, effective_at: instant });
  return { blueprint, publication };
}

describe("Project package adoption", () => {
  it.each([
    {
      project: "agent-coordinator",
      packages: ["agent-auth", "agent-auth-mcp", "agent-coordinator-domain", "github-client"],
    },
    { project: "inbox-signal", packages: ["inbox-signal-data"] },
  ])("keeps $project packages and publication in place", async ({ project, packages }) => {
    const { blueprint, publication } = await verifyAdoptionReceipt(project);
    expect(blueprint.components).toContainEqual(expect.objectContaining({
      stable_id: `component:${project}/publication`,
      path: publication,
      kind: "project-content",
    }));
    const adopted = blueprint.components.filter((component) => component.kind === "typescript-package");
    expect(adopted.map((component) => component.path)).toEqual(packages.map((name) => `packages/${name}`));
    for (const component of adopted) expect(component.template_ownership).toBe("project");
  });
});

describe("Personal Digital Infrastructure adoption", () => {
  it("keeps Terraform roots project-owned and backup operations outside template ownership", async () => {
    const project = "personal-digital-infrastructure";
    const { blueprint } = await verifyAdoptionReceipt(project);
    for (const id of ["account-foundation", "personal-archive", "tailnet"]) {
      expect(blueprint.components).toContainEqual(expect.objectContaining({
        stable_id: `component:${project}/${id}`,
        kind: "terraform-root",
        path: `infra/${id}`,
        template_ownership: "project",
      }));
    }
    expect(blueprint.catalog.components).toContainEqual(expect.objectContaining({
      id: `component:${project}/backups`,
      source_paths: ["backups"],
    }));
    expect(blueprint.ownership.owned_paths).not.toContain("backups");
  });
});

describe("Pathologize adoption", () => {
  it("preserves nested product identities across repository layouts", async () => {
    const { contracts } = await productionBlueprint();
    const profile = parseProjectProfile(await readFile(
      new URL("../pathologize/project-profile.yaml", platformRoot), "utf8",
    ));
    const final = resolveProjectProfile(profile, {
      ...contracts, layout: { ...contracts.layout, enforcement: "final" },
    }, effectiveAt);
    const { blueprint } = await verifyAdoptionReceipt("pathologize");
    const products = blueprint.components.filter(({ kind }) => kind === "python-data-product");
    expect(products).toHaveLength(24);
    for (const product of products) {
      expect(product.path).toMatch(/^data-products\/[^/]+\/[^/]+$/);
      expect(product.template_ownership).toBe("project");
      expect(final.components).toContainEqual(expect.objectContaining({
        stable_id: product.stable_id,
        path: `python/${product.path}`,
      }));
    }
  });

  it("preserves Python roots and keeps shared product tasks outside template ownership", async () => {
    const { blueprint } = await verifyAdoptionReceipt("pathologize");
    const python = blueprint.components.filter(({ kind }) =>
      kind === "python-pipeline" || kind === "python-package",
    );
    expect(python).toHaveLength(9);
    for (const component of python) {
      expect(component.template_ownership).toBe("project");
      expect(component.path).toMatch(component.kind === "python-package" ? /^packages\// : /^ml-pipelines\//);
    }
    expect(blueprint.catalog.components).toContainEqual(expect.objectContaining({
      id: "component:pathologize/data-product-operations",
      source_paths: expect.arrayContaining(["data-products/tasks.toml", "data-products/mise.toml"]),
    }));
    for (const path of ["data-products", "data-products/tasks.toml", "data-products/mise.toml"]) {
      expect(blueprint.ownership.owned_paths).not.toContain(path);
    }
  });
});

describe("Project publication adoption", () => {
  it.each([
    "agent-first-writing",
    "agentic-code-review",
    "ai-assisted-macrodissection",
    "annotation-workbench",
    "automated-macrodissection",
    "bioinformatics-platform",
    "chatbot",
    "commercial-knowledge-graph",
    "confluent-python-udfs",
    "customer-health-forecasting",
    "genomic-prediction",
    "multi-modal-product-search",
    "open-collective-development",
    "pathology-viewer",
    "pii-detection",
    "recipe-site",
    "work-graph",
  ])("keeps the %s publication in its current directory", async (project) => {
    const { blueprint, publication } = await verifyAdoptionReceipt(project);
    const stableId = `component:${project}/publication`;
    expect(blueprint.components).toContainEqual(expect.objectContaining({
      stable_id: stableId,
      kind: "project-content",
      path: publication,
    }));
    expect(blueprint.catalog.components).toContainEqual(expect.objectContaining({
      id: stableId,
      source_paths: [publication],
    }));
  });

  it.each([
    ["annotation-workbench", "annotation-workbench-service", "ml-pipelines/annotation-workbench-service"],
    ["homelab", "shelfbridge", "containers/images/shelfbridge"],
    ["homelab", "virgin-tv-remote", "python/apps/virgin-tv-remote"],
    ["agent-friendly-remote-development", "t3-code-image", "containers/images/t3-code-image"],
    ["homelab", "k3s", "kubernetes/overlays"],
    ["homelab", "personal-archive-backup", "shell/apps/personal-archive-backup"],
    ["homelab", "remote-development-backup", "shell/apps/remote-development-backup"],
    ["recipe-site", "recipe-parsing-pipeline", "ml-pipelines/recipe-parsing"],
    ["work-graph", "work-graph", "infra/work-graph"],
  ])("retains project ownership of %s code", async (project, id, path) => {
    const { blueprint } = await verifyAdoptionReceipt(project);
    expect(blueprint.components).toContainEqual(expect.objectContaining({
      stable_id: `component:${project}/${id}`,
      template_ownership: "project",
      path,
    }));
  });
});

describe("Remaining repository adoption", () => {
  it.each([
    "agent-friendly-remote-development",
    "agentic-code-review",
    "autonomic-satellite-swarm",
    "homelab",
    "personal-engineering-platform",
    "personal-finance-app",
    "personal-knowledge-graph",
    "recipe-site",
    "work-graph",
  ])("keeps %s synchronized without granting ownership of shared paths", async (project) => {
    const { blueprint } = await verifyAdoptionReceipt(project);
    const profile = parseProjectProfile(await readFile(
      new URL(`ui/content/projects/${project}/project-profile.yaml`, repositoryRoot),
      "utf8",
    ));
    for (const group of profile.source_groups) {
      expect(blueprint.catalog.components).toContainEqual(expect.objectContaining({
        id: `component:${project}/${group.id}`,
        source_paths: expect.arrayContaining(group.paths),
      }));
      for (const path of group.paths) expect(blueprint.ownership.owned_paths).not.toContain(path);
    }
  });
});
