import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const homePath = process.env.HOME ?? "/data/home";
const codexHomePath = join(homePath, ".codex");
const settingsPath = join(
  process.env.T3CODE_HOME ?? join(homePath, ".t3"),
  "userdata/settings.json",
);
const codexConfigPath = join(codexHomePath, "config.toml");
const codexModelsCachePath = join(codexHomePath, "models_cache.json");
const codexModelCatalogPath = join(codexHomePath, "model-catalog.json");
const codexBundledModelCatalogPath =
  process.env.CODEX_BUNDLED_MODEL_CATALOG_PATH ??
  "/usr/local/lib/t3-code/codex-bundled-models.json";
const recipeAgentStoragePath = join(codexHomePath, "agent-auth/recipes");
const grokHomePath = process.env.GROK_HOME ?? join(homePath, ".grok");
const grokCanonicalBinaryPath = join(grokHomePath, "bin/grok");
const grokPackagePath =
  process.env.GROK_PACKAGE_JSON_PATH ??
  "/usr/local/lib/t3-code/node_modules/@xai-official/grok/package.json";
const preferredModel = "gpt-5.6-sol";
const preferredReasoningEffort = "high";
const privateCodexShadowEntries = new Set([
  "auth.json",
  "models_cache.json",
  "log",
  "tmp",
]);
const configureRecipeAgentMcp =
  process.env.CONFIGURE_RECIPE_AGENT_MCP === "true";

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordOrEmpty(value) {
  return isRecord(value) ? value : {};
}

function removeConflictingShadowEntry(shadowHomePath, entryName) {
  const resolvedHome = resolve(homePath);
  const resolvedShadowHome = resolve(shadowHomePath);
  if (
    resolvedShadowHome === resolve(codexHomePath) ||
    !resolvedShadowHome.startsWith(`${resolvedHome}/`)
  ) {
    console.warn(`Refusing to reconcile Codex shadow home outside ${resolvedHome}`);
    return;
  }

  const entryPath = join(resolvedShadowHome, entryName);
  let entry;
  try {
    entry = lstatSync(entryPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  if (!entry.isSymbolicLink()) {
    rmSync(entryPath, { force: true, recursive: entry.isDirectory() });
    console.warn(`Removed conflicting Codex shadow-home entry ${entryPath}`);
  }
}

function reconcileCodexShadowHome(shadowHomePath) {
  removeConflictingShadowEntry(shadowHomePath, ".sqlite-maintenance.lock");
  removeConflictingShadowEntry(shadowHomePath, ".tmp");
  if (!existsSync(codexHomePath)) return;
  for (const entryName of readdirSync(codexHomePath)) {
    if (!privateCodexShadowEntries.has(entryName)) {
      removeConflictingShadowEntry(shadowHomePath, entryName);
    }
  }
}

function reconcileGrokCanonicalBinary() {
  let expectedTarget;
  try {
    const manifest = JSON.parse(readFileSync(grokPackagePath, "utf8"));
    if (!isRecord(manifest) || typeof manifest.version !== "string") {
      console.warn(`${grokPackagePath} does not contain a version`);
      return;
    }
    expectedTarget = `grok-${manifest.version}`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Could not read ${grokPackagePath}: ${message}`);
    return;
  }

  let entry;
  try {
    entry = lstatSync(grokCanonicalBinaryPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
  if (
    entry.isSymbolicLink() &&
    readlinkSync(grokCanonicalBinaryPath) === expectedTarget
  ) {
    return;
  }
  if (!entry.isSymbolicLink() && !entry.isFile()) {
    console.warn(`Refusing to replace non-file Grok launcher ${grokCanonicalBinaryPath}`);
    return;
  }
  rmSync(grokCanonicalBinaryPath, { force: true });
  console.warn(`Removed stale Grok launcher ${grokCanonicalBinaryPath}`);
}

function atomicWrite(path, contents) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.tmp-${process.pid}`;
  try {
    writeFileSync(temporaryPath, contents, { mode: 0o600 });
    renameSync(temporaryPath, path);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
  chmodSync(path, 0o600);
}

function withoutRecipeAgentMcp(lines) {
  let insideManagedTable = false;
  return lines.filter((line) => {
    const table = /^\s*\[([^\]]+)]\s*(?:#.*)?$/.exec(line)?.[1];
    if (table !== undefined) {
      insideManagedTable =
        table === "mcp_servers.recipe-agent" ||
        table.startsWith("mcp_servers.recipe-agent.");
    }
    return !insideManagedTable;
  });
}

function configureCodexDefaults(includeModelCatalog) {
  const existingConfig = existsSync(codexConfigPath)
    ? readFileSync(codexConfigPath, "utf8")
    : "";
  const lines = existingConfig.replace(/\n$/, "").split("\n");
  const firstTableIndex = lines.findIndex((line) => /^\s*\[/.test(line));
  const rootEnd = firstTableIndex === -1 ? lines.length : firstTableIndex;
  const managedKeys = new Set([
    "model",
    "model_reasoning_effort",
    "model_catalog_json",
  ]);
  const unmanagedRootLines = lines
    .slice(0, rootEnd)
    .filter((line) => {
      const match =
        /^\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*=/.exec(line);
      const key = match?.[1] ?? match?.[2] ?? match?.[3];
      return key === undefined || !managedKeys.has(key);
    });
  while (unmanagedRootLines[0] === "") {
    unmanagedRootLines.shift();
  }
  const managedLines = [
    `model = ${JSON.stringify(preferredModel)}`,
    `model_reasoning_effort = ${JSON.stringify(preferredReasoningEffort)}`,
  ];
  if (includeModelCatalog) {
    managedLines.push(
      `model_catalog_json = ${JSON.stringify(codexModelCatalogPath)}`,
    );
  }

  const remainingLines = withoutRecipeAgentMcp(lines.slice(rootEnd));
  const newLines = [...managedLines];
  if (unmanagedRootLines.some((line) => line !== "") || remainingLines.length > 0) {
    newLines.push("");
  }
  newLines.push(...unmanagedRootLines, ...remainingLines);
  while (newLines.at(-1) === "") {
    newLines.pop();
  }
  if (configureRecipeAgentMcp) {
    if (newLines.length > 0) {
      newLines.push("");
    }
    newLines.push(
      "[mcp_servers.recipe-agent]",
      `command = ${JSON.stringify("/usr/local/bin/node")}`,
      `args = ${JSON.stringify([
        "/usr/local/lib/agent-auth-mcp/src/cli.mjs",
        "--storage-dir",
        recipeAgentStoragePath,
        "--host-name",
        "T3 Code Codex",
        "--url",
        "https://robbiepalmer.me",
      ])}`,
      'env_vars = ["AGENT_AUTH_ENCRYPTION_KEY"]',
    );
  }
  atomicWrite(codexConfigPath, `${newLines.join("\n")}\n`);
}

function readModelCatalog(path) {
  if (!existsSync(path)) {
    return undefined;
  }
  try {
    const catalog = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(catalog) || !Array.isArray(catalog.models)) {
      console.warn(`${path} does not contain a models array`);
      return undefined;
    }
    return catalog;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`Could not read ${path}: ${message}`);
    return undefined;
  }
}

function refreshModelCatalog() {
  const cachedCatalog = readModelCatalog(codexModelsCachePath);
  const existingCatalog = readModelCatalog(codexModelCatalogPath);
  const bundledCatalog = readModelCatalog(codexBundledModelCatalogPath);
  const catalog = cachedCatalog ?? existingCatalog ?? bundledCatalog;
  if (!catalog) {
    return false;
  }

  const mergedModels = [...catalog.models];
  const knownSlugs = new Set(
    mergedModels
      .filter(isRecord)
      .map((value) => value.slug)
      .filter((slug) => typeof slug === "string"),
  );
  for (const sourceCatalog of [existingCatalog, bundledCatalog]) {
    for (const value of sourceCatalog?.models ?? []) {
      if (
        isRecord(value) &&
        typeof value.slug === "string" &&
        !knownSlugs.has(value.slug)
      ) {
        mergedModels.push(value);
        knownSlugs.add(value.slug);
      }
    }
  }

  let foundPreferredModel = false;
  const models = mergedModels.map((value) => {
    if (!isRecord(value)) {
      return value;
    }
    if (value.slug === preferredModel) {
      foundPreferredModel = true;
      return {
        ...value,
        default_reasoning_level: preferredReasoningEffort,
        priority: 0,
      };
    }
    return value.priority === 0 ? { ...value, priority: 1 } : value;
  });

  if (!foundPreferredModel) {
    console.warn(
      `Neither the cached nor bundled Codex catalog contains ${preferredModel}`,
    );
    return existsSync(codexModelCatalogPath);
  }

  atomicWrite(
    codexModelCatalogPath,
    `${JSON.stringify({ ...catalog, models }, null, 2)}\n`,
  );
  return true;
}

mkdirSync(dirname(settingsPath), { recursive: true });
reconcileGrokCanonicalBinary();
if (configureRecipeAgentMcp) {
  mkdirSync(recipeAgentStoragePath, { recursive: true, mode: 0o700 });
  chmodSync(recipeAgentStoragePath, 0o700);
}

let settings = {};
if (existsSync(settingsPath)) {
  const parsedSettings = JSON.parse(readFileSync(settingsPath, "utf8"));
  if (!isRecord(parsedSettings)) {
    throw new Error(`${settingsPath} must contain a JSON object`);
  }
  settings = parsedSettings;
}

const providers = recordOrEmpty(settings.providers);
const providerInstances = recordOrEmpty(settings.providerInstances);
const legacyCodex2 = recordOrEmpty(providerInstances["codex-personal"]);
const configuredCodex2 = recordOrEmpty(providerInstances.codex2);
const codex2 = { ...legacyCodex2, ...configuredCodex2 };
const codex2Config = {
  ...recordOrEmpty(legacyCodex2.config),
  ...recordOrEmpty(configuredCodex2.config),
};
const migratedProviderInstances = { ...providerInstances };
delete migratedProviderInstances["codex-personal"];

settings.providers = {
  ...providers,
  grok: {
    ...recordOrEmpty(providers.grok),
    enabled: true,
  },
  opencode: {
    ...recordOrEmpty(providers.opencode),
    enabled: true,
  },
};

settings.providerInstances = {
  ...migratedProviderInstances,
  codex2: {
    ...codex2,
    driver: "codex",
    displayName: "codex2",
    accentColor: codex2.accentColor ?? "#30eb25",
    enabled: codex2.enabled ?? true,
    config: {
      ...codex2Config,
      binaryPath: "codex",
      homePath: codexHomePath,
      shadowHomePath: join(homePath, ".codex-personal"),
    },
  },
};

for (const instance of Object.values(settings.providerInstances)) {
  if (!isRecord(instance) || instance.driver !== "codex") {
    continue;
  }
  const config = recordOrEmpty(instance.config);
  if (typeof config.shadowHomePath === "string") {
    reconcileCodexShadowHome(config.shadowHomePath);
  }
}

settings.defaultModelSelection = {
  instanceId: "codex",
  model: preferredModel,
  options: [
    { id: "reasoningEffort", value: preferredReasoningEffort },
    { id: "serviceTier", value: "default" },
  ],
};

// Kubernetes replaces this process during an image rollout. Keep T3's
// provider-native restart recovery enabled in case work starts after the
// deployment command's idle check and before the old pod receives SIGTERM.
settings.continueThreadsAfterServerUpdate = true;

atomicWrite(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
configureCodexDefaults(refreshModelCatalog());
