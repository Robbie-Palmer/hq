import { defineConfig } from "vitest/config";

// Use the same repository-relative paths as UI coverage when packages share a filename.
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", ["lcovonly", { projectRoot: "../.." }]],
    },
  },
});
