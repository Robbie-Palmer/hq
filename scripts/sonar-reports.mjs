import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { affectedProjects, changedPaths, taskProject, uiScope } from "./affected-projects.mjs";

// One logical suite still publishes one LCOV and one JUnit report.
const vitestSuites = new Map([["finance", 3], ["ui", 2]]);
function parts(suite) {
  const count = vitestSuites.get(suite);
  return Array.from({ length: count }, (_, i) => {
    const name = `${suite}-${i + 1}`;
    return {
      suite, name, flag: `--shard=${i + 1}/${count}`,
      blob: `vitest/${suite}/${name}.json`,
      junit: `partial/${name}/test-results/codecov.junit.xml`,
    };
  });
}
const vitestParts = new Map([...vitestSuites.keys()].flatMap(parts).map((part) => [part.name, part]));

function coverageDependencies() {
  const executable = process.env.SONAR_MISE_BIN;
  if (!executable || !isAbsolute(executable)) {
    throw new Error("Expected an absolute path to the running mise executable");
  }
  // All coverage groups live in the root config. Read them in one mise call
  // so each job sees a consistent plan without starting mise for every shard.
  const tasks = JSON.parse(
    execFileSync(executable, ["tasks", "--json"], { encoding: "utf8" }),
  );
  const dependencies = new Map(tasks.map(({ name, depends }) => [name, depends]));
  return (name) => {
    const group = dependencies.get(name);
    if (!group?.length) throw new Error(`Missing or empty coverage group: ${name}`);
    return group;
  };
}

// Derive the artifact contract from the same groups that run the tests.
// Each entry is relative to the checkout, including the compiler's headers.
function reportPaths(shard, tasks) {
  return tasks.flatMap((task) => {
    const project = taskProject(task);
    if (task === "//cpp/autonomic-satellite-swarm:coverage") {
      return [
        "coverage/cobertura.xml",
        "coverage/sonarqube.xml",
        "build/coverage/compile_commands.json",
        "build/coverage/_deps/catch2-src/src",
        "build/coverage/_deps/catch2-build/generated-includes",
      ].map((path) => `${project}/${path}`);
    }
    if (task === "//ui:markets:coverage") {
      return ["ui/tests/coverage/uk-markets/coverage.xml"];
    }
    const junit = `${project}/test-results/codecov.junit.xml`;
    if (shard.startsWith("native-")) return [`${project}/coverage.xml`, junit];
    if (vitestSuites.has(shard)) return [`${project}/coverage/lcov.info`, junit];
    const directory =
      task === "//workers/recipe-api:test:integration:coverage"
        ? "coverage-integration"
        : "coverage";
    return [`${project}/${directory}/lcov.info`];
  });
}

function coverageGroups(getDependencies = coverageDependencies()) {
  const groups = new Map();
  // Preserve the local aggregates while isolating each CI group on a runner.
  const shards = getDependencies("//:sonar:coverage").flatMap((group) =>
    ["//:sonar:coverage:node", "//:sonar:coverage:native"].includes(group) ? getDependencies(group) : [group],
  );
  for (const group of shards) {
    const shard = group.split(":").at(-1);
    if ((!vitestSuites.has(shard) && !/^(node|native)-[a-z]+$/.test(shard)) || groups.has(shard)) {
      throw new Error(`Invalid coverage group ${group}`);
    }
    const tasks = getDependencies(group);
    if (vitestSuites.has(shard) && tasks.length !== 1) throw new Error(`Expected one Vitest task for ${shard}`);
    groups.set(shard, tasks);
  }
  return groups;
}

export function inventory(getDependencies, selected) {
  const groups = coverageGroups(getDependencies);
  const seen = new Set();
  for (const [shard, tasks] of groups) {
    const paths = reportPaths(shard, selected ? tasks.filter((task) => selected.includes(task)) : tasks);
    for (const path of paths) {
      if (seen.has(path)) throw new Error(`Duplicate report producer for ${path}`);
      seen.add(path);
    }
    groups.set(shard, paths);
  }
  return groups;
}

export function plan(paths, event, groups = coverageGroups()) {
  const affected = affectedProjects(paths);
  // Main and manual scans retain the complete coverage baseline. The bundle
  // job always follows the site inputs, even on a finance-only push.
  const coverageInputs = new Set([
    "sonar-project.properties",
    "codecov.yml",
    ".github/workflows/sonarqube-ci.yml",
    "scripts/sonar-reports.mjs",
    "scripts/sonar-reports.test.ts",
  ]);
  const full = !affected || event !== "pull_request" ||
    paths.some((path) => coverageInputs.has(path));
  const tasks = [];
  const shards = [];
  for (const [shard, candidates] of groups) {
    const selected = candidates.filter((task) => full || affected.has(taskProject(task)));
    if (selected.length) {
      if (vitestSuites.has(shard)) shards.push(...parts(shard).map((part) => part.name));
      else shards.push(shard);
    }
    tasks.push(...selected);
  }
  return {
    ...uiScope(affected),
    tasks,
    shards,
    cpp: tasks.includes("//cpp/autonomic-satellite-swarm:coverage"),
    homelab: full || paths.some((path) => path.startsWith("homelab/")),
  };
}

function writeOutputs(file, fields) {
  for (const [key, value] of Object.entries(fields)) {
    appendFileSync(file, `${key}=${JSON.stringify(value)}\n`);
  }
}

export function coverageResult(jobs, attempt) {
  const gates = jobs.filter((job) => job.name === "Tests and coverage" && job.run_attempt === attempt);
  if (gates.length > 1) throw new Error("Ambiguous coverage result");
  const [gate] = gates;
  if (gate?.status !== "completed") return;
  return gate.conclusion === "success" ? "success" : "failure";
}

export async function awaitCoverage({ GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_OUTPUT, GH_TOKEN }) {
  // GitHub includes successful jobs reused by a partial rerun in that attempt's listing.
  const url = `https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`;
  if (!GH_TOKEN) throw new Error("Missing GitHub Actions read token");
  // The workflow bounds this step. Fail closed on API errors or an incomplete listing.
  for (;;) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${GH_TOKEN}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`GitHub workflow jobs request failed (HTTP ${response.status})`);
    const { jobs, total_count } = await response.json();
    if (total_count !== jobs.length) throw new Error("Incomplete workflow job list");
    const result = coverageResult(jobs, Number(GITHUB_RUN_ATTEMPT));
    if (result) {
      appendFileSync(GITHUB_OUTPUT, `result=${result}\n`);
      return;
    }
    await delay(5000);
  }
}

function hasOutput(path) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry?.isDirectory()) return readdirSync(path).length > 0;
  return entry?.isFile() && entry.size > 0;
}

export function transfer(paths, source, destination, complete) {
  const copied = [];
  const missing = [];
  for (const path of paths) {
    const from = join(source, path);
    if (!hasOutput(from)) {
      missing.push(path);
      continue;
    }
    const to = join(destination, path);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true, force: false, errorOnExist: true });
    copied.push(path);
  }
  // Stage the available results before failing so the upload step can keep them.
  if (complete && missing.length) {
    throw new Error(`Missing coverage outputs: ${missing.join(", ")}`);
  }
  return copied;
}

// Recursive Codecov discovery also selects JUnit XML as coverage.
export function codecovInputs(reports) {
  const junit = reports.filter((path) => path.endsWith(".junit.xml"));
  const coverage = reports.filter((path) =>
    /\/(lcov\.info|coverage\.xml|cobertura\.xml)$/.test(path),
  );
  return `junit=${junit.join(",")}\ncoverage=${coverage.join(",")}\n`;
}

// Preserve every project, including configs outside the affected coverage graph.
// The Git index avoids a second discovery walk through installed dependencies.
function pullRequestScannerArgs(workspace) {
  const args = [];
  const configs = execFileSync("/usr/bin/git", [
    "ls-files", "-z", "--", ":(glob)**/tsconfig.json", ":(glob)**/jsconfig.json",
  ], { cwd: workspace, encoding: "utf8" }).split("\0").filter(Boolean);
  // Fall back to Sonar's discovery for names that could change the scanner's
  // argument list, glob patterns, or the single-line GitHub Actions output.
  const safePath = (path) => /^[a-zA-Z0-9_./-]+$/.test(path);
  if (configs.length && configs.every(safePath)) {
    args.push(`-Dsonar.typescript.tsconfigPaths=${configs.join(",")}`);
  }
  // Use the compatible Node LTS installed by mise. Let Sonar provision its
  // own runtime if the repository changes to a different major version.
  if (process.versions.node.startsWith("24.") && safePath(process.execPath)) {
    args.push(`-Dsonar.nodejs.executable=${process.execPath}`);
  }
  return args;
}

export function scannerArguments({ LCOV, CPP, PROJECT_VERSION, PROFILE_JASMIN, GITHUB_WORKSPACE, GITHUB_EVENT_NAME }) {
  const args = GITHUB_EVENT_NAME === "pull_request" ? pullRequestScannerArgs(GITHUB_WORKSPACE) : [];
  if (LCOV) args.push(`-Dsonar.javascript.lcov.reportPaths=${LCOV}`);
  if (CPP === "true") {
    args.push(
      `-Dsonar.cfamily.compile-commands=${GITHUB_WORKSPACE}/cpp/autonomic-satellite-swarm/build/coverage/compile_commands.json`,
      "-Dsonar.coverageReportPaths=cpp/autonomic-satellite-swarm/coverage/sonarqube.xml",
    );
  } else {
    args.push("-Dsonar.c.file.suffixes=-", "-Dsonar.cpp.file.suffixes=-", "-Dsonar.objc.file.suffixes=-");
  }
  if (PROJECT_VERSION) args.push(`-Dsonar.projectVersion=${PROJECT_VERSION}`);
  if (PROFILE_JASMIN === "true") {
    args.push(
      "-Dsonar.jasmin.internal.js.ts.disabled=false",
      "-Dsonar.jasmin.internal.enable.metrics=true",
      "-Dsonar.jasmin.internal.enable.stacktracing=true",
      "-Dsonar.verbose=true",
    );
  }
  return args.join(" ");
}

// The test exclusions are the generated trees pruned from both scanner walks.
// Check the Git index on every scan, even when no coverage jobs were selected.
function checkGeneratedTrees(workspace) {
  const properties = readFileSync(join(workspace, "sonar-project.properties"), "utf8");
  const exclusions = /^sonar\.test\.exclusions=(.+)$/m.exec(properties)?.[1];
  if (!exclusions) throw new Error("Missing sonar.test.exclusions");
  const patterns = exclusions.split(",").map((pattern) => `:(glob)${pattern.trim()}`);
  const tracked = execFileSync("/usr/bin/git", ["ls-files", "--", ...patterns], {
    cwd: workspace, encoding: "utf8",
  });
  if (tracked) throw new Error(`SonarQube would exclude tracked files:\n${tracked}`);
}

export function coverageCommand(shard, selected) {
  // Only run checked-in tasks. Native projects have separate environments and
  // output paths. Keep shared prerequisites in one mise dependency graph.
  const part = vitestParts.get(shard);
  const tasks = coverageGroups().get(part?.suite ?? shard)?.filter((task) => selected?.includes(task));
  if (!tasks?.length) throw new Error(`No coverage tasks selected for ${shard}`);
  const args = tasks.flatMap((task, index) => index ? [":::", task] : [task]);
  if (part) args.push("--", part.flag);
  return ["run", "--jobs", shard.startsWith("native-") ? "2" : "1", ...args];
}

function stageVitest(part, root, staging, complete) {
  transfer([part.blob, part.junit], root, staging, complete);
  // A blob can contain passing tests without coverage. Check each producer
  // before merging so another shard cannot mask a missing coverage map.
  if (complete && !hasOutput(join(root, "partial", part.name, "coverage/lcov.info"))) {
    throw new Error(`Missing coverage for ${part.name}`);
  }
}

function mergeVitest(suite, staging, task) {
  // Only replay the expected blobs. Vitest merges coverage maps before
  // generating LCOV, including code exercised by more than one runner.
  const directory = join(staging, "vitest", suite);
  const expected = parts(suite);
  if (expected.some(({ blob }) => !hasOutput(join(staging, blob))) ||
      readdirSync(directory).length !== expected.length) {
    throw new Error(`Incomplete or unexpected Vitest reports for ${suite}`);
  }
  execFileSync(process.env.SONAR_MISE_BIN, ["run", task, "--", `--mergeReports=${directory}`], {
    stdio: "inherit",
    env: { ...process.env, CODECOV_TEST_RESULTS: "true", SONAR_VITEST_OUTPUT: join(staging, taskProject(task)) },
  });
}

function restoreReports(groups, dependencies, staging, workspace, output, complete) {
  for (const suite of vitestSuites.keys()) {
    if (!groups.get(suite)?.length) continue;
    if (complete) mergeVitest(suite, staging, dependencies(`//:sonar:coverage:${suite}`)[0]);
    // Keep individual JUnit diagnostics if any coverage job failed.
    else groups.set(suite, parts(suite).map((item) => item.junit));
  }
  const restored = transfer([...groups.values()].flat(), staging, workspace, complete);
  appendFileSync(output, codecovInputs(restored));
  const lcov = restored.filter((path) => path.endsWith("/lcov.info"));
  appendFileSync(output, `lcov=${lcov.join(",")}\n`);
}

export function runReports([action, shard], environment) {
  const { RUNNER_TEMP, GITHUB_OUTPUT, GITHUB_WORKSPACE = ".", COMPLETE } = environment;
  if (action === "scanner") {
    checkGeneratedTrees(GITHUB_WORKSPACE);
    appendFileSync(GITHUB_OUTPUT, `args=${scannerArguments(environment)}\n`);
    return;
  }
  if (action === "plan") {
    writeOutputs(GITHUB_OUTPUT, plan(changedPaths(environment), environment.GITHUB_EVENT_NAME));
    return;
  }
  const selected = environment.COVERAGE_TASKS && JSON.parse(environment.COVERAGE_TASKS);
  const part = vitestParts.get(shard);
  if (action === "generate") {
    const env = part ? {
      ...process.env, CODECOV_TEST_RESULTS: "true",
      SONAR_VITEST_BLOB: join(RUNNER_TEMP, part.blob),
      SONAR_VITEST_OUTPUT: join(RUNNER_TEMP, "partial", part.name),
    } : process.env;
    execFileSync(process.env.SONAR_MISE_BIN, coverageCommand(shard, selected), { stdio: "inherit", env });
    return;
  }
  const complete = COMPLETE !== "false";
  const staging = join(RUNNER_TEMP, "reports");
  if (action === "stage" && part) {
    stageVitest(part, RUNNER_TEMP, staging, complete);
    return;
  }
  const dependencies = coverageDependencies();
  const groups = inventory(dependencies, selected);
  if (action === "stage" && groups.has(shard)) {
    transfer(groups.get(shard), GITHUB_WORKSPACE, staging, complete);
    return;
  }
  if (action !== "restore") throw new Error("Expected stage <shard> or restore");

  restoreReports(groups, dependencies, staging, GITHUB_WORKSPACE, GITHUB_OUTPUT, complete);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "await-coverage") await awaitCoverage(process.env);
  else runReports(process.argv.slice(2), process.env);
}
