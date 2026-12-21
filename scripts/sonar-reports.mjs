import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

function dependencies(task) {
  const executable = process.env.SONAR_MISE_BIN;
  if (!executable || !isAbsolute(executable)) {
    throw new Error("Expected an absolute path to the running mise executable");
  }
  return JSON.parse(
    execFileSync(executable, ["tasks", "info", task, "--json"], { encoding: "utf8" }),
  ).depends;
}

// Derive the artifact contract from the same groups that run the tests.
// Each entry is relative to the checkout, including the compiler's headers.
function reportPaths(shard, tasks) {
  return tasks.flatMap((task) => {
    const project = task.match(/^\/\/([a-z0-9/-]+):/)?.[1];
    if (!project) throw new Error(`Invalid task ${task}`);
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
    if (shard === "ui") return [`${project}/coverage/lcov.info`, junit];
    const directory =
      task === "//workers/recipe-api:test:integration:coverage"
        ? "coverage-integration"
        : "coverage";
    return [`${project}/${directory}/lcov.info`];
  });
}

export function inventory(getDependencies = dependencies) {
  const groups = new Map();
  const seen = new Set();
  for (const group of getDependencies("//:sonar:coverage")) {
    const shard = group.split(":").at(-1);
    if (!["native", "node", "ui"].includes(shard) || groups.has(shard)) {
      throw new Error(`Invalid coverage group ${group}`);
    }
    const paths = reportPaths(shard, getDependencies(group));
    for (const path of paths) {
      if (seen.has(path)) throw new Error(`Duplicate report producer for ${path}`);
      seen.add(path);
    }
    groups.set(shard, paths);
  }
  return groups;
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

export function runReports([action, shard], environment) {
  const { RUNNER_TEMP, GITHUB_OUTPUT, GITHUB_WORKSPACE = ".", COMPLETE } = environment;
  const groups = inventory();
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runReports(process.argv.slice(2), process.env);
}
