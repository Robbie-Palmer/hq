import path from "node:path";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

const coverageEnabled = process.env.UI_COVERAGE === "true";
const codecovTestResultsEnabled = process.env.CODECOV_TEST_RESULTS === "true";

const prefix = coverageEnabled ? "ui/" : "";
const financeDomain = `${prefix}app/_projects/personal-finance-app/tests/domain/**/*.test.ts`;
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
                  "test-results/codecov.junit.xml",
                ),
                suiteName: "UI unit tests",
              },
            ],
          ],
        }
      : {}),
    coverage: {
      provider: "v8",
      reporter: ["text", ["lcovonly", { projectRoot: ".." }]],
      reportsDirectory: path.resolve(__dirname, "coverage"),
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
          name: "unit-browser",
          exclude: [financeDomain, integration],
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
        test: { ...browser, name: "integration", include: [integration] },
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
