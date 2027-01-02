import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // PGlite and workerd each start an isolated runtime per file.
    maxWorkers: 2,
    include: ["tests/**/*.integration.test.ts"],
  },
});
