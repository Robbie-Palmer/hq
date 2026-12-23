import path from "node:path";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

const coverageEnabled = process.env.UI_COVERAGE === "true";
const codecovTestResultsEnabled = process.env.CODECOV_TEST_RESULTS === "true";

const prefix = coverageEnabled ? "ui/" : "";
const financeCoverage = process.env.FINANCE_COVERAGE === "true";
const reportRoot = financeCoverage ? "personal-finance-app" : ".";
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
    exclude: [...configDefaults.exclude, "e2e/**"],
    ...(codecovTestResultsEnabled
      ? {
          reporters: [
            "default",
            [
              "junit",
              {
                classnameTemplate: "{filepath}",
                outputFile: path.resolve(
                  __dirname,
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
      reportsDirectory: path.resolve(__dirname, reportRoot, "coverage"),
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
