// This policy also runs directly under Node on the trusted default branch,
// before installing any packages. Keep it free of runtime dependencies.
interface PullRequest {
  state: string;
  draft: boolean;
  user: { login: string };
  commits: number;
  base: { ref: string; sha: string; repo: { id: number } };
  head: { ref: string; sha: string; repo: { id: number } | null };
}

export function assertRepairTarget(
  pr: PullRequest,
  repositoryId: number,
  base: string,
  head: string,
) {
  if (
    pr.state !== "open" ||
    pr.draft ||
    pr.commits !== 1 ||
    pr.user.login !== "renovate[bot]" ||
    pr.base.ref !== "main" ||
    pr.base.repo.id !== repositoryId ||
    pr.head.repo?.id !== repositoryId ||
    !/^renovate\/[a-zA-Z0-9_./-]+$/.test(pr.head.ref) ||
    !/^[\da-f]{40}$/.test(head) ||
    pr.head.sha !== head ||
    pr.base.sha !== base
  )
    throw new Error("Expected a current, single-commit Renovate PR on this repository");
}

interface ManifestChange {
  path: string;
  before: string;
  after: string;
}

function dependencyChange({ path, before, after }: ManifestChange) {
  if (!/^(packages|workers)\/[a-z0-9-]+\/package\.json$/.test(path) && path !== "ui/package.json") {
    throw new Error("Expected only existing workspace package manifests");
  }
  const original = JSON.parse(before);
  const updated = JSON.parse(after);
  for (const [name, from] of Object.entries(original.dependencies ?? {})) {
    const to = updated.dependencies?.[name];
    if (from === to) continue;
    const version = /^[0-9]+\.[0-9]+\.[0-9]+$/;
    if (
      typeof from !== "string" ||
      typeof to !== "string" ||
      !version.test(from) ||
      !version.test(to) ||
      from.split(".")[0] !== to.split(".")[0] ||
      from.startsWith("0.") ||
      from.localeCompare(to, "en", { numeric: true }) >= 0
    )
      break;

    const entry = `${JSON.stringify(name)}: ${JSON.stringify(from)}`;
    if (before.replace(entry, `${JSON.stringify(name)}: ${JSON.stringify(to)}`) !== after) break;
    return { name, from, to };
  }
  throw new Error("Expected one exact, stable dependency upgrade within a major version");
}

export function planRenovateRepair(comment: string, workspace: string, changes: ManifestChange[]) {
  const [first, ...rest] = changes.map(dependencyChange);
  if (
    !first ||
    rest.some(({ name, from, to }) => name !== first.name || from !== first.from || to !== first.to)
  ) {
    throw new Error("Expected a single dependency and version pair");
  }
  const { name, from, to } = first;
  const section = workspace.split(/^patchedDependencies:\s*$/m)[1]?.split(/^[^\s#]/m)[0] ?? "";
  const entries = [
    ...section.matchAll(/^ {2}['"]?([^'"\s:]+)['"]?: +['"]?(patches\/[\w@./-]+\.patch)['"]? *$/gm),
  ].filter(([, key]) => key === name || key?.startsWith(`${name}@`));
  const [line, selector, patch] = entries[0] ?? [];
  if (entries.length !== 1 || !line || !selector || !patch) {
    throw new Error(`Expected one patch for ${name}`);
  }
  const failure = comment.match(/The following patches were not used: ([^\r\n]+)/)?.[1]?.trim();

  const spec = selector.slice(name.length + 1);
  const range = spec.match(/^([~^])(\d+\.\d+\.\d+)$/);
  const covers = (version: string) => {
    if (!range?.[2]) return version === spec;
    const parts = range[1] === "^" ? 1 : 2;
    const prefix = (value: string) => value.split(".").slice(0, parts).join(".");
    return (
      prefix(version) === prefix(range[2]) &&
      version.localeCompare(range[2], "en", { numeric: true }) >= 0
    );
  };
  const unused = comment.includes("ERR_PNPM_UNUSED_PATCH") && failure === selector && !covers(to);
  const failed =
    comment.includes("ERR_PNPM_PATCH_FAILED") &&
    covers(to) &&
    comment.replace(/\s+/g, "").includes(patch);
  if (
    !comment.includes("Artifact update problem") ||
    !comment.includes("File name: pnpm-lock.yaml") ||
    !covers(from) ||
    !(unused || failed)
  ) {
    throw new Error(`Manual patch review required for ${selector} in ${patch}`);
  }

  // Keep a matching range intact. Never drop the patch or broaden its operator.
  const replacement = failed ? selector : `${name}@${range?.[1] ?? ""}${to}`;
  return {
    name,
    from,
    to,
    selector,
    patch,
    replacement,
    workspace: workspace.replace(line, line.replace(selector, replacement)),
    projects: changes.map(({ path }) => path.slice(0, -"/package.json".length)),
  };
}

// The generated list of Cedar exports is unrelated to WASM initialization.
// Remove only this known trailing context, retaining the opening export line.
export function portCedarPatch(patch: string) {
  const tail = /\n {5}[a-zA-Z0-9_, ]+\n } from "\.\/cedar_wasm_bg\.js";\n$/;
  if (
    !patch.startsWith("diff --git a/esm/cedar_wasm.js b/esm/cedar_wasm.js\n") ||
    patch.split("\n@@ ").length !== 2 ||
    !patch.includes("\n export {\n") ||
    !tail.test(patch) ||
    !patch.includes("@@ -3,6 +3,23 @@")
  )
    return patch;
  return patch.replace(tail, "\n").replace("@@ -3,6 +3,23 @@", "@@ -3,4 +3,21 @@");
}

// Restrict unattended repairs to leaf upgrades. A changed dependency graph,
// peer set or unrelated integrity needs a maintainer to review the lockfile.
export function assertRepairLockfile(
  before: string,
  after: string,
  plan: ReturnType<typeof planRenovateRepair>,
) {
  function normalize(lock: string, version: string, selector: string) {
    const lines = lock.split("\n");
    const key = `${plan.name}@${version}`;
    const patch = lines.find((line) => line.replaceAll("'", "").startsWith(`  ${selector}: `));
    const hash = patch?.match(/: ([a-f0-9]{64})$/)?.[1];
    if (!hash || !lock.includes(`${key}(patch_hash=${hash})`)) {
      throw new Error("Missing patched resolution");
    }
    return lines
      .map((line, index) => {
        if (line === patch) return "patch";
        if (line.replaceAll("'", "") === `  ${key}:`) return "package";
        if (
          lines[index - 1]?.replaceAll("'", "") === `  ${key}:` &&
          /^ {4}resolution: \{integrity: sha512-[A-Za-z0-9+/=]+\}$/.test(line)
        )
          return "integrity";
        if (
          line === `        specifier: ${version}` &&
          lines[index - 1]?.replaceAll("'", "") === `      ${plan.name}:`
        )
          return "specifier";
        return line.replace(`${version}(patch_hash=${hash})`, "patched-version");
      })
      .join("\n");
  }
  if (normalize(before, plan.from, plan.selector) !== normalize(after, plan.to, plan.replacement)) {
    throw new Error("Unexpected lockfile changes outside the patched dependency");
  }
}
