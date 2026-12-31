import { describe, expect, it } from "vitest";
import {
  assertRepairLockfile,
  assertRepairTarget,
  planRenovateRepair,
  portCedarPatch,
} from "../src/renovate-repair";

const name = "@cedar-policy/cedar-wasm";
const patch = "patches/@cedar-policy__cedar-wasm.patch";
const header = "### ⚠️ Artifact update problem\n##### File name: pnpm-lock.yaml\n";
const unused = (spec: string) =>
  `${header}Error: ERR_PNPM_UNUSED_PATCH\n  ╰─▶ The following patches were not used: ${name}@${spec}\n`;
const workspace = (spec: string) =>
  `patchedDependencies:\n  '${name}@${spec}': ${patch}\n  next@~15.5.29: patches/next.patch\n`;
const manifest = (version: string) =>
  JSON.stringify({ dependencies: { [name]: version } }, null, 2);
const change = {
  path: "packages/cedar-authorization/package.json",
  before: manifest("4.14.0"),
  after: manifest("4.16.0"),
};

describe("Renovate patch recovery", () => {
  it("repairs the #2487 selector without changing unrelated patches", () => {
    const plan = planRenovateRepair(unused("4.14.0"), workspace("4.14.0"), [
      change,
      { ...change, path: "workers/recipe-api/package.json" },
    ]);
    expect(plan.workspace).toBe(workspace("4.16.0"));
    expect(plan.projects).toEqual(["packages/cedar-authorization", "workers/recipe-api"]);
    expect(plan.patch).toBe(patch);
  });

  it("keeps the range operator when moving beyond a minor line", () => {
    expect(
      planRenovateRepair(unused("~4.14.0"), workspace("~4.14.0"), [
        { ...change, before: manifest("4.14.2") },
      ]).workspace,
    ).toBe(workspace("~4.16.0"));
  });

  it("keeps a compatible range on a patch application error", () => {
    const comment = `${header}ERR_PNPM_PATCH_FAILED\nCould not apply patch /tmp/${patch}`;
    const yaml = workspace("^4.14.0");
    expect(
      planRenovateRepair(comment, yaml, [{ ...change, before: manifest("4.15.1") }]).workspace,
    ).toBe(yaml);
    expect(() =>
      planRenovateRepair(comment.replace(patch, "other.patch"), yaml, [change]),
    ).toThrow();
  });

  it("rejects unrelated messages, mismatched selectors and multiple patches", () => {
    for (const comment of ["", unused("4.13.0"), `${unused("4.14.0").trim()}, other@1.0.0`]) {
      expect(() => planRenovateRepair(comment, workspace("4.14.0"), [change])).toThrow();
    }
    expect(() =>
      planRenovateRepair(
        unused("4.14.0"),
        `${workspace("4.14.0")}  '${name}@4.13.0': patches/other.patch\n`,
        [change],
      ),
    ).toThrow();
  });

  it("rejects mixed edits, executable configuration, major upgrades and downgrades", () => {
    for (const other of [
      { path: ".mise.toml" },
      { after: `${change.after}\n` },
      { after: manifest("4.17.0") },
      { after: manifest("5.0.0") },
      { after: manifest("4.9.9") },
      { after: manifest("file:evil") },
    ]) {
      expect(() =>
        planRenovateRepair(unused("4.14.0"), workspace("4.14.0"), [
          change,
          { ...change, ...other },
        ]),
      ).toThrow();
    }
  });

  it("only trims known generated Cedar export context", () => {
    const start =
      "diff --git a/esm/cedar_wasm.js b/esm/cedar_wasm.js\n@@ -3,6 +3,23 @@\n+initialization\n export {\n";
    const original = `${start}     checkParseContext, validate\n } from "./cedar_wasm_bg.js";\n`;
    expect(portCedarPatch(original)).toBe(start.replace("-3,6 +3,23", "-3,4 +3,21"));
    const changed = original.replace("     check", "+    check");
    expect(portCedarPatch(changed)).toBe(changed);
  });

  it("rejects forks, stale heads, human edits and unexpected branches", () => {
    const repo = { id: 1 };
    const sha = "a".repeat(40);
    const pr = {
      state: "open",
      draft: false,
      commits: 1,
      user: { login: "renovate[bot]" },
      base: { ref: "main", sha: "base", repo },
      head: { ref: "renovate/cedar", sha, repo },
    };
    assertRepairTarget(pr, 1, "base", sha);
    for (const edit of [
      { head: { ...pr.head, repo: { id: 2 } } },
      { head: { ...pr.head, sha: "b".repeat(40) } },
      { head: { ...pr.head, ref: "main" } },
      { user: { login: "someone" } },
      { commits: 2 },
      { state: "closed" },
    ])
      expect(() => assertRepairTarget({ ...pr, ...edit }, 1, "base", sha)).toThrow();
  });
});

it("only accepts the expected patched leaf in a regenerated lockfile", () => {
  const plan = planRenovateRepair(unused("4.14.0"), workspace("4.14.0"), [change]);
  const lock = (version: string, hash: string) => `patchedDependencies:
  '${name}@${version}': ${hash}
packages:
  '${name}@${version}':
    resolution: {integrity: sha512-abc=}
snapshots:
  '${name}@${version}(patch_hash=${hash})': {}
`;
  const before = lock("4.14.0", "a".repeat(64));
  const after = lock("4.16.0", "b".repeat(64));
  assertRepairLockfile(before, after, plan);
  expect(() =>
    assertRepairLockfile(before, after.replace("patch_hash=", "other="), plan),
  ).toThrow();
  expect(() => assertRepairLockfile(before, after + "  extra@1.0.0: {}\n", plan)).toThrow();
});
