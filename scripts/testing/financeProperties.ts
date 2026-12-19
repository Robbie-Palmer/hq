// All three packages use the same seed and replay controls. A larger sample
// without an explicit seed explores a fresh set of cases.
const { FC_SEED, FC_PATH, FC_RUNS } = (globalThis as typeof globalThis & {
  process: { env: Record<string, string | undefined> };
}).process.env;
const defaultSeed = FC_RUNS ? undefined : 20261215;
export const parameters = {
  seed: FC_SEED ? Number(FC_SEED) : defaultSeed,
  path: FC_PATH,
  numRuns: Number(FC_RUNS ?? 100),
};
if (!Number.isSafeInteger(parameters.numRuns) || parameters.numRuns < 1 ||
    (parameters.seed != null && !Number.isSafeInteger(parameters.seed)))
  throw new RangeError("Use integer FC_SEED and positive integer FC_RUNS");
