import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { parseAllDocuments } from "yaml";

interface KubernetesResource {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
  };
  [key: string]: unknown;
}

interface FluxSchemaReport {
  report: {
    summary: {
      total: number;
      valid: number;
      invalid: number;
      skipped: number;
    };
    results: Array<{
      status: string;
      reason?: string;
      violations?: Array<{ message: string; path?: string }>;
    }>;
  };
}

const homelabDirectory = fileURLToPath(new URL("..", import.meta.url));
const overlays = {
  home: "../kubernetes/overlays/home",
  remote: "../kubernetes/overlays/remote-development",
  vector: "../kubernetes/overlays/vector-development",
} as const;
const renderedOverlays = new Map<string, string>();

test("the Vector root filesystem and initrd support project quotas", () => {
  const diskConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/disk-config.nix", import.meta.url),
    "utf8",
  );
  const hardwareConfig = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/hardware-configuration.nix",
      import.meta.url,
    ),
    "utf8",
  );
  const quotaScript = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/apply-project-quotas.bash",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(diskConfig.includes('"project,quota"'));
  assert.ok(diskConfig.includes('"quotatype=prjquota"'));
  assert.ok(diskConfig.includes('"prjquota"'));
  assert.ok(hardwareConfig.includes('boot.initrd.kernelModules = [ "quota_v2" ]'));
  assert.ok(
    quotaScript.includes(
      'quota_status="$(quotaon --project --print-state / 2>&1 || true)"',
    ),
  );
});

test("Vector exposes a bounded tailnet-only Attic cache with local-build fallback", () => {
  const vectorHost = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );
  const remoteHost = readFileSync(
    new URL("../../nix/hosts/remote-development/default.nix", import.meta.url),
    "utf8",
  );
  const lifecycle = readFileSync(
    new URL("../../nix/modules/host-lifecycle.nix", import.meta.url),
    "utf8",
  );
  const quotaScript = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/apply-project-quotas.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const atticQuotaScript = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/apply-attic-project-quota.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const serveScript = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-tailscale-serve.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const secretInstaller = readFileSync(
    new URL("../scripts/install-vector-attic-secret.sh", import.meta.url),
    "utf8",
  );
  const cacheInitializer = readFileSync(
    new URL("../scripts/initialize-vector-attic-cache.sh", import.meta.url),
    "utf8",
  );
  const vectorRunbook = readFileSync(
    new URL("../docs/vector-development.md", import.meta.url),
    "utf8",
  );
  const vectorHealth = readFileSync(
    new URL("../scripts/vector-development-health.sh", import.meta.url),
    "utf8",
  );

  const cacheUrl =
    "https://vector-development.tailaa0e46.ts.net:8443/homelab";
  const publicKey =
    "homelab:3R+xNnNwYwQydO6lruvsqTcbF59LBu1pJAmiXZKuSBs=";
  assert.ok(
    vectorHost.includes(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Assert the literal Nix interpolation in the source.
      'url = "https://${atticTailnetHost}:${toString atticTailnetPort}/homelab"',
    ),
  );
  assert.ok(
    remoteHost
      .split("\n")
      .some((line) => line.trim() === `url = "${cacheUrl}";`),
  );
  assert.ok(vectorHost.includes(publicKey));
  assert.ok(remoteHost.includes(publicKey));
  assert.ok(vectorHost.includes("package = stablePkgs.attic-server"));
  assert.ok(vectorHost.includes('listen = "127.0.0.1:8080"'));
  assert.ok(vectorHost.includes('atticBlockHardLimit = "100G"'));
  assert.ok(vectorHost.includes('projectQuotaLayoutVersion = "2"'));
  assert.ok(
    atticQuotaScript.includes(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Assert the literal shell interpolation in the source.
      'find "${VECTOR_ATTIC_DATA_PATH}" -xdev -type d -exec chattr +P {} +',
    ),
  );
  assert.ok(atticQuotaScript.includes("!attic_found"));
  assert.ok(!quotaScript.includes("VECTOR_ATTIC"));
  const k3sService = vectorHost.match(
    /systemd\.services\.k3s = \{([\s\S]*?)\n  \};/,
  )?.[1];
  assert.ok(k3sService);
  assert.ok(!k3sService.includes("attic"));
  assert.ok(
    serveScript.includes(
      "tailscale serve --bg --https=8443 http://127.0.0.1:8080",
    ),
  );
  assert.ok(
    serveScript.indexOf("--https=8443") > serveScript.lastIndexOf("done"),
  );
  assert.ok(lifecycle.includes("connect-timeout = 3"));
  assert.ok(lifecycle.includes("download-attempts = 1"));
  assert.ok(lifecycle.includes("fallback = true"));

  assert.ok(secretInstaller.includes("test ! -L"));
  assert.ok(secretInstaller.includes("root:root"));
  assert.ok(secretInstaller.includes("chmod 0600"));
  assert.ok(
    secretInstaller.includes(
      'ln -- \\"\\${secret_tmp}\\" /etc/secrets/atticd.env',
    ),
  );
  assert.ok(
    !secretInstaller.includes(
      'mv -fT -- \\"\\${secret_tmp}\\" /etc/secrets/atticd.env',
    ),
  );
  assert.ok(secretInstaller.includes("Refusing to replace an existing invalid Attic secret"));
  assert.doesNotMatch(secretInstaller, /doppler|ATTIC_TOKEN=/);
  assert.ok(cacheInitializer.includes("--validity 10m"));
  assert.ok(cacheInitializer.includes("--validity 1y"));
  assert.ok(cacheInitializer.includes("--retention-period \"3 months\""));
  assert.ok(
    cacheInitializer.includes(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Assert the literal shell interpolation in the source.
      'token-file = "${root_config}/attic/vector.token"',
    ),
  );
  assert.ok(!cacheInitializer.includes("attic login"));
  assert.ok(
    cacheInitializer.includes("fi\n\nwriter_token=$("),
    "the initializer must rotate the writer token even when public cache metadata is readable",
  );
  assert.ok(!vectorRunbook.includes("attic login"));
  assert.ok(vectorRunbook.includes('token-file = "$attic_config_dir/vector.token"'));
  assert.ok(cacheInitializer.includes("Attic cache public key mismatch"));
  assert.ok(cacheInitializer.includes(publicKey));
  assert.ok(
    vectorHealth
      .split("\n")
      .some(
        (line) => line.trim() === `${cacheUrl}/nix-cache-info \\`,
      ),
  );
  assert.ok(
    cacheInitializer.includes(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Assert the literal shell interpolation in the source.
      'chmod 0600 "${writer_token_tmp}" "${writer_config_tmp}"',
    ),
  );
});

test("Vector exposes a read-only tailnet RomM catalog with isolated state", () => {
  const resources = parseResources(overlays.vector);
  const vectorHost = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );
  const quotaScript = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/apply-romm-project-quota.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const serveScript = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-tailscale-serve.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const bootstrap = readFileSync(
    new URL("../scripts/bootstrap-vector-gaming-secrets.sh", import.meta.url),
    "utf8",
  );
  const health = readFileSync(
    new URL("../scripts/vector-development-health.sh", import.meta.url),
    "utf8",
  );
  const runbook = readFileSync(
    new URL("../docs/vector-development.md", import.meta.url),
    "utf8",
  );

  resource(resources, "Namespace", "gaming");
  const romm = resource(resources, "Deployment", "romm", "gaming");
  resource(resources, "StatefulSet", "romm-db", "gaming");
  const service = resource(resources, "Service", "romm", "gaming");
  const secret = resource(resources, "DopplerSecret", "romm", "gaming");
  const webPolicy = resource(
    resources,
    "NetworkPolicy",
    "romm-web",
    "gaming",
  );
  const stateVolume = resource(
    resources,
    "PersistentVolume",
    "romm-state-vector-development",
  );
  const stateClaim = resource(
    resources,
    "PersistentVolumeClaim",
    "romm-state",
    "gaming",
  );
  const libraryVolume = resource(
    resources,
    "PersistentVolume",
    "romm-library-vector-development",
  );
  const libraryClaim = resource(
    resources,
    "PersistentVolumeClaim",
    "romm-library",
    "gaming",
  );

  assert.equal(valueAt(service, ["spec", "type"]), "ClusterIP");
  assert.equal(valueAt(service, ["spec", "clusterIP"]), "10.43.80.80");
  assert.equal(valueAt(stateVolume, ["spec", "capacity", "storage"]), "100Gi");
  assert.equal(
    valueAt(stateClaim, ["spec", "resources", "requests", "storage"]),
    "100Gi",
  );
  assert.deepEqual(valueAt(stateClaim, ["spec", "accessModes"]), [
    "ReadWriteOnce",
  ]);
  assert.equal(
    valueAt(libraryVolume, ["spec", "capacity", "storage"]),
    "10Ti",
  );
  assert.deepEqual(valueAt(libraryVolume, ["spec", "accessModes"]), [
    "ReadWriteOnce",
  ]);
  assert.equal(
    valueAt(libraryClaim, ["spec", "resources", "requests", "storage"]),
    "10Ti",
  );
  assert.deepEqual(valueAt(libraryClaim, ["spec", "accessModes"]), [
    "ReadWriteOnce",
  ]);
  assert.deepEqual(valueAt(webPolicy, ["spec", "podSelector", "matchLabels"]), {
    "app.kubernetes.io/component": "web",
    "app.kubernetes.io/name": "romm",
  });
  assert.deepEqual(valueAt(webPolicy, ["spec", "policyTypes"]), ["Ingress"]);
  assert.deepEqual(valueAt(webPolicy, ["spec", "ingress"]), []);

  const mounts = valueAt(romm, [
    "spec",
    "template",
    "spec",
    "containers",
    0,
    "volumeMounts",
  ]);
  assert.ok(Array.isArray(mounts));
  const libraryMount = mounts.find(
    (mount) =>
      typeof mount === "object" &&
      mount !== null &&
      "name" in mount &&
      mount.name === "library",
  );
  assert.ok(libraryMount);
  assert.equal(valueAt(libraryMount, ["readOnly"]), true);
  assert.equal(
    valueAt(romm, [
      "spec",
      "template",
      "spec",
      "volumes",
      1,
      "persistentVolumeClaim",
      "readOnly",
    ]),
    true,
  );

  assert.equal(valueAt(secret, ["spec", "project"]), "gaming");
  assert.equal(valueAt(secret, ["spec", "config"]), "prd");
  assert.deepEqual(valueAt(secret, ["spec", "secrets"]), [
    "ROMM_AUTH_SECRET_KEY",
    "ROMM_DB_PASSWORD",
    "ROMM_DB_ROOT_PASSWORD",
  ]);

  const gamingResources = resources.filter(
    ({ metadata }) => metadata.namespace === "gaming",
  );
  assert.equal(
    gamingResources.some(({ kind }) =>
      ["Ingress", "Gateway", "HTTPRoute"].includes(kind),
    ),
    false,
  );
  assert.ok(vectorHost.includes('rommBlockHardLimit = "20G"'));
  assert.ok(vectorHost.includes('rommProjectId = "3003"'));
  assert.ok(
    vectorHost.includes("systemd.services.vector-development-romm-project-quota"),
  );
  const k3sService = vectorHost.match(
    /systemd\.services\.k3s = \{([\s\S]*?)\n {2}\};/,
  )?.[1];
  assert.ok(k3sService);
  assert.ok(!k3sService.includes("romm"));
  assert.ok(
    quotaScript.includes(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Assert the literal shell interpolation in the source.
      'find "${VECTOR_ROMM_DATA_PATH}" -xdev -type d -exec chattr +P {} +',
    ),
  );
  assert.ok(quotaScript.includes("!romm_found"));

  assert.ok(
    serveScript.includes(
      "tailscale serve --bg --https=8080 http://10.43.80.80:8080",
    ),
  );
  assert.ok(
    serveScript.includes(
      "Tailscale Serve terminates HTTPS before this same-host, ClusterIP-only hop.",
    ),
  );
  assert.ok(
    serveScript.indexOf("--https=8080") > serveScript.indexOf("--https=8443"),
  );
  assert.match(bootstrap, /^project=gaming$/m);
  assert.match(bootstrap, /^config=prd$/m);
  assert.ok(bootstrap.includes("--only-names"));
  assert.ok(!bootstrap.includes("prd_vector_development"));
  assert.ok(health.includes("rollout status deployment/romm"));
  const healthLines = health.split("\n").map((line) => line.trim());
  const rommEndpointLine = healthLines.indexOf(
    "https://vector-development.tailaa0e46.ts.net:8080/ >/dev/null",
  );
  assert.ok(rommEndpointLine > 0);
  assert.equal(
    healthLines[rommEndpointLine - 1],
    "curl --connect-timeout 3 --max-time 10 --fail --silent --show-error \\",
  );
  assert.ok(runbook.includes("Mac mini's 10 TB media drive"));
  assert.ok(runbook.includes("independent `gaming/prd`"));
});

test("Serve health accepts the private Netdata route and rejects unexpected routes", () => {
  const healthCheck = readFileSync(
    new URL("../scripts/remote-development-health.sh", import.meta.url),
    "utf8",
  );
  const filter = healthCheck.match(
    /tailscale serve status --json\s*\\\s*\| jq -e '([\s\S]*?)'/,
  )?.[1];
  assert.ok(filter, "the live health check must contain a Serve filter");
  const workspacePorts = ["443", "3000", "3001", "3002", "3003", "3004"];
  const base = {
    TCP: Object.fromEntries(workspacePorts.map((port) => [port, { HTTPS: true }])),
    Web: {},
  };
  const netdata = {
    TCP: { ...base.TCP, "19999": { HTTPS: true } },
    Web: {
      "remote-development.example.ts.net:19999": {
        Handlers: { "/": { Proxy: "http://127.0.0.1:19999" } },
      },
    },
  };
  const cases = [
    { name: "workspace only", config: base, expected: true },
    { name: "private Netdata", config: netdata, expected: true },
    {
      name: "retired pilot",
      config: { ...netdata, TCP: { ...netdata.TCP, "8443": { HTTPS: true } } },
      expected: false,
    },
    {
      name: "missing workspace port",
      config: { ...base, TCP: { ...base.TCP, "3004": undefined } },
      expected: false,
    },
    {
      name: "missing Netdata proxy",
      config: { ...netdata, Web: {} },
      expected: false,
    },
    {
      name: "non-HTTPS Netdata",
      config: { ...netdata, TCP: { ...netdata.TCP, "19999": { HTTPS: false } } },
      expected: false,
    },
    {
      name: "unexpected Netdata proxy",
      config: {
        ...netdata,
        Web: {
          "remote-development.example.ts.net:19999": {
            Handlers: { "/": { Proxy: "http://192.0.2.1:19999" } },
          },
        },
      },
      expected: false,
    },
  ];
  for (const { name, config, expected } of cases) {
    const result: SpawnSyncReturns<string> = spawnSync("jq", ["-e", filter], {
      encoding: "utf8",
      input: JSON.stringify(config),
      timeout: 5000,
    });
    assert.equal(result.error, undefined, name);
    assert.equal(result.status === 0, expected, `${name}: ${result.stderr}`);
  }
});

function run(
  command: string,
  args: readonly string[],
  input?: string,
  environment?: NodeJS.ProcessEnv,
): { stdout: string; stderr: string } {
  const result = spawnSync(command, args, {
    cwd: homelabDirectory,
    encoding: "utf8",
    env: environment,
    input,
    timeout: 30_000,
  });

  assert.equal(
    result.status,
    0,
    `${command} ${args.join(" ")} failed\n${result.error?.message || result.stderr || result.stdout}`,
  );
  return { stdout: result.stdout, stderr: result.stderr };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMilliseconds = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "timed out waiting for the expected process state");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMilliseconds: number,
): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error("timed out waiting for the process to exit")),
          timeoutMilliseconds,
        );
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

test("the agent coordinator enforces the pilot budget and skips documentation", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "agent-coordinator-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const stateDirectory = join(temporaryDirectory, "state");
  const worktree = join(temporaryDirectory, "worktree");
  const graphPath = join(temporaryDirectory, "graph.json");
  const launchesPath = join(temporaryDirectory, "launches.jsonl");
  const contextRetryPath = join(temporaryDirectory, "context-retried");
  const memoryCurrentPath = join(temporaryDirectory, "memory.current");
  const memoryMaxPath = join(temporaryDirectory, "memory.max");
  const memoryPressurePath = join(temporaryDirectory, "memory.pressure");
  const ioPressurePath = join(temporaryDirectory, "io.pressure");
  const coordinator = fileURLToPath(
    new URL("../../nix/scripts/work-graph-agent-coordinator.sh", import.meta.url),
  );
  const tickets = Array.from({ length: 12 }, (_, index) => ({
    id: `ticket-${String(index + 1).padStart(2, "0")}`,
    title: `Ticket ${index + 1}`,
    stage: "ready",
    expedited: false,
  }));
  const ticketAt = (index: number) => {
    const ticket = tickets[index];
    assert.ok(ticket);
    return ticket;
  };
  ticketAt(1).title = "Publish ideas for sampling bias";

  try {
    mkdirSync(binDirectory, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(graphPath, `${JSON.stringify({ items: tickets })}\n`);
    writeFileSync(memoryCurrentPath, "80\n");
    writeFileSync(memoryMaxPath, "100\n");
    writeFileSync(memoryPressurePath, "full avg10=0.00 avg60=0.00 avg300=0.00 total=0\n");
    writeFileSync(ioPressurePath, "full avg10=0.00 avg60=0.00 avg300=0.00 total=0\n");
    writeFileSync(
      join(binDirectory, "mise"),
      `#!/usr/bin/env bash
set -euo pipefail
test "$1" = exec
test "$2" = --
tool=$3
shift 3
if [ "$tool" = work-graph ]; then
  command=$1
  shift
  case "$command" in
    queue)
      jq . "$FAKE_GRAPH_FILE"
      ;;
    ready)
      jq '{items: [.items[] | select(.stage == "ready")]}' "$FAKE_GRAPH_FILE"
      ;;
    show)
      jq --arg id "$1" -e '.items[] | select(.id == $id)' "$FAKE_GRAPH_FILE"
      ;;
    context)
      test "$1" = show
      if [ "$2" = ticket-01 ] && [ ! -e "$FAKE_CONTEXT_RETRY_FILE" ]; then
        touch "$FAKE_CONTEXT_RETRY_FILE"
        exit 0
      fi
      jq -n '{items: [{kind: "brief", content: "Do the work."}]}'
      ;;
    *)
      exit 2
      ;;
  esac
elif [ "$tool" = pnpm ]; then
  if [ "\${T3_WORK_GRAPH_CLASSIFY_ONLY:-false}" = true ]; then
    jq '{documentationTicketIds: [.[] | select(.title == "Publish ideas for sampling bias") | .id]}' \
      <<<"$T3_WORK_GRAPH_TICKETS"
  else
    ticket_id=$(jq -r '.ticket.id' <<<"$T3_WORK_GRAPH_SELECTION")
    printf '%s\\n' "$ticket_id" >>"$FAKE_LAUNCHES_FILE"
    jq -n --arg ticket_id "$ticket_id" '{threadId: ("thread-" + $ticket_id)}'
  fi
else
  exit 2
fi
`,
    );
    writeFileSync(
      join(binDirectory, "t3"),
      "#!/usr/bin/env bash\nprintf 'test-access-token\\n'\n",
    );
    writeFileSync(join(binDirectory, "pnpm"), "#!/usr/bin/env bash\nexit 2\n");
    for (const command of ["mise", "t3", "pnpm"]) {
      chmodSync(join(binDirectory, command), 0o755);
    }

    const environment = {
      ...process.env,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      FAKE_GRAPH_FILE: graphPath,
      FAKE_LAUNCHES_FILE: launchesPath,
      FAKE_CONTEXT_RETRY_FILE: contextRetryPath,
      T3_WORK_GRAPH_BASE_BRANCH: "main",
      T3_WORK_GRAPH_ORIGIN: "http://127.0.0.1:3773",
      WORK_GRAPH_COORDINATOR_MAX_TICKETS: "3",
      WORK_GRAPH_COORDINATOR_MAX_TOTAL_ADMISSIONS: "4",
      WORK_GRAPH_COORDINATOR_MAX_LAUNCHES_PER_CYCLE: "1",
      WORK_GRAPH_COORDINATOR_EXCLUDE_DOCUMENTATION: "true",
      WORK_GRAPH_COORDINATOR_MEMORY_CURRENT_FILE: memoryCurrentPath,
      WORK_GRAPH_COORDINATOR_MEMORY_MAX_FILE: memoryMaxPath,
      WORK_GRAPH_COORDINATOR_MEMORY_PRESSURE_FILE: memoryPressurePath,
      WORK_GRAPH_COORDINATOR_IO_PRESSURE_FILE: ioPressurePath,
      WORK_GRAPH_COORDINATOR_PROJECT_ROOT: "/test/project",
      WORK_GRAPH_COORDINATOR_RELAUNCH_AFTER_SECONDS: "3600",
      WORK_GRAPH_COORDINATOR_RUN_ONCE: "true",
      WORK_GRAPH_COORDINATOR_SKIP_BOOTSTRAP: "true",
      WORK_GRAPH_COORDINATOR_SKIP_PROVIDER_REFRESH: "true",
      WORK_GRAPH_COORDINATOR_STATE_DIRECTORY: stateDirectory,
      WORK_GRAPH_COORDINATOR_WORKTREE: worktree,
    };

    run("bash", [coordinator], undefined, environment);
    const pressuredHealth = JSON.parse(
      readFileSync(join(stateDirectory, "health.json"), "utf8"),
    ) as { admission: { open: boolean; reason: string }; trackedCount: number };
    assert.equal(pressuredHealth.trackedCount, 0);
    assert.equal(pressuredHealth.admission.open, false);
    assert.equal(pressuredHealth.admission.reason, "memory_usage");

    writeFileSync(memoryCurrentPath, "50\n");
    for (let cycle = 0; cycle < 3; cycle += 1) {
      run("bash", [coordinator], undefined, environment);
    }
    const firstState = JSON.parse(
      readFileSync(join(stateDirectory, "state.json"), "utf8"),
    ) as { tickets: Record<string, unknown>; totalAdmissions: number };
    assert.equal(Object.keys(firstState.tickets).length, 3);
    assert.equal(firstState.totalAdmissions, 3);
    assert.equal(firstState.tickets["ticket-02"], undefined);
    assert.equal(
      readFileSync(launchesPath, "utf8").trim().split("\n").length,
      3,
    );
    assert.equal(readFileSync(contextRetryPath, "utf8"), "");

    ticketAt(0).stage = "released";
    ticketAt(2).stage = "needs_attention";
    writeFileSync(graphPath, `${JSON.stringify({ items: tickets })}\n`);
    run("bash", [coordinator], undefined, environment);

    const secondState = JSON.parse(
      readFileSync(join(stateDirectory, "state.json"), "utf8"),
    ) as { tickets: Record<string, { stage: string }> };
    const health = JSON.parse(
      readFileSync(join(stateDirectory, "health.json"), "utf8"),
    ) as {
      admission: { open: boolean };
      excludedDocumentationCount: number;
      maxTotalAdmissions: number;
      maxTickets: number;
      maxLaunchesPerCycle: number;
      needsAttentionCount: number;
      remainingAdmissions: number;
      status: string;
      totalAdmissions: number;
      trackedCount: number;
    };
    assert.equal(Object.keys(secondState.tickets).length, 3);
    assert.equal(secondState.tickets["ticket-01"], undefined);
    assert.equal(secondState.tickets["ticket-03"]?.stage, "needs_attention");
    assert.notEqual(secondState.tickets["ticket-05"], undefined);
    assert.equal(
      readFileSync(launchesPath, "utf8").trim().split("\n").length,
      4,
    );
    assert.equal(health.maxTickets, 3);
    assert.equal(health.maxTotalAdmissions, 4);
    assert.equal(health.maxLaunchesPerCycle, 1);
    assert.equal(health.excludedDocumentationCount, 1);
    assert.equal(health.needsAttentionCount, 1);
    assert.equal(health.trackedCount, 3);
    assert.equal(health.totalAdmissions, 4);
    assert.equal(health.remainingAdmissions, 0);
    assert.equal(health.status, "pilot_exhausted");
    assert.equal(health.admission.open, false);

    ticketAt(3).stage = "released";
    writeFileSync(graphPath, `${JSON.stringify({ items: tickets })}\n`);
    run("bash", [coordinator], undefined, environment);
    const exhaustedState = JSON.parse(
      readFileSync(join(stateDirectory, "state.json"), "utf8"),
    ) as { tickets: Record<string, unknown>; totalAdmissions: number };
    assert.equal(exhaustedState.totalAdmissions, 4);
    assert.equal(Object.keys(exhaustedState.tickets).length, 2);
    assert.equal(exhaustedState.tickets["ticket-06"], undefined);
    assert.equal(
      readFileSync(launchesPath, "utf8").trim().split("\n").length,
      4,
    );

    writeFileSync(
      join(stateDirectory, "state.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        maxTickets: 3,
        createdAt: "2026-10-09T00:00:00Z",
        updatedAt: "2026-10-09T00:00:00Z",
        tickets: {},
      })}\n`,
    );
    run("bash", [coordinator], undefined, environment);
    const migratedState = JSON.parse(
      readFileSync(join(stateDirectory, "state.json"), "utf8"),
    ) as {
      maxTotalAdmissions: number;
      schemaVersion: number;
      tickets: Record<string, unknown>;
      totalAdmissions: number;
    };
    assert.equal(migratedState.schemaVersion, 2);
    assert.equal(migratedState.maxTotalAdmissions, 4);
    assert.equal(migratedState.totalAdmissions, 4);
    assert.equal(Object.keys(migratedState.tickets).length, 0);
    assert.equal(
      readFileSync(launchesPath, "utf8").trim().split("\n").length,
      4,
    );
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the t3 bootstrap defaults every Codex home to Sol with high reasoning", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-bootstrap-"));
  const testHome = join(temporaryDirectory, "home");
  const t3Home = join(testHome, ".t3");
  const codexHome = join(testHome, ".codex");
  const codex2Home = join(testHome, ".codex-personal");
  const codex2MaintenanceLock = join(
    codex2Home,
    ".sqlite-maintenance.lock",
  );
  const codex2TemporaryDirectory = join(codex2Home, ".tmp");
  const primaryGoals = join(codexHome, "goals_1.sqlite");
  const codex2Goals = join(codex2Home, "goals_1.sqlite");
  const settingsPath = join(t3Home, "userdata/settings.json");
  const configPath = join(codexHome, "config.toml");
  const catalogPath = join(codexHome, "model-catalog.json");

  try {
    mkdirSync(join(t3Home, "userdata"), { recursive: true });
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(codex2Home, { recursive: true });
    mkdirSync(codex2TemporaryDirectory, { recursive: true });
    writeFileSync(primaryGoals, "primary goals\n");
    writeFileSync(codex2Goals, "stale secondary goals\n");
    writeFileSync(codex2MaintenanceLock, "stale shadow lock\n");
    writeFileSync(
      settingsPath,
      `${JSON.stringify({
        providerInstances: {
          "codex-personal": {
            accentColor: "#123456",
            config: { launchArgs: "--legacy" },
          },
        },
      })}\n`,
    );
    writeFileSync(
      configPath,
      '"model" = "gpt-6-astra"\n\'model_reasoning_effort\' = \'medium\'\n"custom-key" = "keep"\npersonality = "pragmatic"\n\n[features]\njs_repl = false\n\n[mcp_servers.recipe-agent]\ncommand = "stale-command"\n\n[mcp_servers.other]\ncommand = "keep-command"\n',
    );
    writeFileSync(
      join(codexHome, "models_cache.json"),
      `${JSON.stringify({
        client_version: "test",
        models: [
          {
            slug: "gpt-6-astra",
            default_reasoning_level: "medium",
            priority: 0,
          },
          {
            slug: "gpt-5.6-sol",
            default_reasoning_level: "low",
            priority: 4,
          },
        ],
      })}\n`,
    );

    const environment = {
      ...process.env,
      CONFIGURE_RECIPE_AGENT_MCP: "true",
      HOME: testHome,
      T3CODE_HOME: t3Home,
    };
    const scriptPath = fileURLToPath(
      new URL("../../containers/images/t3-code-image/bootstrap-settings.mjs", import.meta.url),
    );
    run(process.execPath, [scriptPath], undefined, environment);
    const firstConfig = readFileSync(configPath, "utf8");
    const firstSettings = readFileSync(settingsPath, "utf8");
    const firstCatalog = readFileSync(catalogPath, "utf8");
    assert.equal(existsSync(codex2MaintenanceLock), false);
    assert.equal(existsSync(codex2TemporaryDirectory), false);
    assert.equal(existsSync(codex2Goals), false);
    const primaryMaintenanceLock = join(
      codexHome,
      ".sqlite-maintenance.lock",
    );
    writeFileSync(primaryMaintenanceLock, "");
    symlinkSync(primaryMaintenanceLock, codex2MaintenanceLock);
    run(process.execPath, [scriptPath], undefined, environment);

    assert.equal(readFileSync(configPath, "utf8"), firstConfig);
    assert.equal(readFileSync(settingsPath, "utf8"), firstSettings);
    assert.equal(readFileSync(catalogPath, "utf8"), firstCatalog);
    assert.equal(lstatSync(codex2MaintenanceLock).isSymbolicLink(), true);
    assert.match(firstConfig, /^model = "gpt-5\.6-sol"$/m);
    assert.match(firstConfig, /^model_reasoning_effort = "high"$/m);
    assert.match(
      firstConfig,
      new RegExp(`^model_catalog_json = ${JSON.stringify(catalogPath)}$`, "m"),
    );
    assert.match(firstConfig, /^personality = "pragmatic"$/m);
    assert.match(firstConfig, /^"custom-key" = "keep"$/m);
    assert.doesNotMatch(firstConfig, /^"model"\s*=/m);
    assert.doesNotMatch(firstConfig, /^'model_reasoning_effort'\s*=/m);
    assert.match(firstConfig, /^\[features\]$/m);
    assert.match(firstConfig, /^\[mcp_servers\.other\]$/m);
    assert.match(firstConfig, /^command = "keep-command"$/m);
    assert.match(firstConfig, /^\[mcp_servers\.recipe-agent\]$/m);
    assert.match(firstConfig, /^command = "\/usr\/local\/bin\/node"$/m);
    assert.match(
      firstConfig,
      /^args = \["\/usr\/local\/lib\/agent-auth-mcp\/src\/cli\.mjs","--storage-dir",".*\/\.codex\/agent-auth\/recipes","--host-name","T3 Code Codex","--url","https:\/\/robbiepalmer\.me"\]$/m,
    );
    assert.match(
      firstConfig,
      /^env_vars = \["AGENT_AUTH_ENCRYPTION_KEY"\]$/m,
    );
    assert.doesNotMatch(firstConfig, /stale-command/);
    assert.equal(
      statSync(join(codexHome, "agent-auth/recipes")).mode & 0o777,
      0o700,
    );

    const settings = JSON.parse(firstSettings) as Record<string, unknown>;
    assert.equal(settings.continueThreadsAfterServerUpdate, true);
    assert.deepEqual(settings.defaultModelSelection, {
      instanceId: "codex",
      model: "gpt-5.6-sol",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "serviceTier", value: "default" },
      ],
    });
    const instances = settings.providerInstances as Record<
      string,
      Record<string, unknown>
    >;
    assert.ok(!("codex-personal" in instances));
    assert.equal(instances.codex2?.accentColor, "#123456");
    const codex2Config = instances.codex2?.config as Record<string, unknown>;
    assert.equal(codex2Config.homePath, codexHome);
    assert.equal(
      codex2Config.shadowHomePath,
      join(testHome, ".codex-personal"),
    );

    const catalog = JSON.parse(firstCatalog) as {
      models: Array<Record<string, unknown>>;
    };
    const sol = catalog.models.find(({ slug }) => slug === "gpt-5.6-sol");
    const astra = catalog.models.find(({ slug }) => slug === "gpt-6-astra");
    assert.equal(sol?.default_reasoning_level, "high");
    assert.equal(sol?.priority, 0);
    assert.equal(astra?.priority, 1);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the T3 deployment idle check fails closed for legacy and v2 work", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-idle-check-"));
  const scriptPath = fileURLToPath(
    new URL("../scripts/check-t3-idle.mjs", import.meta.url),
  );
  const check = (databasePath: string) =>
    spawnSync(process.execPath, [scriptPath], {
      encoding: "utf8",
      env: { ...process.env, T3_STATE_DATABASE: databasePath },
      timeout: 5000,
    });

  try {
    const legacyPath = join(temporaryDirectory, "state.sqlite");
    const legacy = new DatabaseSync(legacyPath);
    legacy.exec(`
      CREATE TABLE projection_threads (
        thread_id TEXT PRIMARY KEY,
        pending_approval_count INTEGER NOT NULL DEFAULT 0,
        pending_user_input_count INTEGER NOT NULL DEFAULT 0,
        deleted_at TEXT
      );
      CREATE TABLE projection_thread_sessions (
        thread_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        active_turn_id TEXT
      );
      CREATE TABLE provider_session_runtime (
        thread_id TEXT PRIMARY KEY,
        status TEXT NOT NULL
      );
      INSERT INTO projection_threads VALUES ('legacy-thread', 0, 0, NULL);
      INSERT INTO projection_thread_sessions VALUES ('legacy-thread', 'stopped', NULL);
      INSERT INTO provider_session_runtime VALUES ('legacy-thread', 'stopped');
    `);
    legacy.close();
    assert.equal(check(legacyPath).status, 0);

    const deletedLegacy = new DatabaseSync(legacyPath);
    deletedLegacy.exec(`
      INSERT INTO projection_threads
        VALUES ('deleted-legacy-thread', 1, 0, '2026-10-10T03:52:22.029Z');
      INSERT INTO projection_thread_sessions
        VALUES ('deleted-legacy-thread', 'stopped', NULL);
      INSERT INTO provider_session_runtime
        VALUES ('deleted-legacy-thread', 'stopped');
    `);
    deletedLegacy.close();
    assert.equal(check(legacyPath).status, 0);

    const liveApproval = new DatabaseSync(legacyPath);
    liveApproval.exec(
      "UPDATE projection_threads SET pending_approval_count = 1 WHERE thread_id = 'legacy-thread'",
    );
    liveApproval.close();
    const liveApprovalResult = check(legacyPath);
    assert.equal(liveApprovalResult.status, 20);
    assert.match(liveApprovalResult.stderr, /pending approval/);

    const clearLiveApproval = new DatabaseSync(legacyPath);
    clearLiveApproval.exec(
      "UPDATE projection_threads SET pending_approval_count = 0 WHERE thread_id = 'legacy-thread'",
    );
    clearLiveApproval.close();

    const legacyBusy = new DatabaseSync(legacyPath);
    legacyBusy.exec(
      "UPDATE projection_thread_sessions SET status = 'running' WHERE thread_id = 'legacy-thread'",
    );
    legacyBusy.close();
    const legacyResult = check(legacyPath);
    assert.equal(legacyResult.status, 20);
    assert.match(legacyResult.stderr, /legacy-thread/);

    const v2Path = join(temporaryDirectory, "statev2.sqlite");
    const v2 = new DatabaseSync(v2Path);
    v2.exec(`
      CREATE TABLE orchestration_v2_projection_runs (
        thread_id TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_runtime_requests (
        thread_id TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_provider_threads (
        thread_id TEXT NOT NULL,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_subagents (
        thread_id TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_threads (
        thread_id TEXT PRIMARY KEY,
        title TEXT,
        updated_at TEXT,
        deleted_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_turn_items (
        thread_id TEXT NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL
      );
      CREATE TABLE orchestration_v2_projection_nodes (
        thread_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL
      );
      INSERT INTO orchestration_v2_projection_threads
        VALUES (
          'v2-thread',
          'Vector maintenance proof',
          '2026-12-26T10:11:08.034Z',
          NULL
        );
      INSERT INTO orchestration_v2_projection_threads
        VALUES (
          'deleted-v2-thread',
          'Deleted thread',
          '2026-10-24T20:49:08.914Z',
          '2026-10-24T20:49:08.914Z'
        );
      INSERT INTO orchestration_v2_projection_provider_threads
        VALUES (
          'v2-thread',
          'idle',
          '{"pendingBackgroundTasks":[{"taskId":"build","kind":"command"}]}'
        );
    `);
    v2.close();
    const v2Result = check(v2Path);
    assert.equal(v2Result.status, 20);
    assert.match(v2Result.stderr, /pendingBackgroundTasks|provider thread idle/);

    const v2Idle = new DatabaseSync(v2Path);
    v2Idle.exec(`
      UPDATE orchestration_v2_projection_provider_threads
      SET payload_json = '{"pendingBackgroundTasks":[]}'
    `);
    v2Idle.close();
    assert.equal(check(v2Path).status, 0);

    const staleTodo = new DatabaseSync(v2Path);
    staleTodo.exec(`
      INSERT INTO orchestration_v2_projection_nodes (thread_id, kind, status)
        VALUES ('v2-thread', 'todo_list', 'running')
    `);
    staleTodo.close();
    assert.equal(check(v2Path).status, 0);

    const deletedExecutionNode = new DatabaseSync(v2Path);
    deletedExecutionNode.exec(`
      INSERT INTO orchestration_v2_projection_nodes (thread_id, kind, status)
        VALUES ('deleted-v2-thread', 'tool_call', 'running')
    `);
    deletedExecutionNode.close();
    assert.equal(check(v2Path).status, 0);

    const liveExecutionNode = new DatabaseSync(v2Path);
    liveExecutionNode.exec(`
      INSERT INTO orchestration_v2_projection_nodes (thread_id, kind, status)
        VALUES ('v2-thread', 'root_turn', 'running')
    `);
    liveExecutionNode.close();
    const liveExecutionNodeResult = check(v2Path);
    assert.equal(liveExecutionNodeResult.status, 20);
    assert.match(liveExecutionNodeResult.stderr, /execution node root_turn running/);
    assert.match(liveExecutionNodeResult.stderr, /Vector maintenance proof/);
    assert.match(liveExecutionNodeResult.stderr, /2026-12-26T10:11:08.034Z/);

    const queuedLaunch = new DatabaseSync(v2Path);
    queuedLaunch.exec(`
      DELETE FROM orchestration_v2_projection_nodes
      WHERE thread_id = 'v2-thread' AND kind = 'root_turn';
      INSERT INTO orchestration_v2_projection_threads
        VALUES (
          'mcp:launch:queued',
          'Asset Tracker release',
          '2026-12-24T17:27:56.788Z',
          NULL
        );
      INSERT INTO orchestration_v2_projection_runs
        VALUES ('mcp:launch:queued', 'queued');
    `);
    queuedLaunch.close();
    const queuedLaunchResult = check(v2Path);
    assert.equal(queuedLaunchResult.status, 20);
    assert.match(queuedLaunchResult.stderr, /run queued/);
    assert.match(queuedLaunchResult.stderr, /Asset Tracker release/);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("Vector gives Ethernet a bounded grace period before tailnet fallback", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-lan-grace-"));
  const binaryDirectory = join(temporaryDirectory, "bin");
  const counterPath = join(temporaryDirectory, "lan-attempts");
  const clockPath = join(temporaryDirectory, "clock");
  const healthAttemptsPath = join(temporaryDirectory, "health-attempts");
  const healthTargetPath = join(temporaryDirectory, "health-target");
  const wakeScriptSource = fileURLToPath(
    new URL("../scripts/wake-vector-development.sh", import.meta.url),
  );
  const wakeScript = join(temporaryDirectory, "wake-vector-development.sh");

  try {
    mkdirSync(binaryDirectory);
    writeFileSync(wakeScript, readFileSync(wakeScriptSource));
    writeFileSync(join(temporaryDirectory, "vector_network.py"), "");
    const healthScript = join(
      temporaryDirectory,
      "vector-development-health.sh",
    );
    writeFileSync(
      healthScript,
      `#!/usr/bin/env bash
set -eu
attempts=0
[[ ! -f $VECTOR_HEALTH_ATTEMPTS_FILE ]] \
  || attempts=$(<"$VECTOR_HEALTH_ATTEMPTS_FILE")
attempts=$((attempts + 1))
printf '%s\\n' "$attempts" >"$VECTOR_HEALTH_ATTEMPTS_FILE"
((attempts >= VECTOR_HEALTH_SUCCEEDS_AFTER)) || exit 1
printf '%s\\n' "$VECTOR_DEVELOPMENT_TAILNET_TARGET" >"$VECTOR_HEALTH_TARGET_FILE"
`,
    );
    chmodSync(healthScript, 0o755);
    const commands: Record<string, string> = {
      date: `#!/usr/bin/env bash
set -eu
[[ \${1:-} == +%s ]]
[[ -f $VECTOR_TEST_CLOCK_FILE ]] || printf '0\\n' >"$VECTOR_TEST_CLOCK_FILE"
cat "$VECTOR_TEST_CLOCK_FILE"
`,
      doppler: `#!/usr/bin/env bash
set -eu
case "\${3:-}" in
  VECTOR_DEVELOPMENT_LAN_ADDRESS) printf '192.0.2.10\\n' ;;
  VECTOR_DEVELOPMENT_WOL_MAC) printf '02:00:00:00:00:10\\n' ;;
  VECTOR_DEVELOPMENT_INITRD_SSH_PORT) printf '2222\\n' ;;
  VECTOR_DEVELOPMENT_INITRD_HOST_PUBLIC_KEY)
    printf 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITest\\n'
    ;;
  *) exit 64 ;;
esac
`,
      sleep: `#!/usr/bin/env bash
set -eu
clock=0
[[ ! -f $VECTOR_TEST_CLOCK_FILE ]] || clock=$(<"$VECTOR_TEST_CLOCK_FILE")
printf '%s\\n' "$((clock + \${1:-0}))" >"$VECTOR_TEST_CLOCK_FILE"
`,
      ssh: "#!/usr/bin/env bash\nexit 99\n",
      uv: `#!/usr/bin/env bash
set -eu
host=
port=
while (($# > 0)); do
  case $1 in
    --host) host=$2; shift 2 ;;
    --port) port=$2; shift 2 ;;
    *) shift ;;
  esac
done
[[ $port == 22 ]] || exit 1
if [[ $host == 192.0.2.10 ]]; then
  count=0
  [[ ! -f $VECTOR_NETWORK_COUNTER_FILE ]] \
    || count=$(<"$VECTOR_NETWORK_COUNTER_FILE")
  count=$((count + 1))
  printf '%s\\n' "$count" >"$VECTOR_NETWORK_COUNTER_FILE"
  ((count >= LAN_OPEN_AFTER))
  exit
fi
[[ $host == vector-development.tailaa0e46.ts.net ]]
`,
    };
    for (const [name, content] of Object.entries(commands)) {
      const path = join(binaryDirectory, name);
      writeFileSync(path, content);
      chmodSync(path, 0o755);
    }

    const runWake = (
      lanOpenAfter: number,
      graceSeconds = "3",
      healthSucceedsAfter = 1,
    ) => {
      for (const path of [
        clockPath,
        counterPath,
        healthAttemptsPath,
        healthTargetPath,
      ]) {
        rmSync(path, { force: true });
      }
      return spawnSync("bash", [wakeScript], {
        encoding: "utf8",
        env: {
          ...process.env,
          LAN_OPEN_AFTER: String(lanOpenAfter),
          PATH: `${binaryDirectory}:${process.env.PATH ?? ""}`,
          VECTOR_DEVELOPMENT_LAN_GRACE_SECONDS: graceSeconds,
          VECTOR_HEALTH_ATTEMPTS_FILE: healthAttemptsPath,
          VECTOR_HEALTH_SUCCEEDS_AFTER: String(healthSucceedsAfter),
          VECTOR_HEALTH_TARGET_FILE: healthTargetPath,
          VECTOR_NETWORK_COUNTER_FILE: counterPath,
          VECTOR_TEST_CLOCK_FILE: clockPath,
        },
        timeout: 5000,
      });
    };

    const ethernetWins = runWake(3);
    assert.equal(ethernetWins.status, 0, ethernetWins.stderr);
    assert.equal(readFileSync(counterPath, "utf8"), "3\n");
    assert.equal(readFileSync(healthTargetPath, "utf8"), "root@192.0.2.10\n");

    const tailnetFallback = runWake(100);
    assert.equal(tailnetFallback.status, 0, tailnetFallback.stderr);
    assert.equal(readFileSync(clockPath, "utf8"), "3\n");
    assert.equal(readFileSync(counterPath, "utf8"), "3\n");
    assert.equal(
      readFileSync(healthTargetPath, "utf8"),
      "root@vector-development.tailaa0e46.ts.net\n",
    );

    const leadingZeroGrace = runWake(3, "08");
    assert.equal(leadingZeroGrace.status, 0, leadingZeroGrace.stderr);
    assert.equal(readFileSync(healthTargetPath, "utf8"), "root@192.0.2.10\n");

    const slowServices = runWake(1, "3", 14);
    assert.equal(slowServices.status, 0, slowServices.stderr);
    assert.equal(readFileSync(healthAttemptsPath, "utf8"), "14\n");
    assert.match(slowServices.stderr, /Vector services are not ready yet \(13\/30\)/);

    const invalidGrace = runWake(1, "invalid");
    assert.equal(invalidGrace.status, 2);
    assert.match(
      invalidGrace.stderr,
      /VECTOR_DEVELOPMENT_LAN_GRACE_SECONDS must be a non-negative integer/,
    );
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Codex provider login reconciles shared shadow-home entries", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "codex-provider-"));
  const testHome = join(temporaryDirectory, "home");
  const binDirectory = join(temporaryDirectory, "bin");
  const primaryHome = join(testHome, ".codex");
  const shadowHome = join(testHome, ".codex-t3", "codex2");
  const maintenanceLock = join(primaryHome, ".sqlite-maintenance.lock");

  try {
    mkdirSync(join(testHome, ".t3", "userdata"), { recursive: true });
    mkdirSync(primaryHome, { recursive: true });
    mkdirSync(binDirectory, { recursive: true });
    writeFileSync(
      join(testHome, ".t3", "userdata", "settings.json"),
      '{"providerInstances":{}}\n',
    );
    writeFileSync(maintenanceLock, "active lock\n");
    mkdirSync(join(primaryHome, ".tmp"));
    writeFileSync(join(primaryHome, "goals_1.sqlite"), "primary goals\n");
    writeFileSync(
      join(binDirectory, "codex"),
      '#!/usr/bin/env bash\nset -eu\nrm -f "$CODEX_HOME/.tmp" "$CODEX_HOME/goals_1.sqlite"\nmkdir -p "$CODEX_HOME/.tmp"\nprintf "stale goals\\n" >"$CODEX_HOME/goals_1.sqlite"\n',
    );
    chmodSync(join(binDirectory, "codex"), 0o755);

    run(
      process.execPath,
      [
        fileURLToPath(new URL("../scripts/codex-add-provider.mjs", import.meta.url)),
        "codex2",
        "--browser-auth",
      ],
      undefined,
      {
        ...process.env,
        HOME: testHome,
        PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      },
    );

    const shadowLock = join(shadowHome, ".sqlite-maintenance.lock");
    assert.equal(lstatSync(shadowLock).isSymbolicLink(), true);
    assert.equal(readFileSync(shadowLock, "utf8"), "active lock\n");
    assert.equal(lstatSync(join(shadowHome, ".tmp")).isSymbolicLink(), true);
    assert.equal(
      lstatSync(join(shadowHome, "goals_1.sqlite")).isSymbolicLink(),
      true,
    );
    assert.equal(
      readFileSync(join(shadowHome, "goals_1.sqlite"), "utf8"),
      "primary goals\n",
    );
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the observability collector attributes quota, backup, and Kubernetes state to operator", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "remote-observability-"));
  const binaryDirectory = join(temporaryDirectory, "bin");
  const configPath = join(temporaryDirectory, "metrics.env");
  const statusPath = join(temporaryDirectory, "status.json");
  const coordinatorHealthPath = join(
    temporaryDirectory,
    "agent-coordinator-health.json",
  );
  const sharedTaskCacheMetricsPath = join(
    temporaryDirectory,
    "shared-task-cache-metrics.json",
  );
  const outputPath = join(temporaryDirectory, "statsd.txt");
  const collectorStatePath = join(temporaryDirectory, "collector-state");

  try {
    mkdirSync(binaryDirectory);
    const commands: Record<string, string> = {
      curl: `#!/usr/bin/env bash
if [[ "$*" == *"127.0.0.1:13133"* ]]; then
  printf 'ok\n'
  exit 0
fi
if [[ "$*" == *"127.0.0.1:8888"* ]]; then
  cat <<'METRICS'
otelcol_exporter_send_failed_spans_total{exporter="otlphttp/posthog"} 2
otelcol_exporter_enqueue_failed_log_records_total{exporter="otlphttp/posthog"} 1
otelcol_exporter_queue_size{exporter="otlphttp/posthog"} 4
otelcol_processor_filter_spans_filtered_total{processor="filter/t3code"} 12
METRICS
  exit 0
fi
cat <<'METRICS'
kube_pod_container_status_last_terminated_reason{namespace="t3-code",reason="OOMKilled"} 1
kube_pod_status_reason{namespace="t3-code",reason="Evicted"} 0
kube_pod_container_status_waiting_reason{namespace="t3-code",reason="CrashLoopBackOff"} 2
METRICS
`,
      df: `#!/usr/bin/env bash
if [ "$1" = --output=pcent ]; then
  printf 'Use%%\\n40%%\\n'
else
  printf 'IUse%%\\n10%%\\n'
fi
`,
      repquota: `#!/usr/bin/env bash
printf '%s\\n' \\
  'Project,BlockStatus,FileStatus,BlockUsed,BlockSoftLimit,BlockHardLimit,BlockGrace,FileUsed,FileSoftLimit,FileHardLimit,FileGrace' \\
  '#2000,--,--,1024,0,57671680,,20,0,3000000,' \\
  '#2002,--,--,2048,0,31457280,,40,0,2000000,'
`,
      systemctl: "#!/usr/bin/env bash\nexit 0\n",
    };
    for (const [name, content] of Object.entries(commands)) {
      const path = join(binaryDirectory, name);
      writeFileSync(path, content);
      chmodSync(path, 0o755);
    }
    writeFileSync(
      configPath,
      [
        "WORKSPACE_ID=operator",
        `DATA_MOUNT=${temporaryDirectory}`,
        "OPERATOR_PROJECT_ID=2000",
        "CACHE_PROJECT_ID=2002",
        `BACKUP_STATUS_FILE=${statusPath}`,
        "BACKUP_MAXIMUM_AGE_SECONDS=129600",
        "KUBE_STATE_METRICS_URL=http://127.0.0.1:18080/api/v1/namespaces/observability/services/http:kube-state-metrics:8080/proxy/metrics",
        "OTELCOL_HEALTH_URL=http://127.0.0.1:13133/",
        "OTELCOL_METRICS_URL=http://127.0.0.1:8888/metrics",
        `OTELCOL_STATE_FILE=${collectorStatePath}`,
        "AGENT_COORDINATOR_ENABLED=1",
        `AGENT_COORDINATOR_HEALTH_FILE=${coordinatorHealthPath}`,
        `SHARED_TASK_CACHE_METRICS_FILE=${sharedTaskCacheMetricsPath}`,
        "",
      ].join("\n"),
    );
    writeFileSync(
      statusPath,
      `${JSON.stringify({ lastSuccessUnix: Math.floor(Date.now() / 1000) - 60 })}\n`,
    );
    writeFileSync(
      coordinatorHealthPath,
      `${JSON.stringify({
        status: "pilot_exhausted",
        maxTickets: 3,
        maxTotalAdmissions: 12,
        maxLaunchesPerCycle: 1,
        totalAdmissions: 12,
        remainingAdmissions: 0,
        trackedCount: 3,
        needsAttentionCount: 2,
        admission: { open: false },
        reconciledAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      })}\n`,
    );
    writeFileSync(
      sharedTaskCacheMetricsPath,
      `${JSON.stringify({
        schemaVersion: 1,
        hits: 7,
        misses: 2,
        runs: 2,
        failures: 1,
        corruptions: 1,
        waits: 3,
        bytesRestored: 4096,
        bytesPublished: 2048,
        bytesReclaimed: 1024,
      })}\n`,
    );

    run(
      "bash",
      [
        fileURLToPath(
          new URL(
            "../../nix/scripts/remote-development-observability-metrics.sh",
            import.meta.url,
          ),
        ),
      ],
      undefined,
      {
        ...process.env,
        PATH: `${binaryDirectory}:${process.env.PATH}`,
        REMOTE_DEVELOPMENT_OBSERVABILITY_CONFIG: configPath,
        STATSD_OUTPUT_FILE: outputPath,
      },
    );

    const metrics = readFileSync(outputPath, "utf8");
    assert.match(
      metrics,
      /^remote_development\.operator\.durable_bytes_used:1048576\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.cache_bytes_used:2097152\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.durable_inodes_used:20\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.backup_fresh:1\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.k3s_up:1\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.agent_coordinator_enabled:1\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.agent_coordinator_up:1\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.agent_coordinator_tracked:3\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.agent_coordinator_needs_attention:2\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.shared_task_cache_hits:7\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.shared_task_cache_corruptions:1\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.shared_task_cache_bytes_restored:4096\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.shared_task_cache_metrics_valid:1\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.agent_coordinator_admission_open:1\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.kube_state_metrics_up:1\|g$/m,
    );
    assert.match(metrics, /^remote_development\.operator\.otelcol_up:1\|g$/m);
    assert.match(
      metrics,
      /^remote_development\.operator\.otelcol_pipeline_failures:3\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.otelcol_export_queue_size:4\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.otelcol_policy_dropped_records:12\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.oom_killed:1\|g$/m,
    );
    assert.match(
      metrics,
      /^remote_development\.operator\.crash_loop:2\|g$/m,
    );

    writeFileSync(sharedTaskCacheMetricsPath, "{not-json}\n");
    run(
      "bash",
      [
        fileURLToPath(
          new URL(
            "../../nix/scripts/remote-development-observability-metrics.sh",
            import.meta.url,
          ),
        ),
      ],
      undefined,
      {
        ...process.env,
        PATH: `${binaryDirectory}:${process.env.PATH}`,
        REMOTE_DEVELOPMENT_OBSERVABILITY_CONFIG: configPath,
        STATSD_OUTPUT_FILE: outputPath,
      },
    );
    const invalidCacheMetrics = readFileSync(outputPath, "utf8");
    assert.match(
      invalidCacheMetrics,
      /^remote_development\.operator\.shared_task_cache_metrics_valid:0\|g$/m,
    );
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the T3 Code collector is host-bound and default-deny before PostHog export", () => {
  const imagePackage = JSON.parse(
    readFileSync(new URL("../../containers/images/t3-code-image/package.json", import.meta.url), "utf8"),
  ) as { dependencies: Record<string, string> };
  const collectorPath = new URL(
    "../../nix/hosts/remote-development/opentelemetry-collector.yaml",
    import.meta.url,
  );
  const collectorText = readFileSync(collectorPath, "utf8");
  const documents = parseAllDocuments(collectorText);
  assert.deepEqual(documents[0]?.errors, []);
  const collector = documents[0]?.toJS() as Record<string, unknown>;

  const t3Version = imagePackage.dependencies.t3;
  assert.ok(typeof t3Version === "string");
  assert.match(t3Version, /^\d+\.\d+\.\d+$/);
  assert.equal(
    valueAt(collector, ["receivers", "otlp/t3code", "protocols", "http", "endpoint"]),
    "10.42.0.1:4318",
  );
  assert.equal(
    valueAt(collector, ["exporters", "otlp/netdata", "endpoint"]),
    "127.0.0.1:4317",
  );
  assert.equal(
    valueAt(collector, ["exporters", "otlphttp/posthog", "endpoint"]),
    "https://eu.i.posthog.com/i",
  );
  assert.match(collectorText, /keep_keys\(attributes/);
  assert.match(collectorText, /set\(body, "T3 Code warning or error/);
  assert.match(collectorText, /severity_number < SEVERITY_NUMBER_WARN/);
  assert.match(collectorText, /spanevent:\n\s+- 'true'/);
  for (const forbiddenAttribute of [
    "provider.instance_id",
    "provider.thread_id",
    "provider.turn_id",
    "terminal.cwd",
    "terminal.id",
  ]) {
    assert.ok(
      !collectorText.includes(`"${forbiddenAttribute}"`),
      `${forbiddenAttribute} must not be allowlisted`,
    );
  }
});

test("the Healthchecks reconciler upserts the declared check and stores its ping URL", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "healthchecks-reconcile-"));
  const binaryDirectory = join(temporaryDirectory, "bin");
  const captureDirectory = join(temporaryDirectory, "capture");

  try {
    mkdirSync(binaryDirectory);
    mkdirSync(captureDirectory);
    const dopplerPath = join(binaryDirectory, "doppler");
    writeFileSync(
      dopplerPath,
      `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = secrets ] && [ "$2" = get ] && [ "$3" = HEALTHCHECKS_API_KEY ]; then
  printf 'test-api-key'
elif [ "$1" = secrets ] && [ "$2" = set ] && [ "$3" = HEALTHCHECKS_PING_URL ]; then
  cat >"$CAPTURE_DIRECTORY/stored-ping-url"
else
  exit 2
fi
`,
    );
    chmodSync(dopplerPath, 0o755);

    const curlPath = join(binaryDirectory, "curl");
    writeFileSync(
      curlPath,
      `#!/usr/bin/env bash
set -euo pipefail
output=
payload=
url=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output)
      output=$2
      shift 2
      ;;
    --data-binary)
      payload=$2
      shift 2
      ;;
    --connect-timeout|--max-time|--header|--request)
      shift 2
      ;;
    --fail|--silent|--show-error)
      shift
      ;;
    http*)
      url=$1
      shift
      ;;
    *)
      exit 2
      ;;
  esac
done
if [[ "$url" == */channels/ ]]; then
  printf '%s' '{"channels":[{"id":"slack-id","name":"remote-development-alerts","kind":"slack"}]}' >"$output"
elif [[ "$url" == */checks/ ]]; then
  cp -- "\${payload#@}" "$CAPTURE_DIRECTORY/check-payload.json"
  printf '%s' '{"slug":"remote-development-host","timeout":60,"grace":120,"manual_resume":true,"methods":"POST","channels":"slack-id","ping_url":"https://hc-ping.com/test-check"}' >"$output"
else
  exit 2
fi
`,
    );
    chmodSync(curlPath, 0o755);

    run(
      "bash",
      [
        fileURLToPath(
          new URL(
            "../scripts/reconcile-remote-development-healthchecks.sh",
            import.meta.url,
          ),
        ),
      ],
      undefined,
      {
        ...process.env,
        CAPTURE_DIRECTORY: captureDirectory,
        PATH: `${binaryDirectory}:${process.env.PATH}`,
      },
    );

    const payload = JSON.parse(
      readFileSync(join(captureDirectory, "check-payload.json"), "utf8"),
    ) as Record<string, unknown>;
    assert.deepEqual(payload, {
      name: "remote-development host",
      slug: "remote-development-host",
      tags: "remote-development host-loss",
      desc: "External reachability check for the remote-development host",
      timeout: 60,
      grace: 120,
      manual_resume: true,
      methods: "POST",
      channels: "slack-id",
      unique: ["slug"],
    });
    assert.equal(
      readFileSync(join(captureDirectory, "stored-ping-url"), "utf8"),
      "https://hc-ping.com/test-check",
    );
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Healthchecks state task pauses and resumes the declared check", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "healthchecks-state-"));
  const binaryDirectory = join(temporaryDirectory, "bin");
  const stateFile = join(temporaryDirectory, "state");
  const actionsFile = join(temporaryDirectory, "actions");

  try {
    mkdirSync(binaryDirectory);
    writeFileSync(stateFile, "up");
    const dopplerPath = join(binaryDirectory, "doppler");
    writeFileSync(
      dopplerPath,
      `#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = secrets ] && [ "$2" = get ] && [ "$3" = HEALTHCHECKS_API_KEY ]; then
  printf 'test-api-key'
else
  exit 2
fi
`,
    );
    chmodSync(dopplerPath, 0o755);

    const curlPath = join(binaryDirectory, "curl");
    writeFileSync(
      curlPath,
      `#!/usr/bin/env bash
set -euo pipefail
output=
method=GET
url=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output)
      output=$2
      shift 2
      ;;
    --request)
      method=$2
      shift 2
      ;;
    --connect-timeout|--max-time|--header|--data)
      shift 2
      ;;
    --fail|--silent|--show-error)
      shift
      ;;
    http*)
      url=$1
      shift
      ;;
    *)
      exit 2
      ;;
  esac
done
status=$(cat "$STATE_FILE")
if [ "$method" = POST ] && [[ "$url" == */pause ]]; then
  status=paused
  printf 'pause\n' >>"$ACTIONS_FILE"
  printf '%s' "$status" >"$STATE_FILE"
elif [ "$method" = POST ] && [[ "$url" == */resume ]]; then
  status=new
  printf 'resume\n' >>"$ACTIONS_FILE"
  printf '%s' "$status" >"$STATE_FILE"
elif [[ "$url" == */checks/ ]]; then
  printf '{"checks":[{"uuid":"803f680d-e89b-492b-82ef-2be7b774a92d","slug":"remote-development-host","status":"%s"}]}' "$status" >"$output"
elif [[ "$url" == */checks/803f680d-e89b-492b-82ef-2be7b774a92d ]]; then
  printf '{"slug":"remote-development-host","status":"%s"}' "$status" >"$output"
else
  exit 2
fi
`,
    );
    chmodSync(curlPath, 0o755);

    const script = fileURLToPath(
      new URL(
        "../scripts/set-remote-development-healthchecks-state.sh",
        import.meta.url,
      ),
    );
    const environment = {
      ...process.env,
      ACTIONS_FILE: actionsFile,
      PATH: `${binaryDirectory}:${process.env.PATH}`,
      STATE_FILE: stateFile,
    };
    run("bash", [script, "pause"], undefined, environment);
    run("bash", [script, "pause"], undefined, environment);
    run("bash", [script, "resume"], undefined, environment);
    run("bash", [script, "resume"], undefined, environment);

    assert.equal(readFileSync(stateFile, "utf8"), "new");
    assert.equal(readFileSync(actionsFile, "utf8"), "pause\nresume\n");
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

function renderOverlay(overlay: string): string {
  const cached = renderedOverlays.get(overlay);
  if (cached !== undefined) {
    return cached;
  }

  const rendered = run("kubectl", ["kustomize", overlay]).stdout;
  renderedOverlays.set(overlay, rendered);
  return rendered;
}

function parseResources(overlay: string): KubernetesResource[] {
  return parseAllDocuments(renderOverlay(overlay)).map((document) => {
    assert.deepEqual(document.errors, [], `invalid YAML in ${overlay}`);
    const resource = document.toJS() as KubernetesResource;
    assert.equal(typeof resource.apiVersion, "string");
    assert.equal(typeof resource.kind, "string");
    assert.equal(typeof resource.metadata?.name, "string");
    return resource;
  });
}

function resource(
  resources: KubernetesResource[],
  kind: string,
  name: string,
  namespace?: string,
): KubernetesResource {
  const matches = resources.filter(
    (candidate) =>
      candidate.kind === kind &&
      candidate.metadata.name === name &&
      candidate.metadata.namespace === namespace,
  );
  assert.equal(
    matches.length,
    1,
    `expected one ${kind} ${namespace ? `${namespace}/` : ""}${name}, found ${matches.length}`,
  );
  return matches[0]!;
}

function valueAt(value: unknown, path: readonly (string | number)[]): unknown {
  let current = value;

  for (const segment of path) {
    if (typeof segment === "number") {
      assert.ok(Array.isArray(current), `expected an array before index ${segment}`);
      assert.ok(segment in current, `missing array index ${segment}`);
      current = current[segment];
      continue;
    }

    assert.ok(
      typeof current === "object" && current !== null && segment in current,
      `missing field ${path.join(".")}`,
    );
    current = (current as Record<string, unknown>)[segment];
  }

  return current;
}

function servicePort(
  service: KubernetesResource,
  name: string,
): Record<string, unknown> {
  const ports = valueAt(service, ["spec", "ports"]);
  assert.ok(Array.isArray(ports));
  const matches = ports.filter(
    (port): port is Record<string, unknown> =>
      typeof port === "object" && port !== null && port.name === name,
  );
  assert.equal(matches.length, 1, `expected one service port named ${name}`);
  return matches[0]!;
}

function kindCounts(resources: KubernetesResource[]): Record<string, number> {
  return Object.fromEntries(
    [...new Set(resources.map(({ kind }) => kind))]
      .sort()
      .map((kind) => [
        kind,
        resources.filter((resource) => resource.kind === kind).length,
      ]),
  );
}

const fluxSchemaArguments = [
  "validate",
  "--config",
  ".fluxschema.yml",
  "--output",
  "json",
] as const;

function validateWithFluxSchema(
  input: string,
  expectedStatus = 0,
): FluxSchemaReport {
  const maximumAttempts = 3;
  let lastResult: SpawnSyncReturns<string> | undefined;

  for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
    const result = spawnSync("flux-schema", fluxSchemaArguments, {
      cwd: homelabDirectory,
      encoding: "utf8",
      input,
      timeout: 30_000,
    });
    lastResult = result;

    assert.equal(result.error, undefined, result.error?.message);
    const report = JSON.parse(result.stdout) as FluxSchemaReport;
    const schemaLoadFailed = report.report.results.some(
      ({ reason }) => reason === "schema-load-error",
    );
    if (schemaLoadFailed && attempt < maximumAttempts) {
      continue;
    }

    assert.equal(
      result.status,
      expectedStatus,
      result.stderr || result.stdout,
    );
    return report;
  }

  assert.fail(lastResult?.stderr || lastResult?.stdout || "flux-schema failed");
}

test("every rendered overlay passes the pinned Kubernetes and Doppler schemas", () => {
  for (const overlay of Object.values(overlays)) {
    const resources = parseResources(overlay);
    const report = validateWithFluxSchema(renderOverlay(overlay));
    assert.deepEqual(report.report.summary, {
      total: resources.length,
      valid: resources.length,
      invalid: 0,
      skipped: 0,
    });
  }
});

test("only Vector's T3 container gets the read-only INBOX status socket directory", () => {
  const name = "inbox-signal-status";
  const path = "/run/vector-inbox-signal";
  for (const overlay of [overlays.home, overlays.remote]) {
    assert.ok(!renderOverlay(overlay).includes(path));
  }
  const deployment = resource(parseResources(overlays.vector), "Deployment", "t3-code", "t3-code");
  const pod = valueAt(deployment, ["spec", "template", "spec"]);
  const volumes = valueAt(pod, ["volumes"]);
  assert.ok(Array.isArray(volumes));
  assert.deepEqual(
    volumes.filter((volume) => volume.name === name || volume.hostPath?.path === path),
    [{ name, hostPath: { path, type: "DirectoryOrCreate" } }],
  );
  assert.ok(typeof pod === "object" && pod !== null);
  assert.ok(!("hostNetwork" in pod) || pod.hostNetwork === false);
  for (const field of ["containers", "initContainers"]) {
    const containers = valueAt(pod, [field]);
    assert.ok(Array.isArray(containers));
    for (const container of containers) {
      const mounts = valueAt(container, ["volumeMounts"]);
      assert.deepEqual(
        Array.isArray(mounts) ? mounts.filter((mount) => mount.name === name) : [],
        container.name === "t3-code" && field === "containers"
          ? [{ name, mountPath: path, readOnly: true }]
          : [],
      );
    }
  }
});

test("the Vector and Hetzner workspaces share one OpenCode profile", () => {
  const expectedProfile = readFileSync(
    new URL(
      "../../kubernetes/packages/t3-code-operator-profile/opencode.json",
      import.meta.url,
    ),
    "utf8",
  );

  for (const overlay of [overlays.remote, overlays.vector]) {
    const resources = parseResources(overlay);
    const profiles = resources.filter(
      ({ kind, metadata }) =>
        kind === "ConfigMap" &&
        metadata.namespace === "t3-code" &&
        metadata.name.startsWith("t3-code-operator-profile-"),
    );
    assert.equal(profiles.length, 1);
    const profile = profiles[0]!;
    assert.equal(valueAt(profile, ["data", "opencode.json"]), expectedProfile);

    const deployment = resource(resources, "Deployment", "t3-code", "t3-code");
    const containers = valueAt(deployment, ["spec", "template", "spec", "containers"]);
    assert.ok(Array.isArray(containers));
    const t3Container = containers.find(({ name }) => name === "t3-code");
    assert.ok(t3Container);
    const volumeMounts = valueAt(t3Container, ["volumeMounts"]);
    assert.ok(Array.isArray(volumeMounts));
    assert.deepEqual(
      volumeMounts.find(
        ({ mountPath }) => mountPath === "/home/robbie/repos",
      ),
      {
        mountPath: "/home/robbie/repos",
        name: "data",
        subPath: "workspaces",
      },
    );
    const environment = valueAt(t3Container, ["env"]);
    assert.ok(Array.isArray(environment));
    const openCodeConfig = environment.find(
      ({ name }) => name === "OPENCODE_CONFIG_CONTENT",
    );
    assert.deepEqual(openCodeConfig, {
      name: "OPENCODE_CONFIG_CONTENT",
      valueFrom: {
        configMapKeyRef: {
          key: "opencode.json",
          name: profile.metadata.name,
          optional: false,
        },
      },
    });
  }
});

test("Flux Schema evaluates the DopplerSecret CEL authentication rule", () => {
  const invalidDopplerSecret = `
apiVersion: secrets.doppler.com/v1alpha1
kind: DopplerSecret
metadata:
  name: invalid-authentication
spec:
  identity: 00000000-0000-0000-0000-000000000000
  tokenSecret:
    name: doppler-token
  managedSecret:
    name: t3-code-runtime
`;
  const report = validateWithFluxSchema(invalidDopplerSecret, 1);
  assert.deepEqual(report.report.summary, {
    total: 1,
    valid: 0,
    invalid: 1,
    skipped: 0,
  });
  assert.equal(report.report.results[0]?.reason, "cel-violation");
  assert.deepEqual(report.report.results[0]?.violations, [
    {
      path: "/spec",
      message:
        "Invalid value: Must specify either tokenSecret or identity, but not both",
    },
  ]);
});

test("the Doppler installer pins its schema version and enforces HTTPS", () => {
  const installer = readFileSync(
    new URL("../scripts/install-doppler-operator.sh", import.meta.url),
    "utf8",
  );
  const validationConfig = readFileSync(
    new URL("../.fluxschema.yml", import.meta.url),
    "utf8",
  );
  const installedVersion = installer.match(
    /kubernetes-operator\/releases\/download\/(v\d+\.\d+\.\d+)\//,
  );
  const schemaVersion = validationConfig.match(
    /kubernetes\/schemas\/doppler-operator-(v\d+\.\d+\.\d+)/,
  );

  assert.ok(installedVersion, "the Doppler Operator URL must pin a version");
  assert.ok(schemaVersion, "the Doppler schema catalog must pin a version");
  assert.equal(schemaVersion[1], installedVersion[1]);
  assert.match(installer, /--proto '=https'/);
  assert.match(installer, /--proto-redir '=https'/);
  assert.match(installer, /--tlsv1\.2/);
});

test("the vector overlay keeps the controller GPU-free on the RTX 4080 laptop", () => {
  const resources = parseResources(overlays.vector);
  const deployment = resource(resources, "Deployment", "t3-code", "t3-code");
  const devicePlugin = resource(
    resources,
    "DaemonSet",
    "nvidia-device-plugin-daemonset",
    "kube-system",
  );
  const operatorVolume = resource(
    resources,
    "PersistentVolume",
    "t3-code-vector-development",
  );
  const cacheVolume = resource(
    resources,
    "PersistentVolume",
    "t3-code-vector-development-cache",
  );
  const runtimeSecret = resource(
    resources,
    "DopplerSecret",
    "t3-code",
    "t3-code",
  );
  const posthogReadSecret = resource(
    resources,
    "DopplerSecret",
    "t3-code-posthog-read",
    "t3-code",
  );
  const dopplerWrapper = resources.find(
    ({ kind, metadata }) =>
      kind === "ConfigMap" &&
      metadata.namespace === "t3-code" &&
      metadata.name.startsWith("vector-doppler-wrapper-"),
  );
  assert.ok(dopplerWrapper);
  const podSpec = valueAt(deployment, ["spec", "template", "spec"]);
  assert.ok(typeof podSpec === "object" && podSpec !== null);
  assert.equal((podSpec as Record<string, unknown>).runtimeClassName, undefined);
  assert.deepEqual(valueAt(podSpec, ["nodeSelector"]), {
    "homelab.dev/accelerator": "nvidia",
    "homelab.dev/capability": "agent-workspace",
    "homelab.dev/location": "home",
    "homelab.dev/power-profile": "mains-dependent",
  });

  const containers = valueAt(podSpec, ["containers"]);
  assert.ok(Array.isArray(containers));
  const t3Container = containers.find(
    (container) => container.name === "t3-code",
  ) as Record<string, unknown> | undefined;
  const dockerContainer = containers.find(
    (container) => container.name === "docker",
  ) as Record<string, unknown> | undefined;
  assert.ok(t3Container);
  assert.ok(dockerContainer);
  assert.deepEqual(valueAt(t3Container, ["securityContext", "appArmorProfile"]), {
    localhostProfile: "t3-code-agent-browser",
    type: "Localhost",
  });
  assert.deepEqual(valueAt(t3Container, ["securityContext", "seccompProfile"]), {
    type: "Unconfined",
  });
  const initContainers = valueAt(podSpec, ["initContainers"]);
  assert.ok(Array.isArray(initContainers));
  for (const container of [...initContainers, dockerContainer]) {
    const securityContext = container.securityContext as
      | Record<string, unknown>
      | undefined;
    assert.equal(securityContext?.appArmorProfile, undefined);
  }
  assert.equal(valueAt(t3Container, ["resources", "limits", "cpu"]), "20");
  assert.equal(valueAt(t3Container, ["resources", "limits", "memory"]), "40Gi");
  const t3Limits = valueAt(t3Container, ["resources", "limits"]);
  assert.ok(typeof t3Limits === "object" && t3Limits !== null);
  assert.equal(
    (t3Limits as Record<string, unknown>)["nvidia.com/gpu"],
    undefined,
  );
  const t3Environment = valueAt(t3Container, ["env"]);
  assert.ok(Array.isArray(t3Environment));
  assert.deepEqual(
    t3Environment.find(
      (variable) =>
        typeof variable === "object" &&
        variable !== null &&
        (variable as Record<string, unknown>).name === "PATH",
    ),
    {
      name: "PATH",
      value:
        "/opt/vector/bin:/data/home/.local/share/mise/shims:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    },
  );
  assert.match(
    String(valueAt(dopplerWrapper, ["data", "doppler"])),
    /DOPPLER_TOKEN_PERSONAL_SITE/,
  );
  assert.match(
    String(valueAt(dopplerWrapper, ["data", "work-graph"])),
    /exec \/usr\/local\/bin\/work-graph "\$@"/,
  );
  assert.match(
    String(valueAt(dopplerWrapper, ["data", "posthog-query"])),
    /api\/projects\/\$\{project_id\}\/query\//,
  );
  assert.match(
    String(valueAt(dopplerWrapper, ["data", "posthog-query"])),
    /homepage-vitals/,
  );
  for (const name of [
    "POSTHOG_PROJECT_ID",
    "POSTHOG_QUERY_HOST",
    "POSTHOG_PERSONAL_API_KEY",
  ]) {
    assert.deepEqual(
      t3Environment.find(
        (variable) =>
          typeof variable === "object" &&
          variable !== null &&
          (variable as Record<string, unknown>).name === name,
      ),
      {
        name,
        valueFrom: {
          secretKeyRef: {
            key: name,
            name: "t3-code-posthog-read",
            optional: false,
          },
        },
      },
    );
  }
  const t3VolumeMounts = valueAt(t3Container, ["volumeMounts"]);
  assert.ok(Array.isArray(t3VolumeMounts));
  assert.deepEqual(
    t3VolumeMounts.find(
      (volumeMount) =>
        typeof volumeMount === "object" &&
        volumeMount !== null &&
        (volumeMount as Record<string, unknown>).name ===
          "vector-doppler-wrapper",
    ),
    {
      mountPath: "/opt/vector/bin",
      name: "vector-doppler-wrapper",
      readOnly: true,
    },
  );
  const podVolumes = valueAt(podSpec, ["volumes"]);
  assert.ok(Array.isArray(podVolumes));
  assert.deepEqual(
    podVolumes.find((volume) => volume.name === "pathologize-image-import"),
    {
      name: "pathologize-image-import",
      hostPath: { path: "/run/vector-pathologize-image-import", type: "Directory" },
    },
  );
  for (const container of [...containers, ...initContainers]) {
    const mounts = valueAt(container, ["volumeMounts"]);
    const importerMounts = Array.isArray(mounts)
      ? mounts.filter((mount) => mount.name === "pathologize-image-import")
      : [];
    assert.deepEqual(
      importerMounts,
      container.name === "t3-code"
        ? [{
            name: "pathologize-image-import",
            mountPath: "/run/vector-pathologize-image-import",
            readOnly: true,
          }]
        : [],
    );
  }
  const dopplerWrapperVolume = podVolumes.find(
    (volume) =>
      typeof volume === "object" &&
      volume !== null &&
      (volume as Record<string, unknown>).name === "vector-doppler-wrapper",
  );
  assert.ok(
    typeof dopplerWrapperVolume === "object" &&
      dopplerWrapperVolume !== null,
  );
  const dopplerWrapperConfigMapName = valueAt(dopplerWrapperVolume, [
    "configMap",
    "name",
  ]);
  assert.equal(dopplerWrapperConfigMapName, dopplerWrapper.metadata.name);
  assert.deepEqual(
    dopplerWrapperVolume,
    {
      configMap: {
        defaultMode: 365,
        name: dopplerWrapperConfigMapName,
      },
      name: "vector-doppler-wrapper",
    },
  );
  assert.equal(valueAt(dockerContainer, ["resources", "limits", "cpu"]), "8");
  assert.equal(
    valueAt(dockerContainer, ["resources", "limits", "memory"]),
    "12Gi",
  );

  assert.equal(
    valueAt(operatorVolume, ["spec", "local", "path"]),
    "/srv/vector-development/t3-code",
  );
  assert.equal(valueAt(operatorVolume, ["spec", "capacity", "storage"]), "500Gi");
  assert.equal(
    valueAt(cacheVolume, ["spec", "local", "path"]),
    "/srv/vector-development/t3-code-cache",
  );
  assert.equal(valueAt(cacheVolume, ["spec", "capacity", "storage"]), "250Gi");
  assert.equal(valueAt(runtimeSecret, ["spec", "config"]), "prd_vector_development");
  assert.equal(
    valueAt(posthogReadSecret, ["spec", "project"]),
    "personal-site",
  );
  assert.equal(
    valueAt(posthogReadSecret, ["spec", "config"]),
    "dev_agent_observability",
  );
  assert.equal(
    valueAt(posthogReadSecret, ["spec", "tokenSecret", "name"]),
    "doppler-posthog-read-token",
  );
  assert.deepEqual(valueAt(posthogReadSecret, ["spec", "secrets"]), [
    "POSTHOG_PROJECT_ID",
    "POSTHOG_QUERY_HOST",
    "POSTHOG_PERSONAL_API_KEY",
  ]);

  const devicePluginContainers = valueAt(devicePlugin, [
    "spec",
    "template",
    "spec",
    "containers",
  ]);
  assert.ok(Array.isArray(devicePluginContainers));
  const devicePluginContainer = devicePluginContainers.find(
    (container) => container.name === "nvidia-device-plugin",
  ) as Record<string, unknown> | undefined;
  assert.ok(devicePluginContainer);
  const devicePluginEnvironment = valueAt(devicePluginContainer, ["env"]);
  assert.ok(Array.isArray(devicePluginEnvironment));
  assert.deepEqual(
    devicePluginEnvironment.find(
      (variable) => variable.name === "DEVICE_ID_STRATEGY",
    ),
    { name: "DEVICE_ID_STRATEGY", value: "uuid" },
  );
  assert.match(
    String(
      valueAt(devicePlugin, [
        "spec",
        "template",
        "spec",
        "containers",
        0,
        "image",
      ]),
    ),
    /^nvcr\.io\/nvidia\/k8s-device-plugin@sha256:[a-f0-9]{64}$/,
  );
  assert.equal(
    valueAt(devicePlugin, ["spec", "template", "spec", "runtimeClassName"]),
    "nvidia",
  );
});

test("Vector exports bounded DCGM metrics through OpenTelemetry to Netdata", () => {
  const resources = parseResources(overlays.vector);
  const namespace = resource(resources, "Namespace", "gpu-telemetry");
  const serviceAccount = resource(
    resources,
    "ServiceAccount",
    "dcgm-exporter",
    "gpu-telemetry",
  );
  const daemonSet = resource(
    resources,
    "DaemonSet",
    "dcgm-exporter",
    "gpu-telemetry",
  );
  const service = resource(
    resources,
    "Service",
    "dcgm-exporter",
    "gpu-telemetry",
  );
  const networkPolicy = resource(
    resources,
    "NetworkPolicy",
    "dcgm-exporter",
    "gpu-telemetry",
  );
  const metricsConfig = resource(
    resources,
    "ConfigMap",
    "dcgm-exporter-metrics",
    "gpu-telemetry",
  );
  const podSpec = valueAt(daemonSet, ["spec", "template", "spec"]);
  assert.ok(typeof podSpec === "object" && podSpec !== null);
  const containers = valueAt(podSpec, ["containers"]);
  assert.ok(Array.isArray(containers));
  assert.equal(containers.length, 1);
  const exporter = containers[0] as Record<string, unknown>;
  const securityContext = valueAt(exporter, ["securityContext"]);
  assert.ok(typeof securityContext === "object" && securityContext !== null);
  const metrics = String(valueAt(metricsConfig, ["data", "counters.csv"]));

  assert.equal(
    valueAt(namespace, ["metadata", "labels", "pod-security.kubernetes.io/audit"]),
    "restricted",
  );
  assert.equal(valueAt(serviceAccount, ["automountServiceAccountToken"]), false);
  assert.equal(valueAt(podSpec, ["automountServiceAccountToken"]), false);
  assert.equal(valueAt(podSpec, ["runtimeClassName"]), "nvidia");
  assert.deepEqual(valueAt(podSpec, ["nodeSelector"]), {
    "homelab.dev/accelerator": "nvidia",
    "kubernetes.io/hostname": "vector-development",
  });
  assert.equal((podSpec as Record<string, unknown>).hostPID, undefined);
  assert.equal((podSpec as Record<string, unknown>).hostNetwork, undefined);
  assert.match(
    String(valueAt(exporter, ["image"])),
    /^nvcr\.io\/nvidia\/k8s\/dcgm-exporter:4\.6\.1-4\.8\.4-distroless@sha256:[a-f0-9]{64}$/,
  );
  const exporterEnvironment = valueAt(exporter, ["env"]);
  assert.ok(Array.isArray(exporterEnvironment));
  assert.deepEqual(
    exporterEnvironment.find(
      ({ name }) => name === "DCGM_EXPORTER_KUBERNETES_GPU_ID_TYPE",
    ),
    {
      name: "DCGM_EXPORTER_KUBERNETES_GPU_ID_TYPE",
      value: "uid",
    },
  );
  assert.deepEqual(valueAt(securityContext, ["capabilities", "drop"]), ["ALL"]);
  assert.equal(valueAt(securityContext, ["allowPrivilegeEscalation"]), false);
  assert.equal((securityContext as Record<string, unknown>).privileged, undefined);
  assert.equal(valueAt(securityContext, ["readOnlyRootFilesystem"]), true);
  const volumes = valueAt(podSpec, ["volumes"]);
  assert.ok(Array.isArray(volumes));
  assert.deepEqual(
    volumes.filter((volume) => "hostPath" in volume),
    [
      {
        hostPath: {
          path: "/var/lib/kubelet/pod-resources",
          type: "Directory",
        },
        name: "pod-resources",
      },
    ],
  );
  for (const probe of ["startupProbe", "readinessProbe", "livenessProbe"]) {
    assert.equal(valueAt(exporter, [probe, "httpGet", "path"]), "/health");
  }
  assert.match(metrics, /^DCGM_FI_DEV_GPU_UTIL,/m);
  assert.match(metrics, /^DCGM_FI_DEV_FB_USED,/m);
  assert.match(metrics, /^DCGM_FI_DEV_POWER_USAGE,/m);
  assert.match(metrics, /^DCGM_FI_DEV_CLOCK_THROTTLE_REASONS,/m);
  assert.doesNotMatch(metrics, /DCGM_FI_PROF_/);
  assert.equal(valueAt(service, ["spec", "type"]), "ClusterIP");
  assert.equal(valueAt(service, ["spec", "internalTrafficPolicy"]), "Local");
  assert.deepEqual(valueAt(networkPolicy, ["spec", "policyTypes"]), [
    "Ingress",
    "Egress",
  ]);
  assert.deepEqual(valueAt(networkPolicy, ["spec", "egress"]), []);

  const collectorText = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/opentelemetry-collector.yaml",
      import.meta.url,
    ),
    "utf8",
  );
  const collectorDocuments = parseAllDocuments(collectorText);
  assert.deepEqual(collectorDocuments[0]?.errors, []);
  const collector = collectorDocuments[0]?.toJS() as Record<string, unknown>;
  assert.equal(
    valueAt(collector, [
      "receivers",
      "prometheus/dcgm",
      "config",
      "scrape_configs",
      0,
      "static_configs",
      0,
      "targets",
      0,
    ]),
    "127.0.0.1:19400",
  );
  assert.equal(
    valueAt(collector, ["exporters", "otlp/netdata", "endpoint"]),
    "127.0.0.1:4317",
  );
  assert.equal((valueAt(collector, ["exporters"]) as Record<string, unknown>)["otlphttp/posthog"], undefined);
  assert.deepEqual(
    valueAt(collector, ["service", "pipelines", "metrics/gpu", "exporters"]),
    ["otlp/netdata"],
  );

  const hostConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );
  const gpuHealthCollector = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/collect-gpu-health.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const gpuHealthAlarms = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/netdata/health.d/vector-development-gpu.conf",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(hostConfig, /services = \{[\s\S]*?netdata = \{[\s\S]*?retention = "7d"/);
  assert.match(hostConfig, /systemd\.services\.vector-development-dcgm-proxy/);
  assert.match(hostConfig, /systemd\.timers\.vector-development-gpu-health/);
  assert.match(hostConfig, /health\.d\/vector-development-gpu\.conf/);
  assert.match(hostConfig, /systemd\.services\.opentelemetry-collector/);
  assert.match(gpuHealthCollector, /DCGM_FI_DEV_CLOCK_THROTTLE_REASONS/);
  assert.match(gpuHealthCollector, /int\(reasons \/ 32\) % 4/);
  assert.match(gpuHealthCollector, /vector_development\.gpu\.allocatable/);
  for (const alarm of [
    "vector_gpu_device_plugin_down",
    "vector_gpu_metrics_down",
    "vector_gpu_not_allocatable",
    "vector_gpu_xid_error",
    "vector_gpu_thermal_throttle",
    "vector_gpu_power_brake",
    "vector_gpu_temperature",
    "vector_gpu_framebuffer_pressure",
  ]) {
    assert.match(gpuHealthAlarms, new RegExp(`alarm: ${alarm}`));
  }
  assert.doesNotMatch(collectorText, /posthog/i);
});

test("the Vector GPU health collector derives actionable Netdata signals", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-gpu-health-"));
  const collector = fileURLToPath(
    new URL(
      "../../nix/hosts/vector-development/scripts/collect-gpu-health.bash",
      import.meta.url,
    ),
  );
  const k3s = join(temporaryDirectory, "k3s");
  const curl = join(temporaryDirectory, "curl");
  const sink = join(temporaryDirectory, "statsd.txt");

  try {
    writeFileSync(
      k3s,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ " $* " == *" get daemonset "* ]]; then
  printf '%s\n' '{"status":{"desiredNumberScheduled":1,"numberAvailable":1}}'
else
  printf '1'
fi
`,
    );
    writeFileSync(
      curl,
      `#!/usr/bin/env bash
set -euo pipefail
cat <<'METRICS'
DCGM_FI_DEV_GPU_UTIL{gpu="0"} 75
DCGM_FI_DEV_XID_ERRORS{gpu="0"} 31
DCGM_FI_DEV_GPU_TEMP{gpu="0"} 84
DCGM_FI_DEV_FB_USED{gpu="0"} 900
DCGM_FI_DEV_FB_FREE{gpu="0"} 100
DCGM_FI_DEV_CLOCK_THROTTLE_REASONS{gpu="0"} 100
METRICS
`,
    );
    chmodSync(k3s, 0o755);
    chmodSync(curl, 0o755);
    run("bash", [collector], undefined, {
      ...process.env,
      PATH: `${temporaryDirectory}:${process.env.PATH ?? ""}`,
      VECTOR_GPU_STATSD_SINK: sink,
    });
    const metrics = readFileSync(sink, "utf8");
    for (const expected of [
      "vector_development.gpu.plugin_up:1|g",
      "vector_development.gpu.metrics_up:1|g",
      "vector_development.gpu.allocatable:1|g",
      "vector_development.gpu.xid_code:31|g",
      "vector_development.gpu.temperature_c:84|g",
      "vector_development.gpu.fb_used_percent:90|g",
      "vector_development.gpu.thermal_throttle:1|g",
      "vector_development.gpu.power_brake:0|g",
      "vector_development.gpu.power_cap:1|g",
    ]) {
      assert.ok(metrics.includes(expected), expected);
    }
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("Vector T3 sessions can launch only bounded GPU benchmark Jobs", () => {
  const resources = parseResources(overlays.vector);
  const namespace = resource(resources, "Namespace", "gpu-benchmarks");
  const serviceAccount = resource(
    resources,
    "ServiceAccount",
    "gpu-benchmark",
    "gpu-benchmarks",
  );
  const role = resource(
    resources,
    "Role",
    "gpu-benchmark-launcher",
    "gpu-benchmarks",
  );
  const roleBinding = resource(
    resources,
    "RoleBinding",
    "t3-code-gpu-benchmark-launcher",
    "gpu-benchmarks",
  );
  const networkPolicy = resource(
    resources,
    "NetworkPolicy",
    "deny-all",
    "gpu-benchmarks",
  );
  const policyNames = [
    "vector-gpu-benchmark-job-contract",
    "vector-gpu-benchmark-pod-isolation",
    "vector-gpu-benchmark-workload",
  ] as const;
  const policies = policyNames.map((name) =>
    resource(resources, "ValidatingAdmissionPolicy", name),
  );
  const bindings = policyNames.map((name) =>
    resource(resources, "ValidatingAdmissionPolicyBinding", name),
  );

  assert.equal(
    valueAt(namespace, ["metadata", "labels", "pod-security.kubernetes.io/enforce"]),
    "restricted",
  );
  assert.equal(valueAt(serviceAccount, ["automountServiceAccountToken"]), false);
  assert.deepEqual(valueAt(roleBinding, ["subjects"]), [
    {
      kind: "ServiceAccount",
      name: "t3-code",
      namespace: "t3-code",
    },
  ]);
  assert.deepEqual(valueAt(roleBinding, ["roleRef"]), {
    apiGroup: "rbac.authorization.k8s.io",
    kind: "Role",
    name: "gpu-benchmark-launcher",
  });
  assert.deepEqual(valueAt(role, ["rules"]), [
    {
      apiGroups: ["batch"],
      resources: ["jobs"],
      verbs: ["create", "delete", "get", "list", "watch"],
    },
    {
      apiGroups: [""],
      resources: ["pods"],
      verbs: ["get", "list", "watch"],
    },
    {
      apiGroups: [""],
      resources: ["pods/log"],
      verbs: ["get"],
    },
  ]);
  assert.deepEqual(valueAt(networkPolicy, ["spec", "ingress"]), []);
  assert.deepEqual(valueAt(networkPolicy, ["spec", "egress"]), []);
  for (const [index, policy] of policies.entries()) {
    const binding = bindings[index]!;
    assert.equal(valueAt(policy, ["spec", "failurePolicy"]), "Fail");
    assert.deepEqual(valueAt(policy, ["spec", "matchConditions"]), [
      {
        expression: "request.namespace == 'gpu-benchmarks'",
        name: "gpu-benchmarks-namespace",
      },
    ]);
    assert.equal(valueAt(binding, ["spec", "policyName"]), policyNames[index]);
    assert.deepEqual(valueAt(binding, ["spec", "validationActions"]), ["Deny"]);
    assert.equal(
      (valueAt(binding, ["spec"]) as Record<string, unknown>).matchResources,
      undefined,
    );
  }
  const validationsByPolicy = policies.map((policy) => {
    const validations = valueAt(policy, ["spec", "validations"]);
    assert.ok(Array.isArray(validations));
    return validations;
  });
  assert.deepEqual(
    validationsByPolicy.map((validations) => validations.length),
    [3, 4, 5],
  );
  const expressions = validationsByPolicy
    .flat()
    .map(({ expression }) => expression)
    .join("\n");
  for (const requiredControl of [
    "activeDeadlineSeconds <= 1800",
    "ttlSecondsAfterFinished <= 3600",
    "automountServiceAccountToken == false",
    "runtimeClassName == 'nvidia'",
    "hostNetwork == false",
    "hostPID == false",
    "hostIPC == false",
    "!has(object.spec.template.spec.initContainers)",
    "!has(object.spec.template.spec.ephemeralContainers)",
    "!has(object.spec.template.spec.imagePullSecrets)",
    "securityContext.privileged == false",
    "capabilities.drop == ['ALL']",
    "!has(variable.valueFrom)",
    "'nvidia.com/gpu'",
    "gpu-benchmark.homelab.dev/mode",
    "pathologize-gpu-decode-benchmark",
    "--sample=none",
    "quantity('16Gi')",
    "quantity('8Gi')",
    "emptyDir",
    "!has(object.spec.template.spec.volumes[0].emptyDir.medium)",
    "subPathExpr",
    "mountPropagation",
  ]) {
    assert.ok(expressions.includes(requiredControl), requiredControl);
  }
  assert.match(expressions, /@sha256:\[a-f0-9\]\{64\}/);

  const deployment = resource(resources, "Deployment", "t3-code", "t3-code");
  const podSpec = valueAt(deployment, ["spec", "template", "spec"]);
  const containers = valueAt(podSpec, ["containers"]);
  assert.ok(Array.isArray(containers));
  const t3Container = containers.find(({ name }) => name === "t3-code");
  const dockerContainer = containers.find(({ name }) => name === "docker");
  assert.ok(t3Container);
  assert.ok(dockerContainer);
  const t3Mounts = valueAt(t3Container, ["volumeMounts"]);
  assert.ok(Array.isArray(t3Mounts));
  assert.deepEqual(
    t3Mounts.find(({ name }) => name === "gpu-benchmark-kubernetes-api"),
    {
      mountPath: "/var/run/secrets/kubernetes.io/serviceaccount",
      name: "gpu-benchmark-kubernetes-api",
      readOnly: true,
    },
  );
  const dockerMounts = valueAt(dockerContainer, ["volumeMounts"]);
  assert.ok(Array.isArray(dockerMounts));
  assert.equal(
    dockerMounts.find(({ name }) => name === "gpu-benchmark-kubernetes-api"),
    undefined,
  );
  const podVolumes = valueAt(podSpec, ["volumes"]);
  assert.ok(Array.isArray(podVolumes));
  const tokenVolume = podVolumes.find(
    ({ name }) => name === "gpu-benchmark-kubernetes-api",
  );
  assert.ok(tokenVolume);
  assert.equal(
    valueAt(tokenVolume, ["projected", "sources", 0, "serviceAccountToken", "expirationSeconds"]),
    3600,
  );
  assert.equal(
    (
      valueAt(tokenVolume, [
        "projected",
        "sources",
        0,
        "serviceAccountToken",
      ]) as Record<string, unknown>
    ).audience,
    undefined,
  );
});

test("the Vector benchmark launcher renders the admitted Job contract", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "gpu-benchmark-"));
  const kubectl = join(temporaryDirectory, "kubectl");
  const launcher = fileURLToPath(
    new URL("../../nix/scripts/vector-gpu-benchmark.sh", import.meta.url),
  );
  const launcherText = readFileSync(launcher, "utf8");
  const image = `nvcr.io/nvidia/cuda-sample@sha256:${"a".repeat(64)}`;

  try {
    writeFileSync(
      kubectl,
      `#!/usr/bin/env bash
set -euo pipefail
test "$1" = --namespace
test "$2" = gpu-benchmarks
test "$3" = create
test "$4" = --filename
test "$5" = -
cat
`,
    );
    chmodSync(kubectl, 0o755);
    const rendered = run(
      "bash",
      [launcher, "create", "smoke-001", image, "--", "--iterations", "10"],
      undefined,
      {
        ...process.env,
        PATH: `${temporaryDirectory}:${process.env.PATH ?? ""}`,
      },
    ).stdout;
    const job = JSON.parse(rendered) as KubernetesResource;
    assert.equal(job.apiVersion, "batch/v1");
    assert.equal(job.kind, "Job");
    assert.equal(job.metadata.name, "gpu-smoke-001");
    assert.equal(job.metadata.namespace, "gpu-benchmarks");
    assert.equal(
      valueAt(job, ["metadata", "labels", "gpu-benchmark.homelab.dev/run-id"]),
      "smoke-001",
    );
    assert.equal(
      valueAt(job, ["metadata", "labels", "gpu-benchmark.homelab.dev/mode"]),
      "benchmark",
    );
    assert.equal(valueAt(job, ["spec", "activeDeadlineSeconds"]), 1800);
    assert.equal(valueAt(job, ["spec", "backoffLimit"]), 0);
    assert.equal(valueAt(job, ["spec", "ttlSecondsAfterFinished"]), 3600);
    const podSpec = valueAt(job, ["spec", "template", "spec"]);
    assert.equal(valueAt(podSpec, ["automountServiceAccountToken"]), false);
    assert.equal(valueAt(podSpec, ["serviceAccountName"]), "gpu-benchmark");
    assert.equal(valueAt(podSpec, ["runtimeClassName"]), "nvidia");
    assert.deepEqual(valueAt(podSpec, ["nodeSelector"]), {
      "homelab.dev/accelerator": "nvidia",
      "kubernetes.io/hostname": "vector-development",
    });
    const container = valueAt(podSpec, ["containers", 0]);
    assert.equal(valueAt(container, ["image"]), image);
    assert.equal((container as Record<string, unknown>).command, undefined);
    assert.deepEqual(valueAt(container, ["args"]), ["--iterations", "10"]);
    assert.equal(
      valueAt(container, ["resources", "limits", "nvidia.com/gpu"]),
      "1",
    );
    assert.equal(valueAt(container, ["securityContext", "privileged"]), false);
    assert.deepEqual(valueAt(container, ["securityContext", "capabilities"]), {
      drop: ["ALL"],
    });
    assert.deepEqual(valueAt(podSpec, ["volumes"]), [
      {
        name: "tmp",
        emptyDir: { medium: "", sizeLimit: "1Gi" },
      },
    ]);

    const profiled = run(
      "bash",
      [launcher, "profile", "profile-001", image, "--", "python", "train.py"],
      undefined,
      {
        ...process.env,
        PATH: `${temporaryDirectory}:${process.env.PATH ?? ""}`,
      },
    ).stdout;
    const profileJob = JSON.parse(profiled) as KubernetesResource;
    assert.equal(
      valueAt(profileJob, ["metadata", "labels", "gpu-benchmark.homelab.dev/mode"]),
      "profile",
    );
    assert.deepEqual(
      valueAt(profileJob, ["spec", "template", "spec", "containers", 0, "command"]),
      [
        "nsys",
        "profile",
        "--sample=none",
        "--trace=cuda,nvtx,osrt",
        "--stats=true",
        "--force-overwrite=true",
        "--output=/tmp/profile",
      ],
    );
    assert.deepEqual(
      valueAt(profileJob, ["spec", "template", "spec", "containers", 0, "args"]),
      ["python", "train.py"],
    );

    const decoded = run(
      "bash",
      [launcher, "decode", "decode-001", image],
      undefined,
      {
        ...process.env,
        PATH: `${temporaryDirectory}:${process.env.PATH ?? ""}`,
      },
    ).stdout;
    const decodeJob = JSON.parse(decoded) as KubernetesResource;
    assert.equal(
      valueAt(decodeJob, ["metadata", "labels", "gpu-benchmark.homelab.dev/mode"]),
      "decode",
    );
    assert.deepEqual(
      valueAt(decodeJob, ["spec", "template", "spec", "containers", 0, "command"]),
      ["pathologize-gpu-decode-benchmark"],
    );
    assert.deepEqual(
      valueAt(decodeJob, ["spec", "template", "spec", "containers", 0, "args"]),
      ["run", "--fixture-root=/opt/pathologize/fixtures/cptac-coad-dicom"],
    );

    const smokeManifest = join(temporaryDirectory, "smoke.json");
    writeFileSync(
      kubectl,
      `#!/usr/bin/env bash
set -euo pipefail
test "$1" = --namespace
test "$2" = gpu-benchmarks
case "$3" in
  create)
    cat >"${smokeManifest}"
    ;;
  wait)
    ;;
  logs)
    echo "Test PASSED"
    ;;
  delete)
    ;;
  *)
    exit 2
    ;;
esac
`,
    );
    chmodSync(kubectl, 0o755);
    const smokeResult = run(
      "bash",
      [launcher, "smoke", "smoke-test"],
      undefined,
      {
        ...process.env,
        PATH: `${temporaryDirectory}:${process.env.PATH ?? ""}`,
      },
    ).stdout;
    assert.match(smokeResult, /Test PASSED/);
    const smokeJob = JSON.parse(
      readFileSync(smokeManifest, "utf8"),
    ) as KubernetesResource;
    assert.equal(
      valueAt(smokeJob, ["metadata", "labels", "gpu-benchmark.homelab.dev/mode"]),
      "smoke",
    );
    assert.equal(
      valueAt(smokeJob, ["spec", "template", "spec", "containers", 0, "image"]),
      "nvcr.io/nvidia/k8s/cuda-sample@sha256:7c7540bdf1f942d4fb6db97069fd6c289471b54ac29e3c7fcdf914cf77af7d41",
    );
    assert.match(launcherText, /Test PASSED/);
    assert.match(launcherText, /--for=condition=complete/);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Pathologize GPU benchmark image pins CUDA dependencies and public inputs", () => {
  const dockerfile = readFileSync(
    new URL(
      "../../ml-pipelines/pathologize-tiling-benchmark/container/Dockerfile",
      import.meta.url,
    ),
    "utf8",
  );
  const installer = readFileSync(
    new URL(
      "../../ml-pipelines/pathologize-tiling-benchmark/container/install.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const buildScript = readFileSync(
    new URL(
      "../../ml-pipelines/pathologize-tiling-benchmark/scripts/build-gpu-image.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const checkScript = readFileSync(
    new URL(
      "../../ml-pipelines/pathologize-tiling-benchmark/scripts/check-gpu-image.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const pushScript = readFileSync(
    new URL(
      "../../ml-pipelines/pathologize-tiling-benchmark/scripts/push-gpu-image.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const loadScript = readFileSync(
    new URL("../scripts/load-vector-pathologize-gpu-image.sh", import.meta.url),
    "utf8",
  );
  const homelabMise = readFileSync(
    new URL("../mise.toml", import.meta.url),
    "utf8",
  );
  const benchmarkMise = readFileSync(
    new URL(
      "../../ml-pipelines/pathologize-tiling-benchmark/mise.toml",
      import.meta.url,
    ),
    "utf8",
  );

  assert.match(
    dockerfile,
    /^FROM docker\.io\/nvidia\/cuda:[^@]+@sha256:[a-f0-9]{64}$/m,
  );
  assert.match(
    dockerfile,
    /^FROM ghcr\.io\/astral-sh\/uv:[^@]+@sha256:[a-f0-9]{64} AS uv$/m,
  );
  assert.match(dockerfile, /pathologize-tiling-benchmark\/uv\.lock/);
  assert.match(dockerfile, /COPY ml-pipelines\/pathologize-data-registry\/data\/raw\/cptac-coad-idc/);
  assert.match(dockerfile, /USER 1000:1000/);
  assert.match(dockerfile, /ENTRYPOINT \["pathologize-model-loader-benchmark"\]/);
  assert.match(installer, /uv sync/);
  assert.match(installer, /--locked/);
  assert.match(installer, /--extra cuda/);
  assert.match(installer, /--extra model/);
  assert.match(installer, /--no-editable/);
  assert.match(
    installer,
    /pathologize-benchmark-image-check dependencies --profile "\$\{profile\}"/,
  );
  assert.doesNotMatch(installer, /pip install/);
  assert.match(buildScript, /--platform linux\/amd64/);
  assert.match(buildScript, /--pull=false/);
  assert.match(checkScript, /image_id=\$\(docker image inspect/);
  assert.doesNotMatch(checkScript, /docker run[\s\S]*?"\$\{image\}"/);
  assert.match(pushScript, /check-gpu-image\.sh" "\$\{image_id\}"/);
  assert.match(pushScript, /docker image tag "\$\{image_id\}" "\$\{image\}"/);
  assert.match(pushScript, /resolved_id=\$\(docker image inspect/);
  assert.match(pushScript, /docker push "\$\{image\}"/);
  assert.match(
    loadScript,
    /^target=\$\{VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development\.tailaa0e46\.ts\.net\}$/m,
  );
  assert.match(loadScript, /gzip --decompress --stdout \| k3s ctr images import -/);
  assert.match(loadScript, /k3s ctr images list "name==\$\{image\}"/);
  assert.match(loadScript, /k3s ctr images tag --force "\$\{image\}" "\$\{reference\}"/);
  assert.match(loadScript, /k3s ctr images list "name==\$\{reference\}"/);
  assert.match(loadScript, /test "\$\{resolved_digest\}" = "\$\{digest\}"/);
  assert.doesNotMatch(loadScript, /k3s ctr images info/);
  assert.match(loadScript, /k3s crictl inspecti/);
  assert.match(loadScript, /\.metadata\.labels\.homelab\\\.dev\/location/);
  assert.match(
    benchmarkMise,
    /\[tasks\.gpu-image-push\][\s\S]*?depends = \["gpu-image-check"\]/,
  );
  assert.match(
    homelabMise,
    /\[tasks\.pathologize-gpu-image-load-vector\][\s\S]*?depends = \["\/\/ml-pipelines\/pathologize-tiling-benchmark:gpu-image-check"\]/,
  );
});

test("the Vector Pathologize image loader verifies its digest-qualified alias", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "pathologize-image-loader-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const aliasMarker = join(temporaryDirectory, "digest-alias-created");
  const knownHosts = join(temporaryDirectory, "known-hosts");
  const loader = fileURLToPath(
    new URL("../scripts/load-vector-pathologize-gpu-image.sh", import.meta.url),
  );
  const fakeCommand = fileURLToPath(
    new URL("pathologize-gpu-image-loader-fixture.sh", import.meta.url),
  );
  const digest = `sha256:${"a".repeat(64)}`;
  const reference = `ghcr.io/robbie-palmer/pathologize-gpu-benchmark@${digest}`;

  mkdirSync(binDirectory);
  for (const command of ["docker", "gzip", "hostname", "k3s", "ssh", "ssh-keygen"]) {
    symlinkSync(fakeCommand, join(binDirectory, command));
  }

  const environment = {
    ...process.env,
    PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
    HOME: temporaryDirectory,
    FAKE_K3S_ALIAS_MARKER: aliasMarker,
    VECTOR_DEVELOPMENT_KNOWN_HOSTS_FILE: knownHosts,
  };
  const execute = (overrides: NodeJS.ProcessEnv = {}) => {
    rmSync(aliasMarker, { force: true });
    return spawnSync("bash", [loader], {
      encoding: "utf8",
      env: { ...environment, ...overrides },
      timeout: 30_000,
    });
  };

  try {
    const success = execute();
    assert.equal(success.status, 0, success.stderr);
    assert.equal(success.stdout, `${reference}\n`);
    assert.equal(existsSync(aliasMarker), true);

    const mismatch = execute({ FAKE_RESOLVED_DIGEST: `sha256:${"b".repeat(64)}` });
    assert.notEqual(mismatch.status, 0);
    assert.equal(mismatch.stdout, "");

    const missingFromCri = execute({ FAKE_CRI_INSPECT_FAILURE: "true" });
    assert.notEqual(missingFromCri.status, 0);
    assert.equal(missingFromCri.stdout, "");
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector workspace image provides the required glibc version", () => {
  const dockerfile = readFileSync(
    new URL("../../containers/images/t3-code-image/Dockerfile", import.meta.url),
    "utf8",
  );
  const imageCheck = readFileSync(
    new URL("../scripts/check-t3-image.sh", import.meta.url),
    "utf8",
  );
  const packagePins = readFileSync(
    new URL("../../containers/images/t3-code-image/bindep.txt", import.meta.url),
    "utf8",
  );
  const renovateConfig = readFileSync(
    new URL("../../renovate.json", import.meta.url),
    "utf8",
  );
  const nodeBaseImages = dockerfile.match(/^FROM node:[^\n]+$/gm) ?? [];

  assert.equal(nodeBaseImages.length, 3);
  for (const image of nodeBaseImages) {
    assert.match(
      image,
      /^FROM node:\d+\.\d+\.\d+-trixie-slim@sha256:[a-f0-9]{64}(?: AS [a-z-]+)?$/,
    );
  }
  assert.match(
    imageCheck,
    /dpkg --compare-versions "\$\{glibc_version#glibc \}" ge 2\.39/,
  );
  assert.doesNotMatch(packagePins, /deb12|bookworm/i);
  assert.doesNotMatch(renovateConfig, /bookworm/i);
  assert.match(renovateConfig, /suite=trixie(?:-updates|-security)?/);
});

test("the Vector vulnerability reconciler mounts policy and launches workers through T3", () => {
  const resources = parseResources(overlays.vector);
  const deployment = resource(resources, "Deployment", "t3-code", "t3-code");
  const service = resource(resources, "Service", "t3-code", "t3-code");
  const controllerConfig = resources.find(
    ({ kind, metadata }) =>
      kind === "ConfigMap" &&
      metadata.namespace === "t3-code" &&
      metadata.name.startsWith("agent-coordinator-vulnerability-controller-"),
  );
  const controllerRuntime = resources.find(
    ({ kind, metadata }) =>
      kind === "ConfigMap" &&
      metadata.namespace === "t3-code" &&
      metadata.name.startsWith("agent-coordinator-vulnerability-runtime-"),
  );
  assert.ok(controllerConfig);
  assert.ok(controllerRuntime);
  assert.equal(valueAt(service, ["spec", "type"]), "NodePort");
  assert.equal(
    resources.some(({ kind }) => kind === "Ingress" || kind === "Gateway"),
    false,
  );
  assert.equal(
    resources.some(
      ({ kind, spec }) =>
        kind === "Service" &&
        typeof spec === "object" &&
        spec !== null &&
        (spec as Record<string, unknown>).type === "LoadBalancer",
    ),
    false,
  );

  const expectedPolicy = readFileSync(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/controller-policy.json",
      import.meta.url,
    ),
    "utf8",
  );
  assert.equal(valueAt(controllerConfig, ["data", "controller-policy.json"]), expectedPolicy);
  const controllerLauncher = valueAt(controllerRuntime, [
    "data",
    "run-vulnerability-controller",
  ]);
  const controllerTokenIssuer = valueAt(controllerRuntime, [
    "data",
    "issue-controller-token",
  ]);
  const controllerCheckoutRefresh = valueAt(controllerRuntime, [
    "data",
    "refresh-vulnerability-controller-checkout",
  ]);
  const controllerTokenMinter = valueAt(controllerRuntime, [
    "data",
    "mint-controller-token",
  ]);
  const t3Launcher = valueAt(controllerRuntime, ["data", "run-t3-code"]);
  assert.equal(typeof controllerLauncher, "string");
  assert.equal(typeof controllerTokenIssuer, "string");
  assert.equal(typeof controllerCheckoutRefresh, "string");
  assert.equal(typeof controllerTokenMinter, "string");
  assert.equal(typeof t3Launcher, "string");
  assert.match(controllerTokenIssuer as string, /--ttl 365d/);
  assert.match(controllerTokenIssuer as string, /--scope access:write/);
  assert.match(controllerTokenIssuer as string, /--scope orchestration:read/);
  assert.match(controllerTokenIssuer as string, /--scope orchestration:operate/);
  assert.match(controllerTokenIssuer as string, /T3_CONTROLLER_ROTATION_INTERVAL_SECONDS:-2160000/);
  assert.match(controllerTokenIssuer as string, /next_rotation_delay/);
  assert.match(controllerTokenIssuer as string, /remaining \/ 2/);
  assert.match(
    controllerTokenIssuer as string,
    /T3_CONTROLLER_TOKEN_RETRY_SECONDS:-2/,
  );
  assert.match(controllerTokenIssuer as string, /trap 'terminate 130' INT/);
  assert.match(controllerTokenIssuer as string, /trap 'terminate 143' TERM/);
  assert.match(
    controllerTokenIssuer as string,
    /T3_CONTROLLER_TOKEN_DIRECTORY:-\/var\/run\/t3-controller\/runtime/,
  );
  assert.match(
    controllerTokenIssuer as string,
    /T3_CONTROLLER_BOOTSTRAP_DIRECTORY:-\/var\/run\/t3-controller\/bootstrap/,
  );
  assert.match(controllerTokenIssuer as string, /node "\$\{controller_mint_script\}" &/);
  assert.match(controllerTokenIssuer as string, /mv -f -- "\$\{token_temporary\}"/);
  assert.match(controllerTokenMinter as string, /\/api\/auth\/pairing-token/);
  assert.match(controllerTokenMinter as string, /\/oauth\/token/);
  assert.match(
    controllerTokenMinter as string,
    /controllerScopes = \["orchestration:read", "orchestration:operate"\]/,
  );
  assert.match(controllerTokenMinter as string, /T3_ORIGIN must be an unauthenticated loopback/);
  assert.match(t3Launcher as string, /"\$\{controller_issuer\}" bootstrap/);
  assert.match(t3Launcher as string, /"\$\{controller_issuer\}" bootstrap-health/);
  assert.match(t3Launcher as string, /exec t3 serve/);
  assert.match(controllerLauncher as string, /T3_CONTROLLER_TOKEN_FILE/);
  assert.match(controllerLauncher as string, /AGENT_COORDINATOR_CHECKOUT_ROOT/);
  assert.match(controllerLauncher as string, /controller_project_root/);
  assert.match(controllerLauncher as string, /while true/);
  assert.match(controllerLauncher as string, /controller_status=\$\?/);
  assert.match(controllerLauncher as string, /retrying in \$\{controller_retry_seconds\} seconds/);
  assert.match(controllerLauncher as string, /prepare_controller &/);
  assert.match(controllerLauncher as string, /run_controller &/);
  assert.match(
    controllerLauncher as string,
    /mise run --skip-tools \/\/:install/,
  );
  assert.match(
    controllerLauncher as string,
    /MISE_EXEC_AUTO_INSTALL=false[\s\\]+exec mise exec/,
  );
  assert.match(controllerLauncher as string, /trap 'terminate 143' TERM/);
  assert.doesNotMatch(controllerLauncher as string, /t3 auth session issue/);
  assert.match(
    controllerCheckoutRefresh as string,
    /AGENT_COORDINATOR_CHECKOUT_ROOT:-\$\{workspace_root\}\/controller-hq/,
  );
  assert.match(controllerCheckoutRefresh as string, /git clone/);
  assert.match(controllerCheckoutRefresh as string, /controller-hq\.previous/);
  assert.doesNotMatch(controllerCheckoutRefresh as string, /\/workspace\/hq/);
  const tokenDirectory = mkdtempSync(join(tmpdir(), "t3-controller-token-"));
  const tokenIssuerScript = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/issue-controller-token.sh",
      import.meta.url,
    ),
  );
  try {
    writeFileSync(join(tokenDirectory, "token"), "test-token\n");
    writeFileSync(
      join(tokenDirectory, "expires-at"),
      `${Math.floor(Date.now() / 1000) + 60}\n`,
    );
    run("bash", [tokenIssuerScript, "health"], undefined, {
      ...process.env,
      T3_CONTROLLER_TOKEN_DIRECTORY: tokenDirectory,
    });
    writeFileSync(join(tokenDirectory, "expires-at"), "1\n");
    const expired = spawnSync("bash", [tokenIssuerScript, "health"], {
      cwd: homelabDirectory,
      encoding: "utf8",
      env: {
        ...process.env,
        T3_CONTROLLER_TOKEN_DIRECTORY: tokenDirectory,
      },
    });
    assert.equal(expired.status, 1);
  } finally {
    rmSync(tokenDirectory, { force: true, recursive: true });
  }
  assert.equal(
    Object.hasOwn(
      valueAt(controllerConfig, ["data"]) as Record<string, unknown>,
      "controller-prompt.md",
    ),
    false,
  );
  for (const fileName of [
    "controller.cedarschema.json",
    "controller-admission.cedar",
    "github.cedar",
    "t3.cedar",
    "work-graph.cedar",
    "deployment.cedar",
  ]) {
    const expected = readFileSync(
      new URL(
        `../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/${fileName}`,
        import.meta.url,
      ),
      "utf8",
    );
    assert.equal(valueAt(controllerConfig, ["data", fileName]), expected);
  }
  const containers = valueAt(deployment, ["spec", "template", "spec", "containers"]);
  const initContainers = valueAt(deployment, [
    "spec",
    "template",
    "spec",
    "initContainers",
  ]);
  assert.ok(Array.isArray(containers));
  assert.ok(Array.isArray(initContainers));
  const checkoutRefreshContainer = initContainers.find(
    ({ name }) => name === "prepare-vulnerability-controller-checkout",
  );
  const t3Container = containers.find(({ name }) => name === "t3-code");
  const controllerContainer = containers.find(
    ({ name }) => name === "severe-vulnerability-controller",
  );
  const tokenIssuerContainer = containers.find(
    ({ name }) => name === "severe-vulnerability-token-issuer",
  );
  assert.ok(t3Container);
  assert.ok(controllerContainer);
  assert.ok(tokenIssuerContainer);
  assert.ok(checkoutRefreshContainer);
  assert.equal(
    initContainers.some(({ name }) => name === "severe-vulnerability-token-bootstrap"),
    false,
  );
  assert.equal(
    valueAt(deployment, [
      "spec",
      "template",
      "spec",
      "securityContext",
      "fsGroup",
    ]),
    2000,
  );
  assert.deepEqual(tokenIssuerContainer.command, [
    "/opt/agent-coordinator/issue-controller-token",
    "run",
  ]);
  assert.deepEqual(tokenIssuerContainer.resources, {
    limits: { cpu: "1", memory: "512Mi" },
    requests: { cpu: "10m", memory: "64Mi" },
  });
  assert.deepEqual(checkoutRefreshContainer.command, [
    "/opt/agent-coordinator/refresh-vulnerability-controller-checkout",
  ]);
  assert.deepEqual(
    Object.fromEntries(
      checkoutRefreshContainer.env.map(
        ({ name, value }: { name: string; value: string }) => [name, value],
      ),
    ),
    {
      AGENT_COORDINATOR_CHECKOUT_ROOT: "/workspace/controller-hq",
      AGENT_COORDINATOR_REPOSITORY_URL: "https://github.com/Robbie-Palmer/hq.git",
      AGENT_COORDINATOR_REVISION: "main",
      AGENT_COORDINATOR_WORKSPACE_ROOT: "/workspace",
    },
  );
  assert.deepEqual(checkoutRefreshContainer.resources, {
    limits: { cpu: "1", memory: "512Mi" },
    requests: { cpu: "10m", memory: "64Mi" },
  });
  assert.deepEqual(checkoutRefreshContainer.volumeMounts, [
    {
      mountPath: "/opt/agent-coordinator",
      name: "agent-coordinator-vulnerability-runtime",
      readOnly: true,
    },
    { mountPath: "/workspace", name: "data", subPath: "workspaces" },
  ]);
  assert.deepEqual(t3Container.command, [
    "/usr/bin/tini",
    "--",
    "/opt/agent-coordinator/run-t3-code",
    "run",
  ]);
  assert.deepEqual(t3Container.livenessProbe.exec.command, [
    "/opt/agent-coordinator/run-t3-code",
    "health",
  ]);
  assert.equal(t3Container.livenessProbe.tcpSocket, undefined);
  assert.deepEqual(controllerContainer.command, [
    "/opt/agent-coordinator/run-vulnerability-controller",
  ]);
  assert.equal(
    controllerContainer.env.find(
      ({ name }: { name: string }) => name === "T3_ORIGIN",
    )?.value,
    "http://127.0.0.1:3773",
  );
  assert.equal(
    controllerContainer.env.find(
      ({ name }: { name: string }) => name === "AGENT_COORDINATOR_CHECKOUT_ROOT",
    )?.value,
    "/workspace/controller-hq",
  );
  assert.equal(
    controllerContainer.env.find(
      ({ name }: { name: string }) => name === "AGENT_COORDINATOR_PROJECT_ROOT",
    )?.value,
    "/data/workspaces/hq",
  );
  assert.equal(
    controllerContainer.env.find(
      ({ name }: { name: string }) => name === "MISE_TRUSTED_CONFIG_PATHS",
    )?.value,
    "/workspace/controller-hq",
  );
  assert.equal(
    controllerContainer.env.find(
      ({ name }: { name: string }) => name === "T3_CONTROLLER_TOKEN_FILE",
    )?.value,
    "/var/run/t3-controller/runtime/token",
  );
  assert.equal(
    tokenIssuerContainer.env.find(
      ({ name }: { name: string }) => name === "T3_CONTROLLER_TOKEN_DIRECTORY",
    )?.value,
    "/var/run/t3-controller/runtime",
  );
  assert.equal(
    tokenIssuerContainer.env.find(
      ({ name }: { name: string }) => name === "T3_CONTROLLER_BOOTSTRAP_FILE",
    )?.value,
    "/var/run/t3-controller/bootstrap/token",
  );
  assert.equal(
    controllerContainer.env.some(
      ({ name }: { name: string }) => name === "T3CODE_HOME",
    ),
    false,
  );
  assert.deepEqual(
    controllerContainer.envFrom.map(
      ({ secretRef }: { secretRef: { name: string } }) => secretRef.name,
    ),
    ["t3-code-work-graph"],
  );
  assert.deepEqual(
    controllerContainer.env.find(
      ({ name }: { name: string }) => name === "GH_TOKEN",
    )?.valueFrom,
    {
      secretKeyRef: {
        key: "VULNERABILITY_CONTROLLER_GH_TOKEN",
        name: "t3-code-runtime",
        optional: true,
      },
    },
  );
  const mounts = valueAt(t3Container, ["volumeMounts"]);
  assert.ok(Array.isArray(mounts));
  assert.deepEqual(
    mounts.find(
      ({ name, mountPath }) => name === "data" && mountPath === "/data",
    ),
    { mountPath: "/data", name: "data" },
  );
  assert.deepEqual(
    mounts.find(({ name }) => name === "agent-coordinator-vulnerability-controller"),
    {
      mountPath: "/etc/agent-coordinator",
      name: "agent-coordinator-vulnerability-controller",
      readOnly: true,
    },
  );
  assert.deepEqual(
    mounts.find(({ name }) => name === "agent-coordinator-vulnerability-runtime"),
    {
      mountPath: "/opt/agent-coordinator",
      name: "agent-coordinator-vulnerability-runtime",
      readOnly: true,
    },
  );
  assert.deepEqual(
    mounts.find(({ name }) => name === "severe-vulnerability-controller-bootstrap"),
    {
      mountPath: "/var/run/t3-controller/bootstrap",
      name: "severe-vulnerability-controller-bootstrap",
    },
  );
  assert.deepEqual(
    controllerContainer.volumeMounts.map(
      ({ name, mountPath, readOnly, subPath }: Record<string, unknown>) => ({
        name,
        mountPath,
        readOnly: readOnly ?? false,
        subPath: subPath ?? null,
      }),
    ),
    [
      {
        name: "agent-coordinator-vulnerability-controller",
        mountPath: "/etc/agent-coordinator",
        readOnly: true,
        subPath: null,
      },
      {
        name: "agent-coordinator-vulnerability-runtime",
        mountPath: "/opt/agent-coordinator",
        readOnly: true,
        subPath: null,
      },
      {
        name: "data",
        mountPath: "/workspace",
        readOnly: false,
        subPath: "workspaces",
      },
      {
        name: "severe-vulnerability-controller-token",
        mountPath: "/var/run/t3-controller",
        readOnly: true,
        subPath: null,
      },
      {
        name: "tmp",
        mountPath: "/tmp",
        readOnly: false,
        subPath: null,
      },
    ],
  );
  assert.equal(
    controllerContainer.volumeMounts.some(
      ({ mountPath }: { mountPath: string }) => mountPath === "/data",
    ),
    false,
  );
  assert.deepEqual(
    tokenIssuerContainer.volumeMounts.find(
      ({ name }: { name: string }) => name === "severe-vulnerability-controller-bootstrap",
    ),
    {
      mountPath: "/var/run/t3-controller/bootstrap",
      name: "severe-vulnerability-controller-bootstrap",
    },
  );
  assert.equal(
    tokenIssuerContainer.volumeMounts.some(({ name }: { name: string }) => name === "data"),
    false,
  );
  assert.equal(
    controllerContainer.volumeMounts.some(
      ({ name }: { name: string }) => name === "severe-vulnerability-controller-bootstrap",
    ),
    false,
  );
  const volumes = valueAt(deployment, ["spec", "template", "spec", "volumes"]);
  assert.ok(Array.isArray(volumes));
  assert.deepEqual(
    volumes.find(
      ({ name }) => name === "agent-coordinator-vulnerability-controller",
    )?.configMap,
    {
      defaultMode: 292,
      name: controllerConfig.metadata.name,
    },
  );
  assert.deepEqual(
    volumes.find(
      ({ name }) => name === "severe-vulnerability-controller-token",
    )?.emptyDir,
    { medium: "Memory", sizeLimit: "1Mi" },
  );
  assert.deepEqual(
    volumes.find(
      ({ name }) => name === "severe-vulnerability-controller-bootstrap",
    )?.emptyDir,
    { medium: "Memory", sizeLimit: "1Mi" },
  );
  assert.deepEqual(
    volumes.find(
      ({ name }) => name === "agent-coordinator-vulnerability-runtime",
    )?.configMap,
    {
      defaultMode: 365,
      name: resources.find(
        ({ kind, metadata }) =>
          kind === "ConfigMap" &&
          metadata.namespace === "t3-code" &&
          metadata.name.startsWith("agent-coordinator-vulnerability-runtime-"),
      )?.metadata.name,
    },
  );
});

test("the Vector controller bootstrap session is offline and narrowly scoped", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-controller-bootstrap-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const bootstrapDirectory = join(temporaryDirectory, "bootstrap");
  const argumentsFile = join(temporaryDirectory, "arguments");
  const tokenIssuer = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/issue-controller-token.sh",
      import.meta.url,
    ),
  );

  mkdirSync(binDirectory, { recursive: true });
  mkdirSync(bootstrapDirectory, { recursive: true });
  chmodSync(bootstrapDirectory, 0o750);
  writeFileSync(
    join(binDirectory, "install"),
    `#!/usr/bin/env bash
exit 77
`,
  );
  writeFileSync(
    join(binDirectory, "t3"),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$@" >"\${ISSUANCE_ARGUMENTS_FILE}"
printf 'test-bootstrap-token\n'
`,
  );
  chmodSync(join(binDirectory, "install"), 0o755);
  chmodSync(join(binDirectory, "t3"), 0o755);

  try {
    run("bash", [tokenIssuer, "bootstrap"], undefined, {
      ...process.env,
      ISSUANCE_ARGUMENTS_FILE: argumentsFile,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      T3_CONTROLLER_BOOTSTRAP_DIRECTORY: bootstrapDirectory,
    });
    assert.equal(readFileSync(join(bootstrapDirectory, "token"), "utf8"), "test-bootstrap-token\n");
    assert.equal(statSync(bootstrapDirectory).mode & 0o777, 0o750);
    assert.deepEqual(readFileSync(argumentsFile, "utf8").trim().split("\n"), [
      "auth",
      "session",
      "issue",
      "--base-dir",
      "/data/home/.t3",
      "--ttl",
      "365d",
      "--label",
      "severe-vulnerability-controller-issuer",
      "--subject",
      "severe-vulnerability-controller-issuer",
      "--scope",
      "access:write",
      "--scope",
      "orchestration:read",
      "--scope",
      "orchestration:operate",
      "--token-only",
    ]);
    run("bash", [tokenIssuer, "bootstrap-health"], undefined, {
      ...process.env,
      T3_CONTROLLER_BOOTSTRAP_DIRECTORY: bootstrapDirectory,
    });
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector T3 launcher refreshes bootstrap authority before serving", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-controller-launcher-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const issuer = join(temporaryDirectory, "issuer");
  const orderFile = join(temporaryDirectory, "order");
  const launcher = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/run-t3-code.sh",
      import.meta.url,
    ),
  );
  mkdirSync(binDirectory, { recursive: true });
  writeFileSync(
    issuer,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$1" >>"\${ORDER_FILE}"
`,
  );
  writeFileSync(
    join(binDirectory, "t3"),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$1" >>"\${ORDER_FILE}"
`,
  );
  chmodSync(issuer, 0o755);
  chmodSync(join(binDirectory, "t3"), 0o755);

  try {
    run("bash", [launcher, "run"], undefined, {
      ...process.env,
      ORDER_FILE: orderFile,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      T3_CONTROLLER_ISSUER_SCRIPT: issuer,
    });
    assert.deepEqual(readFileSync(orderFile, "utf8").trim().split("\n"), [
      "bootstrap",
      "serve",
    ]);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector controller token minter delegates only orchestration scopes", async () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-controller-mint-"));
  const bootstrapDirectory = join(temporaryDirectory, "bootstrap");
  const tokenDirectory = join(temporaryDirectory, "token");
  const bootstrapFile = join(bootstrapDirectory, "token");
  const minter = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/mint-controller-token.mjs",
      import.meta.url,
    ),
  );
  mkdirSync(bootstrapDirectory, { recursive: true });
  mkdirSync(tokenDirectory, { recursive: true });
  writeFileSync(bootstrapFile, "test-bootstrap-token\n", { mode: 0o600 });

  let pairingRequests = 0;
  let tokenRequests = 0;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString("utf8");
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/auth/pairing-token") {
      pairingRequests += 1;
      const payload = JSON.parse(body);
      if (pairingRequests === 1) {
        assert.equal(request.headers.authorization, "Bearer test-bootstrap-token");
        assert.deepEqual(payload, {
          label: "severe-vulnerability-controller-issuer",
          scopes: ["access:write", "orchestration:read", "orchestration:operate"],
        });
        response.end(JSON.stringify({ credential: "test-bootstrap-pairing-token" }));
        return;
      }
      assert.equal(request.headers.authorization, "Bearer test-next-bootstrap-token");
      assert.deepEqual(payload, {
        label: "severe-vulnerability-controller",
        scopes: ["orchestration:read", "orchestration:operate"],
      });
      response.end(JSON.stringify({ credential: "test-controller-pairing-token" }));
      return;
    }
    if (request.url === "/oauth/token") {
      tokenRequests += 1;
      const form = new URLSearchParams(body);
      if (tokenRequests === 1) {
        assert.equal(form.get("subject_token"), "test-bootstrap-pairing-token");
        assert.equal(
          form.get("scope"),
          "access:write orchestration:read orchestration:operate",
        );
        response.end(
          JSON.stringify({
            access_token: "test-next-bootstrap-token",
            expires_in: 2592000,
            scope: "access:write orchestration:read orchestration:operate",
            token_type: "Bearer",
          }),
        );
        return;
      }
      assert.equal(form.get("subject_token"), "test-controller-pairing-token");
      assert.equal(form.get("scope"), "orchestration:read orchestration:operate");
      response.end(
        JSON.stringify({
          access_token: "test-controller-token",
          expires_in: 86400,
          scope: "orchestration:read orchestration:operate",
          token_type: "Bearer",
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end("{}");
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const child = spawn(process.execPath, [minter], {
      env: {
        ...process.env,
        T3_CONTROLLER_BOOTSTRAP_FILE: bootstrapFile,
        T3_CONTROLLER_TOKEN_DIRECTORY: tokenDirectory,
        T3_ORIGIN: `http://127.0.0.1:${address.port}`,
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    const result = await withTimeout(
      new Promise<{ code: number | null; stderr: string }>((resolve) => {
        let stderr = "";
        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString();
        });
        child.once("exit", (code) => resolve({ code, stderr }));
      }),
      5000,
    );
    assert.equal(result.code, 0, result.stderr);
    assert.equal(pairingRequests, 2);
    assert.equal(tokenRequests, 2);
    assert.equal(readFileSync(join(tokenDirectory, "token"), "utf8"), "test-controller-token\n");
    assert.equal(statSync(join(tokenDirectory, "token")).mode & 0o777, 0o600);
    assert.equal(
      readFileSync(join(bootstrapDirectory, "token"), "utf8"),
      "test-next-bootstrap-token\n",
    );
    assert.equal(statSync(join(bootstrapDirectory, "token")).mode & 0o777, 0o600);
    const expiresAt = Number.parseInt(
      readFileSync(join(tokenDirectory, "expires-at"), "utf8"),
      10,
    );
    assert.ok(expiresAt > Math.floor(Date.now() / 1000) + 86000);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector controller token issuer retries quickly and stops promptly", async () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-controller-issuer-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const bootstrapDirectory = join(temporaryDirectory, "bootstrap");
  const tokenDirectory = join(temporaryDirectory, "token");
  const countFile = join(temporaryDirectory, "issuance-count");
  const sleepFile = join(temporaryDirectory, "sleep-delays");
  const tokenIssuer = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/issue-controller-token.sh",
      import.meta.url,
    ),
  );

  mkdirSync(binDirectory, { recursive: true });
  mkdirSync(bootstrapDirectory, { recursive: true });
  writeFileSync(join(bootstrapDirectory, "token"), "test-bootstrap-token\n");
  writeFileSync(
    join(bootstrapDirectory, "expires-at"),
    `${Math.floor(Date.now() / 1000) + 60}\n`,
  );
  writeFileSync(
    join(binDirectory, "node"),
    `#!/usr/bin/env bash
set -euo pipefail
count=0
[[ ! -f \${ISSUANCE_COUNT_FILE} ]] || count=$(<"\${ISSUANCE_COUNT_FILE}")
count=$((count + 1))
printf '%s\n' "\${count}" >"\${ISSUANCE_COUNT_FILE}"
if [[ \${count} -eq 1 ]]; then
  exit 1
fi
mkdir -p "\${T3_CONTROLLER_TOKEN_DIRECTORY}"
printf 'test-controller-token\n' >"\${T3_CONTROLLER_TOKEN_DIRECTORY}/token"
printf '%s\n' "$(( $(date +%s) + 60 ))" >"\${T3_CONTROLLER_TOKEN_DIRECTORY}/expires-at"
`,
  );
  chmodSync(join(binDirectory, "node"), 0o755);
  writeFileSync(
    join(binDirectory, "sleep"),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "$1" >>"\${SLEEP_FILE}"
exec /bin/sleep "$1"
`,
  );
  chmodSync(join(binDirectory, "sleep"), 0o755);

  const startedAt = Date.now();
  const issuer = spawn("bash", [tokenIssuer, "run"], {
    env: {
      ...process.env,
      ISSUANCE_COUNT_FILE: countFile,
      SLEEP_FILE: sleepFile,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      T3_CONTROLLER_BOOTSTRAP_DIRECTORY: bootstrapDirectory,
      T3_CONTROLLER_TOKEN_DIRECTORY: tokenDirectory,
      T3_CONTROLLER_TOKEN_RETRY_SECONDS: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      issuer.once("exit", (code, signal) => resolve({ code, signal }));
    },
  );

  try {
    await waitFor(
      () =>
        existsSync(join(tokenDirectory, "token")) &&
        existsSync(countFile) &&
        readFileSync(countFile, "utf8") === "2\n" &&
        existsSync(sleepFile) &&
        readFileSync(sleepFile, "utf8").trim().split("\n").length >= 2,
    );
    assert.ok(Date.now() - startedAt < 4000, "initial token retry was not bounded");
    const delays = readFileSync(sleepFile, "utf8").trim().split("\n").map(Number);
    assert.equal(delays[0], 1);
    const rotationDelay = delays[1];
    assert.ok(
      rotationDelay !== undefined && rotationDelay >= 1 && rotationDelay <= 30,
      "rotation ignored the earliest expiry",
    );
    assert.equal(issuer.kill("SIGTERM"), true);
    assert.deepEqual(await withTimeout(exited, 1000), { code: 143, signal: null });
  } finally {
    if (issuer.exitCode === null && issuer.signalCode === null) {
      issuer.kill("SIGKILL");
      await withTimeout(exited, 1000);
    }
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector controller token issuer recovers after bootstrap replacement", async () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-controller-recovery-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const bootstrapDirectory = join(temporaryDirectory, "bootstrap");
  const tokenDirectory = join(temporaryDirectory, "token");
  const attemptsFile = join(temporaryDirectory, "attempts");
  const tokenIssuer = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/issue-controller-token.sh",
      import.meta.url,
    ),
  );
  mkdirSync(binDirectory, { recursive: true });
  mkdirSync(bootstrapDirectory, { recursive: true });
  writeFileSync(join(bootstrapDirectory, "token"), "expired-bootstrap-token\n");
  writeFileSync(join(bootstrapDirectory, "expires-at"), "1\n");
  writeFileSync(
    join(binDirectory, "node"),
    `#!/usr/bin/env bash
set -euo pipefail
attempts=0
[[ ! -f \${ATTEMPTS_FILE} ]] || attempts=$(<"\${ATTEMPTS_FILE}")
printf '%s\n' "$((attempts + 1))" >"\${ATTEMPTS_FILE}"
expires_at=$(<"\${T3_CONTROLLER_BOOTSTRAP_DIRECTORY}/expires-at")
(( expires_at > $(date +%s) )) || exit 1
mkdir -p "\${T3_CONTROLLER_TOKEN_DIRECTORY}"
printf 'recovered-controller-token\n' >"\${T3_CONTROLLER_TOKEN_DIRECTORY}/token"
printf '%s\n' "$(( $(date +%s) + 60 ))" >"\${T3_CONTROLLER_TOKEN_DIRECTORY}/expires-at"
`,
  );
  chmodSync(join(binDirectory, "node"), 0o755);

  const issuer = spawn("bash", [tokenIssuer, "run"], {
    env: {
      ...process.env,
      ATTEMPTS_FILE: attemptsFile,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      T3_CONTROLLER_BOOTSTRAP_DIRECTORY: bootstrapDirectory,
      T3_CONTROLLER_TOKEN_DIRECTORY: tokenDirectory,
      T3_CONTROLLER_TOKEN_RETRY_SECONDS: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      issuer.once("exit", (code, signal) => resolve({ code, signal }));
    },
  );

  try {
    await waitFor(
      () => existsSync(attemptsFile) && Number(readFileSync(attemptsFile, "utf8")) >= 2,
    );
    assert.equal(issuer.exitCode, null);
    writeFileSync(
      join(bootstrapDirectory, "expires-at"),
      `${Math.floor(Date.now() / 1000) + 60}\n`,
    );
    await waitFor(() => existsSync(join(tokenDirectory, "token")));
    assert.equal(
      readFileSync(join(tokenDirectory, "token"), "utf8"),
      "recovered-controller-token\n",
    );
    assert.equal(issuer.kill("SIGTERM"), true);
    assert.deepEqual(await withTimeout(exited, 1000), { code: 143, signal: null });
  } finally {
    if (issuer.exitCode === null && issuer.signalCode === null) {
      issuer.kill("SIGKILL");
      await withTimeout(exited, 1000);
    }
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector controller token issuer forwards termination during issuance", async () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-controller-issuer-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const bootstrapDirectory = join(temporaryDirectory, "bootstrap");
  const tokenDirectory = join(temporaryDirectory, "token");
  const runningFile = join(temporaryDirectory, "issuance-running");
  const signalFile = join(temporaryDirectory, "issuance-signal");
  const tokenIssuer = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/issue-controller-token.sh",
      import.meta.url,
    ),
  );

  mkdirSync(binDirectory, { recursive: true });
  mkdirSync(bootstrapDirectory, { recursive: true });
  writeFileSync(join(bootstrapDirectory, "token"), "test-bootstrap-token\n");
  writeFileSync(
    join(bootstrapDirectory, "expires-at"),
    `${Math.floor(Date.now() / 1000) + 60}\n`,
  );
  writeFileSync(
    join(binDirectory, "node"),
    `#!/usr/bin/env bash
set -euo pipefail
trap 'printf "TERM\\n" >"\${ISSUANCE_SIGNAL_FILE}"; exit 143' TERM
printf 'running\n' >"\${ISSUANCE_RUNNING_FILE}"
while true; do
  sleep 0.05
done
`,
  );
  chmodSync(join(binDirectory, "node"), 0o755);

  const issuer = spawn("bash", [tokenIssuer, "run"], {
    env: {
      ...process.env,
      ISSUANCE_RUNNING_FILE: runningFile,
      ISSUANCE_SIGNAL_FILE: signalFile,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      T3_CONTROLLER_BOOTSTRAP_DIRECTORY: bootstrapDirectory,
      T3_CONTROLLER_TOKEN_DIRECTORY: tokenDirectory,
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      issuer.once("exit", (code, signal) => resolve({ code, signal }));
    },
  );

  try {
    await waitFor(() => existsSync(runningFile));
    assert.equal(issuer.kill("SIGTERM"), true);
    assert.deepEqual(await withTimeout(exited, 1000), { code: 143, signal: null });
    assert.equal(readFileSync(signalFile, "utf8"), "TERM\n");
  } finally {
    if (issuer.exitCode === null && issuer.signalCode === null) {
      issuer.kill("SIGKILL");
      await withTimeout(exited, 1000);
    }
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector controller refresh preserves dirty PVC checkouts", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "t3-controller-refresh-"));
  const repositoryDirectory = join(temporaryDirectory, "repository");
  const workspaceDirectory = join(temporaryDirectory, "workspace");
  const legacyCheckout = join(workspaceDirectory, "hq");
  const controllerCheckout = join(workspaceDirectory, "controller-hq");
  const controllerBackup = join(workspaceDirectory, ".controller-hq.previous");
  const refreshScript = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/refresh-vulnerability-controller-checkout.sh",
      import.meta.url,
    ),
  );
  const gitEnvironment = {
    ...process.env,
    GIT_AUTHOR_EMAIL: "controller-test@example.invalid",
    GIT_AUTHOR_NAME: "Controller Test",
    GIT_COMMITTER_EMAIL: "controller-test@example.invalid",
    GIT_COMMITTER_NAME: "Controller Test",
  };
  const refreshEnvironment = {
    ...process.env,
    AGENT_COORDINATOR_CHECKOUT_BACKUP: controllerBackup,
    AGENT_COORDINATOR_CHECKOUT_ROOT: controllerCheckout,
    AGENT_COORDINATOR_REPOSITORY_URL: repositoryDirectory,
    AGENT_COORDINATOR_REVISION: "main",
    AGENT_COORDINATOR_WORKSPACE_ROOT: workspaceDirectory,
  };

  try {
    mkdirSync(legacyCheckout, { recursive: true });
    writeFileSync(join(legacyCheckout, "dirty-state"), "preserve me\n");
    run("git", ["init", "--initial-branch=main", repositoryDirectory]);
    writeFileSync(join(repositoryDirectory, "package.json"), '{"version":1}\n');
    run("git", ["-C", repositoryDirectory, "add", "package.json"]);
    run(
      "git",
      ["-C", repositoryDirectory, "commit", "-m", "initial controller source"],
      undefined,
      gitEnvironment,
    );

    run("bash", [refreshScript], undefined, refreshEnvironment);
    assert.equal(readFileSync(join(controllerCheckout, "package.json"), "utf8"), '{"version":1}\n');
    assert.equal(readFileSync(join(legacyCheckout, "dirty-state"), "utf8"), "preserve me\n");

    for (const unsafeEnvironment of [
      { AGENT_COORDINATOR_CHECKOUT_ROOT: `${legacyCheckout}/` },
      { AGENT_COORDINATOR_CHECKOUT_ROOT: join(legacyCheckout, "nested") },
      {
        AGENT_COORDINATOR_CHECKOUT_ROOT: join(
          workspaceDirectory,
          "controller-hq",
          "..",
          "hq",
        ),
      },
      { AGENT_COORDINATOR_CHECKOUT_BACKUP: `${legacyCheckout}/` },
      { AGENT_COORDINATOR_CHECKOUT_BACKUP: join(legacyCheckout, "nested") },
    ]) {
      const unsafeRefresh = spawnSync("bash", [refreshScript], {
        cwd: homelabDirectory,
        encoding: "utf8",
        env: { ...refreshEnvironment, ...unsafeEnvironment },
      });
      assert.equal(unsafeRefresh.status, 2);
      assert.match(unsafeRefresh.stderr, /must not replace the existing hq workspace/);
    }
    assert.equal(readFileSync(join(legacyCheckout, "dirty-state"), "utf8"), "preserve me\n");

    const unavailableRefresh = run("bash", [refreshScript], undefined, {
      ...refreshEnvironment,
      AGENT_COORDINATOR_REPOSITORY_URL: join(temporaryDirectory, "unavailable"),
    });
    assert.match(
      unavailableRefresh.stderr,
      /refresh failed; retaining any existing managed checkout/,
    );
    assert.equal(readFileSync(join(controllerCheckout, "package.json"), "utf8"), '{"version":1}\n');
    assert.equal(readFileSync(join(legacyCheckout, "dirty-state"), "utf8"), "preserve me\n");

    const firstBootWorkspace = join(temporaryDirectory, "first-boot-workspace");
    const firstBootRefresh = run("bash", [refreshScript], undefined, {
      ...refreshEnvironment,
      AGENT_COORDINATOR_CHECKOUT_BACKUP: join(firstBootWorkspace, ".controller-hq.previous"),
      AGENT_COORDINATOR_CHECKOUT_ROOT: join(firstBootWorkspace, "controller-hq"),
      AGENT_COORDINATOR_REPOSITORY_URL: join(temporaryDirectory, "unavailable"),
      AGENT_COORDINATOR_WORKSPACE_ROOT: firstBootWorkspace,
    });
    assert.match(
      firstBootRefresh.stderr,
      /refresh failed; retaining any existing managed checkout/,
    );
    assert.equal(existsSync(join(firstBootWorkspace, "controller-hq")), false);

    writeFileSync(join(controllerCheckout, "package.json"), "dirty controller state\n");
    writeFileSync(join(repositoryDirectory, "package.json"), '{"version":2}\n');
    run("git", ["-C", repositoryDirectory, "add", "package.json"]);
    run(
      "git",
      ["-C", repositoryDirectory, "commit", "-m", "update controller source"],
      undefined,
      gitEnvironment,
    );

    run("bash", [refreshScript], undefined, refreshEnvironment);
    assert.equal(readFileSync(join(controllerCheckout, "package.json"), "utf8"), '{"version":2}\n');
    assert.equal(
      readFileSync(join(controllerBackup, "package.json"), "utf8"),
      "dirty controller state\n",
    );
    assert.equal(readFileSync(join(legacyCheckout, "dirty-state"), "utf8"), "preserve me\n");
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector vulnerability reconciler stays alive after a controller failure", async () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vulnerability-controller-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const checkoutDirectory = join(temporaryDirectory, "checkout");
  const homeDirectory = join(temporaryDirectory, "home");
  const countFile = join(temporaryDirectory, "controller-runs");
  const runningFile = join(temporaryDirectory, "controller-running");
  const setupCountFile = join(temporaryDirectory, "setup-runs");
  const signalFile = join(temporaryDirectory, "controller-signal");
  const tokenFile = join(temporaryDirectory, "controller-token");
  const runner = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/agent-coordinator/run-vulnerability-controller.sh",
      import.meta.url,
    ),
  );

  mkdirSync(binDirectory, { recursive: true });
  mkdirSync(join(checkoutDirectory, "homelab"), { recursive: true });
  mkdirSync(homeDirectory, { recursive: true });
  writeFileSync(join(checkoutDirectory, "package.json"), "{}\n");
  writeFileSync(tokenFile, "test-token\n");
  writeFileSync(
    join(binDirectory, "mise"),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ \${1:-} == -C && \${3:-} == current ]]; then
  echo 3.13.5
  exit 0
fi
if [[ \${1:-} == -C && \${3:-} == install ]]; then
  setup_count=0
  [[ ! -f \${SETUP_COUNT_FILE} ]] || setup_count=$(<"\${SETUP_COUNT_FILE}")
  echo "$((setup_count + 1))" >"\${SETUP_COUNT_FILE}"
  [[ \${setup_count} -gt 0 ]] || exit 41
  exit 0
fi
if [[ \${1:-} == exec ]]; then
  [[ \${MISE_EXEC_AUTO_INSTALL:-} == false ]] || exit 44
  count=0
  [[ ! -f \${CONTROLLER_COUNT_FILE} ]] || count=$(<"\${CONTROLLER_COUNT_FILE}")
  echo "$((count + 1))" >"\${CONTROLLER_COUNT_FILE}"
  [[ \${count} -gt 0 ]] || exit 42
  trap 'echo TERM >"\${CONTROLLER_SIGNAL_FILE}"; exit 0' TERM
  touch "\${CONTROLLER_RUNNING_FILE}"
  while true; do sleep 1; done
fi
if [[ \${1:-} == run ]]; then
  [[ \${2:-} == --skip-tools && \${3:-} == //:install ]] || exit 43
  exit 0
fi
exit 0
`,
  );
  for (const command of ["curl", "pnpm"]) {
    writeFileSync(join(binDirectory, command), "#!/usr/bin/env bash\nexit 0\n");
  }
  for (const command of ["curl", "mise", "pnpm"]) {
    chmodSync(join(binDirectory, command), 0o755);
  }

  let stderr = "";
  const controller = spawn("bash", [runner], {
    env: {
      ...process.env,
      AGENT_COORDINATOR_CHECKOUT_ROOT: checkoutDirectory,
      AGENT_COORDINATOR_PROJECT_ROOT: checkoutDirectory,
      CONTROLLER_COUNT_FILE: countFile,
      CONTROLLER_RUNNING_FILE: runningFile,
      CONTROLLER_SIGNAL_FILE: signalFile,
      HOME: homeDirectory,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      SETUP_COUNT_FILE: setupCountFile,
      T3_CONTROLLER_TOKEN_FILE: tokenFile,
      VULNERABILITY_CONTROLLER_RETRY_SECONDS: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  controller.stderr.setEncoding("utf8");
  controller.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      controller.once("exit", (code, signal) => resolve({ code, signal }));
    },
  );

  try {
    await waitFor(() => existsSync(runningFile));
    assert.match(
      stderr,
      /controller setup exited with status 41; retrying in 1 seconds/,
    );
    assert.match(
      stderr,
      /controller runtime exited with status 42; retrying in 1 seconds/,
    );
    assert.equal(controller.kill("SIGTERM"), true);
    assert.deepEqual(await withTimeout(exited, 3000), { code: 143, signal: null });
    assert.equal(readFileSync(setupCountFile, "utf8"), "2\n");
    assert.equal(readFileSync(countFile, "utf8"), "2\n");
    assert.equal(readFileSync(signalFile, "utf8"), "TERM\n");
  } finally {
    if (controller.exitCode === null && controller.signalCode === null) {
      controller.kill("SIGKILL");
      await withTimeout(exited, 1000);
    }
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the remote overlay isolates durable data from rebuildable caches", () => {
  const resources = parseResources(overlays.remote);

  assert.deepEqual(kindCounts(resources), {
    ClusterRole: 1,
    ClusterRoleBinding: 1,
    ConfigMap: 1,
    Deployment: 2,
    DopplerSecret: 3,
    Namespace: 2,
    NetworkPolicy: 1,
    PersistentVolume: 2,
    PersistentVolumeClaim: 2,
    Service: 2,
    ServiceAccount: 2,
  });

  const identities = resources.map(
    ({ apiVersion, kind, metadata }) =>
      `${apiVersion}:${kind}:${metadata.namespace ?? "cluster"}:${metadata.name}`,
  );
  assert.equal(
    new Set(identities).size,
    identities.length,
    "rendered resources must have unique identities",
  );

  const operatorService = resource(resources, "Service", "t3-code", "t3-code");
  assert.deepEqual(servicePort(operatorService, "http"), {
    name: "http",
    nodePort: 30773,
    port: 3773,
    protocol: "TCP",
    targetPort: "http",
  });
  for (let offset = 0; offset < 5; offset += 1) {
    assert.deepEqual(servicePort(operatorService, `qa-${3000 + offset}`), {
      name: `qa-${3000 + offset}`,
      nodePort: 31000 + offset,
      port: 3000 + offset,
      protocol: "TCP",
      targetPort: 3000 + offset,
    });
  }
  const operatorVolume = resource(
    resources,
    "PersistentVolume",
    "t3-code-remote-development",
  );
  const cacheVolume = resource(
    resources,
    "PersistentVolume",
    "t3-code-remote-development-cache",
  );
  assert.equal(
    valueAt(operatorVolume, ["spec", "local", "path"]),
    "/srv/remote-development/t3-code",
  );
  assert.equal(valueAt(operatorVolume, ["spec", "capacity", "storage"]), "90Gi");
  assert.equal(
    valueAt(cacheVolume, ["spec", "local", "path"]),
    "/srv/remote-development/t3-code-cache",
  );
  assert.equal(valueAt(cacheVolume, ["spec", "capacity", "storage"]), "30Gi");
  for (const volume of [operatorVolume, cacheVolume]) {
    assert.deepEqual(
      valueAt(volume, [
        "spec",
        "nodeAffinity",
        "required",
        "nodeSelectorTerms",
        0,
        "matchExpressions",
      ]),
      [
        {
          key: "homelab.dev/location",
          operator: "In",
          values: ["cloud"],
        },
        {
          key: "homelab.dev/capability",
          operator: "In",
          values: ["agent-workspace"],
        },
        {
          key: "kubernetes.io/hostname",
          operator: "In",
          values: ["remote-development"],
        },
      ],
    );
  }

  const operatorClaim = resource(
    resources,
    "PersistentVolumeClaim",
    "t3-code-data",
    "t3-code",
  );
  const cacheClaim = resource(
    resources,
    "PersistentVolumeClaim",
    "t3-code-cache",
    "t3-code",
  );
  assert.equal(
    valueAt(operatorClaim, ["spec", "volumeName"]),
    "t3-code-remote-development",
  );
  assert.equal(
    valueAt(operatorClaim, ["spec", "resources", "requests", "storage"]),
    "90Gi",
  );
  assert.equal(
    valueAt(cacheClaim, ["spec", "volumeName"]),
    "t3-code-remote-development-cache",
  );
  assert.equal(
    valueAt(cacheClaim, ["spec", "resources", "requests", "storage"]),
    "30Gi",
  );

  const operatorDeployment = resource(
    resources,
    "Deployment",
    "t3-code",
    "t3-code",
  );
  const imageManifest = JSON.parse(
    readFileSync(new URL("../../containers/images/t3-code-image/package.json", import.meta.url), "utf8"),
  ) as { dependencies: { t3: string } };
  const expectedT3Image = new RegExp(
    `^ghcr\\.io/robbie-palmer/t3-code:${imageManifest.dependencies.t3.replaceAll(".", "\\.")}-agent-tools-\\d+$`,
  );
  const t3ContainerImage = valueAt(operatorDeployment, [
    "spec",
    "template",
    "spec",
    "containers",
    0,
    "image",
  ]);
  const t3InitImage = valueAt(operatorDeployment, [
    "spec",
    "template",
    "spec",
    "initContainers",
    0,
    "image",
  ]);
  assert.equal(typeof t3ContainerImage, "string");
  assert.match(String(t3ContainerImage), expectedT3Image);
  assert.equal(t3InitImage, t3ContainerImage);
  assert.equal(
    valueAt(operatorDeployment, [
      "spec",
      "template",
      "spec",
      "terminationGracePeriodSeconds",
    ]),
    120,
  );
  const operatorNamespace = resource(resources, "Namespace", "t3-code");
  assert.equal(
    valueAt(operatorNamespace, [
      "metadata",
      "labels",
      "pod-security.kubernetes.io/enforce",
    ]),
    "privileged",
  );
  assert.equal(
    valueAt(operatorNamespace, [
      "metadata",
      "labels",
      "pod-security.kubernetes.io/audit",
    ]),
    "restricted",
  );
  assert.equal(
    valueAt(operatorNamespace, [
      "metadata",
      "labels",
      "observability.remote-development/workspace-id",
    ]),
    "operator",
  );
  assert.equal(
    valueAt(operatorNamespace, [
      "metadata",
      "labels",
      "pod-security.kubernetes.io/warn",
    ]),
    "restricted",
  );
  assert.equal(
    valueAt(operatorDeployment, [
      "spec",
      "template",
      "spec",
      "initContainers",
      0,
      "image",
    ]),
    valueAt(operatorDeployment, [
      "spec",
      "template",
      "spec",
      "containers",
      0,
      "image",
    ]),
    "operator init and main images must match",
  );
  assert.deepEqual(
    valueAt(operatorDeployment, [
      "spec",
      "template",
      "spec",
      "containers",
      0,
      "resources",
    ]),
    {
      limits: { cpu: "3", "ephemeral-storage": "12Gi", memory: "6Gi" },
      requests: { cpu: "500m", "ephemeral-storage": "1Gi", memory: "1Gi" },
    },
  );
  assert.deepEqual(
    valueAt(operatorDeployment, [
      "spec",
      "template",
      "spec",
      "containers",
      0,
      "env",
      0,
    ]),
    { name: "DOCKER_HOST", value: "tcp://127.0.0.1:2375" },
  );
  assert.deepEqual(
    valueAt(operatorDeployment, [
      "spec",
      "template",
      "spec",
      "containers",
      0,
      "envFrom",
    ]),
    [{ secretRef: { name: "t3-code-runtime", optional: true } }],
  );
  const operatorEnvironment = valueAt(operatorDeployment, [
    "spec",
    "template",
    "spec",
    "containers",
    0,
    "env",
  ]);
  assert.ok(Array.isArray(operatorEnvironment));
  for (const [name, value] of Object.entries({
    OTEL_RESOURCE_ATTRIBUTES:
      "deployment.environment.name=remote-development,workspace.id=operator",
    SHARED_TASK_CACHE_DIR: "/data/cache/shared-task-cache",
    SHARED_TASK_CACHE_MAX_AGE_SECONDS: "1209600",
    SHARED_TASK_CACHE_MAX_BYTES: "12884901888",
    T3CODE_OTLP_EXPORT_INTERVAL_MS: "10000",
    T3CODE_OTLP_LOGS_URL: "http://10.42.0.1:4318/v1/logs",
    T3CODE_OTLP_METRICS_URL: "http://10.42.0.1:4318/v1/metrics",
    T3CODE_OTLP_PROTOCOL: "http/protobuf",
    T3CODE_OTLP_TRACES_URL: "http://10.42.0.1:4318/v1/traces",
  })) {
    assert.deepEqual(
      operatorEnvironment.find(
        (entry) =>
          typeof entry === "object" && entry !== null && entry.name === name,
      ),
      { name, value },
    );
  }
  for (const name of [
    "CF_ACCESS_CLIENT_ID",
    "CF_ACCESS_CLIENT_SECRET",
    "CLOUDFLARE_PAGES_HOST",
  ]) {
    assert.deepEqual(
      operatorEnvironment.find(
        (entry) =>
          typeof entry === "object" && entry !== null && entry.name === name,
      ),
      {
        name,
        valueFrom: {
          secretKeyRef: {
            key: name,
            name: "t3-code-preview-access",
            optional: false,
          },
        },
      },
    );
  }
  for (const name of [
    "WORK_GRAPH_API_URL",
    "WORK_GRAPH_CF_ACCESS_ALLOWED_ORIGINS",
    "WORK_GRAPH_CF_ACCESS_CLIENT_ID",
    "WORK_GRAPH_CF_ACCESS_CLIENT_SECRET",
  ]) {
    assert.deepEqual(
      operatorEnvironment.find(
        (entry) =>
          typeof entry === "object" && entry !== null && entry.name === name,
      ),
      {
        name,
        valueFrom: {
          secretKeyRef: {
            key: name,
            name: "t3-code-work-graph",
            optional: false,
          },
        },
      },
    );
  }
  assert.ok(
    String(
      valueAt(operatorDeployment, [
        "spec",
        "template",
        "spec",
        "initContainers",
        0,
        "command",
        3,
      ]),
    ).includes("/data/home/.t3/worktrees"),
  );
  assert.ok(
    String(
      valueAt(operatorDeployment, [
        "spec",
        "template",
        "spec",
        "initContainers",
        0,
        "command",
        3,
      ]),
    ).includes("rm -rf /data/home/.codex-personal/.tmp"),
  );
  assert.deepEqual(
    valueAt(operatorDeployment, [
      "spec",
      "template",
      "spec",
      "initContainers",
      0,
      "env",
    ]),
    [{ name: "CONFIGURE_RECIPE_AGENT_MCP", value: "true" }],
  );
  assert.deepEqual(
    operatorEnvironment.find(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        entry.name === "AGENT_AUTH_ENCRYPTION_KEY",
    ),
    {
      name: "AGENT_AUTH_ENCRYPTION_KEY",
      valueFrom: {
        secretKeyRef: {
          key: "AGENT_AUTH_ENCRYPTION_KEY",
          name: "t3-code-runtime",
          optional: false,
        },
      },
    },
  );

  const initContainers = valueAt(operatorDeployment, [
    "spec",
    "template",
    "spec",
    "initContainers",
  ]);
  assert.ok(Array.isArray(initContainers));
  const dockerImage = valueAt(operatorDeployment, [
    "spec",
    "template",
    "spec",
    "containers",
    1,
    "image",
  ]);
  if (typeof dockerImage !== "string") {
    throw new TypeError("The Docker sidecar image must be a string");
  }
  assert.match(
    dockerImage,
    /^docker:\d+\.\d+\.\d+-dind-rootless@sha256:[a-f0-9]{64}$/,
  );
  const dockerDataInit = initContainers.find(
    (container) =>
      typeof container === "object" &&
      container !== null &&
      container.name === "prepare-docker-data",
  );
  assert.deepEqual(dockerDataInit, {
    command: [
      "/bin/sh",
      "-eu",
      "-c",
      "chown 1000:1000 /home/rootless/.local/share/docker",
    ],
    image: dockerImage,
    name: "prepare-docker-data",
    resources: {
      limits: { cpu: "100m", memory: "64Mi" },
      requests: { cpu: "10m", memory: "16Mi" },
    },
    securityContext: {
      allowPrivilegeEscalation: false,
      capabilities: { add: ["CHOWN"], drop: ["ALL"] },
      readOnlyRootFilesystem: true,
      runAsGroup: 0,
      runAsNonRoot: false,
      runAsUser: 0,
      seccompProfile: { type: "RuntimeDefault" },
    },
    volumeMounts: [
      {
        mountPath: "/home/rootless/.local/share/docker",
        name: "docker-data",
      },
    ],
  });

  const dockerSidecar = valueAt(operatorDeployment, [
    "spec",
    "template",
    "spec",
    "containers",
    1,
  ]);
  assert.deepEqual(dockerSidecar, {
    args: ["dockerd", "--host=tcp://0.0.0.0:2375", "--tls=false"],
    env: [
      {
        name: "DOCKERD_ROOTLESS_ROOTLESSKIT_FLAGS",
        value: "-p 127.0.0.1:2375:2375/tcp",
      },
    ],
    image: dockerImage,
    name: "docker",
    startupProbe: {
      exec: {
        command: [
          "docker",
          "--host=tcp://127.0.0.1:2375",
          "info",
        ],
      },
      failureThreshold: 30,
      periodSeconds: 2,
      timeoutSeconds: 2,
    },
    readinessProbe: {
      exec: {
        command: [
          "docker",
          "--host=tcp://127.0.0.1:2375",
          "info",
        ],
      },
      initialDelaySeconds: 2,
      periodSeconds: 5,
      timeoutSeconds: 3,
    },
    livenessProbe: {
      exec: {
        command: [
          "docker",
          "--host=tcp://127.0.0.1:2375",
          "info",
        ],
      },
      failureThreshold: 3,
      periodSeconds: 20,
      timeoutSeconds: 5,
    },
    resources: {
      limits: { cpu: "1", "ephemeral-storage": "16Gi", memory: "1Gi" },
      requests: { cpu: "100m", "ephemeral-storage": "2Gi", memory: "256Mi" },
    },
    securityContext: {
      privileged: true,
      readOnlyRootFilesystem: false,
      runAsGroup: 1000,
      runAsNonRoot: true,
      runAsUser: 1000,
      seccompProfile: { type: "Unconfined" },
    },
    volumeMounts: [
      {
        mountPath: "/home/rootless/.local/share/docker",
        name: "docker-data",
      },
    ],
  });
  const operatorVolumes = valueAt(operatorDeployment, [
    "spec",
    "template",
    "spec",
    "volumes",
  ]);
  assert.ok(Array.isArray(operatorVolumes));
  const operatorVolumeMounts = valueAt(operatorDeployment, [
    "spec",
    "template",
    "spec",
    "containers",
    0,
    "volumeMounts",
  ]);
  assert.ok(Array.isArray(operatorVolumeMounts));
  assert.deepEqual(
    operatorVolumeMounts.find(
      (candidate: unknown) =>
        typeof candidate === "object" &&
        candidate !== null &&
        (candidate as Record<string, unknown>).mountPath ===
          "/data/cache/shared-task-cache",
    ),
    {
      mountPath: "/data/cache/shared-task-cache",
      name: "cache",
      subPath: "shared-task-cache",
    },
  );
  const dockerDataVolume = operatorVolumes.find(
    (candidate: unknown) =>
      typeof candidate === "object" &&
      candidate !== null &&
      (candidate as Record<string, unknown>).name === "docker-data",
  );
  assert.deepEqual(
    dockerDataVolume,
    { emptyDir: { sizeLimit: "10Gi" }, name: "docker-data" },
  );
  const operatorTmpVolume = operatorVolumes.find(
    (candidate: unknown) =>
      typeof candidate === "object" &&
      candidate !== null &&
      (candidate as Record<string, unknown>).name === "tmp",
  );
  assert.deepEqual(
    operatorTmpVolume,
    { emptyDir: { sizeLimit: "8Gi" }, name: "tmp" },
  );
  const operatorCacheVolume = operatorVolumes.find(
    (candidate: unknown) =>
      typeof candidate === "object" &&
      candidate !== null &&
      (candidate as Record<string, unknown>).name === "cache",
  );
  assert.deepEqual(operatorCacheVolume, {
    name: "cache",
    persistentVolumeClaim: { claimName: "t3-code-cache" },
  });
  const previewAccessSecret = resource(
    resources,
    "DopplerSecret",
    "t3-code-preview-access",
    "t3-code",
  );
  assert.equal(
    valueAt(previewAccessSecret, ["spec", "project"]),
    "personal-site",
  );
  assert.equal(valueAt(previewAccessSecret, ["spec", "config"]), "dev_agent");
  assert.equal(
    valueAt(previewAccessSecret, ["spec", "tokenSecret", "name"]),
    "doppler-agent-token",
  );
  assert.equal(
    valueAt(previewAccessSecret, ["spec", "managedSecret", "name"]),
    "t3-code-preview-access",
  );

  const workGraphSecret = resource(
    resources,
    "DopplerSecret",
    "t3-code-work-graph",
    "t3-code",
  );
  assert.equal(valueAt(workGraphSecret, ["spec", "project"]), "work-graph");
  assert.equal(
    valueAt(workGraphSecret, ["spec", "config"]),
    "prd_work_graph",
  );
  assert.equal(
    valueAt(workGraphSecret, ["spec", "tokenSecret", "name"]),
    "doppler-work-graph-token",
  );
  assert.deepEqual(valueAt(workGraphSecret, ["spec", "secrets"]), [
    "WORK_GRAPH_API_URL",
    "WORK_GRAPH_CF_ACCESS_ALLOWED_ORIGINS",
    "CF_ACCESS_CLIENT_ID",
    "CF_ACCESS_CLIENT_SECRET",
  ]);
  assert.deepEqual(valueAt(workGraphSecret, ["spec", "processors"]), {
    CF_ACCESS_CLIENT_ID: {
      asName: "WORK_GRAPH_CF_ACCESS_CLIENT_ID",
      type: "plain",
    },
    CF_ACCESS_CLIENT_SECRET: {
      asName: "WORK_GRAPH_CF_ACCESS_CLIENT_SECRET",
      type: "plain",
    },
  });
});

test("the default remote overlay contains only the operator workspace", () => {
  const resources = parseResources(overlays.remote);

  assert.deepEqual(kindCounts(resources), {
    ClusterRole: 1,
    ClusterRoleBinding: 1,
    ConfigMap: 1,
    Deployment: 2,
    DopplerSecret: 3,
    Namespace: 2,
    NetworkPolicy: 1,
    PersistentVolume: 2,
    PersistentVolumeClaim: 2,
    Service: 2,
    ServiceAccount: 2,
  });
  assert.ok(
    resources.every(({ metadata }) => metadata.namespace !== "t3-code-pilot"),
  );
  assert.ok(
    resources.every(({ metadata }) => !metadata.name.includes("pilot")),
  );
});

test("the remote overlay runs a pinned and bounded kube-state-metrics exporter", () => {
  const resources = parseResources(overlays.remote);
  const deployment = resource(
    resources,
    "Deployment",
    "kube-state-metrics",
    "observability",
  );
  const containerValue = valueAt(deployment, [
    "spec",
    "template",
    "spec",
    "containers",
    0,
  ]);
  assert.ok(typeof containerValue === "object" && containerValue !== null);
  const container = containerValue as Record<string, unknown>;
  assert.match(
    String(container.image),
    /^registry\.k8s\.io\/kube-state-metrics\/kube-state-metrics:v2\.18\.0@sha256:[a-f0-9]{64}$/,
  );
  assert.deepEqual(container.resources, {
    limits: { cpu: "100m", memory: "128Mi" },
    requests: { cpu: "10m", memory: "32Mi" },
  });
  const args = container.args;
  assert.ok(Array.isArray(args));
  assert.ok(args.includes("--resources=namespaces,nodes,pods"));
  assert.ok(
    args.includes(
      "--metric-labels-allowlist=namespaces=[observability.remote-development/workspace-id]",
    ),
  );
  const metricsPort = (container.ports as Array<Record<string, unknown>>).find(
    ({ name }) => name === "metrics",
  );
  assert.deepEqual(metricsPort, {
    containerPort: 8080,
    name: "metrics",
    protocol: "TCP",
  });
  const clusterRole = resource(resources, "ClusterRole", "kube-state-metrics");
  assert.deepEqual(valueAt(clusterRole, ["rules"]), [
    {
      apiGroups: [""],
      resources: ["namespaces", "nodes", "pods"],
      verbs: ["list", "watch"],
    },
  ]);
  const policy = resource(
    resources,
    "NetworkPolicy",
    "kube-state-metrics",
    "observability",
  );
  assert.deepEqual(valueAt(policy, ["spec", "ingress"]), []);
});

test("the NixOS host publishes, prepares, and limits workspace storage", () => {
  const hostDefinition = readFileSync(
    new URL("../../nix/hosts/remote-development/default.nix", import.meta.url),
    "utf8",
  );
  const hostLifecycleModule = readFileSync(
    new URL("../../nix/modules/host-lifecycle.nix", import.meta.url),
    "utf8",
  );
  const agentCoordinatorRunner = readFileSync(
    new URL(
      "../../nix/scripts/run-work-graph-agent-coordinator.sh",
      import.meta.url,
    ),
    "utf8",
  );

  assert.ok(
    hostDefinition.includes(
      "tailscale serve --bg --https=443 http://127.0.0.1:30773",
    ),
  );
  assert.ok(hostDefinition.includes("tailscale serve reset"));
  assert.ok(!hostDefinition.includes("--https=8443"));
  for (let offset = 0; offset < 5; offset += 1) {
    assert.ok(
      hostDefinition.includes(
        `tailscale serve --bg --https=${3000 + offset} http://127.0.0.1:${31000 + offset}`,
      ),
    );
  }
  assert.ok(
    hostDefinition.includes(
      "install -d -m 2770 -o t3code -g t3code ${operatorDataPath}",
    ),
  );
  assert.ok(
    hostDefinition.includes(
      "install -d -m 2770 -o t3code -g t3code ${cacheDataPath}",
    ),
  );
  assert.ok(
    hostDefinition.includes(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Assert the literal Nix interpolation in the source.
      "install -d -m 0750 -o t3code -g t3code ${cacheDataPath}/shared-task-cache",
    ),
  );
  assert.ok(!hostDefinition.includes("pilotDataPath"));
  assert.ok(hostDefinition.includes('"prjquota"'));
  assert.ok(hostDefinition.includes('operatorProjectId = "2000"'));
  assert.ok(hostDefinition.includes('cacheProjectId = "2002"'));
  assert.ok(hostDefinition.includes('operatorBlockHardLimit = "55G"'));
  assert.ok(hostDefinition.includes('cacheBlockHardLimit = "30G"'));
  assert.ok(hostDefinition.includes('operatorInodeHardLimit = "3000000"'));
  assert.ok(hostDefinition.includes('cacheInodeHardLimit = "2000000"'));
  assert.ok(hostLifecycleModule.includes("containerLogMaxFiles = 3"));
  assert.ok(hostLifecycleModule.includes('containerLogMaxSize = "20Mi"'));
  assert.match(
    hostLifecycleModule,
    /firewall\.trustedInterfaces = mkOption \{[\s\S]*?default = \[\s*"cni0"\s*"tailscale0"\s*\];/,
  );
  assert.ok(hostDefinition.includes("--request POST"));
  assert.ok(hostDefinition.includes('--data ""'));
  const netdataNotificationConfig = readFileSync(
    new URL(
      "../../nix/hosts/remote-development/netdata/health_alarm_notify.conf",
      import.meta.url,
    ),
    "utf8",
  );
  assert.ok(netdataNotificationConfig.includes("#homelab-alerts"));
  assert.ok(!netdataNotificationConfig.includes("robbie"));
  assert.ok(hostDefinition.includes("zramSwap = {"));
  assert.ok(hostDefinition.includes("memoryPercent = 25"));
  assert.ok(
    hostLifecycleModule.includes('memorySwap.swapBehavior = "NoSwap"'),
  );
  assert.ok(hostDefinition.includes('projectQuotaLayoutVersion = "2"'));
  assert.ok(hostDefinition.includes("chattr +P ${operatorDataPath}"));
  assert.ok(hostDefinition.includes("chattr +P ${cacheDataPath}"));
  assert.ok(
    hostDefinition.includes('"remote-development-project-quotas.service"'),
  );
  assert.ok(
    hostDefinition.includes(
      "systemd.services.remote-development-k3s-state-migration",
    ),
  );
  assert.ok(
    hostDefinition.includes(
      "systemd.services.remote-development-kubernetes-api-proxy",
    ),
  );
  assert.ok(
    hostDefinition.includes(
      "systemd.services.remote-development-agent-coordinator",
    ),
  );
  assert.ok(
    hostDefinition.includes(
      `ExecStart = "\${agentCoordinatorRunner}/bin/run-work-graph-agent-coordinator"`,
    ),
  );
  assert.ok(!hostDefinition.includes("pod_record=$("));
  assert.ok(agentCoordinatorRunner.includes("pod_record=$("));
  assert.ok(agentCoordinatorRunner.includes("k3s kubectl --namespace t3-code exec"));
  assert.match(
    hostDefinition,
    /systemd\.services\.remote-development-data-layout = \{[\s\S]*?wantedBy = \[ "multi-user\.target" \];[\s\S]*?systemd\.services\.remote-development-agent-coordinator = \{[\s\S]*?wantedBy = lib\.optionals agentCoordinatorEnabled \[ "multi-user\.target" \];/,
  );
  assert.ok(
    hostDefinition.includes('WORK_GRAPH_COORDINATOR_MAX_TICKETS = "3"'),
  );
  assert.ok(hostDefinition.includes("agentCoordinatorEnabled = false"));
  assert.ok(
    hostDefinition.includes(
      'WORK_GRAPH_COORDINATOR_MAX_TOTAL_ADMISSIONS = "12"',
    ),
  );
  assert.ok(
    hostDefinition.includes(
      'WORK_GRAPH_COORDINATOR_EXCLUDE_DOCUMENTATION = "true"',
    ),
  );
  assert.ok(
    hostDefinition.includes(
      'WORK_GRAPH_COORDINATOR_MAX_LAUNCHES_PER_CYCLE = "1"',
    ),
  );
  assert.ok(
    hostDefinition.includes(
      'WORK_GRAPH_COORDINATOR_MEMORY_LIMIT_PERCENT = "70"',
    ),
  );
  assert.ok(hostDefinition.includes('legacy=${dataMount}/k3s'));
  assert.ok(hostDefinition.includes('test -s "$legacy/server/db/state.db"'));
  assert.ok(hostDefinition.includes("trap cleanup_staging EXIT"));
  assert.ok(hostDefinition.includes('sync -f "$staging"'));
  assert.ok(hostDefinition.includes('mv -- "$staging" "$target"'));
  assert.ok(hostDefinition.includes('test -s "$target/server/db/state.db"'));

  const volumePreparation = readFileSync(
    new URL("../scripts/prepare-remote-development-volume.sh", import.meta.url),
    "utf8",
  );
  assert.ok(volumePreparation.includes("-O project,quota"));
  assert.ok(volumePreparation.includes("-E quotatype=prjquota"));

  const healthCheck = readFileSync(
    new URL("../scripts/remote-development-health.sh", import.meta.url),
    "utf8",
  );
  assert.ok(healthCheck.includes("check_project_quota t3-code-operator"));
  assert.ok(!healthCheck.includes("check_project_quota t3-code-pilot"));
  assert.ok(healthCheck.includes("check_project_quota t3-code-cache"));
  assert.ok(healthCheck.includes("test ! -e /srv/remote-development/t3-code-pilot"));
  assert.ok(healthCheck.includes('any(.type == "DiskPressure"'));
  assert.ok(healthCheck.includes("check_disk_headroom /srv/remote-development"));
  assert.ok(healthCheck.includes('if .TCP | has("19999") then'));
  assert.ok(healthCheck.includes('$1 == "/dev/zram0"'));
  assert.ok(healthCheck.includes("for _ in $(seq 1 60)"));
  assert.ok(healthCheck.includes(".lastState.terminated.reason"));
  assert.ok(healthCheck.includes(".lastState.terminated.exitCode"));
  assert.ok(
    healthCheck.includes("no pods match app.kubernetes.io/name=t3-code"),
  );
  assert.ok(
    healthCheck.indexOf('runtime_summary=$(') <
      healthCheck.indexOf('return "${rollout_status}"'),
    "restart diagnostics must be collected before a failed rollout is returned",
  );
  assert.ok(
    healthCheck.includes(".data.AGENT_AUTH_ENCRYPTION_KEY"),
    "remote health must verify the Agent Auth encryption key",
  );
  assert.ok(
    healthCheck.includes("codex mcp get recipe-agent"),
    "remote health must verify the recipe-agent MCP registration",
  );
  assert.ok(healthCheck.includes(".CF_ACCESS_CLIENT_ID"));
  assert.ok(healthCheck.includes(".CF_ACCESS_CLIENT_SECRET"));
  assert.ok(healthCheck.includes(".data as $data"));
  assert.ok(healthCheck.includes('($data[$key] // "")'));
  assert.ok(healthCheck.includes('"WORK_GRAPH_CF_ACCESS_CLIENT_ID"'));
  assert.ok(healthCheck.includes('"WORK_GRAPH_CF_ACCESS_CLIENT_SECRET"'));
  assert.ok(healthCheck.includes("@base64d"));
  assert.ok(healthCheck.includes("deployment/kube-state-metrics"));
  assert.ok(healthCheck.includes("remote_development.operator_quota_bytes"));
  assert.ok(
    healthCheck.includes("remote-development-healthcheck-heartbeat.service"),
  );

  const dopplerInstaller = readFileSync(
    new URL("../scripts/install-doppler-operator.sh", import.meta.url),
    "utf8",
  );
  assert.ok(
    dopplerInstaller.includes(
      '"t3-code:doppler-agent-token:personal-site:dev_agent"',
    ),
  );
  assert.ok(
    dopplerInstaller.includes(
      '"t3-code:doppler-work-graph-token:work-graph:prd_work_graph"',
    ),
  );
  assert.ok(
    dopplerInstaller.includes(
      '${token_label_prefix}-${namespace}-${token_secret}-${doppler_config}',
    ),
  );
  assert.ok(dopplerInstaller.includes("sha256sum -c -"));
  assert.ok(dopplerInstaller.includes("| tr -d '\\r\\n'"));
  assert.ok(dopplerInstaller.includes("--from-file=serviceToken=/dev/stdin"));
  assert.ok(!dopplerInstaller.includes("token_file"));
});

test("the Vector health check validates the NVIDIA runtime and browser sandbox", () => {
  const hostConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );
  const healthCheck = readFileSync(
    new URL("../scripts/vector-development-health.sh", import.meta.url),
    "utf8",
  );

  assert.match(hostConfig, /profile t3-code-agent-browser flags=\(unconfined\)/);
  assert.match(
    hostConfig,
    /systemd\.services\.vector-development-power-profile = \{[\s\S]*?wantedBy = \[ "graphical\.target" \];/,
  );
  assert.match(
    hostConfig,
    /systemd\.services\.vector-development-wired-profile = \{[\s\S]*?before = \[ "network-online\.target" \];[\s\S]*?NetworkManager-ensure-profiles\.service[\s\S]*?ExecStart = "-\$\{pkgs\.networkmanager\}\/bin\/nmcli connection up vector-development-wired"/,
  );
  assert.match(
    healthCheck,
    /Vector health check failed at remote line %s: %s/,
  );
  assert.match(hostConfig, /\n\s+userns,\n/);
  assert.match(hostConfig, /packages = \[ pkgs\.apparmor-profiles \];/);
  assert.match(
    hostConfig,
    /includes\."tunables\/global" = ''[\s\S]*?apparmor-profiles\}\/etc\/apparmor\.d\/tunables\/global/,
  );
  assert.match(
    hostConfig,
    /systemd\.services\.k3s = \{[\s\S]*?after = \[[\s\S]*?"apparmor\.service"[\s\S]*?requires = \[[\s\S]*?"apparmor\.service"[\s\S]*?path = \[[\s\S]*?pkgs\.apparmor-parser/,
  );
  assert.match(
    hostConfig,
    /L\+ \/sbin\/apparmor_parser - - - - \$\{pkgs\.apparmor-parser\}\/bin\/apparmor_parser/,
  );
  assert.match(
    healthCheck,
    /containerd_config=\/var\/lib\/rancher\/k3s\/agent\/etc\/containerd\/config\.toml/,
  );
  assert.match(healthCheck, /test -x "\$\{nvidia_runtime\}"/);
  assert.match(
    healthCheck,
    /grep -Fx 't3-code-agent-browser \(unconfined\)'/,
  );
  assert.match(healthCheck, /test -x \/sbin\/apparmor_parser/);
  assert.match(healthCheck, /test -r \/etc\/apparmor\.d\/tunables\/global/);
  assert.match(
    healthCheck,
    /GENERAL\.CONNECTION device show enp58s0\)" = vector-development-wired/,
  );
  assert.match(
    healthCheck,
    /ipv4\.route-metric connection show vector-development-wired\)" = 100/,
  );
  assert.match(healthCheck, /route show default dev enp58s0/);
  assert.match(healthCheck, /GENERAL\.STATE device show wlo1/);
  assert.match(healthCheck, /route show default dev wlo1/);
  assert.match(healthCheck, /timeout 30s chromium/);
  assert.match(healthCheck, /--dump-dom about:blank/);
  assert.match(healthCheck, /vector-gpu-benchmark smoke/);
  assert.match(
    healthCheck,
    /resources\.limits\.nvidia\\\.com\/gpu/,
  );
  assert.doesNotMatch(healthCheck, /--no-sandbox/);
  assert.doesNotMatch(
    healthCheck,
    /command -v nvidia-container-runtime/,
    "the tools output is intentionally not linked into the global system PATH",
  );
});

test("the Vector DCGM diagnostic is pinned and isolated", () => {
  const diagnostic = readFileSync(
    new URL("../scripts/vector-gpu-diagnostic.sh", import.meta.url),
    "utf8",
  );

  assert.match(
    diagnostic,
    /nvcr\.io\/nvidia\/cloud-native\/dcgm@sha256:[a-f0-9]{64}/,
  );
  assert.match(diagnostic, /--cap-drop ALL/);
  assert.match(diagnostic, /--cap-add SYS_ADMIN/);
  assert.match(diagnostic, /--network none/);
  assert.match(diagnostic, /--read-only/);
  assert.match(diagnostic, /dcgmi diag --run 1/);
  assert.doesNotMatch(diagnostic, /--privileged/);
});

test("Vector agent credentials use an idle guard and non-secret health checks", () => {
  const installer = readFileSync(
    new URL(
      "../scripts/install-vector-development-agent-credentials.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const healthCheck = readFileSync(
    new URL(
      "../scripts/vector-development-agent-auth-health.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const vulnerabilityControllerInstaller = readFileSync(
    new URL(
      "../scripts/install-vector-vulnerability-controller-credential.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const vulnerabilityControllerTokenCheck = readFileSync(
    new URL(
      "../scripts/check-vector-vulnerability-controller-token.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const dopplerWrapper = readFileSync(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/doppler-wrapper.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const workGraphWrapper = readFileSync(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/work-graph-wrapper.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const homelabMise = readFileSync(
    new URL("../mise.toml", import.meta.url),
    "utf8",
  );
  const vectorHealthCheck = readFileSync(
    new URL("../scripts/vector-development-health.sh", import.meta.url),
    "utf8",
  );

  assert.ok(installer.includes('check-t3-idle.mjs'));
  assert.ok(installer.includes('read -r -s -p'));
  assert.equal(installer.match(/doppler secrets upload/g)?.length, 1);
  assert.ok(installer.includes('--rawfile github_token'));
  assert.equal(installer.match(/doppler configs tokens create/g)?.length, 1);
  assert.ok(installer.includes('--access read/write'));
  assert.ok(installer.includes('--rawfile doppler_ai_review'));
  assert.ok(installer.includes('--rawfile doppler_homelab'));
  assert.ok(installer.includes('--rawfile doppler_personal_site'));
  assert.ok(installer.includes('--rawfile doppler_work_graph'));
  assert.doesNotMatch(installer, /doppler secrets set/);
  assert.ok(installer.includes('--config prd_vector_development'));
  assert.ok(installer.includes('for _ in $(seq 1 180)'));
  assert.ok(installer.includes('.data.AGENT_CREDENTIALS_REVISION'));
  assert.ok(installer.includes('${AGENT_CREDENTIALS_REVISION:-}'));
  assert.ok(installer.includes('gh auth setup-git --hostname github.com'));
  assert.doesNotMatch(installer, /gh auth setup-git[^\n]*--force/);
  assert.doesNotMatch(installer, /echo[^\n]*(github_token|doppler_tokens)/);

  assert.ok(vulnerabilityControllerInstaller.includes("check-t3-idle.mjs"));
  assert.ok(
    vulnerabilityControllerInstaller.includes(
      "VECTOR_VULNERABILITY_CONTROLLER_GH_TOKEN_FILE",
    ),
  );
  assert.ok(
    vulnerabilityControllerInstaller.includes(
      "VULNERABILITY_CONTROLLER_GH_TOKEN",
    ),
  );
  assert.ok(
    vulnerabilityControllerInstaller.includes(
      "VULNERABILITY_CONTROLLER_CREDENTIAL_REVISION",
    ),
  );
  assert.ok(
    vulnerabilityControllerInstaller.includes(
      "check-vector-vulnerability-controller-token.sh",
    ),
  );
  assert.equal(
    vulnerabilityControllerInstaller.match(/doppler secrets upload/g)?.length,
    1,
  );
  assert.doesNotMatch(
    vulnerabilityControllerInstaller,
    /echo[^\n]*controller_github_token/,
  );

  assert.ok(healthCheck.includes('gh auth status --hostname github.com'));
  assert.ok(
    healthCheck.includes("check-vector-vulnerability-controller-token.sh"),
  );
  assert.ok(healthCheck.includes("controller_token_present"));
  assert.ok(vulnerabilityControllerTokenCheck.includes("dependabot/alerts"));
  assert.ok(vulnerabilityControllerTokenCheck.includes("/check-runs"));
  assert.ok(vulnerabilityControllerTokenCheck.includes("/statuses/"));
  assert.ok(vulnerabilityControllerTokenCheck.includes("git/refs"));
  assert.ok(vulnerabilityControllerTokenCheck.includes('&& $2 == "403"'));
  assert.doesNotMatch(
    vulnerabilityControllerTokenCheck,
    /echo[^\n]*(GH_TOKEN|github_token)/,
  );
  assert.ok(
    healthCheck.includes(
      'test "$(command -v work-graph)" = /opt/vector/bin/work-graph',
    ),
  );
  assert.ok(healthCheck.includes('work-graph prime >/dev/null'));
  assert.ok(healthCheck.includes('work-graph ready >/dev/null'));
  assert.match(
    healthCheck,
    /git -C "\$\{github_probe_dir\}" push --dry-run[\s\\]+https:\/\/github\.com\/Robbie-Palmer\/hq\.git/,
  );
  assert.match(
    healthCheck,
    /gh api --include --method POST[\s\\]+repos\/Robbie-Palmer\/hq\/deployments --input -/,
  );
  assert.ok(healthCheck.includes('$2 == "422"'));
  assert.ok(
    healthCheck.includes(
      "The Vector GitHub token lacks Deployments read/write permission",
    ),
  );
  assert.ok(!healthCheck.includes('.permissions.push'));
  assert.ok(
    healthCheck.includes(
      'for project in ai-review homelab personal-site work-graph',
    ),
  );
  assert.match(
    healthCheck,
    /doppler secrets --project "\$\{project\}" --config dev --only-names --json/,
  );
  assert.match(
    healthCheck,
    /jq -e --arg probe "\$\{probe\}" "has\(\\\$probe\)"/,
  );
  assert.match(healthCheck, /doppler secrets set "\$\{probe\}"/);
  assert.match(healthCheck, /doppler secrets delete "\$\{probe\}"/);
  assert.ok(!healthCheck.includes('--raw'));
  assert.ok(!healthCheck.includes('--plain'));

  for (const project of [
    "ai-review",
    "homelab",
    "personal-site",
    "work-graph",
  ]) {
    assert.ok(dopplerWrapper.includes(project));
  }
  for (const variable of [
    "DOPPLER_TOKEN_AI_REVIEW",
    "DOPPLER_TOKEN_HOMELAB",
    "DOPPLER_TOKEN_PERSONAL_SITE",
    "DOPPLER_TOKEN_WORK_GRAPH",
  ]) {
    assert.ok(dopplerWrapper.includes(variable));
  }
  assert.match(dopplerWrapper, /exec "\$\{real_doppler\}" "\$@"/);
  assert.match(workGraphWrapper, /exec \/usr\/local\/bin\/work-graph "\$@"/);
  assert.ok(
    homelabMise.includes(
      '"t3-code:doppler-posthog-read-token:personal-site:dev_agent_observability"',
    ),
  );
  assert.ok(vectorHealthCheck.includes("posthog-query homepage-vitals"));
  assert.ok(vectorHealthCheck.includes("POSTHOG_PERSONAL_API_KEY"));
});

test("the Vector controller token check rejects every writable permission", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-controller-token-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const gh = join(binDirectory, "gh");
  const checker = fileURLToPath(
    new URL(
      "../scripts/check-vector-vulnerability-controller-token.sh",
      import.meta.url,
    ),
  );
  const writablePaths = [
    "repos/Robbie-Palmer/hq/git/refs",
    "repos/Robbie-Palmer/hq/pulls",
    "repos/Robbie-Palmer/hq/check-runs",
    `repos/Robbie-Palmer/hq/statuses/${"0".repeat(40)}`,
    "repos/Robbie-Palmer/hq/dependabot/alerts/0",
  ];

  try {
    mkdirSync(binDirectory, { recursive: true });
    writeFileSync(
      gh,
      `#!/usr/bin/env bash
set -euo pipefail
method=GET
path=
while [[ $# -gt 0 ]]; do
  case "$1" in
    --method)
      method=$2
      shift 2
      ;;
    repos/*)
      path=$1
      shift
      ;;
    *) shift ;;
  esac
done
if [[ $method != GET ]]; then
  code=403
  if [[ \${FAKE_WRITE_PATH:-} == "$path" ]]; then
    code=422
  fi
  printf 'HTTP/2 %s\\n' "$code"
  exit 1
fi
printf '{}\\n'
`,
    );
    chmodSync(gh, 0o755);
    const environment = {
      ...process.env,
      GH_TOKEN: "test-controller-token",
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      VECTOR_VULNERABILITY_CONTROLLER_MAIN_REVISION: "main",
    };
    const readOnly = spawnSync("bash", [checker], {
      encoding: "utf8",
      env: environment,
      timeout: 5000,
    });
    assert.equal(readOnly.status, 0, readOnly.stderr);

    for (const writablePath of writablePaths) {
      const writable = spawnSync("bash", [checker], {
        encoding: "utf8",
        env: { ...environment, FAKE_WRITE_PATH: writablePath },
        timeout: 5000,
      });
      assert.notEqual(writable.status, 0, writablePath);
    }
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector Doppler wrapper confines callers to declared dev configs", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-doppler-wrapper-"));
  const dopplerWrapper = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/doppler-wrapper.sh",
      import.meta.url,
    ),
  );
  const realDoppler = join(temporaryDirectory, "doppler-real");
  writeFileSync(
    realDoppler,
    [
      "#!/usr/bin/env bash",
      'printf \'token=%s\\n\' "$' + '{DOPPLER_TOKEN:-}"',
      'printf \'args=%s\\n\' "$*"',
      "",
    ].join("\n"),
  );
  chmodSync(realDoppler, 0o755);

  const baseEnvironment: NodeJS.ProcessEnv = {
    ...process.env,
    DOPPLER_REAL_BIN: realDoppler,
    DOPPLER_PROJECT_TOKEN_DIRECTORY: temporaryDirectory,
    DOPPLER_TOKEN: "caller-token",
    DOPPLER_TOKEN_HOMELAB: "managed-homelab-token",
  };
  const invoke = (
    args: readonly string[],
    environment: NodeJS.ProcessEnv = baseEnvironment,
  ) =>
    spawnSync(dopplerWrapper, args, {
      encoding: "utf8",
      env: environment,
      timeout: 5000,
    });

  try {
    for (const configArguments of [
      ["--config", "dev"],
      ["-c", "dev"],
      ["--config=dev"],
      ["-c=dev"],
    ]) {
      const result = invoke(["secrets", "--project", "homelab", ...configArguments]);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^token=managed-homelab-token$/m);
      assert.doesNotMatch(result.stdout, /^token=caller-token$/m);
    }

    for (const disallowedArguments of [
      ["secrets", "--project", "homelab", "--config", "prd"],
      ["secrets", "--project", "homelab", "--token", "caller-token"],
      ["secrets", "--project", "homelab", "--no-read-env"],
      ["secrets", "--project", "unknown", "--config", "dev"],
    ]) {
      const result = invoke(disallowedArguments);
      assert.equal(result.status, 2, disallowedArguments.join(" "));
    }

    const environmentConfig = invoke(["secrets", "--project", "homelab"], {
      ...baseEnvironment,
      DOPPLER_CONFIG: "prd",
    });
    assert.equal(environmentConfig.status, 2);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("the Vector PostHog wrapper keeps its key out of arguments and returns homepage vitals", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-posthog-query-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const argumentPath = join(temporaryDirectory, "arguments");
  const authPath = join(temporaryDirectory, "auth");
  const bodyPath = join(temporaryDirectory, "body");
  mkdirSync(binDirectory);
  const curlPath = join(binDirectory, "curl");
  writeFileSync(
    curlPath,
    `#!/usr/bin/env bash
set -euo pipefail
previous=
for argument in "$@"; do
  printf '%s\\n' "$argument" >>"$POSTHOG_TEST_ARGUMENTS"
  case "$previous" in
    --config) cp -- "$argument" "$POSTHOG_TEST_AUTH" ;;
    --data-binary) cp -- "\${argument#@}" "$POSTHOG_TEST_BODY" ;;
  esac
  previous=$argument
done
printf '%s\\n' '{"results":[[10,100,200,30,0.01]]}'
`,
  );
  chmodSync(curlPath, 0o755);

  const wrapper = fileURLToPath(
    new URL(
      "../../kubernetes/overlays/vector-development/workspaces/operator/posthog-query.sh",
      import.meta.url,
    ),
  );
  const apiKey = "phx_test_read_key";
  const result = spawnSync("bash", [wrapper, "homepage-vitals"], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      POSTHOG_PROJECT_ID: "12345",
      POSTHOG_QUERY_HOST: "https://eu.posthog.com",
      POSTHOG_PERSONAL_API_KEY: apiKey,
      POSTHOG_TEST_ARGUMENTS: argumentPath,
      POSTHOG_TEST_AUTH: authPath,
      POSTHOG_TEST_BODY: bodyPath,
    },
  });

  try {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '{"results":[[10,100,200,30,0.01]]}\n');
    assert.match(
      readFileSync(argumentPath, "utf8"),
      /https:\/\/eu\.posthog\.com\/api\/projects\/12345\/query\//,
    );
    assert.doesNotMatch(readFileSync(argumentPath, "utf8"), new RegExp(apiKey));
    assert.match(readFileSync(authPath, "utf8"), new RegExp(apiKey));
    assert.match(readFileSync(bodyPath, "utf8"), /p75_lcp_ms/);
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(apiKey));
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
});

test("the Vector tailnet scripts avoid local DNS collisions", () => {
  const fetchKubeconfig = readFileSync(
    new URL("../scripts/fetch-vector-development-kubeconfig.sh", import.meta.url),
    "utf8",
  );
  const rebuild = readFileSync(
    new URL("../scripts/rebuild-vector-development.sh", import.meta.url),
    "utf8",
  );
  const health = readFileSync(
    new URL("../scripts/vector-development-health.sh", import.meta.url),
    "utf8",
  );

  assert.match(
    fetchKubeconfig,
    /^tailnet_host=\$\{VECTOR_DEVELOPMENT_TAILNET_HOST:-vector-development\.tailaa0e46\.ts\.net\}$/m,
  );
  assert.match(
    rebuild,
    /^target=\$\{VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development\.tailaa0e46\.ts\.net\}$/m,
  );
  assert.match(
    health,
    /^target=\$\{VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development\.tailaa0e46\.ts\.net\}$/m,
  );
  assert.ok(fetchKubeconfig.includes('tls_server_name=${'));
  assert.ok(fetchKubeconfig.includes('--tls-server-name="${tls_server_name}"'));
});

test("the Vector rebuild excludes local credentials from its flake input", () => {
  const rebuild = readFileSync(
    new URL("../scripts/rebuild-vector-development.sh", import.meta.url),
    "utf8",
  );

  assert.match(
    rebuild,
    /git -C "\$\{nix_dir\}" ls-files -z --cached -- \./,
  );
  assert.match(rebuild, /\[\[ -e \$\{staging_dir\}\/\.kube \]\]/);
  assert.match(rebuild, /-v "\$\{staging_dir\}:\/workspace"/);
  assert.match(rebuild, /tar --no-xattrs -C "\$\{staging_dir\}"/);
  assert.doesNotMatch(rebuild, /-v "\$\{nix_dir\}:\/workspace"/);
});

test("the Vector K3s service exposes runc to the NVIDIA runtime", () => {
  const hostConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );

  assert.match(
    hostConfig,
    /systemd\.services\.k3s[\s\S]*path = \[[\s\S]*nvidiaContainerTools[\s\S]*pkgs\.runc[\s\S]*\];/,
  );
  assert.ok(hostConfig.includes("tomlFormat = pkgs.formats.toml { };"));
  assert.ok(hostConfig.includes("nvidiaContainerConfig = tomlFormat.generate"));
  assert.ok(hostConfig.includes('mode = "cdi"'));
  assert.match(hostConfig, /runtimes = \[ \(?lib\.getExe pkgs\.runc\)? \];/);
  assert.ok(
    hostConfig.includes(
      '"nvidia-container-runtime/config.toml".source = nvidiaContainerConfig',
    ),
  );
  assert.ok(hostConfig.includes('"--kubelet-arg=node-ip=0.0.0.0"'));
  assert.ok(
    hostConfig.includes(
      '"--kube-proxy-arg=nodeport-addresses=127.0.0.0/8"',
    ),
  );
});

test("the Vector stays awake while serving workloads", () => {
  const hostConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );

  assert.ok(hostConfig.includes("autoSuspend = false"));
  assert.ok(hostConfig.includes('sleep-inactive-ac-type = "nothing"'));
  assert.ok(hostConfig.includes("sleep-inactive-ac-timeout"));
  assert.ok(hostConfig.includes('sleep-inactive-battery-type = "nothing"'));
  assert.ok(hostConfig.includes("sleep-inactive-battery-timeout"));
  assert.ok(hostConfig.includes('IdleAction = "ignore"'));
  assert.ok(hostConfig.includes('HandleLidSwitch = "suspend"'));
  assert.ok(hostConfig.includes('HandleLidSwitchExternalPower = "ignore"'));
  assert.ok(hostConfig.includes("vectorDevelopmentRefreshGnomePower"));
  assert.ok(hostConfig.includes("org.gnome.SettingsDaemon.Power.target"));
});

test("the Vector applies a guarded zero-RPM idle fan curve", () => {
  const hostConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );
  const fanCurve = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/apply-fan-curve.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const health = readFileSync(
    new URL("../scripts/vector-development-health.sh", import.meta.url),
    "utf8",
  );
  const thermalMonitor = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/thermal-monitor.bash",
      import.meta.url,
    ),
    "utf8",
  );

  assert.ok(hostConfig.includes("vector-development-fan-curve"));
  assert.ok(hostConfig.includes("powerManagement.resumeCommands"));
  assert.match(
    hostConfig,
    /ExecStop = ".*vector-development-fan-curve restore"/,
  );
  assert.ok(
    hostConfig.includes(
      'requires = [ "vector-development-fan-curve.service" ]',
    ),
  );
  assert.ok(fanCurve.includes('firmware} != "15M1IMS1.109"'));
  assert.ok(
    fanCurve.includes(
      'factory_cpu_temperatures="50 57 64 70 76 82 100"',
    ),
  );
  assert.ok(
    fanCurve.includes(
      'quiet_cpu_temperatures="60 62 64 70 76 82 100"',
    ),
  );
  assert.ok(
    fanCurve.includes('expected_cpu_speeds="0 40 50 60 75 89 103"'),
  );
  assert.ok(fanCurve.includes("modprobe ec_sys write_support=1"));
  assert.ok(fanCurve.includes("count=3 conv=notrunc"));
  assert.ok(fanCurve.includes("printf 'advanced\\n'"));
  assert.ok(fanCurve.includes("printf 'silent\\n'"));
  assert.ok(
    thermalMonitor.includes(
      "cpu_thresholds_celsius=(50 60 62 64 70 76 82 100)",
    ),
  );
  assert.ok(thermalMonitor.includes("log_event fan_state"));
  assert.ok(thermalMonitor.includes("log_event fan_percent"));
  assert.ok(thermalMonitor.includes("history_retention_samples"));
  assert.ok(health.includes("vector-development-fan-curve check"));
  assert.ok(health.includes("history.jsonl"));
});

test("Vector power control accepts only health and shutdown", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-power-control-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const callsPath = join(temporaryDirectory, "systemctl-calls");
  const powerControlPath = fileURLToPath(
    new URL(
      "../../nix/hosts/vector-development/scripts/vector-power-control.bash",
      import.meta.url,
    ),
  );

  mkdirSync(binDirectory, { recursive: true });
  writeFileSync(join(binDirectory, "hostname"), "#!/bin/sh\nprintf '%s\\n' vector-development\n");
  writeFileSync(
    join(binDirectory, "systemctl"),
    `#!/bin/sh
printf '%s\\n' "$*" >>"$VECTOR_POWER_SYSTEMCTL_CALLS"
if [ -n "\${VECTOR_POWER_FAIL_SERVICE:-}" ] && [ "\${VECTOR_POWER_FAIL_SERVICE:-}" = "\${3:-}" ]; then
  exit 1
fi
`,
  );
  chmodSync(join(binDirectory, "hostname"), 0o755);
  chmodSync(join(binDirectory, "systemctl"), 0o755);

  const invoke = (command: string, failService = "") => {
    writeFileSync(callsPath, "");
    const result = spawnSync("bash", [powerControlPath], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
        SSH_ORIGINAL_COMMAND: command,
        VECTOR_POWER_FAIL_SERVICE: failService,
        VECTOR_POWER_SYSTEMCTL_CALLS: callsPath,
      },
      timeout: 5000,
    });
    return {
      calls: readFileSync(callsPath, "utf8").trim().split("\n").filter(Boolean),
      result,
    };
  };

  try {
    const health = invoke("health");
    assert.equal(health.result.status, 0, health.result.stderr);
    assert.equal(health.result.stdout, "Vector is healthy\n");
    assert.deepEqual(health.calls, [
      "is-active --quiet NetworkManager.service",
      "is-active --quiet tailscaled.service",
      "is-active --quiet k3s.service",
      "is-active --quiet vector-development-fan-curve.service",
    ]);

    const shutdown = invoke("shutdown");
    assert.equal(shutdown.result.status, 0, shutdown.result.stderr);
    assert.equal(shutdown.result.stdout, "Vector shutdown requested\n");
    assert.deepEqual(shutdown.calls, ["poweroff"]);

    const failedHealth = invoke("health", "tailscaled.service");
    assert.notEqual(failedHealth.result.status, 0);
    assert.deepEqual(failedHealth.calls, [
      "is-active --quiet NetworkManager.service",
      "is-active --quiet tailscaled.service",
    ]);

    for (const unsupportedCommand of ["", "reboot", "shutdown now"]) {
      const unsupported = invoke(unsupportedCommand);
      assert.equal(unsupported.result.status, 64);
      assert.match(
        unsupported.result.stderr,
        /only health and shutdown are available/,
      );
      assert.deepEqual(unsupported.calls, []);
    }
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("Vector couch gaming is declarative and preserves saves and credentials", () => {
  const hostConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );
  const gamingConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/gaming.nix", import.meta.url),
    "utf8",
  );
  const vectorRunbook = readFileSync(
    new URL("../docs/vector-development.md", import.meta.url),
    "utf8",
  );
  const controllerRemap = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/remap-gaming-controller.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const gamingDisplay = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-gaming-display.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const emulatorFastForward = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-emulator-fast-forward.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const dolphinHotkeys = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/configs/dolphin-hotkeys-8bitdo.ini",
      import.meta.url,
    ),
    "utf8",
  );
  const retroArchController = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/configs/retroarch-couch-hotkeys.cfg",
      import.meta.url,
    ),
    "utf8",
  );
  const retroArchPs1Controller = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/configs/retroarch-ps1-controller.cfg",
      import.meta.url,
    ),
    "utf8",
  );
  const retroArchBeetlePs1Options = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/configs/retroarch-beetle-psx.opt",
      import.meta.url,
    ),
    "utf8",
  );
  const ps1EmulationConfig = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-ps1-emulation.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const saveBackup = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/backup-emulator-saves.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const vectorHealth = readFileSync(
    new URL("../scripts/vector-development-health.sh", import.meta.url),
    "utf8",
  );
  const rpcnInstaller = readFileSync(
    new URL("../scripts/configure-vector-rpcn.sh", import.meta.url),
    "utf8",
  );
  const rpcnWriter = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-rpcn.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const romLibrary = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-steam-rom-library.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const xeniaLauncher = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/launch-xenia-canary-proton.bash",
      import.meta.url,
    ),
    "utf8",
  );

  assert.ok(hostConfig.includes("./gaming.nix"));
  assert.ok(gamingConfig.includes("hardware.graphics.enable32Bit = true"));
  assert.ok(gamingConfig.includes("programs.steam"));
  assert.ok(gamingConfig.includes('user = "gaming"'));
  assert.ok(gamingConfig.includes('initialHashedPassword = "!"'));
  assert.ok(gamingConfig.includes("steam-big-picture"));
  assert.ok(gamingConfig.includes("emulator-save-backup"));
  assert.ok(gamingConfig.includes("ludusavi-save-backup"));
  assert.ok(gamingConfig.includes("rugratsSteamArtwork"));
  assert.ok(
    gamingConfig.includes(
      'glob = "**/\\${title}@(.ccd|.CCD|.chd|.CHD|.cue|.CUE|.m3u|.M3U|.pbp|.PBP|.toc|.TOC)"',
    ),
  );

  assert.ok(controllerRemap.includes("grab persist=reopen"));
  assert.ok(controllerRemap.includes("btn:trigger_happy1@controller"));
  assert.ok(controllerRemap.includes("btn:trigger_happy2@controller"));
  assert.ok(controllerRemap.includes("toggle=xenia-fast-forward"));
  assert.ok(controllerRemap.includes("xenia_mode_marker"));
  assert.ok(controllerRemap.includes("send-key=key:f10@keyboard"));
  assert.ok(controllerRemap.includes("send-key=key:grave@keyboard"));
  assert.ok(!controllerRemap.includes("send-key=key:leftctrl@keyboard"));
  assert.ok(controllerRemap.includes("key:kpplus@keyboard"));
  assert.ok(controllerRemap.includes("key:kpasterisk@keyboard"));
  assert.ok(controllerRemap.includes("flock -n"));
  assert.ok(
    controllerRemap.includes("/run/user/1001/vector-xenia-fast-forward"),
  );
  assert.ok(
    !controllerRemap.includes("/run/user/1000/vector-xenia-fast-forward"),
  );
  assert.ok(controllerRemap.includes("--block btn:mode@controller"));
  assert.ok(
    controllerRemap.includes('name="Vector 8BitDo Couch Controller"'),
  );
  assert.ok(
    gamingDisplay.includes(
      "org.gnome.desktop.notifications.application:/org/gnome/desktop/notifications/application/steam/",
    ),
  );
  assert.ok(gamingDisplay.includes("show-banners false"));
  assert.ok(retroArchController.includes('input_player1_start_btn = "11"'));
  assert.ok(retroArchController.includes('input_player1_select_btn = "10"'));
  assert.ok(retroArchController.includes('input_player1_b_btn = "0"'));
  assert.ok(retroArchController.includes('input_player1_x_btn = "4"'));
  assert.ok(retroArchController.includes('input_player1_y_btn = "3"'));
  assert.ok(retroArchController.includes('input_player1_l_btn = "6"'));
  assert.ok(retroArchController.includes('input_player1_r_btn = "7"'));
  assert.ok(retroArchController.includes('input_toggle_fast_forward = "f10"'));
  assert.ok(retroArchController.includes('fastforward_ratio = "2.000000"'));
  assert.ok(
    retroArchPs1Controller.includes(
      'input_player1_analog_dpad_mode = "1"',
    ),
  );
  assert.ok(!retroArchPs1Controller.includes("fastforward_ratio"));
  assert.ok(
    gamingConfig.includes(
      "${retroArchCouchHotkeys}|${retroArchPs1Controller}",
    ),
  );
  assert.ok(gamingConfig.includes("beetle-psx"));
  assert.ok(gamingConfig.includes("mednafen_psx_libretro.so"));
  assert.ok(!gamingConfig.includes("pcsx_rearmed_libretro.so"));
  assert.ok(gamingConfig.includes("ps1-emulation-config"));
  assert.ok(vectorRunbook.includes("Beetle PSX through RetroArch"));
  assert.ok(vectorRunbook.includes("Sony's PS3 system software"));
  assert.ok(vectorRunbook.includes("ps1-emulation-config.service"));
  assert.ok(vectorRunbook.includes("stop steam-big-picture.service"));
  assert.ok(!vectorRunbook.includes("PCSX-ReARMed through RetroArch with HLE"));
  assert.ok(
    retroArchBeetlePs1Options.includes(
      'beetle_psx_override_bios = "ps1_rom"',
    ),
  );
  assert.ok(gamingConfig.includes("ab05d7bed4980fe1ddde6828b10b4968"));
  assert.ok(vectorHealth.includes("ab05d7bed4980fe1ddde6828b10b4968"));
  assert.ok(vectorHealth.includes("beetle_psx_override_bios"));
  assert.ok(vectorHealth.includes("PS1 emulation is not provisioned"));
  assert.ok(ps1EmulationConfig.includes("destination_saves"));
  assert.ok(ps1EmulationConfig.includes("[[ ! -e ${destination_save} ]]"));
  assert.ok(ps1EmulationConfig.includes("mv -n"));
  assert.ok(romLibrary.includes("omitting PlayStation shortcuts"));
  assert.ok(romLibrary.includes('parserId == "vector-playstation"'));
  assert.ok(gamingConfig.includes("emulator-fast-forward-config"));
  assert.ok(emulatorFastForward.includes("Toggle%20Turbo%20Mode"));
  assert.ok(!emulatorFastForward.includes("SpeedToggle"));
  assert.ok(emulatorFastForward.includes("'349 -1'"));
  for (const commit of [
    "71c9faaba83a25510300dd528ab3fb1db3e0fb01",
    "31ab6b8164755f0759b933647e3d43a166a9ed0b",
    "d61727782fa472b9c664a23a0c9ab42a63c9d0ec",
  ]) {
    assert.ok(gamingConfig.includes(`cemu-project/Cemu/commit/${commit}.patch`));
  }
  assert.ok(gamingConfig.includes("pkgs.fetchpatch"));
  assert.ok(gamingConfig.includes('"src/resource/icons8_hotkeys.ico"'));
  assert.ok(gamingConfig.includes('"src/resource/icons8_hotkeys.png"'));
  assert.ok(gamingConfig.includes("cemu-toggle-fast-forward-2x.patch"));
  assert.ok(dolphinHotkeys.includes("XInput2/0/Virtual core pointer:F10"));
  assert.ok(
    !dolphinHotkeys.includes("XInput2/0/Virtual core pointer:Ctrl"),
  );

  assert.ok(saveBackup.includes(".config/rpcs3/dev_hdd0/home/*/savedata"));
  assert.ok(saveBackup.includes(".config/rpcs3/dev_hdd0/home/*/trophy"));
  assert.ok(saveBackup.includes("skipping save backup while"));
  assert.ok(saveBackup.includes("-mtime +30 -delete"));

  assert.ok(rpcnInstaller.includes("pass://Agent access/RPCN"));
  assert.ok(rpcnInstaller.includes("exec proton-agent run"));
  for (const field of ["username", "password", "token"]) {
    assert.ok(rpcnInstaller.includes(`\${item_uri}/${field}`));
  }
  assert.ok(!rpcnInstaller.includes("doppler"));
  assert.ok(rpcnInstaller.includes("hashlib.pbkdf2_hmac"));
  assert.ok(rpcnInstaller.includes("unset RPCN_PASSWORD"));
  assert.ok(rpcnWriter.includes("umask 077"));
  assert.ok(rpcnWriter.includes("runuser -u gaming"));
  assert.ok(!rpcnWriter.includes("chown gaming:gaming"));
  assert.ok(rpcnWriter.includes("chmod 0600"));

  assert.ok(romLibrary.includes("move_retroarch_rom_if_present"));
  assert.ok(romLibrary.includes("shortcut_id_for_title"));
  assert.ok(romLibrary.includes("install_rugrats_artwork"));
  assert.ok(romLibrary.includes("Nickelodeon Rugrats in Paris - The Movie"));
  assert.ok(romLibrary.includes(".config/retroarch/saves"));
  assert.ok(romLibrary.includes(".config/retroarch/states"));
  assert.ok(xeniaLauncher.includes("Xenia will create its default profile"));
  assert.ok(xeniaLauncher.includes("--logged_profile_slot_0_xuid="));
  assert.ok(xeniaLauncher.includes("flock -n"));
  assert.ok(xeniaLauncher.includes("forward_signal"));
  assert.ok(
    xeniaLauncher.includes("restart gaming-controller-remap.service"),
  );
  assert.ok(!xeniaLauncher.includes("restore the emulator save backup"));
});

test("Vector PS1 setup validates firmware and preserves migrated memory cards", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-ps1-"));
  const gamingHome = join(temporaryDirectory, "gaming");
  const binDirectory = join(temporaryDirectory, "bin");
  const sourceBios = join(
    gamingHome,
    ".config/rpcs3/dev_flash/ps1emu/ps1_rom.bin",
  );
  const sourceSaves = join(
    gamingHome,
    ".config/retroarch/saves/PCSX-ReARMed",
  );
  const destinationSaves = join(
    gamingHome,
    ".config/retroarch/saves/Beetle PSX",
  );
  const configurator = fileURLToPath(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-ps1-emulation.bash",
      import.meta.url,
    ),
  );
  const biosContents = "verified PS3-derived PS1 firmware fixture";
  const expectedHash = createHash("sha256").update(biosContents).digest("hex");

  try {
    mkdirSync(binDirectory, { recursive: true });
    mkdirSync(join(sourceBios, ".."), { recursive: true });
    mkdirSync(sourceSaves, { recursive: true });
    mkdirSync(destinationSaves, { recursive: true });
    writeFileSync(sourceBios, biosContents);
    writeFileSync(join(sourceSaves, "Reptar.srm"), "reptar-save");
    writeFileSync(join(sourceSaves, "Existing.srm"), "old-save");
    writeFileSync(join(destinationSaves, "Existing.srm"), "new-save");
    writeFileSync(join(destinationSaves, "Reptar.srm.partial"), "partial-save");
    writeFileSync(
      join(binDirectory, "sha256sum"),
      "#!/usr/bin/env bash\nprintf '%s  %s\\n' \"$" +
        "{PS1_BIOS_SHA256}\" \"$1\"\n",
    );
    chmodSync(join(binDirectory, "sha256sum"), 0o755);
    const environment = {
      ...process.env,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
      PS1_BIOS_SHA256: expectedHash,
    };

    const result = spawnSync(
      "bash",
      [configurator, gamingHome, expectedHash],
      { encoding: "utf8", env: environment },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readFileSync(
        join(gamingHome, ".config/retroarch/system/ps1_rom.bin"),
        "utf8",
      ),
      biosContents,
    );
    assert.equal(
      readFileSync(join(destinationSaves, "Reptar.srm"), "utf8"),
      "reptar-save",
    );
    assert.equal(
      existsSync(join(destinationSaves, "Reptar.srm.partial")),
      false,
    );
    assert.equal(
      readFileSync(join(destinationSaves, "Existing.srm"), "utf8"),
      "new-save",
    );

    const rejected = spawnSync(
      "bash",
      [configurator, gamingHome, "0".repeat(64)],
      { encoding: "utf8", env: environment },
    );
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /checksum is unexpected/);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("Vector L4 fast-forward configuration preserves emulator settings", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-fast-forward-"));
  const gamingHome = join(temporaryDirectory, "gaming");
  const azaharConfig = join(gamingHome, ".config/azahar-emu/qt-config.ini");
  const ppssppConfig = join(
    gamingHome,
    ".config/ppsspp/PSP/SYSTEM/ppsspp.ini",
  );
  const ppssppControls = join(
    gamingHome,
    ".config/ppsspp/PSP/SYSTEM/controls.ini",
  );
  const binDirectory = join(temporaryDirectory, "bin");
  const cemuConfig = join(gamingHome, ".config/Cemu/settings.xml");
  const configurator = fileURLToPath(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-emulator-fast-forward.bash",
      import.meta.url,
    ),
  );

  mkdirSync(join(gamingHome, ".config/azahar-emu"), { recursive: true });
  mkdirSync(join(gamingHome, ".config/ppsspp/PSP/SYSTEM"), {
    recursive: true,
  });
  mkdirSync(join(gamingHome, ".config/Cemu"), { recursive: true });
  mkdirSync(binDirectory, { recursive: true });
  writeFileSync(join(binDirectory, "flock"), "#!/usr/bin/env bash\nexit 0\n");
  chmodSync(join(binDirectory, "flock"), 0o755);
  writeFileSync(
    azaharConfig,
    "[Renderer]\nresolution_factor=4\n\n[UI]\nfullscreen=true\n",
  );
  writeFileSync(
    ppssppConfig,
    "[Graphics]\nFrameRate = 60\n\n[Achievements]\nAchievementsEnable = True\n",
  );
  writeFileSync(
    ppssppControls,
    "[ControlMapping]\nPause = 1-111\nSpeedToggle = 1-68\n",
  );
  writeFileSync(
    cemuConfig,
    '<?xml version="1.0" encoding="UTF-8"?><content><mlc_path>/srv/cemu</mlc_path></content>',
  );

  try {
    const initialResult = spawnSync("bash", [configurator, gamingHome], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${binDirectory}:${process.env.PATH}` },
      timeout: 5000,
    });
    assert.equal(initialResult.status, 0, initialResult.stderr);
    assert.ok(
      readFileSync(cemuConfig, "utf8").includes(
        "<ToggleFastForward>349 -1</ToggleFastForward>",
      ),
    );

    writeFileSync(
      cemuConfig,
      '<?xml version="1.0" encoding="UTF-8"?><content><mlc_path>/srv/cemu</mlc_path><Hotkeys><ToggleFastForward>1 -1</ToggleFastForward><OtherHotkey>keep</OtherHotkey></Hotkeys><language>en</language></content>',
    );

    for (let run = 0; run < 2; run += 1) {
      const result = spawnSync("bash", [configurator, gamingHome], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${binDirectory}:${process.env.PATH}` },
        timeout: 5000,
      });
      assert.equal(result.status, 0, result.stderr);
    }

    const azahar = readFileSync(azaharConfig, "utf8");
    assert.ok(azahar.includes("resolution_factor=4"));
    assert.ok(azahar.includes("turbo_limit=200"));
    assert.ok(
      azahar.includes(
        "Shortcuts\\Main%20Window\\Toggle%20Turbo%20Mode\\KeySeq=F10",
      ),
    );
    assert.equal(azahar.split("turbo_limit=200").length - 1, 1);

    const ppsspp = readFileSync(ppssppConfig, "utf8");
    const controls = readFileSync(ppssppControls, "utf8");
    assert.ok(ppsspp.includes("FrameRate=120"));
    assert.ok(ppsspp.includes("AchievementsEnable = True"));
    assert.ok(controls.includes("Pause = 1-111"));
    assert.ok(controls.includes("SpeedToggle = 1-68"));
    assert.equal(controls.split("SpeedToggle").length - 1, 1);

    const cemu = readFileSync(cemuConfig, "utf8");
    assert.ok(cemu.includes("<mlc_path>/srv/cemu</mlc_path>"));
    assert.ok(cemu.includes("<OtherHotkey>keep</OtherHotkey>"));
    assert.ok(cemu.includes("<language>en</language>"));
    assert.ok(
      cemu.includes(
        "<ToggleFastForward>349 -1</ToggleFastForward>",
      ),
    );
    assert.equal(cemu.split("<ToggleFastForward>").length - 1, 1);

    assert.match(
      readFileSync(`${azaharConfig}.vector-l4-backup`, "utf8"),
      /resolution_factor=4/,
    );
    assert.match(
      readFileSync(`${ppssppConfig}.vector-l4-backup`, "utf8"),
      /FrameRate = 60/,
    );

    writeFileSync(cemuConfig, "<not-cemu />");
    const partialFailure = spawnSync("bash", [configurator, gamingHome], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${binDirectory}:${process.env.PATH}` },
      timeout: 5000,
    });
    assert.equal(partialFailure.status, 1);
    assert.match(partialFailure.stderr, /Failed to configure cemu/);
    assert.equal(readFileSync(cemuConfig, "utf8"), "<not-cemu />");
    assert.match(readFileSync(azaharConfig, "utf8"), /turbo_limit=200/);
    assert.match(readFileSync(ppssppConfig, "utf8"), /FrameRate=120/);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("Vector routes L4's Xenia keys only while Xenia is active", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-l4-routing-"));
  const binDirectory = join(temporaryDirectory, "bin");
  const argumentsLog = join(temporaryDirectory, "evsieve-arguments");
  const xeniaModeMarker = join(temporaryDirectory, "xenia-active");
  const remapper = fileURLToPath(
    new URL(
      "../../nix/hosts/vector-development/scripts/remap-gaming-controller.bash",
      import.meta.url,
    ),
  );

  mkdirSync(binDirectory, { recursive: true });
  writeFileSync(
    join(binDirectory, "find"),
    "#!/usr/bin/env bash\nprintf '/dev/input/fake-controller\\n'\n",
  );
  writeFileSync(
    join(binDirectory, "evsieve"),
    "#!/usr/bin/env bash\nprintf '%s\\n' \"$@\" >\"$" +
      "{EVSIEVE_ARGUMENTS_LOG}\"\n",
  );
  writeFileSync(
    join(binDirectory, "flock"),
    "#!/usr/bin/env bash\n[[ $" +
      "{VECTOR_TEST_XENIA_ACTIVE:-0} == 1 ]] && exit 1\nexit 0\n",
  );
  for (const command of ["find", "evsieve", "flock"]) {
    chmodSync(join(binDirectory, command), 0o755);
  }

  const environment = {
    ...process.env,
    EVSIEVE_ARGUMENTS_LOG: argumentsLog,
    PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
  };

  try {
    const sharedResult = spawnSync(
      "bash",
      [remapper, "/bin/true", xeniaModeMarker],
      { encoding: "utf8", env: environment },
    );
    assert.equal(sharedResult.status, 0, sharedResult.stderr);
    const sharedArguments = readFileSync(argumentsLog, "utf8");
    assert.match(sharedArguments, /send-key=key:f10@keyboard/);
    assert.match(sharedArguments, /send-key=key:grave@keyboard/);
    assert.doesNotMatch(sharedArguments, /key:kpplus@keyboard/);

    writeFileSync(xeniaModeMarker, "");
    const xeniaResult = spawnSync(
      "bash",
      [remapper, "/bin/true", xeniaModeMarker],
      {
        encoding: "utf8",
        env: { ...environment, VECTOR_TEST_XENIA_ACTIVE: "1" },
      },
    );
    assert.equal(xeniaResult.status, 0, xeniaResult.stderr);
    const xeniaArguments = readFileSync(argumentsLog, "utf8");
    assert.match(xeniaArguments, /key:kpplus@keyboard/);
    assert.match(xeniaArguments, /key:kpasterisk@keyboard/);
    assert.doesNotMatch(xeniaArguments, /send-key=key:f10@keyboard/);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("Vector ROM migration preserves RetroArch data and Xenia bootstraps profiles", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "vector-gaming-"));
  const testHome = join(temporaryDirectory, "home");
  const binDirectory = join(temporaryDirectory, "bin");
  const romDirectory = join(testHome, "ROMs", "n64");
  const saveDirectory = join(testHome, ".config", "retroarch", "saves");
  const stateDirectory = join(testHome, ".config", "retroarch", "states");
  const steamConfigDirectory = join(
    testHome,
    ".local",
    "share",
    "Steam",
    "userdata",
    "70619935",
    "config",
  );
  const steamGridDirectory = join(steamConfigDirectory, "grid");
  const artworkDirectory = join(temporaryDirectory, "artwork");
  const installedRomManagerConfig = join(
    testHome,
    ".config/steam-rom-manager/userData/userConfigurations.json",
  );
  const ps1Bios = join(testHome, ".config/retroarch/system/ps1_rom.bin");
  const ps1Options = join(
    testHome,
    ".config/retroarch/config/Beetle PSX/Beetle PSX.opt",
  );
  const ps1BiosContents = "verified PS1 firmware";
  const expectedPs1BiosHash = createHash("sha256")
    .update(ps1BiosContents)
    .digest("hex");
  const xeniaProfileRoot = join(testHome, "xenia-content");
  const xeniaArguments = join(temporaryDirectory, "xenia-arguments");
  const romLibrary = fileURLToPath(
    new URL(
      "../../nix/hosts/vector-development/scripts/configure-steam-rom-library.bash",
      import.meta.url,
    ),
  );
  const xeniaLauncher = fileURLToPath(
    new URL(
      "../../nix/hosts/vector-development/scripts/launch-xenia-canary-proton.bash",
      import.meta.url,
    ),
  );

  try {
    mkdirSync(binDirectory, { recursive: true });
    mkdirSync(romDirectory, { recursive: true });
    mkdirSync(saveDirectory, { recursive: true });
    mkdirSync(stateDirectory, { recursive: true });
    mkdirSync(steamGridDirectory, { recursive: true });
    mkdirSync(artworkDirectory, { recursive: true });

    writeFileSync(join(romDirectory, "DK64 - Tag Anywhere.n64"), "rom");
    writeFileSync(join(saveDirectory, "DK64 - Tag Anywhere.srm"), "save");
    writeFileSync(join(stateDirectory, "DK64 - Tag Anywhere.state1"), "state");
    const configSource = join(temporaryDirectory, "config.json");
    const settingsSource = join(temporaryDirectory, "settings.json");
    const melonDsSource = join(temporaryDirectory, "melonds.opt");
    writeFileSync(
      configSource,
      `${JSON.stringify([
        { parserId: "vector-nintendo-64", disabled: false },
        { parserId: "vector-playstation", disabled: false },
      ])}\n`,
    );
    writeFileSync(settingsSource, "{}\n");
    writeFileSync(melonDsSource, "option = value\n");

    const reptarAppId = 2_885_808_280;
    const appIdBytes = Buffer.alloc(4);
    appIdBytes.writeUInt32LE(reptarAppId);
    writeFileSync(
      join(steamConfigDirectory, "shortcuts.vdf"),
      Buffer.concat([
        Buffer.from("\x00shortcuts\x00\x000\x00\x02appid\x00", "latin1"),
        appIdBytes,
        Buffer.from(
          "\x01appname\x00Nickelodeon Rugrats - Search for Reptar (Europe)\x00\x08\x08",
          "latin1",
        ),
      ]),
    );
    writeFileSync(join(artworkDirectory, "reptar.png"), "horizontal");
    writeFileSync(join(artworkDirectory, "reptarp.jpg"), "portrait");
    writeFileSync(join(artworkDirectory, "reptar_icon.ico"), "replacement icon");
    writeFileSync(join(artworkDirectory, "reptar_hero.remove"), "");
    writeFileSync(join(artworkDirectory, "reptar_logo.remove"), "");
    writeFileSync(join(steamGridDirectory, `${reptarAppId}.jpg`), "old cover");
    writeFileSync(
      join(steamGridDirectory, `${reptarAppId}_hero.png`),
      "wrong hero",
    );
    writeFileSync(
      join(steamGridDirectory, `${reptarAppId}_notes.png`),
      "unrelated",
    );
    writeFileSync(
      join(steamGridDirectory, `${reptarAppId}_icon.png`),
      "referenced icon",
    );

    writeFileSync(
      join(binDirectory, "id"),
      "#!/usr/bin/env bash\nprintf 'gaming\\n'\n",
    );
    writeFileSync(join(binDirectory, "pgrep"), "#!/usr/bin/env bash\nexit 1\n");
    writeFileSync(
      join(binDirectory, "steam-rom-manager"),
      "#!/usr/bin/env bash\nexit 0\n",
    );
    writeFileSync(
      join(binDirectory, "find"),
      "#!/usr/bin/env bash\nfor argument in \"$@\"; do\n  [[ ${argument} == -printf ]] && exit 0\ndone\nexec /usr/bin/find \"$@\"\n",
    );
    writeFileSync(join(binDirectory, "sort"), "#!/usr/bin/env bash\ncat\n");
    writeFileSync(
      join(binDirectory, "umu-run"),
      "#!/usr/bin/env bash\nprintf '%s\\n' \"$@\" >\"${XENIA_ARGUMENTS_LOG}\"\n",
    );
    writeFileSync(join(binDirectory, "xenia_canary.exe"), "#!/usr/bin/env bash\n");
    writeFileSync(join(binDirectory, "sudo"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(join(binDirectory, "systemctl"), "#!/usr/bin/env bash\nexit 0\n");
    writeFileSync(
      join(binDirectory, "flock"),
      "#!/usr/bin/env bash\n[[ $" +
        "{VECTOR_TEST_XENIA_LOCKED:-0} == 1 ]] && exit 1\nexit 0\n",
    );
    for (const command of [
      "id",
      "pgrep",
      "steam-rom-manager",
      "find",
      "sort",
      "umu-run",
      "xenia_canary.exe",
      "sudo",
      "systemctl",
      "flock",
    ]) {
      chmodSync(join(binDirectory, command), 0o755);
    }

    const environment = {
      ...process.env,
      HOME: testHome,
      PATH: `${binDirectory}:${process.env.PATH ?? ""}`,
    };
    const libraryResult = spawnSync(
      "bash",
      [
        romLibrary,
        configSource,
        settingsSource,
        melonDsSource,
        artworkDirectory,
        expectedPs1BiosHash,
      ],
      { encoding: "utf8", env: environment },
    );
    assert.equal(libraryResult.status, 0, libraryResult.stderr);
    assert.match(libraryResult.stdout, /omitting PlayStation shortcuts/);
    assert.equal(
      JSON.parse(readFileSync(installedRomManagerConfig, "utf8")).find(
        (parser: { parserId: string }) =>
          parser.parserId === "vector-playstation",
      ).disabled,
      true,
    );
    assert.ok(
      existsSync(
        join(
          testHome,
          "ROMs",
          "n64-mods",
          "tag-anywhere",
          "Donkey Kong 64 - Tag Anywhere.n64",
        ),
      ),
    );
    assert.equal(
      readFileSync(
        join(saveDirectory, "Donkey Kong 64 - Tag Anywhere.srm"),
        "utf8",
      ),
      "save",
    );
    assert.equal(
      readFileSync(
        join(stateDirectory, "Donkey Kong 64 - Tag Anywhere.state1"),
        "utf8",
      ),
      "state",
    );
    assert.equal(
      readFileSync(join(steamGridDirectory, `${reptarAppId}.png`), "utf8"),
      "horizontal",
    );
    assert.equal(
      readFileSync(join(steamGridDirectory, `${reptarAppId}p.jpg`), "utf8"),
      "portrait",
    );
    assert.equal(
      existsSync(join(steamGridDirectory, `${reptarAppId}.jpg`)),
      false,
    );
    assert.equal(
      existsSync(join(steamGridDirectory, `${reptarAppId}_hero.png`)),
      false,
    );
    assert.equal(
      readFileSync(
        join(steamGridDirectory, `${reptarAppId}_notes.png`),
        "utf8",
      ),
      "unrelated",
    );
    assert.equal(
      readFileSync(
        join(steamGridDirectory, `${reptarAppId}_icon.png`),
        "utf8",
      ),
      "referenced icon",
    );
    assert.equal(
      readFileSync(
        join(steamGridDirectory, `${reptarAppId}_icon.ico`),
        "utf8",
      ),
      "replacement icon",
    );

    writeFileSync(join(steamGridDirectory, `${reptarAppId}.png`), "stale");
    writeFileSync(
      join(steamGridDirectory, `${reptarAppId}_hero.jpg`),
      "wrong hero",
    );
    const cachedLibraryResult = spawnSync(
      "bash",
      [
        romLibrary,
        configSource,
        settingsSource,
        melonDsSource,
        artworkDirectory,
        expectedPs1BiosHash,
      ],
      { encoding: "utf8", env: environment },
    );
    assert.equal(cachedLibraryResult.status, 0, cachedLibraryResult.stderr);
    assert.match(cachedLibraryResult.stdout, /already current/);
    assert.equal(
      readFileSync(join(steamGridDirectory, `${reptarAppId}.png`), "utf8"),
      "horizontal",
    );
    assert.equal(
      existsSync(join(steamGridDirectory, `${reptarAppId}_hero.jpg`)),
      false,
    );
    assert.equal(
      readFileSync(
        join(steamGridDirectory, `${reptarAppId}_notes.png`),
        "utf8",
      ),
      "unrelated",
    );
    assert.equal(
      readFileSync(
        join(steamGridDirectory, `${reptarAppId}_icon.png`),
        "utf8",
      ),
      "referenced icon",
    );

    mkdirSync(join(ps1Bios, ".."), { recursive: true });
    mkdirSync(join(ps1Options, ".."), { recursive: true });
    writeFileSync(ps1Bios, ps1BiosContents);
    writeFileSync(ps1Options, 'beetle_psx_override_bios = "ps1_rom"\n');
    const provisionedLibraryResult = spawnSync(
      "bash",
      [
        romLibrary,
        configSource,
        settingsSource,
        melonDsSource,
        artworkDirectory,
        expectedPs1BiosHash,
      ],
      { encoding: "utf8", env: environment },
    );
    assert.equal(
      provisionedLibraryResult.status,
      0,
      provisionedLibraryResult.stderr,
    );
    assert.doesNotMatch(provisionedLibraryResult.stdout, /already current/);
    assert.equal(
      JSON.parse(readFileSync(installedRomManagerConfig, "utf8")).find(
        (parser: { parserId: string }) =>
          parser.parserId === "vector-playstation",
      ).disabled,
      false,
    );

    const xboxRom = join(testHome, "halo.iso");
    const couchControllerLink = join(temporaryDirectory, "couch-controller");
    const xeniaControllerMode = join(temporaryDirectory, "xenia-controller-mode");
    writeFileSync(xboxRom, "rom");
    writeFileSync(couchControllerLink, "controller");
    const xeniaEnvironment = {
      ...environment,
      XENIA_ARGUMENTS_LOG: xeniaArguments,
      XENIA_PROFILE_ROOT: xeniaProfileRoot,
      XENIA_PROFILE_XUID: "E0300000C06C287C",
      VECTOR_COUCH_CONTROLLER_LINK: couchControllerLink,
      VECTOR_SUDO_COMMAND: join(binDirectory, "sudo"),
      VECTOR_XENIA_CONTROLLER_MODE_MARKER: xeniaControllerMode,
    };
    const firstLaunch = spawnSync("bash", [xeniaLauncher, xboxRom], {
      encoding: "utf8",
      env: xeniaEnvironment,
    });
    assert.equal(firstLaunch.status, 0, firstLaunch.stderr);
    assert.equal(existsSync(xeniaControllerMode), false);
    assert.match(firstLaunch.stdout, /create its default profile/);
    assert.doesNotMatch(
      readFileSync(xeniaArguments, "utf8"),
      /logged_profile_slot_0_xuid/,
    );

    const generatedXuid = "E0123456789ABCDE";
    mkdirSync(
      join(
        xeniaProfileRoot,
        generatedXuid,
        "FFFE07D1",
        "00010000",
        generatedXuid,
      ),
      { recursive: true },
    );
    writeFileSync(
      join(
        xeniaProfileRoot,
        generatedXuid,
        "FFFE07D1",
        "00010000",
        generatedXuid,
        "Account",
      ),
      "account",
    );
    const subsequentLaunch = spawnSync("bash", [xeniaLauncher, xboxRom], {
      encoding: "utf8",
      env: xeniaEnvironment,
    });
    assert.equal(subsequentLaunch.status, 0, subsequentLaunch.stderr);
    assert.match(
      readFileSync(xeniaArguments, "utf8"),
      new RegExp(`--logged_profile_slot_0_xuid=${generatedXuid}`),
    );

    const conflictingLaunch = spawnSync("bash", [xeniaLauncher, xboxRom], {
      encoding: "utf8",
      env: { ...xeniaEnvironment, VECTOR_TEST_XENIA_LOCKED: "1" },
    });
    assert.equal(conflictingLaunch.status, 1);
    assert.match(conflictingLaunch.stderr, /already owns/);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("the Vector remote boot path keeps LUKS and limits initrd SSH to unlock", () => {
  const hostConfig = readFileSync(
    new URL("../../nix/hosts/vector-development/default.nix", import.meta.url),
    "utf8",
  );
  const hardwareConfig = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/hardware-configuration.nix",
      import.meta.url,
    ),
    "utf8",
  );
  const provision = readFileSync(
    new URL(
      "../scripts/provision-vector-development-remote-boot.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const installer = readFileSync(
    new URL("../scripts/install-vector-development.sh", import.meta.url),
    "utf8",
  );
  const wake = readFileSync(
    new URL("../scripts/wake-vector-development.sh", import.meta.url),
    "utf8",
  );
  const vectorNetwork = readFileSync(
    new URL("../scripts/vector_network.py", import.meta.url),
    "utf8",
  );
  const shutdown = readFileSync(
    new URL("../scripts/shutdown-vector-development.sh", import.meta.url),
    "utf8",
  );
  const remoteUnlock = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/vector-remote-unlock.bash",
      import.meta.url,
    ),
    "utf8",
  );
  const powerControl = readFileSync(
    new URL(
      "../../nix/hosts/vector-development/scripts/vector-power-control.bash",
      import.meta.url,
    ),
    "utf8",
  );

  assert.ok(hostConfig.includes("interfaces.enp58s0.wakeOnLan"));
  assert.ok(hostConfig.includes('policy = [ "magic" ]'));
  assert.ok(hostConfig.includes('"ethernet.wake-on-lan" = 64'));
  assert.ok(hostConfig.includes("ensureProfiles.profiles.vector-development-wired"));
  assert.ok(hostConfig.includes("down-on-poweroff = 0"));
  assert.ok(hostConfig.includes("route-metric = 100"));
  assert.ok(hardwareConfig.includes('"r8169"'));
  assert.ok(hostConfig.includes("network.ssh"));
  assert.ok(hostConfig.includes("port = 2222"));
  assert.ok(hostConfig.includes('restrict,command="/bin/vector-remote-unlock"'));
  assert.ok(hostConfig.includes("operatorKeys ++ [ powerControllerKey ]"));
  assert.ok(
    hostConfig.includes(
      'restrict,command="${vectorPowerControl}/bin/vector-power-control"',
    ),
  );
  assert.ok(hostConfig.includes("AllowTcpForwarding no"));
  assert.ok(hostConfig.includes("PermitTTY no"));
  assert.ok(
    hostConfig.includes(
      "builtins.readFile ./scripts/vector-remote-unlock.bash",
    ),
  );
  assert.ok(remoteUnlock.includes("systemd-reply-password"));
  assert.ok(remoteUnlock.includes("cryptsetup:*"));
  assert.ok(powerControl.includes('case "${SSH_ORIGINAL_COMMAND:-}"'));
  assert.ok(powerControl.includes("systemctl poweroff"));
  assert.ok(powerControl.includes('echo "only health and shutdown are available"'));
  assert.ok(hostConfig.includes('matchConfig.Name = "enp58s0"'));
  assert.ok(hostConfig.includes('ClientIdentifier = "mac"'));

  assert.ok(provision.includes("prd_remote_development_host"));
  assert.ok(provision.includes("526bbc1a-bafd-45df-92c7-c668dd3ffde4"));
  assert.ok(provision.includes("openssl rand -hex 32"));
  assert.ok(provision.includes("cryptsetup luksAddKey"));
  assert.ok(provision.includes("cryptsetup open --test-passphrase"));
  assert.ok(provision.includes("/run/vector-development-remote-unlock.key"));
  assert.ok(
    installer.includes(
      "etc/secrets/initrd/vector-development_ssh_host_ed25519_key",
    ),
  );
  assert.match(installer, /extra_files_dir=\$\{secret_dir\}\/extra-files/);
  assert.ok(installer.includes("ssh-keygen -q -t ed25519 -N ''"));
  assert.ok(
    installer.includes("--extra-files /run/vector-development-extra-files"),
  );
  assert.ok(wake.includes("VECTOR_DEVELOPMENT_LUKS_REMOTE_KEY"));
  assert.ok(wake.includes("StrictHostKeyChecking=yes"));
  assert.ok(wake.includes("VECTOR_DEVELOPMENT_INITRD_HOST_PUBLIC_KEY"));
  assert.ok(wake.includes("network_helper=${script_dir}/vector_network.py"));
  assert.ok(wake.includes("vector_network send-magic-packet"));
  assert.ok(
    wake.includes(
      "tailnet_target=${VECTOR_DEVELOPMENT_TAILNET_TARGET:-root@vector-development.tailaa0e46.ts.net}",
    ),
  );
  assert.ok(wake.includes("if port_open \"${address}\" 22"));
  assert.ok(wake.includes("port_open \"${tailnet_host}\" 22"));
  assert.ok(vectorNetwork.includes("for port in (7, 9)"));
  assert.ok(
    vectorNetwork.includes(
      'wake_socket.sendto(packet, ("255.255.255.255", port))',
    ),
  );
  assert.ok(wake.includes("wake_attempt % 5"));
  assert.ok(wake.includes("for health_attempt in $(seq 1 30)"));
  assert.ok(shutdown.includes('test "$(hostname)" = vector-development'));
  assert.ok(shutdown.includes("systemctl poweroff"));

  for (const script of [provision, wake]) {
    assert.ok(!script.includes("192.168.1.151"));
    assert.ok(!script.includes("d8:43:ae:06:28:77"));
  }
});
