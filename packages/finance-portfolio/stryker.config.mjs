/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
export default {
  plugins: ["@stryker-mutator/vitest-runner"],
  mutate: ["src/ledger.ts", "src/householdLedger.ts"],
  testRunner: "vitest",
  reporters: ["clear-text", "json", "html"],
  clearTextReporter: { reportMutants: true, reportTests: false },
  concurrency: 4,
  thresholds: { high: 90, low: 80, break: 90 },
  tempDirName: "../../.stryker-tmp",
  cleanTempDir: "always",
};
