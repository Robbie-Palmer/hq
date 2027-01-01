import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { parseAllDocuments } from "yaml";

interface Resource {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace?: string };
  spec?: Record<string, unknown>;
  data?: Record<string, string>;
}

const homelabDirectory = fileURLToPath(new URL("..", import.meta.url));

function render(): Resource[] {
  const result = spawnSync(
    "kubectl",
    ["kustomize", "../kubernetes/apps/k3s/overlays/home-media"],
    { cwd: homelabDirectory, encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(result.status, 0, result.stderr);
  return parseAllDocuments(result.stdout).map((document) => document.toJS() as Resource);
}

function resource(resources: Resource[], kind: string, name: string): Resource {
  const match = resources.find(
    (candidate) => candidate.kind === kind && candidate.metadata.name === name,
  );
  assert.ok(match, `${kind}/${name} must be rendered`);
  return match;
}

function resourceWithNamePrefix(
  resources: Resource[],
  kind: string,
  namePrefix: string,
): Resource {
  const match = resources.find(
    (candidate) =>
      candidate.kind === kind && candidate.metadata.name.startsWith(`${namePrefix}-`),
  );
  assert.ok(match, `${kind}/${namePrefix}-* must be rendered`);
  return match;
}

test("qBittorrent shares its pod network with a fail-closed Gluetun sidecar", () => {
  const resources = render();
  const deployment = resource(resources, "Deployment", "qbittorrent") as Resource & {
    spec: {
      replicas: number;
      strategy: { type: string };
      template: {
        metadata: { annotations: Record<string, string> };
        spec: {
          initContainers: Array<Record<string, unknown>>;
          containers: Array<Record<string, unknown>>;
          volumes: Array<Record<string, unknown>>;
        };
      };
    };
  };
  const pod = deployment.spec.template.spec;
  const gluetun = pod.initContainers.find((container) => container.name === "gluetun") as {
    image: string;
    env: Array<Record<string, unknown>>;
    lifecycle: { postStart: { exec: { command: string[] } } };
    livenessProbe: { exec: { command: string[] } };
    readinessProbe: { exec: { command: string[] } };
    restartPolicy: string;
    securityContext: { capabilities: { add: string[]; drop: string[] } };
    startupProbe: { exec: { command: string[] } };
    volumeMounts: Array<Record<string, unknown>>;
  };
  const qbittorrent = pod.containers.find(
    (container) => container.name === "qbittorrent",
  ) as { securityContext?: { capabilities?: { add?: string[] } } };

  assert.equal(deployment.spec.replicas, 1);
  assert.deepEqual(deployment.spec.strategy, { type: "Recreate" });
  assert.equal(deployment.spec.template.metadata.annotations["secrets.doppler.com/reload"], "true");
  assert.equal(gluetun.image, "ghcr.io/qdm12/gluetun:v3.41.3");
  assert.equal(gluetun.restartPolicy, "Always");
  assert.deepEqual(gluetun.startupProbe.exec.command, [
    "/opt/homelab/check-firewall-ready.sh",
  ]);
  assert.deepEqual(gluetun.readinessProbe.exec.command, [
    "/opt/homelab/check-firewall-ready.sh",
  ]);
  assert.deepEqual(gluetun.livenessProbe.exec.command, [
    "/opt/homelab/check-tunnel-ready.sh",
  ]);
  assert.deepEqual(gluetun.lifecycle.postStart.exec.command, [
    "/opt/homelab/remove-wireguard-policy-rules.sh",
  ]);
  assert.deepEqual(gluetun.securityContext.capabilities.add, [
    "CHOWN",
    "DAC_OVERRIDE",
    "NET_ADMIN",
    "NET_RAW",
  ]);
  assert.deepEqual(gluetun.securityContext.capabilities.drop, ["ALL"]);
  assert.ok(!qbittorrent.securityContext?.capabilities?.add?.includes("NET_ADMIN"));
  assert.deepEqual(
    pod.initContainers.map((container) => container.name),
    ["prepare-vpn-config", "gluetun"],
  );
  assert.deepEqual(
    pod.volumes.find((volume) => volume.name === "tun"),
    { name: "tun", hostPath: { path: "/dev/net/tun", type: "CharDevice" } },
  );

  const env = Object.fromEntries(gluetun.env.map((entry) => [entry.name, entry]));
  assert.deepEqual(env.WIREGUARD_PRIVATE_KEY, {
    name: "WIREGUARD_PRIVATE_KEY",
    valueFrom: {
      secretKeyRef: {
        name: "proton-vpn",
        key: "PROTON_VPN_WIREGUARD_PRIVATE_KEY",
      },
    },
  });
  assert.equal(env.VPN_SERVICE_PROVIDER?.value, "custom");
  assert.equal(env.PORT_FORWARD_ONLY, undefined);
  assert.deepEqual(env.WIREGUARD_ENDPOINT_IP, {
    name: "WIREGUARD_ENDPOINT_IP",
    valueFrom: {
      configMapKeyRef: {
        name: "programmable-vpn-settings",
        key: "WIREGUARD_ENDPOINT_IP",
      },
    },
  });
  assert.equal(env.VPN_PORT_FORWARDING?.value, "on");
  assert.equal(env.HTTPPROXY?.value, "on");
  assert.equal(env.HTTPPROXY_LISTENING_ADDRESS?.value, ":8888");
  assert.equal(env.VPN_PORT_FORWARDING_STATUS_FILE?.value, "/gluetun/forwarded_port");
  assert.equal(env.FIREWALL_INPUT_PORTS?.value, "8080,8888");
  assert.equal(env.FIREWALL_OUTBOUND_SUBNETS?.value, "10.42.0.0/16,10.43.0.0/16");
  assert.equal(
    env.VPN_PORT_FORWARDING_UP_COMMAND?.value,
    "/opt/homelab/set-forwarded-port.sh {{PORT}} {{VPN_INTERFACE}}",
  );
  assert.equal(
    env.VPN_PORT_FORWARDING_DOWN_COMMAND?.value,
    "/opt/homelab/clear-forwarded-port.sh",
  );
  assert.deepEqual(
    gluetun.volumeMounts.find((volume) => volume.name === "vpn-scripts"),
    { name: "vpn-scripts", mountPath: "/opt/homelab", readOnly: true },
  );
  assert.deepEqual(
    gluetun.volumeMounts.find((volume) => volume.name === "gluetun-state"),
    { name: "gluetun-state", mountPath: "/tmp/gluetun" },
  );
  assert.deepEqual(
    pod.volumes.find((volume) => volume.name === "gluetun-state"),
    { name: "gluetun-state", emptyDir: {} },
  );
});

test("Prowlarr receives an internal-only Gluetun proxy endpoint", () => {
  const resources = render();
  const service = resource(resources, "Service", "media-vpn-proxy") as Resource & {
    spec: {
      type: string;
      selector: Record<string, string>;
      ports: Array<Record<string, unknown>>;
    };
  };
  assert.equal(service.spec.type, "ClusterIP");
  assert.deepEqual(service.spec.selector, { "app.kubernetes.io/name": "qbittorrent" });
  assert.deepEqual(service.spec.ports, [
    { name: "http-proxy", port: 8888, targetPort: "vpn-http-proxy", protocol: "TCP" },
  ]);

  const policy = resource(resources, "NetworkPolicy", "prowlarr-egress") as Resource & {
    spec: {
      podSelector: { matchLabels: Record<string, string> };
      policyTypes: string[];
      egress: Array<Record<string, unknown>>;
    };
  };
  assert.deepEqual(policy.spec.podSelector.matchLabels, {
    "app.kubernetes.io/name": "prowlarr",
  });
  assert.deepEqual(policy.spec.policyTypes, ["Egress"]);
  assert.equal(policy.spec.egress.length, 2);
  assert.deepEqual(policy.spec.egress[0], { to: [{ podSelector: {} }] });
});

test("FlareSolverr is internal-only and cannot bypass programmable egress", () => {
  const resources = render();
  const deployment = resource(resources, "Deployment", "flaresolverr") as Resource & {
    spec: {
      template: {
        spec: {
          automountServiceAccountToken: boolean;
          initContainers: Array<{
            name: string;
            image: string;
            command: string[];
            securityContext: Record<string, unknown>;
          }>;
          containers: Array<{ name: string; image: string; env: Array<Record<string, string>> }>;
        };
      };
    };
  };
  const container = deployment.spec.template.spec.containers[0];
  assert.equal(deployment.spec.template.spec.automountServiceAccountToken, false);
  assert.equal(container?.name, "flaresolverr");
  assert.equal(container?.image, "ghcr.io/flaresolverr/flaresolverr:v3.5.2");
  assert.deepEqual(container?.env, [
    { name: "TZ", value: "UTC" },
    { name: "PROXY_URL", value: "http://media-vpn-proxy:8888" },
  ]);
  const isolationGate = deployment.spec.template.spec.initContainers.find(
    (candidate) => candidate.name === "verify-egress-isolation",
  );
  assert.ok(isolationGate);
  assert.equal(isolationGate.image, "ghcr.io/flaresolverr/flaresolverr:v3.5.2");
  assert.deepEqual(isolationGate.command.slice(0, 2), ["python", "-c"]);
  assert.match(isolationGate.command[2] ?? "", /flaresolverr-policy-sentinel/);
  assert.match(isolationGate.command[2] ?? "", /\(host, 8080\)/);
  assert.match(isolationGate.command[2] ?? "", /\(host, 8081\)/);
  assert.deepEqual(isolationGate.securityContext, {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
  });

  const service = resource(resources, "Service", "flaresolverr") as Resource & {
    spec: { type: string };
  };
  assert.equal(service.spec.type, "ClusterIP");

  const policy = resource(resources, "NetworkPolicy", "flaresolverr-egress") as Resource & {
    spec: {
      podSelector: { matchLabels: Record<string, string> };
      policyTypes: string[];
      egress: Array<Record<string, unknown>>;
    };
  };
  assert.deepEqual(policy.spec.podSelector.matchLabels, {
    "app.kubernetes.io/name": "flaresolverr",
  });
  assert.deepEqual(policy.spec.policyTypes, ["Egress"]);
  assert.deepEqual(policy.spec.egress, [
    {
      to: [
        {
          podSelector: {
            matchLabels: { "app.kubernetes.io/name": "qbittorrent" },
          },
        },
      ],
      ports: [{ port: 8888, protocol: "TCP" }],
    },
    {
      to: [
        {
          podSelector: {
            matchLabels: { "app.kubernetes.io/name": "flaresolverr-policy-sentinel" },
          },
        },
      ],
      ports: [{ port: 8080, protocol: "TCP" }],
    },
    {
      to: [
        {
          namespaceSelector: {
            matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
          },
        },
      ],
      ports: [
        { port: 53, protocol: "UDP" },
        { port: 53, protocol: "TCP" },
      ],
    },
  ]);

  const ingressPolicy = resource(
    resources,
    "NetworkPolicy",
    "flaresolverr-ingress",
  ) as Resource & {
    spec: {
      podSelector: { matchLabels: Record<string, string> };
      policyTypes: string[];
      ingress: Array<Record<string, unknown>>;
    };
  };
  assert.deepEqual(ingressPolicy.spec.podSelector.matchLabels, {
    "app.kubernetes.io/name": "flaresolverr",
  });
  assert.deepEqual(ingressPolicy.spec.policyTypes, ["Ingress"]);
  assert.deepEqual(ingressPolicy.spec.ingress, [
    {
      from: [
        {
          podSelector: {
            matchLabels: { "app.kubernetes.io/name": "prowlarr" },
          },
        },
      ],
      ports: [{ port: 8191, protocol: "TCP" }],
    },
  ]);

  const sentinel = resource(
    resources,
    "Deployment",
    "flaresolverr-policy-sentinel",
  ) as Resource & {
    spec: {
      template: {
        spec: {
          automountServiceAccountToken: boolean;
          containers: Array<{ image: string; command: string[]; ports: Array<Record<string, unknown>> }>;
        };
      };
    };
  };
  const sentinelContainer = sentinel.spec.template.spec.containers[0];
  assert.equal(sentinel.spec.template.spec.automountServiceAccountToken, false);
  assert.equal(sentinelContainer?.image, "ghcr.io/flaresolverr/flaresolverr:v3.5.2");
  assert.match(sentinelContainer?.command[2] ?? "", /for port in \(8080, 8081\)/);
  assert.deepEqual(sentinelContainer?.ports, [
    { name: "control", containerPort: 8080, protocol: "TCP" },
    { name: "blocked", containerPort: 8081, protocol: "TCP" },
  ]);

  const sentinelService = resource(
    resources,
    "Service",
    "flaresolverr-policy-sentinel",
  ) as Resource & { spec: { type: string; ports: Array<Record<string, unknown>> } };
  assert.equal(sentinelService.spec.type, "ClusterIP");
  assert.deepEqual(sentinelService.spec.ports, [
    { name: "control", port: 8080, targetPort: "control", protocol: "TCP" },
    { name: "blocked", port: 8081, targetPort: "blocked", protocol: "TCP" },
  ]);

  const sentinelIngress = resource(
    resources,
    "NetworkPolicy",
    "flaresolverr-policy-sentinel-ingress",
  ) as Resource & { spec: { ingress: Array<Record<string, unknown>> } };
  assert.deepEqual(sentinelIngress.spec.ingress, [
    {
      from: [
        {
          podSelector: {
            matchLabels: { "app.kubernetes.io/name": "flaresolverr" },
          },
        },
      ],
      ports: [
        { port: 8080, protocol: "TCP" },
        { port: 8081, protocol: "TCP" },
      ],
    },
  ]);
});

test("ebook acquisition is durable, internal-first, and forced through programmable egress", () => {
  const resources = render();
  const bindery = resource(resources, "Deployment", "bindery") as Resource & {
    spec: {
      template: {
        spec: {
          automountServiceAccountToken: boolean;
          containers: Array<{
            image: string;
            env: Array<Record<string, unknown>>;
            securityContext: Record<string, unknown>;
            volumeMounts: Array<Record<string, unknown>>;
          }>;
        };
      };
    };
  };
  const binderyContainer = bindery.spec.template.spec.containers[0];
  assert.ok(binderyContainer);
  const binderyEnv = Object.fromEntries(
    binderyContainer.env.map((entry) => [entry.name, entry]),
  );
  assert.equal(bindery.spec.template.spec.automountServiceAccountToken, false);
  assert.equal(binderyContainer.image, "ghcr.io/vavallee/bindery:v1.56.0");
  assert.deepEqual(binderyContainer.securityContext, {
    allowPrivilegeEscalation: false,
    readOnlyRootFilesystem: true,
    capabilities: { drop: ["ALL"] },
  });
  assert.deepEqual(binderyEnv.BINDERY_API_KEY, {
    name: "BINDERY_API_KEY",
    valueFrom: {
      secretKeyRef: { name: "bindery-api-key", key: "BINDERY_API_KEY" },
    },
  });
  assert.equal(binderyEnv.BINDERY_PUID?.value, "501");
  assert.equal(binderyEnv.BINDERY_PGID?.value, "20");
  assert.equal(binderyEnv.BINDERY_OUTBOUND_PROXY?.value, "http://media-vpn-proxy:8888");
  assert.deepEqual(
    binderyContainer.volumeMounts.map((mount) => mount.mountPath),
    ["/tmp", "/config", "/downloads", "/media"],
  );

  const binderyService = resource(resources, "Service", "bindery") as Resource & {
    spec: { type: string; ports: Array<Record<string, unknown>> };
  };
  assert.equal(binderyService.spec.type, "LoadBalancer");
  assert.deepEqual(binderyService.spec.ports, [
    { name: "http", port: 8787, targetPort: "http", protocol: "TCP" },
  ]);

  const binderyClaim = resource(resources, "PersistentVolumeClaim", "bindery-config") as
    Resource & { spec: { volumeName: string; storageClassName: string } };
  const binderyVolume = resource(resources, "PersistentVolume", "media-bindery-config") as
    Resource & {
      spec: {
        persistentVolumeReclaimPolicy: string;
        hostPath: { path: string; type: string };
      };
    };
  assert.equal(binderyClaim.spec.volumeName, "media-bindery-config");
  assert.equal(binderyClaim.spec.storageClassName, "");
  assert.equal(binderyVolume.spec.persistentVolumeReclaimPolicy, "Retain");
  assert.deepEqual(binderyVolume.spec.hostPath, {
    path: "/srv/homelab-media/bindery",
    type: "Directory",
  });

  const shelfbridge = resource(resources, "Deployment", "shelfbridge") as Resource & {
    spec: {
      template: {
        spec: {
          automountServiceAccountToken: boolean;
          containers: Array<{
            image: string;
            imagePullPolicy: string;
            env: Array<Record<string, unknown>>;
            securityContext: Record<string, unknown>;
          }>;
        };
      };
    };
  };
  const shelfbridgeContainer = shelfbridge.spec.template.spec.containers[0];
  assert.ok(shelfbridgeContainer);
  const shelfbridgeEnv = Object.fromEntries(
    shelfbridgeContainer.env.map((entry) => [entry.name, entry]),
  );
  assert.equal(shelfbridge.spec.template.spec.automountServiceAccountToken, false);
  assert.equal(shelfbridgeContainer.image, "homelab/shelfbridge-english:v0.1.0-4");
  assert.equal(shelfbridgeContainer.imagePullPolicy, "Never");
  assert.equal(shelfbridgeEnv.SOURCE_LIBGEN?.value, "true");
  assert.equal(shelfbridgeEnv.SOURCE_ANNAS?.value, "false");
  assert.equal(shelfbridgeEnv.SOURCE_ZLIB?.value, "false");
  assert.equal(shelfbridgeEnv.HTTPS_PROXY?.value, "http://media-vpn-proxy:8888");
  assert.deepEqual(shelfbridgeEnv.API_KEY, {
    name: "API_KEY",
    valueFrom: { secretKeyRef: { name: "shelfbridge-api-key", key: "API_KEY" } },
  });
  assert.deepEqual(shelfbridgeContainer.securityContext, {
    allowPrivilegeEscalation: false,
    readOnlyRootFilesystem: true,
    capabilities: { drop: ["ALL"] },
  });

  const shelfbridgeService = resource(resources, "Service", "shelfbridge") as Resource & {
    spec: { type: string };
  };
  assert.equal(shelfbridgeService.spec.type, "ClusterIP");

  const policy = resource(resources, "NetworkPolicy", "ebook-acquisition-egress") as
    Resource & {
      spec: {
        podSelector: {
          matchExpressions: Array<Record<string, unknown>>;
        };
        policyTypes: string[];
        egress: Array<Record<string, unknown>>;
      };
    };
  assert.deepEqual(policy.spec.podSelector.matchExpressions, [
    {
      key: "app.kubernetes.io/name",
      operator: "In",
      values: ["bindery", "shelfbridge"],
    },
  ]);
  assert.deepEqual(policy.spec.policyTypes, ["Egress"]);
  assert.deepEqual(policy.spec.egress[0], { to: [{ podSelector: {} }] });
  assert.equal(policy.spec.egress.length, 2);
});

test("the deployment path applies FlareSolverr policies before creating the browser", () => {
  const tasks = readFileSync(new URL("../mise.toml", import.meta.url), "utf8");
  const deployTask = tasks.slice(
    tasks.indexOf("[tasks.k3s-deploy-home-media]"),
    tasks.indexOf("[tasks.media-k3s-provision]"),
  );
  const policyApply = deployTask.indexOf("../kubernetes/apps/k3s/overlays/home-media/flaresolverr-policies");
  const workloadApply = deployTask.lastIndexOf("../kubernetes/apps/k3s/overlays/home-media");

  assert.ok(policyApply >= 0, "the FlareSolverr policies must be applied separately");
  assert.ok(workloadApply > policyApply, "the browser workload must be applied after its policies");
});

test("the deployment path prepares ebook secrets and egress policy before its workloads", () => {
  const tasks = readFileSync(new URL("../mise.toml", import.meta.url), "utf8");
  const deployTask = tasks.slice(
    tasks.indexOf("[tasks.k3s-deploy-home-media]"),
    tasks.indexOf("[tasks.media-k3s-provision]"),
  );
  const secretPreparation = deployTask.indexOf("prepare-ebook-acquisition-secrets.sh");
  const policyApply = deployTask.indexOf("../kubernetes/apps/k3s/overlays/home-media/ebook-acquisition-policies");
  const workloadApply = deployTask.lastIndexOf("../kubernetes/apps/k3s/overlays/home-media");

  assert.ok(secretPreparation >= 0, "the ebook API keys must exist before deployment");
  assert.ok(policyApply > secretPreparation, "the egress policy must follow secret preparation");
  assert.ok(workloadApply > policyApply, "the ebook workloads must be applied after their policy");
});

test("ebook secret values enter kubectl through stdin", () => {
  const script = readFileSync(
    new URL("../scripts/prepare-ebook-acquisition-secrets.sh", import.meta.url),
    "utf8",
  );

  assert.match(script, /--from-file=API_KEY=\/dev\/stdin/);
  assert.match(script, /--from-file=BINDERY_API_KEY=\/dev\/stdin/);
  assert.doesNotMatch(script, /--from-literal/);
});

test("media provisioning reconciles book indexers after the core applications and Jellyfin", () => {
  const script = readFileSync(
    new URL("../../kubernetes/apps/k3s/scripts/provision-media.sh", import.meta.url),
    "utf8",
  );
  const coreProvisioning = script.indexOf("scripts/provision.py");
  const jellyfinProvisioning = script.indexOf('add_library "Movies"');
  const bookProvisioning = script.indexOf("configure_book_indexers.py");

  assert.ok(coreProvisioning >= 0, "the core media provisioner must run");
  assert.ok(jellyfinProvisioning >= 0, "the Jellyfin bootstrap must run");
  assert.ok(
    bookProvisioning > coreProvisioning,
    "book indexers must be reconciled after Prowlarr's core configuration",
  );
  assert.ok(
    bookProvisioning > jellyfinProvisioning,
    "book indexers must not block Jellyfin's first-run bootstrap",
  );
  assert.match(script, /deployment\/shelfbridge deployment\/flaresolverr/);
});

test("the media namespace receives only the Proton WireGuard private key", () => {
  const resources = render();
  const secret = resource(resources, "DopplerSecret", "proton-vpn") as Resource & {
    spec: {
      tokenSecret: { name: string };
      managedSecret: { name: string; namespace: string };
      project: string;
      config: string;
      secrets: string[];
    };
  };
  assert.equal(secret.spec.project, "homelab");
  assert.equal(secret.spec.config, "prd");
  assert.equal(secret.spec.tokenSecret.name, "doppler-token");
  assert.deepEqual(secret.spec.managedSecret, { name: "proton-vpn", namespace: "media" });
  assert.deepEqual(secret.spec.secrets, ["PROTON_VPN_WIREGUARD_PRIVATE_KEY"]);
});

test("the public WireGuard settings pin Proton's generated NL-880 endpoint", () => {
  const resources = render();
  const settings = resource(resources, "ConfigMap", "programmable-vpn-settings");
  assert.equal(settings.data?.VPN_EXIT_COUNTRY, "Netherlands");
  assert.equal(settings.data?.WIREGUARD_ADDRESSES, "10.2.0.2/32");
  assert.equal(settings.data?.WIREGUARD_ENDPOINT_IP, "169.150.196.68");
  assert.equal(settings.data?.WIREGUARD_ENDPOINT_PORT, "51820");
  assert.equal(
    settings.data?.WIREGUARD_PUBLIC_KEY,
    "6tGMeS0XSeK2kFkDgAbAdQyWi9xYT74lO5KPEWdkrC0=",
  );
});

test("the host starts K3s without an interactive VPN and no longer scales media on route state", () => {
  const wrapper = readFileSync(
    new URL("../ansible/roles/colima_k3s/templates/start-colima-k3s.sh.j2", import.meta.url),
    "utf8",
  );
  const reconciler = readFileSync(
    new URL("../../kubernetes/apps/k3s/overlays/home-media/media-vpn-gate.sh", import.meta.url),
    "utf8",
  );
  const provisioner = readFileSync(
    new URL("../../kubernetes/apps/k3s/scripts/provision-media.sh", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(wrapper, /route -n get|utun/);
  assert.match(wrapper, /diskutil info.*MEDIA_DISK/s);
  assert.match(wrapper, /MEDIA_DISK_UUID/);
  assert.match(wrapper, /get --raw=\/readyz/);
  assert.match(wrapper, /kubernetes start --profile/);
  assert.match(wrapper, /"\$COLIMA" start "\$PROFILE"/);
  assert.doesNotMatch(wrapper, /start "\$PROFILE" --foreground/);
  assert.doesNotMatch(reconciler, /route -n get|utun/);
  assert.doesNotMatch(provisioner, /route -n get|utun/);
  assert.match(reconciler, /desired=1/);
  assert.match(reconciler, /initContainerStatuses.*restartCount/);
  assert.match(reconciler, /delete pod.*qbittorrent_pod/);
});

test("qBittorrent local API access is limited to the shared pod loopback", () => {
  const resources = render();
  const scripts = resourceWithNamePrefix(resources, "ConfigMap", "qbittorrent-vpn-scripts");
  assert.match(scripts.data?.["prepare-config.sh"] ?? "", /WebUI\\LocalHostAuth.*false/);
  assert.match(scripts.data?.["prepare-config.sh"] ?? "", /Connection\\UPnP.*false/);
  assert.match(scripts.data?.["set-forwarded-port.sh"] ?? "", /listen_port.*port/);
  assert.match(scripts.data?.["set-forwarded-port.sh"] ?? "", /attempt.*30/);
  assert.match(scripts.data?.["clear-forwarded-port.sh"] ?? "", /listen_port.*0/);
  assert.match(
    scripts.data?.["check-firewall-ready.sh"] ?? "",
    /iptables -S OUTPUT.*-P OUTPUT DROP/,
  );
  assert.match(
    scripts.data?.["check-firewall-ready.sh"] ?? "",
    /iptables -C INPUT.*--dport 8080.*ACCEPT/,
  );
  assert.match(scripts.data?.["check-tunnel-ready.sh"] ?? "", /ip link show tun0/);
  assert.match(scripts.data?.["check-tunnel-ready.sh"] ?? "", /ip link set tun0 up/);
  assert.match(
    scripts.data?.["check-tunnel-ready.sh"] ?? "",
    /gluetun-entrypoint healthcheck/,
  );
  assert.match(
    scripts.data?.["remove-wireguard-policy-rules.sh"] ?? "",
    /ip rule del table 51820/,
  );
});

test("qBittorrent preferences preserve escaped keys inside the Preferences section", () => {
  const resources = render();
  const scripts = resourceWithNamePrefix(resources, "ConfigMap", "qbittorrent-vpn-scripts");
  const directory = mkdtempSync(join(tmpdir(), "qbittorrent-config-"));
  const config = join(directory, "qBittorrent.conf");
  const script = join(directory, "prepare-config.sh");
  try {
    writeFileSync(
      config,
      "[LegalNotice]\nAccepted=true\n\n[Preferences]\nWebUI\\LocalHostAuth=true\n\n[Other]\nConnection\\UPnP=true\n",
    );
    writeFileSync(script, scripts.data?.["prepare-config.sh"] ?? "");
    const result = spawnSync("/bin/sh", [script], {
      encoding: "utf8",
      env: { ...process.env, QBITTORRENT_CONFIG_PATH: config },
    });
    assert.equal(result.status, 0, result.stderr);
    const updated = readFileSync(config, "utf8");
    const preferences = updated.slice(
      updated.indexOf("[Preferences]"),
      updated.indexOf("[Other]"),
    );
    assert.match(preferences, /^WebUI\\LocalHostAuth=false$/m);
    assert.match(preferences, /^Connection\\UPnP=false$/m);
    assert.doesNotMatch(updated, /WebUILocalHostAuth|ConnectionUPnP/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the benchmark authenticates directly and rejects absent transfer metrics", () => {
  const benchmark = readFileSync(
    new URL("../../kubernetes/apps/k3s/scripts/benchmark-programmable-vpn.sh", import.meta.url),
    "utf8",
  );
  assert.match(benchmark, /api\/v2\/auth\/login/);
  assert.match(benchmark, /jq -er '\.dl_info_speed \| numbers'/);
  assert.doesNotMatch(benchmark, /exec "\$pod" -c gluetun/);
  assert.doesNotMatch(benchmark, /dl_info_speed \/\/ 0/);
});

test("the live verifier avoids early-exit pipelines under pipefail", () => {
  const verifier = readFileSync(
    new URL("../../kubernetes/apps/k3s/scripts/verify-programmable-vpn.sh", import.meta.url),
    "utf8",
  );
  assert.match(verifier, /gluetun_logs=/);
  assert.match(verifier, /pi@raspberrypi\.tailaa0e46\.ts\.net/);
  assert.match(verifier, /netstat -lntu/);
  assert.match(verifier, /seq 1 45/);
  assert.match(verifier, /recovery_deadline=.*SECONDS.*180/);
  assert.match(verifier, /recovery_pod=/);
  assert.match(verifier, /MEDIA_IP_CHECK_URL:-https:\/\/api\.ipify\.org/);
  assert.doesNotMatch(verifier, /https:\/\/ip\.me/);
  assert.match(verifier, /TUNNEL_HOLD_FILE="\/tmp\/gluetun\/hold-tunnel-down"/);
  assert.match(verifier, /trap release_tunnel_hold EXIT/);
  assert.match(verifier, /qBittorrent pod became unready after tunnel loss/);
  assert.match(verifier, /qBittorrent management endpoint disappeared after tunnel loss/);
  assert.doesNotMatch(verifier, /\bss -lntu/);
  assert.doesNotMatch(verifier, /logs[^\n]*\|\s*grep/);
  assert.doesNotMatch(verifier, /tailscale ip -4\s*\|\s*head/);
});

test("the tunnel readiness probe honours disruptive-test holds", () => {
  const probe = readFileSync(
    new URL(
      "../../kubernetes/apps/k3s/overlays/home-media/scripts/check-tunnel-ready.sh",
      import.meta.url,
    ),
    "utf8",
  );
  const holdCheck = probe.indexOf('[ -e "$hold_file" ]');
  const raiseTunnel = probe.indexOf("ip link set tun0 up");

  assert.ok(holdCheck >= 0);
  assert.ok(raiseTunnel > holdCheck);
});
