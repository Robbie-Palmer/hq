import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  test: {
    include: ["tests/**/*.test.ts"],
    maxWorkers: 2,
    exclude: mode === "coverage" ? [] : ["tests/**/*.integration.test.ts"],
    coverage: {
      include: ["src/**/*.ts", "scripts/**/*.ts", "scripts/**/*.mjs"],
      provider: "v8",
      reporter: ["text", ["lcovonly", { projectRoot: "../.." }]],
      reportsDirectory: "coverage",
    },
  },
}));
