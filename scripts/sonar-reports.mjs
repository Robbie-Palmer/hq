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
import { pathToFileURL } from "node:url";
import { affectedProjects, changedPaths, taskProject, uiScope } from "./affected-projects.mjs";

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
    if (shard === "native") return [`${project}/coverage.xml`, junit];
    if (shard === "ui" || shard === "finance") return [`${project}/coverage/lcov.info`, junit];
    const directory =
      task === "//workers/recipe-api:test:integration:coverage"
        ? "coverage-integration"
        : "coverage";
    return [`${project}/${directory}/lcov.info`];
  });
}

function coverageGroups(getDependencies = coverageDependencies()) {
  const groups = new Map();
  // Keep the local Node aggregate, but give each child its own CI workspace
  // so concurrent pnpm installs cannot modify another suite's dependencies.
  const shards = getDependencies("//:sonar:coverage").flatMap((group) =>
    group === "//:sonar:coverage:node" ? getDependencies(group) : [group],
  );
  for (const group of shards) {
    const shard = group.split(":").at(-1);
    if (!["native", "node-unit", "node-db", "ui", "finance"].includes(shard) || groups.has(shard)) {
      throw new Error(`Invalid coverage group ${group}`);
    }
    groups.set(shard, getDependencies(group));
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
    if (selected.length) shards.push(shard);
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

export function scannerArguments({ LCOV, CPP, PROJECT_VERSION, PROFILE_JASMIN, GITHUB_WORKSPACE }) {
  const args = [];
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
  const tasks = coverageGroups().get(shard)?.filter((task) => selected?.includes(task));
  if (!tasks?.length) throw new Error(`No coverage tasks selected for ${shard}`);
  const args = tasks.flatMap((task, index) => index ? [":::", task] : [task]);
  return ["run", "--jobs", shard === "native" ? "2" : "1", ...args];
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
  if (action === "generate") {
    execFileSync(process.env.SONAR_MISE_BIN, coverageCommand(shard, selected), { stdio: "inherit" });
    return;
  }
  const groups = inventory(undefined, selected);
  const complete = COMPLETE !== "false";
  const staging = join(RUNNER_TEMP, "reports");
  if (action === "stage" && groups.has(shard)) {
    transfer(groups.get(shard), GITHUB_WORKSPACE, staging, complete);
    return;
  }
  if (action !== "restore") throw new Error("Expected stage <shard> or restore");

  const paths = [...groups.values()].flat();
  const restored = transfer(paths, staging, GITHUB_WORKSPACE, complete);
  appendFileSync(GITHUB_OUTPUT, codecovInputs(restored));
  const lcov = restored.filter((path) => path.endsWith("/lcov.info"));
  appendFileSync(GITHUB_OUTPUT, `lcov=${lcov.join(",")}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runReports(process.argv.slice(2), process.env);
}
