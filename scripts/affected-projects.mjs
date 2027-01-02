import { execFileSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const finance = "ui/personal-finance-app";
const markets = "ui/markets";
const swarm = "cpp/autonomic-satellite-swarm";
const financePackages = /^(finance-|personal-finance-contracts$|iso-codes$|planning-case-domain$)/;

// These two Next applications share one pnpm manifest. Keep the split here so
// deployment, tests and bundle analysis all agree on which application changed.
const marketInputs = [
  "ui/personal-finance-app/scripts/refresh_uk_markets.py",
  "ui/personal-finance-app/scripts/tests/test_uk_markets.py",
  "ui/personal-finance-app/domain/ukMarketExtension.json",
];
const sharedUI = [
  "ui/package.json",
  "ui/mise.toml",
  "ui/tsconfig.json",
  "ui/global.d.ts",
  "ui/vitest.config.ts",
  "ui/postcss.config.mjs",
  ".github/workflows/ui-ci.yml",
  ".github/workflows/ui-cd.yml",
  ".github/workflows/pnpm-compatibility.yml",
  "ui/content/experience.ts",
  "ui/lib/domain/role/",
  "ui/public/company-logos/",
  "ui/tests/setup.ts",
  "ui/tests/integration/export-browser.ts",
  "ui/tests/integration/wrangler-test-utils.ts",
];
const globalInputs = [
  "pyproject.toml", "uv.lock", "data-products/mise.toml", "data-products/ruff.toml",
  "data-products/tasks.toml", "data-products/dvc-tasks.toml", "data-products/r2-tasks.toml",
  ".mise.toml", "mise.lock", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
  "patches/", ".github/actions/setup-mise/", "scripts/affected-projects.mjs",
  ".github/workflows/affected-projects.yml",
];

// Package tests load these files directly, outside the workspace dependency graph.
const platform = "ui/content/projects/personal-engineering-platform";
const sharedContracts = [
  `${platform}/repository-layout.yaml`,
  `${platform}/platform.yaml`,
  `${platform}/nix-flake-contract.yaml`,
  `${platform}/opentelemetry-contract.yaml`,
  `${platform}/deployment-maturity.yaml`,
];
const contractInputs = [
  ...sharedContracts,
  `${platform}/feature-flag-contract.yaml`,
  `${platform}/feature-flag-conformance/evaluations.json`,
  "docs/contracts/deployment-maturity.md",
  "docs/contracts/workload-definition.md",
];
const generatorInputs = [
  ...sharedContracts,
  `${platform}/project-template-sources.yaml`,
  ".copier/projects/personal-finance-app.yml",
  "infra/project-modules/examples/minimal-bootstrap/",
  "infra/personal-finance/generated-rollout.yaml",
  "infra/personal-finance/generated-project.tf",
  "packages/personal-finance-contracts/generated-component.yaml",
  "packages/personal-finance-data/generated-component.yaml",
  "workers/personal-finance-api/generated-component.yaml",
];

function matches(path, inputs) {
  return inputs.some((input) => input.endsWith("/") ? path.startsWith(input) : path === input);
}

function consumers() {
  const graph = new Map();
  function link(input, consumer) {
    if (!graph.has(input)) graph.set(input, new Set());
    graph.get(input).add(consumer);
  }
  link(swarm, "ui");
  link("packages/observability", "ui"); // Pages Functions
  link(markets, finance);

  linkWorkspaces(link);
  linkPythonProjects(link);
  return graph;
}

function linkWorkspaces(link) {
  const manifests = globSync(["{packages,workers,ml-pipelines}/*/package.json", "{ui,ai-review}/package.json"])
    .map((path) => [dirname(path), JSON.parse(readFileSync(path, "utf8"))]);
  const byName = new Map(manifests.map(([project, manifest]) => [manifest.name, project]));
  for (const [project, manifest] of manifests) {
    const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
    for (const [name, version] of Object.entries(dependencies)) {
      if (!version.startsWith("workspace:")) continue;
      const dependency = byName.get(name);
      if (!dependency) throw new Error(`Unresolved workspace dependency: ${name}`);
      for (const consumer of workspaceConsumers(project, name)) {
        link(dependency, consumer);
      }
    }
  }
}

function workspaceConsumers(project, name) {
  if (project !== "ui") return [project];
  if (financePackages.test(name)) return [finance];
  if (["@hq/ui", "browser-base", "ts-base"].includes(name)) return ["ui", finance];
  return ["ui"];
}

function linkPythonProjects(link) {
  const manifests = globSync(["{packages,ml-pipelines,data-pipelines}/*/pyproject.toml", "data-products/*/*/pyproject.toml"])
    .map((path) => [dirname(path), readFileSync(path, "utf8")]);
  const members = new Map();
  for (const [project, manifest] of manifests) {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(manifest)?.[1];
    if (name) members.set(name, project);
  }
  for (const [project, manifest] of manifests) {
    const dependencies = /^dependencies\s*=\s*\[([^\]]*)\]/m.exec(manifest)?.[1] ?? "";
    for (const [, name] of dependencies.matchAll(/"([a-zA-Z0-9_.-]+)/g)) {
      const dependency = members.get(name);
      if (dependency) link(dependency, project);
    }
    for (const [, dependency] of manifest.matchAll(/\bpath\s*=\s*"(\.\.\/[^"]+)"/g)) {
      link(join(project, dependency), project);
    }
  }
}

// null means a full run, including when Git cannot establish a safe range.
// Disable rename detection to include the old and new owners of a moved file.
export function changedPaths({ BASE_SHA, HEAD_SHA, GITHUB_EVENT_NAME }) {
  const valid = (sha) => /^[0-9a-f]{40}$/.test(sha) && !/^0+$/.test(sha);
  if (!valid(BASE_SHA) || !valid(HEAD_SHA)) return null;
  const separator = GITHUB_EVENT_NAME === "pull_request" ? "..." : "..";
  try {
    // Use the system Git on the Ubuntu runner even when a tool prepends to PATH.
    return execFileSync("/usr/bin/git", [
      "diff", "--name-only", "-z", "--no-renames", `${BASE_SHA}${separator}${HEAD_SHA}`, "--",
    ], { encoding: "utf8" }).split("\0").filter(Boolean);
  } catch {
    console.warn("Cannot compare revisions. Selecting all projects.");
    return null;
  }
}

function owners(path) {
  if (matches(path, marketInputs)) return [markets];
  if (path.startsWith(`${finance}/`)) return [finance];
  if (matches(path, sharedUI)) return ["ui", finance];
  if (path.startsWith("ui/") || path.startsWith("functions/") || path === ".remarkrc.js") {
    return ["ui"];
  }
  if (path.startsWith("ai-review/")) return ["ai-review"];
  if (path.startsWith("cpp/")) return [swarm];
  const depth = matches(path, ["data-products/", "python/apps/"]) ? 3 : 2;
  return [path.split("/").slice(0, depth).join("/")];
}

export function affectedProjects(paths) {
  if (!paths || paths.some((path) => matches(path, globalInputs))) return null;
  const affected = new Set(paths.flatMap(owners));
  const graph = consumers();
  // Set iteration visits newly added dependants, including transitive ones.
  for (const project of affected) {
    for (const consumer of graph.get(project) ?? []) affected.add(consumer);
  }
  addTestConsumers(paths, affected);
  return affected;
}

// Test-only edges must not trigger builds of downstream production consumers.
function addTestConsumers(paths, affected) {
  for (const path of paths) {
    if (matches(path, contractInputs)) affected.add("packages/platform-contracts");
    if (matches(path, generatorInputs) || /^ui\/content\/projects\/[^/]+\/project-profile\.yaml$/.test(path)) {
      affected.add("packages/project-generator");
    }
  }
  if (paths.includes("scripts/testing/finance.vitest.config.ts")) {
    affected.add("packages/finance-money");
    affected.add("packages/finance-imports");
    affected.add("packages/finance-portfolio");
  }
  if (paths.includes("scripts/testing/financeProperties.ts")) {
    affected.add("packages/finance-tax-rules");
    affected.add("packages/finance-imports");
    affected.add("packages/finance-portfolio");
  }
}

export function uiScope(affected) {
  return {
    site: !affected || affected.has("ui"),
    finance: !affected || affected.has(finance),
  };
}

export function taskProject(task) {
  if (task === "//ui:finance:coverage") return finance;
  if (task === "//ui:markets:coverage") return markets;
  const project = task.match(/^\/\/([a-z0-9/-]+):/)?.[1];
  if (!project) throw new Error(`Invalid task ${task}`);
  return project;
}
