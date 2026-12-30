import { defineConfig } from "vitest/config";
import unit from "./vitest.config";

// The disposable database allows a single coverage run across both suites.
export default defineConfig({
  test: {
    ...unit.test,
    exclude: [],
    fileParallelism: false,
  },
});
