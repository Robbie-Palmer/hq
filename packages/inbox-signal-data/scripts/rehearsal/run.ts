import { currentEnvelopeVersion } from "../../src/object-storage";
import { remoteCredentials } from "./dvc";
import { rehearse, type InventoryCheck } from "./lifecycle";
import { check, cloud, local, RehearsalError } from "./stores";

const mode = process.argv[2];
try {
  check(
    process.argv.length === 3 &&
      (mode === "cloud" || mode === "local" || mode === "cloud-dvc" || mode === "deployed"),
    "rehearsal mode",
  );
  const remote = mode === "cloud-dvc" || mode === "deployed" ? remoteCredentials() : undefined;
  const operation = crypto.randomUUID();
  let verifyDeployment: (() => Promise<void>) | undefined;
  const capture: InventoryCheck = async (inventory) => {
    const { deployed } = await import("../production/deployed");
    verifyDeployment = await deployed(inventory);
  };
  let schema: string | undefined;
  await (mode === "local" ? local : cloud)(async (env) => {
    schema = await rehearse(env, operation, remote, mode === "deployed" ? capture : undefined);
  });
  check(schema, "missing schema");
  if (mode === "deployed") {
    // No schedule or signing until the database, sample remote and caches have
    // verified cleanup. Do not hold an idle SQL session open across Cron slots.
    check(verifyDeployment, "missing inventory");
    console.error("Isolated archive verification and cleanup passed");
    await verifyDeployment();
  }
  console.log(
    JSON.stringify({
      operation,
      completedAt: new Date().toISOString(),
      mode,
      synthetic: "passed",
      schema,
      envelope: currentEnvelopeVersion,
      productionControls: "unverified",
      privateIngestionAllowed: false,
    }),
  );
} catch (error) {
  // Never print provider errors, SQL, credentials, object keys or fixture data.
  console.error(
    "Rehearsal failed",
    error instanceof RehearsalError ? error.message : "store operation",
  );
  process.exitCode = 1;
}
