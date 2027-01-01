import { readFile } from "node:fs/promises";
import { parsePlatformManifestSource } from "platform-contracts/platform-manifest";
import { stringify } from "yaml";
import { describe, expect, it } from "vitest";
import {
  parseProjectProfile,
  parseProjectProfileContracts,
  projectProfileSchema,
  resolveProjectProfile,
  serializeResolvedBlueprint,
  type ProjectProfile,
  type ProjectProfileContracts,
} from "../src/profile.js";

const effectiveAt = "2026-10-21T00:00:00Z";

function profile(overrides: Record<string, unknown> = {}): ProjectProfile {
  return projectProfileSchema.parse({
    schema_version: 1,
    project: { id: "sample-app", name: "Sample app", kind: "application" },
    components: [
      {
        id: "web",
        name: "Web application",
        kind: "ui",
      },
      {
        id: "api",
        name: "API",
        kind: "worker",
        task_exceptions: [
          { task: "clean", reason: "The workspace owns cleanup." },
        ],
      },
    ],
    layers: [
      { layer: "base" },
      { layer: "observability", slots: ["observability.telemetry-protocol"] },
    ],
    requirements: [
      "instrumented-runtime",
      "telemetry-redaction",
      "bounded-exporter-failure",
    ],
    overrides: [],
    nix: {
      boundary: "project",
      flake_path: "packages/sample-app/flake.nix",
      packages: ["server", "client"],
      apps: ["serve", "migrate"],
    },
    opentelemetry: { enabled: true, runtime: "typescript-worker" },
    ...overrides,
  });
}

function contracts(overrides: {
  layout?: Record<string, unknown>;
  platform?: Record<string, unknown>;
  nix?: Record<string, unknown>;
  opentelemetry?: Record<string, unknown>;
} = {}): ProjectProfileContracts {
  const layout = {
    schema_version: 1,
    project_kinds: [
      { id: "application" },
      { id: "service" },
      { id: "library" },
      { id: "data-pipeline" },
      { id: "embedded-system" },
      { id: "infrastructure" },
      { id: "platform" },
    ],
    component_kinds: [
      {
        id: "ui",
        directory: "ui",
        mise_config_root: true,
        pnpm_workspace_package: true,
        task_ownership: "generated",
      },
      {
        id: "project-ui",
        directory: "ui/app/_projects/{project}",
        mise_config_root: false,
        pnpm_workspace_package: false,
        task_ownership: "delegated",
        delegated_task_project: "//ui",
      },
      {
        id: "project-content",
        directory: "ui/content/projects/{project}",
        mise_config_root: false,
        pnpm_workspace_package: false,
        task_ownership: "delegated",
        delegated_task_project: "//ui",
      },
      {
        id: "worker",
        directory: "workers/{component}",
        mise_config_root: true,
        pnpm_workspace_package: true,
        task_ownership: "inherited",
      },
      {
        id: "typescript-package",
        directory: "packages/{component}",
        mise_config_root: true,
        pnpm_workspace_package: true,
        task_ownership: "inherited",
      },
      {
        id: "python-pipeline",
        directory: "ml-pipelines/{component}",
        mise_config_root: true,
        pnpm_workspace_package: false,
        task_ownership: "inherited",
      },
      {
        id: "cpp-project",
        directory: "cpp/{component}",
        mise_config_root: true,
        pnpm_workspace_package: false,
        task_ownership: "inherited",
      },
      {
        id: "terraform-root",
        directory: "infra/{component}",
        mise_config_root: true,
        pnpm_workspace_package: false,
        task_ownership: "inherited",
      },
      {
        id: "kubernetes-app",
        directory: "kubernetes/apps/{component}",
        mise_config_root: true,
        pnpm_workspace_package: false,
        task_ownership: "inherited",
      },
      {
        id: "kubernetes-component",
        directory: "kubernetes/apps/k3s/components/{component}",
        mise_config_root: true,
        pnpm_workspace_package: false,
        task_ownership: "inherited",
      },
      {
        id: "homelab-system",
        directory: "homelab",
        mise_config_root: true,
        pnpm_workspace_package: false,
        task_ownership: "inherited",
      },
      {
        id: "homelab-subsystem",
        directory: "homelab/{component}",
        mise_config_root: false,
        pnpm_workspace_package: false,
        task_ownership: "inherited",
      },
    ],
    task_contract: {
      id: "standard",
      required: ["install", "format", "lint", "typecheck-or-compile", "test", "build", "clean"],
    },
    knowledge_graph: {
      project_index: "ui/content/projects/{project}/index.mdx",
      architecture_decisions: "ui/content/projects/{project}/adrs/{sequence}-{slug}.mdx",
      product_decisions: "ui/content/projects/{project}/pdrs/{sequence}-{slug}.mdx",
    },
    ...overrides.layout,
  };
  const platform = {
    schema_version: 1,
    project: "personal-engineering-platform",
    layers: [{ slug: "base" }, { slug: "observability" }],
    slots: [
      { slug: "project.task-runner" },
      { slug: "observability.telemetry-protocol" },
    ],
    policies: [
      {
        id: "base-task-runner",
        layer: "base",
        slot: "project.task-runner",
        mode: "required",
        decision: "personal-engineering-platform:001-mise",
        effective_from: "2026-01-01T00:00:00Z",
      },
      {
        id: "observability-telemetry-protocol",
        layer: "observability",
        slot: "observability.telemetry-protocol",
        mode: "preferred",
        decision: "personal-engineering-platform:039-opentelemetry",
        effective_from: "2026-01-01T00:00:00Z",
        prerequisites: [
          { requirement: "instrumented-runtime" },
          { requirement: "telemetry-redaction" },
          { requirement: "bounded-exporter-failure" },
          { slot: "project.task-runner", technology: "Mise" },
        ],
      },
    ],
    selections: [
      {
        id: "project-task-runner-mise",
        slot: "project.task-runner",
        technology: "mise",
        status: "Accepted",
        decision: "personal-engineering-platform:001-mise",
        effective_from: "2026-01-01T00:00:00Z",
      },
      {
        id: "observability-opentelemetry",
        slot: "observability.telemetry-protocol",
        technology: "opentelemetry",
        status: "Accepted",
        decision: "personal-engineering-platform:039-opentelemetry",
        effective_from: "2026-01-01T00:00:00Z",
        configuration_requirements: [{ name: "OTEL_EXPORTER_OTLP_ENDPOINT" }],
        state_requirements: [{ name: "Exporter queue" }],
        operational_checks: [{ name: "OTel conformance", reference: "//:otel-check" }],
        manual_setup: ["Confirm telemetry retention."],
      },
    ],
    ...overrides.platform,
  };
  const nix = {
    schema_version: 1,
    supported_systems: ["x86_64-linux", "aarch64-darwin"],
    inputs: { locked: true, allow_unlocked_production_builds: false },
    outputs: {
      per_system: { "devShells.default": "required", formatter: "required" },
      top_level: { nixosModules: "when reusable" },
    },
    mise_tasks: { show: "nix-flake-show", check: "nix-flake-check" },
    ...overrides.nix,
  };
  const opentelemetry = {
    schema_version: 1,
    signals: { required: ["traces", "metrics", "logs"] },
    resource_identity: {
      required: ["service.namespace", "service.name", "me.robbiepalmer.project.id"],
    },
    transport: {
      runtime_defaults: {
        "typescript-worker": { protocol: "http/protobuf", route: "direct" },
        "python-service": { protocol: "grpc", route: "collector" },
      },
    },
    semantic_conventions: { policy: "stable-only" },
    data_policy: { mode: "default-deny", unsafe_record_action: "drop" },
    cardinality: {
      max_metric_series_per_instrument: 2000,
      max_attribute_count_per_record: 128,
      max_attribute_value_length: 4096,
    },
    processing: { failure_mode: "fail-open" },
    ...overrides.opentelemetry,
  };
  return {
    layout,
    platform: parsePlatformManifestSource(platform),
    nix,
    opentelemetry,
  } as unknown as ProjectProfileContracts;
}

describe("project profile contracts", () => {
  it("rejects a legacy name when opting into the target path", () => {
    expect(() => profile({
      project: { id: "sample", name: "Sample", kind: "service" },
      components: [{
        id: "api", name: "API", kind: "python-pipeline", template_ownership: "project",
        migration_name: "old-api", use_target_path: true,
      }],
    })).toThrow("Remove migration_name");
  });

  it("requires a safe pair of slugs exclusively for project-owned data products", () => {
    const parseProduct = (overrides: Record<string, unknown>) => profile({
      project: { id: "sample", name: "Sample", kind: "data-pipeline" },
      components: [{
        id: "sample-product", name: "Sample product", kind: "python-data-product",
        template_ownership: "project", product_key: ["sample", "data"], ...overrides,
      }],
    });
    expect(parseProduct({}).components[0]?.product_key).toEqual(["sample", "data"]);
    for (const product_key of [undefined, ["single"], ["..", "data"], ["a/b", "data"], ["a", "b", "c"]]) {
      expect(() => parseProduct({ product_key })).toThrow();
    }
    expect(() => parseProduct({ migration_name: "other" })).toThrow("Data products require");
    expect(() => parseProduct({ template_ownership: "structure-only" })).toThrow("Data products require");
    expect(() => parseProduct({ kind: "python-pipeline" })).toThrow("Only Python data products");
  });

  it("parses the repository's current platform contracts", async () => {
    const contentRoot = new URL(
      "../../../ui/content/projects/personal-engineering-platform/",
      import.meta.url,
    );
    const [layout, platform, nix, opentelemetry, deploymentMaturity, agenticCodeReview] = await Promise.all([
      readFile(new URL("repository-layout.yaml", contentRoot), "utf8"),
      readFile(new URL("platform.yaml", contentRoot), "utf8"),
      readFile(new URL("nix-flake-contract.yaml", contentRoot), "utf8"),
      readFile(new URL("opentelemetry-contract.yaml", contentRoot), "utf8"),
      readFile(new URL("deployment-maturity.yaml", contentRoot), "utf8"),
      readFile(new URL("../agentic-code-review/project-profile.yaml", contentRoot), "utf8"),
    ]);
    const currentContracts = parseProjectProfileContracts({
      layout,
      platform,
      nix,
      opentelemetry,
      deploymentMaturity,
    });
    expect(currentContracts.layout.schema_version).toBe(2);

    const blueprint = resolveProjectProfile(
      parseProjectProfile(agenticCodeReview),
      currentContracts,
      "2026-10-23T00:00:00Z",
    );
    expect(blueprint.selections).toContainEqual(expect.objectContaining({
      slot: "database.olap-engine",
      value: "duckdb",
    }));
    expect(blueprint.selections).not.toContainEqual(expect.objectContaining({
      slot: "database.migration-discipline",
    }));
  });

  it.each(["typescript-package", "python-package"])(
    "parses a standalone %s library and supplies collection defaults",
    (kind) => {
      const parsed = parseProjectProfile(stringify({
        schema_version: 1,
        project: { id: "library-one", name: "Library one", kind: "library" },
        components: [{ id: "library-one", name: "Library one", kind }],
        layers: [{ layer: "base" }],
        nix: { boundary: "none" },
        opentelemetry: { enabled: false },
      }));
      expect(parsed.components[0]?.task_exceptions).toEqual([]);
      expect(parsed.preview_links).toEqual([]);
      expect(parsed).toMatchObject({
        requirements: [],
        overrides: [],
        checkpoint_fulfillment: [],
        reconciliation: { mode: "tracking" },
      });
    },
  );

  it.each([
    [{ schema_version: 4 }, /schema_version/],
    [{ capabilities: { container: { base: "alpine" } } }, /not supported by project profile schema version 1/],
    [{ project: { id: "bad", name: "Bad", kind: "data-pipeline" } }, /compatible primary component/],
    [{ components: [{ id: "web", name: "One", kind: "ui" }, { id: "web", name: "Two", kind: "ui" }] }, /duplicate component ids/],
    [{ components: [{ id: "web", name: "Web", kind: "project-ui" }] }, /required for a project-ui/],
    [{ components: [{ id: "web", name: "Web", kind: "ui", mount_path: "/web" }] }, /only valid for a project-ui/],
    [{ components: [{
      id: "api",
      name: "API",
      kind: "worker",
      template_ownership: "structure-only",
      runtime_role: "authenticated-worker",
    }] }, /requires one authenticated-worker, one api-contracts, and one relational-data/],
    [{ components: [{
      id: "api",
      name: "API",
      kind: "worker",
      template_ownership: "project",
      runtime_role: "authenticated-worker",
    }] }, /requires template_ownership 'structure-only'/],
    [{ components: [{
      id: "data",
      name: "Data",
      kind: "worker",
      template_ownership: "structure-only",
      runtime_role: "relational-data",
    }] }, /relational-data requires component kind 'typescript-package'/],
    [{ components: [
      { id: "first", name: "First", kind: "project-ui", mount_path: "/same" },
      { id: "second", name: "Second", kind: "project-ui", mount_path: "/same" },
    ] }, /duplicate preview mount paths/],
    [{
      components: [{ id: "web", name: "Web", kind: "project-ui", mount_path: "/same" }],
      preview_links: [{ name: "Shared UI", mount_path: "/same" }],
    }, /duplicate preview mount paths/],
    [{ preview_links: [
      { name: "Shared UI", mount_path: "/one" },
      { name: "Shared UI", mount_path: "/two" },
    ] }, /duplicate preview link names/],
    [{ layers: [{ layer: "base" }, { layer: "base" }] }, /duplicate layers/],
    [{ requirements: ["one", "one"] }, /duplicate requirements/],
    [{ overrides: [
      { slot: "project.task-runner", kind: "technology", value: "mise", decision: "project:001-one" },
      { slot: "project.task-runner", kind: "technology", value: "other", decision: "project:002-two" },
    ] }, /duplicate override slots/],
    [{ checkpoint_fulfillment: [
      { checkpoint: "one", status: "pending" },
      { checkpoint: "one", status: "pending" },
    ] }, /duplicate checkpoint fulfillment records/],
    [{ checkpoint_fulfillment: [
      { checkpoint: "one", status: "verified" },
    ] }, /must contain at least one item when a checkpoint is verified/],
    [{ reconciliation: { mode: "tracking", defer: { effective_at: "later", reason: "Wait." } } }, /effective_at/],
    [{ reconciliation: { mode: "frozen", frozen_at: effectiveAt } }, /reason/],
    [{ nix: { boundary: "none", packages: ["one"] } }, /no Nix boundary/],
    [{ nix: { boundary: "project" } }, /flake_path/],
    [{ opentelemetry: { enabled: true } }, /required when OpenTelemetry is enabled/],
    [{ opentelemetry: { enabled: false, runtime: "typescript-worker" } }, /must be omitted/],
  ])("rejects invalid profiles", (replacement, expected) => {
    const replacementRecord = replacement as Record<string, unknown>;
    const raw = {
      ...profile(),
      ...replacementRecord,
      project: replacementRecord.project ?? profile().project,
    };
    expect(() => projectProfileSchema.parse(raw)).toThrow(expected);
  });
});

describe("project profile resolution", () => {
  it("rejects unsafe or ambiguous source groups", () => {
    const group = (paths: string[], id = "shared") => profile({
      source_groups: [{ id, name: "Shared sources", paths }],
    });
    expect(() => group(["../outside"])).toThrow();
    expect(() => group(["scripts"], "api")).toThrow("component ids");
    expect(() => group(["scripts", "scripts"])).toThrow("source group paths");
    for (const paths of [["scripts", "scripts/test.ts"], ["workers/api/index.ts"]]) {
      expect(() => resolveProjectProfile(group(paths), contracts(), effectiveAt)).toThrow("overlaps");
    }
  });

  it("resolves stable repository, task, catalog, Nix, and telemetry declarations", () => {
    const blueprint = resolveProjectProfile(profile(), contracts(), effectiveAt);
    expect(blueprint.project.stable_id).toBe("project:sample-app");
    expect(blueprint.components.map(({ stable_id }) => stable_id)).toEqual([
      "component:sample-app/api",
      "component:sample-app/web",
    ]);
    expect(blueprint.components[0]?.tasks).toContainEqual({
      name: "clean",
      disposition: "not-applicable",
      reason: "The workspace owns cleanup.",
    });
    expect(blueprint.components[1]?.tasks).toContainEqual({
      name: "build",
      disposition: "generated",
    });
    expect(blueprint.components[0]?.tasks).toContainEqual({
      name: "build",
      disposition: "inherited",
    });
    expect(blueprint.repository_paths).toEqual({
      copier_answers: ".copier/projects/sample-app.yml",
      project_index: "ui/content/projects/sample-app/index.mdx",
      architecture_decisions: "ui/content/projects/sample-app/adrs/{sequence}-{slug}.mdx",
      product_decisions: "ui/content/projects/sample-app/pdrs/{sequence}-{slug}.mdx",
    });
    expect(blueprint.selections.map(({ id }) => id)).toEqual([
      "observability-opentelemetry",
      "project-task-runner-mise",
    ]);
    expect(blueprint.catalog.system).toMatchObject({
      id: "system:sample-app/application",
      source_paths: ["ui", "workers/api"],
    });
    expect(blueprint.nix).toMatchObject({
      enabled: true,
      locked_inputs: true,
      supported_systems: ["aarch64-darwin", "x86_64-linux"],
      packages: ["client", "server"],
      apps: ["migrate", "serve"],
    });
    expect(blueprint.opentelemetry).toMatchObject({
      enabled: true,
      runtime: "typescript-worker",
      resource_attributes: { "me.robbiepalmer.project.id": "project:sample-app" },
      transport: { protocol: "http/protobuf", route: "direct" },
    });
    expect(blueprint.schema_version).toBe(2);
    expect(blueprint.fulfillment_checkpoints).toEqual([
      {
        id: "observability-opentelemetry-configuration-otel-exporter-otlp-endpoint",
        action:
          "Configure OTEL_EXPORTER_OTLP_ENDPOINT for observability-opentelemetry",
        fulfillment: "manual",
        status: "pending",
        evidence: [],
      },
      {
        id: "observability-opentelemetry-manual-setup-confirm-telemetry-retention",
        action: "Confirm telemetry retention.",
        fulfillment: "manual",
        status: "pending",
        evidence: [],
      },
      {
        id: "observability-opentelemetry-operational-check-otel-conformance",
        action: "Verify OTel conformance: //:otel-check",
        fulfillment: "manual",
        status: "pending",
        evidence: [],
      },
      {
        id: "observability-opentelemetry-state-exporter-queue",
        action: "Provision Exporter queue for observability-opentelemetry",
        fulfillment: "manual",
        status: "pending",
        evidence: [],
      },
    ]);
  });

  it("records verified manual fulfillment only when evidence is supplied", () => {
    const input = profile({
      checkpoint_fulfillment: [
        {
          checkpoint:
            "observability-opentelemetry-operational-check-otel-conformance",
          status: "verified",
          evidence: ["ci://runs/123"],
        },
      ],
    });

    const blueprint = resolveProjectProfile(input, contracts(), effectiveAt);

    expect(
      blueprint.fulfillment_checkpoints.find(
        ({ id }) =>
          id ===
          "observability-opentelemetry-operational-check-otel-conformance",
      ),
    ).toEqual({
      id: "observability-opentelemetry-operational-check-otel-conformance",
      action: "Verify OTel conformance: //:otel-check",
      fulfillment: "manual",
      status: "verified",
      evidence: ["ci://runs/123"],
    });
  });

  it("serializes equivalent profiles byte-for-byte regardless of source ordering", () => {
    const first = profile({
      source_groups: [
        { id: "tools", name: "Tools", paths: ["scripts"] },
        { id: "config", name: "Config", paths: [".mise.toml"] },
      ],
    });
    const second = projectProfileSchema.parse({
      ...first,
      source_groups: first.source_groups.toReversed(),
      components: [...first.components].reverse(),
      layers: [...first.layers].reverse(),
      requirements: [...first.requirements].reverse(),
      nix: { ...first.nix, packages: [...first.nix.packages].reverse() },
    });
    expect(serializeResolvedBlueprint(resolveProjectProfile(first, contracts(), effectiveAt))).toBe(
      serializeResolvedBlueprint(resolveProjectProfile(second, contracts(), effectiveAt)),
    );
  });

  it("uses justified overrides and supports profiles without Nix or telemetry", () => {
    const input = profile({
      overrides: [{
        slot: "project.task-runner",
        kind: "technology",
        value: "task",
        decision: "sample-app:001-task-runner",
      }],
      nix: { boundary: "none" },
      opentelemetry: { enabled: false },
      layers: [{ layer: "base" }],
    });
    const blueprint = resolveProjectProfile(input, contracts(), effectiveAt);
    expect(blueprint.selections.find(({ slot }) => slot === "project.task-runner")).toMatchObject({
      source: "override",
      value: "task",
      decision: "sample-app:001-task-runner",
    });
    expect(blueprint.nix).toEqual({ enabled: false });
    expect(blueprint.opentelemetry).toEqual({ enabled: false });
  });

  it("resolves project-owned UI hosted by the shared application", () => {
    const input = profile({
      project: {
        id: "personal-finance-app",
        name: "Personal Finance App",
        kind: "application",
      },
      components: [
        {
          id: "web",
          name: "Asset Tracker",
          kind: "project-ui",
          mount_path: "/assettracker",
        },
      ],
      layers: [{ layer: "base" }],
      requirements: [],
      nix: { boundary: "none" },
      opentelemetry: { enabled: false },
    });

    const blueprint = resolveProjectProfile(input, contracts(), effectiveAt);

    expect(blueprint.components).toContainEqual(
      expect.objectContaining({
        stable_id: "component:personal-finance-app/web",
        path: "ui/app/_projects/personal-finance-app",
        mount_path: "/assettracker",
      }),
    );
    expect(blueprint.components[0]?.tasks).toContainEqual({
      name: "typecheck-or-compile",
      disposition: "delegated",
      target: "//ui:typecheck",
    });
    expect(blueprint.catalog.components[0]).toMatchObject({
      id: "component:personal-finance-app/web",
      source_paths: ["ui/app/_projects/personal-finance-app"],
      mount_path: "/assettracker",
    });
    expect(blueprint.ownership.owned_paths).toContain(
      "ui/app/_projects/personal-finance-app",
    );
  });

  it("resolves a standalone Kubernetes infrastructure app under its stable ID", () => {
    const input = profile({
      project: { id: "homelab", name: "Home Lab", kind: "infrastructure" },
      components: [{ id: "k3s", name: "K3s workloads", kind: "kubernetes-app" }],
      layers: [{ layer: "base" }],
      requirements: [],
      nix: { boundary: "none" },
      opentelemetry: { enabled: false },
    });
    expect(resolveProjectProfile(input, contracts(), effectiveAt).components).toMatchObject([
      { stable_id: "component:homelab/k3s", path: "kubernetes/apps/k3s" },
    ]);
  });

  it("inherits task applicability from an ancestor mise project", () => {
    const input = profile({
      project: {
        id: "home-lab",
        name: "Home Lab",
        kind: "infrastructure",
      },
      components: [
        {
          id: "hosts",
          name: "Host configurations",
          kind: "homelab-subsystem",
        },
      ],
      layers: [{ layer: "base" }],
      requirements: [],
      nix: { boundary: "none" },
      opentelemetry: { enabled: false },
    });

    const blueprint = resolveProjectProfile(input, contracts(), effectiveAt);

    expect(blueprint.components[0]?.tasks).toHaveLength(7);
    expect(
      blueprint.components[0]?.tasks.every(
        ({ disposition }) => disposition === "inherited",
      ),
    ).toBe(true);
  });

  it("rejects delegated task ownership without a target project", () => {
    const malformedContracts = contracts();
    const projectUi = malformedContracts.layout.component_kinds.find(
      ({ id }) => id === "project-ui",
    );
    if (!projectUi) throw new Error("Missing project-ui component kind");
    delete projectUi.delegated_task_project;
    const input = profile({
      components: [
        {
          id: "web",
          name: "Web application",
          kind: "project-ui",
          mount_path: "/web",
        },
      ],
      layers: [{ layer: "base" }],
      requirements: [],
      nix: { boundary: "none" },
      opentelemetry: { enabled: false },
    });

    expect(() =>
      resolveProjectProfile(input, malformedContracts, effectiveAt),
    ).toThrow(/delegates tasks without a target project/);
  });

  it("deduplicates project content ownership", () => {
    const input = profile({
      components: [{
        id: "content",
        name: "Project publication",
        kind: "project-content",
      }],
      layers: [{ layer: "base" }],
      requirements: [],
      nix: { boundary: "none" },
      opentelemetry: { enabled: false },
    });

    const blueprint = resolveProjectProfile(input, contracts(), effectiveAt);

    expect(blueprint.ownership.owned_paths).toEqual([
      "ui/content/projects/sample-app",
    ]);
  });

  it.each([
    [profile({ layers: [{ layer: "future" }] }), contracts(), /Unknown current layer 'future'/],
    [profile({ layers: [{ layer: "base", slots: ["future.slot"] }] }), contracts(), /Unknown current slot 'future.slot'/],
    [profile({ requirements: [] }), contracts(), /undeclared operational prerequisite/],
    [profile({ overrides: [{ slot: "observability.telemetry-protocol", kind: "policy", value: "custom", decision: "sample-app:001-custom" }] }), contracts(), /kind does not match/],
    [profile({ overrides: [{ slot: "project.task-runner", kind: "technology", value: "mise", decision: "sample-app:001-custom" }], layers: [{ layer: "observability", slots: ["observability.telemetry-protocol"] }] }), contracts(), /not referenced by an active profile policy/],
    [profile({ checkpoint_fulfillment: [{ checkpoint: "unknown-checkpoint", status: "pending" }] }), contracts(), /unknown current checkpoint/],
  ])("rejects profiles that contradict current contracts", (input, currentContracts, expected) => {
    expect(() => resolveProjectProfile(input, currentContracts, effectiveAt)).toThrow(expected);
  });

  it("rejects duplicate resolved paths", () => {
    const input = profile({
      components: [
        { id: "first", name: "First", kind: "ui" },
        { id: "second", name: "Second", kind: "ui" },
      ],
    });
    expect(() => resolveProjectProfile(input, contracts(), effectiveAt)).toThrow(/duplicate repository path 'ui'/);
  });

  it("rejects unresolved slot prerequisites", () => {
    const current = contracts({ platform: {
      schema_version: 1,
      layers: [{ slug: "base" }, { slug: "observability" }],
      slots: [{ slug: "project.task-runner" }, { slug: "observability.telemetry-protocol" }],
      policies: [{
        id: "base-task-runner",
        layer: "base",
        slot: "project.task-runner",
        mode: "required",
        decision: "personal-engineering-platform:001-mise",
        effective_from: "2026-01-01T00:00:00Z",
        prerequisites: [{ slot: "observability.telemetry-protocol" }],
      }],
      selections: [],
    } });
    expect(() => resolveProjectProfile(profile(), current, effectiveAt)).toThrow(/Unmet current slot prerequisites/);
  });

  it("rejects ambiguous single-cardinality selections and absent transport defaults", () => {
    const base = contracts();
    const duplicate = contracts({ platform: {
      ...base.platform,
      selections: [...base.platform.selections, {
        ...base.platform.selections[0],
        id: "project-task-runner-other",
        technology: "other",
      }],
    } });
    expect(() => resolveProjectProfile(profile(), duplicate, effectiveAt)).toThrow(/exactly one current selection/);

    const noTransport = contracts({ opentelemetry: {
      ...base.opentelemetry,
      transport: { runtime_defaults: {} },
    } });
    expect(() => resolveProjectProfile(profile(), noTransport, effectiveAt)).toThrow(/has no current transport default/);
  });

  it("requires an explicit valid resolution instant", () => {
    expect(() => resolveProjectProfile(profile(), contracts(), "today")).toThrow();
  });
});

describe("GHCR component archives", () => {
  const artifacts = {
    registry: "ghcr", visibility: "private", signing: true, attestations: true, component: "api",
  };
  it("requires an explicit policy and a generated Terraform root", () => {
    expect(() => profile({ artifacts: { ...artifacts, signing: false } })).toThrow();
    expect(() => profile({ artifacts: { ...artifacts, visibility: undefined } })).toThrow();
    expect(() => resolveProjectProfile(profile({ artifacts }), contracts(), effectiveAt))
      .toThrow("generated terraform-root");
  });

  it("resolves the component path and owns only the project workflow", () => {
    const components = [...profile().components, { id: "infra", name: "Infra", kind: "terraform-root" }];
    const result = resolveProjectProfile(profile({ artifacts, components }), contracts(), effectiveAt);
    expect(result.artifacts).toEqual({ ...artifacts, path: "workers/api" });
    expect(result.ownership.owned_paths).toContain(".github/workflows/pep-artifacts-sample-app.yml");
    expect(() => resolveProjectProfile(profile({
      artifacts: { ...artifacts, component: "unknown" }, components,
    }), contracts(), effectiveAt)).toThrow("known component");
  });
});
