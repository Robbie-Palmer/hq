import { statSync } from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

const coverageEnabled = process.env.UI_COVERAGE === "true";
const codecovTestResultsEnabled = process.env.CODECOV_TEST_RESULTS === "true";
const blob = process.env.SONAR_VITEST_BLOB;

// Spread large files from each project across runners. Local timing caches
// differ between runners, so only use inputs shared by every checkout.
export function selectCoverageShard<
  T extends { moduleId: string; project: { name: string } },
>(files: T[], shard: { index: number; count: number }) {
  return files
    .map((file) => ({ file, size: statSync(file.moduleId).size }))
    .sort(
      (a, b) =>
        a.file.project.name.localeCompare(b.file.project.name) ||
        b.size - a.size ||
        a.file.moduleId.localeCompare(b.file.moduleId),
    )
    .filter((_, i) => i % shard.count === shard.index - 1)
    .map(({ file }) => file);
}

class CoverageSequencer extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { shard } = this.ctx.config;
    return shard ? selectCoverageShard(files, shard) : files;
  }
}

const prefix = coverageEnabled ? "ui/" : "";
const financeCoverage = process.env.FINANCE_COVERAGE === "true";
const reportRoot =
  process.env.SONAR_VITEST_OUTPUT ??
  path.resolve(__dirname, financeCoverage ? "personal-finance-app" : ".");
const financeTests = `${prefix}personal-finance-app/tests/**/*.{test,spec}.{ts,tsx}`;
const financeIntegration = `${prefix}personal-finance-app/tests/integration/**/*.test.ts`;
const financeDomain = `${prefix}personal-finance-app/tests/domain/**/*.test.ts`;
const integration = `${prefix}tests/integration/**/*.{test,spec}.{ts,tsx}`;
const browser = {
  environment: "jsdom",
  setupFiles: [path.resolve(__dirname, "tests/setup.ts")],
};

export default defineConfig({
  root: coverageEnabled ? path.resolve(__dirname, "..") : undefined,
  plugins: [react()],
  test: {
    ...(blob
      ? { sequence: { sequencer: CoverageSequencer }, outputFile: { blob } }
      : {}),
    exclude: [...configDefaults.exclude, "e2e/**"],
    ...(codecovTestResultsEnabled
      ? {
          reporters: [
            "default",
            ...(blob ? ["blob" as const] : []),
            [
              "junit",
              {
                classnameTemplate: "{filepath}",
                outputFile: path.join(
                  reportRoot,
                  "test-results/codecov.junit.xml",
                ),
                suiteName: financeCoverage
                  ? "The Long Sum unit tests"
                  : "UI unit tests",
              },
            ],
          ],
        }
      : {}),
    coverage: {
      provider: "v8",
      reporter: ["text", ["lcovonly", { projectRoot: ".." }]],
      reportsDirectory: path.join(reportRoot, "coverage"),
    },
    projects: [
      {
        extends: true,
        test: {
          name: "unit-finance-domain",
          environment: "node",
          include: [financeDomain],
        },
      },
      {
        extends: true,
        test: {
          ...browser,
          name: "unit-finance-browser",
          include: [financeTests],
          exclude: [financeDomain, financeIntegration],
        },
      },
      {
        extends: true,
        test: {
          ...browser,
          name: "unit-browser",
          exclude: ["personal-finance-app/**", integration, "e2e/**"],
          ...(coverageEnabled
            ? {
                include: [
                  "ui/app/_projects/**/tests/**/*.{test,spec}.{ts,tsx}",
                  "ui/tests/**/*.{test,spec}.{ts,tsx}",
                ],
              }
            : {}),
        },
      },
      {
        extends: true,
        test: {
          ...browser,
          name: "integration",
          include: [integration],
        },
      },
      {
        extends: true,
        test: {
          ...browser,
          name: "finance-integration",
          include: [financeIntegration],
        },
      },
    ],
    globals: true,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./"),
    },
  },
});
