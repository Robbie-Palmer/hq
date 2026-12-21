import {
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
import { codecovInputs, inventory, runReports, transfer } from "./sonar-reports.mjs";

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
  expect(jobs.shards.strategy.matrix.shard.toSorted()).toEqual(
    [...inventory().keys()].sort(),
  );
  expect(jobs.shards.strategy["fail-fast"]).toBe(false);
  expect(jobs.coverage.needs).toBe("shards");
  expect(jobs.scan.needs).toBe("coverage");
  expect(jobs.bundle.needs).toBe("coverage");
  expect(jobs.analysis.needs.toSorted()).toEqual(["bundle", "scan"]);
});

it("retains the scanner inputs and separate integration coverage", () => {
  const reports = [...inventory().values()].flat();
  const configured = readFileSync("sonar-project.properties", "utf8")
    .split("\n")
    .find((line) => line.startsWith("sonar.javascript.lcov.reportPaths="))
    ?.split("=")[1].split(",");
  const lcov = reports.filter((path) => path.endsWith("lcov.info"));
  expect(configured).toEqual(expect.arrayContaining(lcov));
  expect(reports).toEqual(
    expect.arrayContaining([
      "ui/coverage/lcov.info",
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
      ? ["//:sonar:coverage:ui", "//:sonar:coverage:node"]
      : ["//ui:test:coverage"];
  expect(() => inventory(overlapping)).toThrow("Duplicate report producer");
});

it("restores a successful UI artifact when other shards fail", () => {
  const root = temporaryDirectory();
  const environment = {
    RUNNER_TEMP: join(root, "runner"),
    GITHUB_WORKSPACE: join(root, "ui-job"),
    GITHUB_OUTPUT: join(root, "outputs"),
    COMPLETE: "true",
  };
  const junit = "ui/test-results/codecov.junit.xml";
  const lcov = "ui/coverage/lcov.info";
  for (const path of [junit, lcov]) {
    const file = join(environment.GITHUB_WORKSPACE, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, path);
  }
  runReports(["stage", "ui"], environment);
  const checkout = join(root, "scan-job");
  runReports(["restore"], {
    ...environment,
    GITHUB_WORKSPACE: checkout,
    COMPLETE: "false",
  });
  expect(readFileSync(join(checkout, junit), "utf8")).toBe(junit);
  expect(readFileSync(environment.GITHUB_OUTPUT, "utf8")).toBe(
    `junit=${junit}\ncoverage=${lcov}\n`,
  );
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
