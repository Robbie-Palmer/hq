import { defineConfig } from "@playwright/test";

const baseURL = "http://127.0.0.1:8796";

export default defineConfig({
  testDir: "./e2e",
  forbidOnly: Boolean(process.env.CI),
  outputDir: "test-results/finance",
  webServer: {
    command: "pnpm exec serve out --listen tcp://127.0.0.1:8796",
    url: `${baseURL}/assettracker`,
  },
  use: { baseURL, trace: "retain-on-failure" },
});
