import { defineConfig, devices } from "@playwright/test";

const port = 8796;
const database = process.env.WEDDING_TEST_DATABASE === "1";

export default defineConfig({
  testDir: "./e2e/wedding-planner",
  failOnFlakyTests: Boolean(process.env.CI),
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["html", { open: "never" }]] : "list",
  outputDir: "test-results/wedding-planner",
  testIgnore: database ? [] : ["**/database.spec.ts"],
  webServer: [
    {
      command: `pnpm exec serve out --listen tcp://127.0.0.1:${port} --no-clipboard --no-port-switching --no-request-logging`,
      url: `http://127.0.0.1:${port}/wedding-planner/readiness`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    ...(database
      ? [
          {
            command: "mise //workers/wedding-planner-api:test:browser:worker",
            url: "http://127.0.0.1:8797/health",
            reuseExistingServer: false,
            timeout: 45000,
          },
        ]
      : []),
  ],
  use: {
    ...devices["Desktop Chrome"],
    actionTimeout: 10_000,
    baseURL: `http://127.0.0.1:${port}`,
    navigationTimeout: 20_000,
    screenshot: "only-on-failure",
    trace: process.env.CI ? "on-first-retry" : "retain-on-failure",
  },
});
