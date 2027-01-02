import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { parse } from "yaml";
import { selectCoverageShard } from "../ui/vitest.config";
import { awaitCoverage, codecovInputs, coverageCommand, coverageResult, inventory, plan, runReports, scannerArguments, transfer } from "./sonar-reports.mjs";

function temporaryDirectory() {
  const root = mkdtempSync(join(tmpdir(), "sonar-reports-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

it.each([undefined, "mise", "./mise"])("rejects a missing or relative mise path (%s)", (path) => {
  onTestFinished(() => vi.unstubAllEnvs());
  vi.stubEnv("SONAR_MISE_BIN", path);
  expect(() => inventory()).toThrow("absolute path");
});

it("runs every coverage group once and waits for both publishers", () => {
  const { jobs } = parse(
    readFileSync(".github/workflows/sonarqube-ci.yml", "utf8"),
  );
  expect(jobs.shards.strategy.matrix.shard).toContain("needs.scope.outputs.shards");
  const full = plan(null, "push");
  expect(full.shards).toEqual([
    "ui-1", "ui-2", "finance-1", "finance-2", "finance-3",
    "node-unit", "node-apps", "node-db", "native-cpp", "native-python", "native-benchmarks",
  ]);
  expect(new Set(full.tasks).size).toBe(full.tasks.length);
  const reports = [...inventory().values()].flat();
  expect(reports.filter((path) => /\/(lcov\.info|coverage\.xml|cobertura\.xml)$/.test(path)))
    .toHaveLength(full.tasks.length);
  expect(jobs.shards.strategy["fail-fast"]).toBe(false);
  expect(jobs.coverage.needs).toEqual(["scope", "shards", "homelab"]);
  expect(jobs.scan.needs).toBe("scope");
  expect(jobs.scan.if).toContain("github.event.pull_request.head.repo.fork == false");
  expect(jobs.scan.permissions).toEqual({ contents: "read", actions: "read" });
  expect(jobs.coverage.name).toBe("Tests and coverage");
  const steps = jobs.scan.steps.map((step) => step.name);
  const prepare = jobs.scan.steps.find((step) => step.name === "Prepare SonarScanner CLI");
  const scan = jobs.scan.steps.find((step) => step.name === "Scan with SonarQube Cloud");
  expect(prepare.uses).toBe(scan.uses);
  expect(prepare.with).toEqual({ args: "--version" });
  expect(prepare.env).toBeUndefined();
  expect(prepare.if).toContain("github.event_name == 'pull_request'");
  expect(scan.env.SONAR_TOKEN).toBe("${{ secrets.SONAR_TOKEN }}");
  const ordered = [
    "Install dependencies", "Prepare SonarScanner CLI", "Wait for Tests and coverage", "Download coverage reports",
    "Restore and validate reports", "Upload test results to Codecov",
    "Require successful coverage before publication", "Upload coverage to Codecov", "Scan with SonarQube Cloud",
  ].map((name) => steps.indexOf(name));
  expect(ordered).not.toContain(-1);
  expect(ordered).toEqual(ordered.toSorted((a, b) => a - b));
  expect(jobs.bundle.needs).toBe("scope");
  expect(jobs.bundle.if).toContain("needs.scope.outputs.site");
  expect(jobs.analysis.needs.toSorted()).toEqual(["bundle", "coverage", "scan", "scope"]);
});

it("waits for the aggregate and never accepts stale success during coverage retries", () => {
  const gate = { name: "Tests and coverage", run_attempt: 1, status: "completed", conclusion: "success" };
  expect(coverageResult([], 1)).toBeUndefined();
  expect(coverageResult([{ ...gate, status: "queued" }], 1)).toBeUndefined();
  expect(coverageResult([gate], 1)).toBe("success");
  expect(coverageResult([{ ...gate, conclusion: "failure" }], 1)).toBe("failure");
  expect(coverageResult([gate], 2)).toBeUndefined();
  expect(coverageResult([gate, { ...gate, run_attempt: 2, conclusion: "failure" }], 2)).toBe("failure");
  expect(coverageResult([{ ...gate, name: "Coverage (finance-3)" }], 1)).toBeUndefined();
  expect(() => coverageResult([gate, gate], 1)).toThrow("Ambiguous");
});

it("reads only the current GitHub attempt and fails closed on API errors or missing jobs", async () => {
  const environment = {
    GITHUB_REPOSITORY: "owner/repository",
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_OUTPUT: join(temporaryDirectory(), "outputs"),
    GH_TOKEN: "test-only",
  };
  const jobs = [{ name: "Tests and coverage", run_attempt: 2, status: "completed", conclusion: "success" }];
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ jobs, total_count: 2 }))
    .mockResolvedValueOnce(Response.json({ jobs, total_count: 1 }));
  vi.stubGlobal("fetch", request);
  onTestFinished(() => vi.unstubAllGlobals());

  await expect(awaitCoverage({ ...environment, GH_TOKEN: "" })).rejects.toThrow("Missing GitHub");
  expect(request).not.toHaveBeenCalled();
  await expect(awaitCoverage(environment)).rejects.toThrow("HTTP 403");
  await expect(awaitCoverage(environment)).rejects.toThrow("Incomplete workflow job list");
  await awaitCoverage(environment);
  expect(request).toHaveBeenCalledWith(
    "https://api.github.com/repos/owner/repository/actions/runs/123/attempts/2/jobs?per_page=100",
    expect.objectContaining({ headers: { Authorization: "Bearer test-only" }, redirect: "error" }),
  );
  expect(readFileSync(environment.GITHUB_OUTPUT, "utf8")).toBe("result=success\n");
});

it("shards a selected Vitest suite exactly once per part and keeps one final report", () => {
  const task = "//ui:finance:coverage";
  const selected = [task, "//:install"];
  for (const i of [1, 2, 3]) {
    expect(coverageCommand(`finance-${i}`, selected)).toEqual([
      "run", "--jobs", "1", task, "--", `--shard=${i}/3`,
    ]);
  }
  expect(() => coverageCommand("finance-4", selected)).toThrow("No coverage tasks selected");
  expect(() => coverageCommand("ui-1", selected)).toThrow("No coverage tasks selected");
  expect([...inventory(undefined, selected).values()].flat()).toEqual([
    "ui/personal-finance-app/coverage/lcov.info",
    "ui/personal-finance-app/test-results/codecov.junit.xml",
  ]);
});

it("distributes large tests without depending on each runner's file discovery order", () => {
  const root = temporaryDirectory();
  const files = [5, 1, 4, 2, 3, 6].map((size) => {
    const moduleId = join(root, `${size}.test.ts`);
    writeFileSync(moduleId, "x".repeat(size));
    return { moduleId, project: { name: "unit-browser" } };
  });
  const results = [1, 2, 3].map((index) =>
    selectCoverageShard(index === 2 ? files.toReversed() : files, { index, count: 3 }),
  );
  expect(results).toEqual([[files[5], files[4]], [files[0], files[3]], [files[2], files[1]]]);
});

it("prunes only untracked dependency and output trees from both scanner walks", () => {
  const generated = [
    "**/node_modules/**", "**/.venv/**", "**/__pycache__/**", "**/.pytest_cache/**",
    "cpp/autonomic-satellite-swarm/build/**", "**/coverage/**", "**/test-results/**",
    "**/.next/**", "**/.next-dev/**", "**/.terraform/**",
  ];
  const properties = readFileSync("sonar-project.properties", "utf8").split(/\r?\n/);
  expect(properties).toContain("sonar.sources=.");
  expect(properties).toContain("sonar.tests=.");
  for (const key of ["sonar.exclusions", "sonar.test.exclusions"]) {
    const line = properties.find((entry) => entry.startsWith(`${key}=`));
    expect(line?.slice(key.length + 1).split(","), key).toEqual(expect.arrayContaining(generated));
  }
  runReports(["scanner"], { GITHUB_OUTPUT: join(temporaryDirectory(), "outputs") });
});

it("blocks a scan without Node shards when a generated tree contains tracked code", () => {
  const root = temporaryDirectory();
  const environment = { GITHUB_WORKSPACE: root, GITHUB_OUTPUT: join(root, "outputs") };
  const git = (...args: string[]) => execFileSync("/usr/bin/git", args, { cwd: root });
  git("init", "--quiet");
  writeFileSync(join(root, "sonar-project.properties"), readFileSync("sonar-project.properties"));
  const path = "ui/personal-finance-app/tests/coverage/money.test.ts";
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), "export {};");
  runReports(["scanner"], environment);
  git("add", "--force", "--", path);
  expect(() => runReports(["scanner"], environment)).toThrow(path);
});

it("separates the two applications and keeps shared components covered", () => {
  const finance = "ui/personal-finance-app/app/assettracker/page.tsx";
  expect(plan([finance], "pull_request")).toEqual({
    finance: true, site: false, shards: ["finance-1", "finance-2", "finance-3"], tasks: ["//ui:finance:coverage"],
    cpp: false, homelab: false,
  });
  expect(plan(["ui/app/layout.tsx", "ui/app/globals.css"], "pull_request")).toMatchObject({
    finance: false, site: true, tasks: ["//ui:test:coverage"],
  });
  expect(plan(["packages/ui/src/button.tsx"], "pull_request").tasks).toEqual([
    "//ui:test:coverage", "//ui:finance:coverage", "//packages/ui:test:coverage",
  ]);
  expect(plan(["packages/browser-base/src/storage.ts"], "pull_request").tasks).toEqual([
    "//ui:test:coverage", "//ui:finance:coverage", "//packages/browser-base:test:coverage",
  ]);
  expect(plan(["ui/components/theme-provider.tsx", "ui/components/ui/filter-bar.tsx"], "pull_request"))
    .toMatchObject({ site: true, finance: false, tasks: ["//ui:test:coverage"] });
  expect(plan(["ui/personal-finance-app/scripts/refresh_uk_markets.py"], "pull_request")).toMatchObject({
    site: false, finance: true, cpp: false,
    tasks: ["//ui:finance:coverage", "//ui:markets:coverage"],
  });
});

it("runs two native tasks at a time without expanding the affected task list", () => {
  const cpp = "//cpp/autonomic-satellite-swarm:coverage";
  const python = "//packages/data-artifacts:test:coverage";
  const node = "//workers/recipe-api:test:coverage";
  const selected = [cpp, python, node, "//:install"];
  expect(coverageCommand("native-cpp", selected)).toEqual(["run", "--jobs", "2", cpp]);
  expect(coverageCommand("native-python", selected)).toEqual(["run", "--jobs", "2", python]);
  expect(coverageCommand("node-apps", selected)).toEqual(["run", "--jobs", "1", node]);
  expect(() => coverageCommand("native-cpp", [node])).toThrow("No coverage tasks selected");
  expect(() => runReports(["generate", "native-python"], {})).toThrow("No coverage tasks selected for native-python");
});

it("isolates PostgreSQL coverage and stages both recipe reports on different runners", () => {
  const { shards, tasks } = plan(["workers/recipe-api/src/index.ts"], "pull_request");
  expect(shards).toEqual(["node-apps", "node-db"]);
  const root = temporaryDirectory();
  const environment = {
    RUNNER_TEMP: root,
    COVERAGE_TASKS: JSON.stringify(tasks),
    GITHUB_OUTPUT: join(root, "outputs"),
  };
  const unit = "workers/recipe-api/coverage/lcov.info";
  const integration = "workers/recipe-api/coverage-integration/lcov.info";
  for (const [shard, task, path] of [
    ["node-apps", "//workers/recipe-api:test:coverage", unit],
    ["node-db", "//workers/recipe-api:test:integration:coverage", integration],
  ]) {
    expect(coverageCommand(shard, tasks)).toEqual(["run", "--jobs", "1", task]);
    const workspace = join(root, shard);
    mkdirSync(dirname(join(workspace, path)), { recursive: true });
    writeFileSync(join(workspace, path), path);
    runReports(["stage", shard], { ...environment, GITHUB_WORKSPACE: workspace });
  }
  runReports(["restore"], { ...environment, GITHUB_WORKSPACE: join(root, "scan") });
  expect(readFileSync(environment.GITHUB_OUTPUT, "utf8")).toContain(`lcov=${unit},${integration}\n`);
});

it("starts shared site and finance browser checks independently of the verifier", () => {
  const { jobs } = parse(readFileSync(".github/workflows/ui-ci.yml", "utf8"));
  expect(jobs.scope.needs).toBeUndefined();
  expect(jobs.signoff.needs).toBeUndefined();
  expect(jobs.ci.needs).toBe("scope");
  expect(jobs.ci.if).toBe("needs.scope.outputs.site == 'true'");
  expect(jobs.finance.needs).toBe("scope");
  expect(jobs.finance.if).toBe("needs.scope.outputs.finance == 'true'");
  expect(jobs.finance.steps).toContainEqual(expect.objectContaining({ run: "mise run //ui:finance:integration" }));
});

it("keeps both hosted finance suites enabled without verified evidence from the base policy", () => {
  const workflow = (name: string) => parse(readFileSync(`.github/workflows/${name}.yml`, "utf8")).jobs;
  const { verify } = workflow("finance-signoff");
  expect(verify.steps[0].with.ref).toBe("${{ github.event.pull_request.base.sha }}");
  expect(verify.outputs.verified).toBe("${{ steps.verify.outputs.verified }}");
  const ui = workflow("ui-ci");
  const model = workflow("finance-model-ci");
  for (const jobs of [ui, model]) {
    expect(jobs.signoff.uses).toBe("./.github/workflows/finance-signoff.yml");
  }
  expect(model.check.needs).toBe("signoff");
  expect(model.check.if).toBe("${{ !cancelled() && needs.signoff.outputs.verified != 'true' }}");
  expect(model.check.steps).toContainEqual(expect.objectContaining({ run: "mise run //:finance:check" }));
  const tests = ui["finance-tests"];
  expect(tests.needs).toEqual(["scope", "signoff"]);
  expect(tests.if.trim()).toBe("!cancelled() && needs.scope.outputs.finance == 'true' && needs.signoff.outputs.verified != 'true'");
  expect(tests.steps).toContainEqual(expect.objectContaining({ run: "mise run //ui:finance:test" }));
});

it("runs finance-only conventions alongside Chromium and restores dependencies before each suite", () => {
  const { jobs } = parse(readFileSync(".github/workflows/ui-ci.yml", "utf8"));
  const conventions = jobs["finance-conventions"];
  expect(conventions.needs).toBe("scope");
  expect(conventions.if).toBe("needs.scope.outputs.finance == 'true' && needs.scope.outputs.site != 'true'");
  expect(conventions.steps.at(-1).run).toBe("mise run //ui:lint ::: //ui:lint:duplicate-jsx ::: //ui:audit:react-components");
  for (const job of [conventions, jobs.finance, jobs["finance-tests"]]) {
    const steps = job.steps;
    expect(steps.at(-3).id).toBe("pnpm-store");
    expect(steps.at(-2).uses).toMatch(/^actions\/cache\/restore@/);
    expect(steps.at(-2).with).toEqual(jobs.ci.steps.find((step: { uses?: string }) => step.uses?.startsWith("actions/cache@")).with);
    expect(steps.at(-1).run).toMatch(/^mise run \/\/ui:/);
  }
});

it("gates both personal-site steps in pnpm compatibility without skipping the frozen install", () => {
  const path = ".github/workflows/pnpm-compatibility.yml";
  const { jobs } = parse(readFileSync(path, "utf8"));
  expect(plan([path], "pull_request").site).toBe(true);
  expect(jobs.check.needs).toBe("scope");
  const siteSteps = jobs.check.steps.filter((step) => step.run?.includes("//ui:"));
  expect(siteSteps.map((step) => step.if)).toEqual(Array(2).fill("needs.scope.outputs.site == 'true'"));
  const install = jobs.check.steps.find((step) => step.run?.includes("--frozen-lockfile"));
  expect(install.if).toBeUndefined();
});

it("includes transitive consumers, both recipe reports and local Python dependencies", () => {
  const finance = plan(["packages/finance-money/src/index.ts"], "pull_request");
  expect(finance).toMatchObject({ finance: true, site: false, shards: ["finance-1", "finance-2", "finance-3", "node-unit", "node-apps", "node-db"] });
  expect(finance.tasks).toEqual(expect.arrayContaining([
    "//packages/finance-money:test:coverage", "//packages/finance-portfolio:test:coverage",
    "//workers/personal-finance-api:test:coverage", "//ui:finance:coverage",
  ]));
  expect(plan(["workers/recipe-api/src/index.ts"], "pull_request").tasks).toEqual([
    "//workers/recipe-api:test:coverage", "//workers/recipe-api:test:integration:coverage",
  ]);
  expect(plan(["ai-review/src/index.ts"], "pull_request").tasks).toContain("//ai-review:test:coverage");
  const python = plan(["packages/pathologize-tiler/src/main.py"], "pull_request");
  expect(python).toMatchObject({ shards: ["native-python", "native-benchmarks"], cpp: false, site: false });
  expect(python.tasks).toContain("//ml-pipelines/wsi-analysis:test:coverage");
  expect(plan(["cpp/autonomic-satellite-swarm/src/app.cpp"], "pull_request"))
    .toMatchObject({ cpp: true, site: true, finance: false });
});

it("covers packages that read platform contracts and project profiles from site content", () => {
  const content = "ui/content/projects";
  const site = "//ui:test:coverage";
  const generator = "//packages/project-generator:test:coverage";
  const contracts = "//packages/platform-contracts:test:coverage";
  const tasks = (path: string) => plan([path], "pull_request").tasks;
  expect(tasks(`${content}/personal-engineering-platform/repository-layout.yaml`))
    .toEqual([site, contracts, generator]);
  expect(tasks(`${content}/personal-finance-app/project-profile.yaml`)).toEqual([site, generator]);
  expect(tasks(`${content}/personal-engineering-platform/feature-flag-contract.yaml`))
    .toEqual([site, contracts]);
  expect(tasks(`${content}/personal-engineering-platform/index.mdx`)).toEqual([site]);
  expect(tasks("docs/contracts/workload-definition.md")).toEqual([contracts]);
  expect(tasks("infra/personal-finance/generated-rollout.yaml")).toEqual([generator]);
});

it("runs only the finance projects that use a changed test helper", () => {
  const result = plan(["scripts/testing/financeProperties.ts"], "pull_request");
  expect(result).toMatchObject({ site: false, finance: false, shards: ["node-unit"] });
  expect(result.tasks.toSorted()).toEqual([
    "//packages/finance-imports:test:coverage",
    "//packages/finance-portfolio:test:coverage",
    "//packages/finance-tax-rules:test:coverage",
  ]);
});

it.each([
  "shell/apps/remote-development-backup/inventory.json",
  "containers/images/t3-code-image/Dockerfile",
  "containers/images/shelfbridge/reliability.patch",
  "ansible/inventories/homelab/hosts.yml",
  "nix/flake.nix",
  "kubernetes/overlays/home/kustomization.yaml",
  "python/apps/virgin-tv-remote/app.py",
])("checks Home Lab for changes to %s", (file) => {
  expect(plan([file], "pull_request").homelab).toBe(true);
});

it("collects Virgin TV coverage on controller-only changes", () => {
  const project = "python/apps/virgin-tv-remote";
  expect(plan([`${project}/schedule.py`], "pull_request")).toMatchObject({
    shards: ["native-python"],
    tasks: [`//${project}:test`],
  });
  expect(inventory().get("native-python")).toContain(`${project}/coverage.xml`);
});

it("skips unrelated suites on PRs and retains full baseline and fallback runs", () => {
  expect(plan(["README.md"], "pull_request")).toMatchObject({
    site: false, finance: false, shards: [], tasks: [], homelab: false,
  });
  const main = plan(["ui/personal-finance-app/domain/money.ts"], "push");
  expect(main).toMatchObject({ site: false, finance: true, cpp: true, homelab: true });
  for (const paths of [null, ["pnpm-lock.yaml"], ["sonar-project.properties"]]) {
    expect(plan(paths, "pull_request").tasks).toEqual(main.tasks);
  }
  expect(plan([], "workflow_dispatch").tasks).toEqual(main.tasks);
});

it("retains the scanner inputs and separate integration coverage", () => {
  const reports = [...inventory().values()].flat();
  expect(reports).toEqual(
    expect.arrayContaining([
      "ui/coverage/lcov.info",
      "ui/personal-finance-app/coverage/lcov.info",
      "ui/tests/coverage/uk-markets/coverage.xml",
      "workers/recipe-api/coverage/lcov.info",
      "workers/recipe-api/coverage-integration/lcov.info",
      "packages/wedding-planner-data/coverage/lcov.info",
      "cpp/autonomic-satellite-swarm/coverage/sonarqube.xml",
      "cpp/autonomic-satellite-swarm/build/coverage/compile_commands.json",
    ]),
  );
});

it("rejects overlapping producers before artifacts can overwrite each other", () => {
  const overlapping = (task: string) =>
    task === "//:sonar:coverage"
      ? ["//:sonar:coverage:ui", "//:sonar:coverage:node-unit"]
      : ["//ui:test:coverage"];
  expect(() => inventory(overlapping)).toThrow("Duplicate report producer");
});

it("merges two real Vitest shards into one UI coverage and test report", { timeout: 60_000 }, () => {
  const root = temporaryDirectory();
  const mise = process.env.SONAR_MISE_BIN;
  if (!mise) throw new Error("Run the report tests through mise");
  const tasks = ["//ui:test:coverage"];
  const files = ["ui/tests/lib/graph-drag.test.ts", "ui/tests/lib/preview-environment.test.ts"];
  const scan = {
    COVERAGE_TASKS: JSON.stringify(tasks),
    RUNNER_TEMP: join(root, "download"),
    GITHUB_WORKSPACE: join(root, "checkout"),
    GITHUB_OUTPUT: join(root, "outputs"),
  };
  for (const shard of ["ui-1", "ui-2"]) {
    const runner = join(root, shard);
    // Limit the real coverage command to one small test file per runner.
    execFileSync(mise, [...coverageCommand(shard, tasks), ...files], {
      env: {
        ...process.env,
        CODECOV_TEST_RESULTS: "true",
        SONAR_VITEST_BLOB: join(runner, "vitest", "ui", `${shard}.json`),
        SONAR_VITEST_OUTPUT: join(runner, "partial", shard),
      },
    });
    runReports(["stage", shard], { ...scan, RUNNER_TEMP: runner });
    cpSync(join(runner, "reports"), join(scan.RUNNER_TEMP, "reports"), { recursive: true });
  }
  runReports(["restore"], scan);
  const lcov = "ui/coverage/lcov.info";
  const junit = "ui/test-results/codecov.junit.xml";
  const records = readFileSync(join(scan.GITHUB_WORKSPACE, lcov), "utf8").split("end_of_record");
  for (const source of ["ui/lib/domain/technology/graphDrag.ts", "ui/lib/preview-environment.ts"]) {
    const matches = records.filter((record) => record.includes(`SF:${source}\n`));
    expect(matches, source).toHaveLength(1);
    expect(matches[0], source).toMatch(/^LH:[1-9]/m);
  }
  const results = readFileSync(join(scan.GITHUB_WORKSPACE, junit), "utf8");
  expect([...results.matchAll(/<testsuite name="([^"]+)"/g)].map((match) => match[1]).sort()).toEqual(files);
  expect(readFileSync(scan.GITHUB_OUTPUT, "utf8")).toBe(
    `junit=${junit}\ncoverage=${lcov}\nlcov=${lcov}\n`,
  );
});

it("retains individual JUnit results on failure and refuses an incomplete Vitest merge", () => {
  const root = temporaryDirectory();
  const environment = {
    RUNNER_TEMP: join(root, "runner"),
    GITHUB_WORKSPACE: join(root, "ui-job"),
    GITHUB_OUTPUT: join(root, "outputs"),
    COMPLETE: "true",
    COVERAGE_TASKS: JSON.stringify(["//ui:test:coverage", "//workers/recipe-api:test:coverage"]),
  };
  const junit = "partial/ui-1/test-results/codecov.junit.xml";
  for (const path of [junit, "vitest/ui/ui-1.json"]) {
    const file = join(environment.RUNNER_TEMP, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, path);
  }
  expect(() => runReports(["stage", "ui-1"], environment)).toThrow("Missing coverage for ui-1");
  expect(() => runReports(["restore"], environment)).toThrow("Incomplete or unexpected Vitest reports for ui");
  const checkout = join(root, "scan-job");
  runReports(["restore"], {
    ...environment,
    GITHUB_WORKSPACE: checkout,
    COMPLETE: "false",
  });
  expect(readFileSync(join(checkout, junit), "utf8")).toBe(junit);
  expect(readFileSync(environment.GITHUB_OUTPUT, "utf8")).toBe(
    `junit=${junit}\ncoverage=\nlcov=\n`,
  );
});

it("uses automatic project discovery on every scan and only reuses mise Node on PRs", () => {
  onTestFinished(() => vi.unstubAllGlobals());
  const runtime = (node: string, execPath: string) =>
    vi.stubGlobal("process", { ...process, versions: { ...process.versions, node }, execPath });
  runtime("24.21.0", "/mise/bin/node");
  const pr = { GITHUB_EVENT_NAME: "pull_request" };
  const args = scannerArguments(pr);
  expect(args).not.toContain("sonar.typescript.tsconfigPaths");
  expect(args).toContain("-Dsonar.nodejs.executable=/mise/bin/node");
  for (const event of ["push", "workflow_dispatch"]) {
    const full = scannerArguments({ GITHUB_EVENT_NAME: event });
    expect(full).not.toContain("sonar.typescript.tsconfigPaths");
    expect(full).not.toContain("sonar.nodejs.executable");
  }
  runtime("25.0.0", "/mise/bin/node");
  expect(scannerArguments(pr)).not.toContain("sonar.nodejs.executable");
  runtime("24.21.0", "/bin/node\n-Dsonar.sources=bad");
  expect(scannerArguments(pr)).not.toContain("sonar.nodejs.executable");
  expect(scannerArguments(pr)).not.toContain("sonar.sources");
});

it("only passes selected reports and compiler inputs to the scanner", () => {
  const lcov = "ui/personal-finance-app/coverage/lcov.info";
  const args = scannerArguments({ LCOV: lcov, CPP: "false" });
  expect(args).toContain(`-Dsonar.javascript.lcov.reportPaths=${lcov}`);
  expect(args).not.toContain("compile-commands");
  expect(args).not.toContain("sonar.coverageReportPaths");
  expect(args).toContain("-Dsonar.cpp.file.suffixes=-");
  const full = scannerArguments({
    CPP: "true", PROJECT_VERSION: "1.0.0", GITHUB_WORKSPACE: "/repo", PROFILE_JASMIN: "true",
  });
  expect(full).toContain("compile-commands=/repo/cpp/");
  expect(full).toContain("sonar.coverageReportPaths=cpp/");
  expect(full).toContain("sonar.projectVersion=1.0.0");
  expect(full).toContain("sonar.verbose=true");
  expect(full).not.toContain("lcov");
});

it("keeps JUnit, coverage and scanner inputs separate", () => {
  const inputs = codecovInputs([
    "ui/test-results/codecov.junit.xml",
    "p/test-results/codecov.junit.xml",
    "ui/coverage/lcov.info",
    "p/coverage.xml",
    "cpp/coverage/cobertura.xml",
    "cpp/coverage/sonarqube.xml",
    "cpp/build/coverage/compile_commands.json",
  ]);
  expect(inputs).toBe(
    "junit=ui/test-results/codecov.junit.xml,p/test-results/codecov.junit.xml\n" +
      "coverage=ui/coverage/lcov.info,p/coverage.xml,cpp/coverage/cobertura.xml\n",
  );
});

it("requires complete reports on success and preserves partial results on failure", () => {
  const root = temporaryDirectory();
  const junit = "ui/test-results/codecov.junit.xml";
  const paths = [junit, "ui/coverage/lcov.info"];
  mkdirSync(dirname(join(root, junit)), { recursive: true });
  writeFileSync(join(root, junit), "<testsuites/>");
  expect(() => transfer(paths, root, join(root, "strict"), true)).toThrow(
    "lcov.info",
  );
  const partial = join(root, "partial");
  expect(transfer(paths, root, partial, false)).toEqual([junit]);
  expect(readFileSync(join(partial, junit), "utf8")).toBe("<testsuites/>");
});

it("restores nested compiler inputs without copying unrelated files", () => {
  const root = temporaryDirectory();
  const headers = "cpp/build/coverage/_deps/catch2-src/src";
  mkdirSync(join(root, headers), { recursive: true });
  const restored = join(root, "restored");
  expect(() => transfer([headers], root, restored, true)).toThrow("catch2-src");
  writeFileSync(join(root, headers, "catch.hpp"), "// header");
  writeFileSync(join(root, "extra.xml"), "<extra/>");
  expect(transfer([headers], root, restored, true)).toEqual([headers]);
  expect(readFileSync(join(restored, headers, "catch.hpp"), "utf8")).toBe(
    "// header",
  );
  expect(() => readFileSync(join(restored, "extra.xml"))).toThrow("ENOENT");
});
