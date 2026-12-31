import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse, stringify } from "yaml";

const workspace = parse(readFileSync("pnpm-workspace.yaml", "utf8"));
const patches: Record<string, string> = workspace.patchedDependencies;
const cedar = "@cedar-policy/cedar-wasm";

it.each(["postgres", "domutils", "gray-matter", "next"])(
  "allows patch updates within the current minor release of %s",
  (name) => {
    const selectors = Object.keys(patches).filter((key) => key.startsWith(name + "@"));
    expect(selectors).toEqual([expect.stringMatching(/@~\d+\.\d+\.\d+$/)]);
  },
);

// Model a new wasm-bindgen release without downloading or running package code.
const glue = `import * as wasm from "./cedar_wasm_bg.wasm";
import { __wbg_set_wasm } from "./cedar_wasm_bg.js";
__wbg_set_wasm(wasm);
wasm.__wbindgen_start();
export {
    newlyAddedExport
} from "./cedar_wasm_bg.js";
`;

it("keeps the Workers patch across Cedar minor updates and rejects incompatible glue", ({
  onTestFinished,
}) => {
  const cwd = mkdtempSync(join(tmpdir(), "cedar-patch-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const selector = Object.keys(patches).find((key) => key.startsWith(cedar + "@"));
  if (!selector) throw new Error("Missing Cedar patch");
  copyFileSync(patches[selector], join(cwd, "cedar.patch"));
  writeFileSync(
    join(cwd, "pnpm-workspace.yaml"),
    stringify({
      patchedDependencies: { [selector]: "cedar.patch" },
      allowUnusedPatches: workspace.allowUnusedPatches,
      failOnPatchErrors: workspace.failOnPatchErrors,
    }),
  );
  mkdirSync(join(cwd, "package/esm"), { recursive: true });
  const { packageManager } = JSON.parse(readFileSync("package.json", "utf8"));

  function install(version: string, source: string) {
    writeFileSync(join(cwd, "package/package.json"), JSON.stringify({ name: cedar, version }));
    writeFileSync(join(cwd, "package/esm/cedar_wasm.js"), source);
    const tarball = `cedar-${version}.tgz`;
    execFileSync("tar", ["-czf", tarball, "package"], { cwd });
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({
        packageManager,
        dependencies: { [cedar]: `file:${tarball}` },
      }),
    );
    execFileSync("pnpm", ["install", "--offline", "--ignore-scripts", "--no-frozen-lockfile"], {
      cwd,
      stdio: "pipe",
    });
    return readFileSync(join(cwd, "node_modules", cedar, "esm/cedar_wasm.js"), "utf8");
  }

  for (const version of ["4.14.0", "4.16.0"]) {
    const installed = install(version, glue);
    expect(installed).toContain("new WebAssembly.Instance");
    expect(installed).toContain("newlyAddedExport");
  }
  expect(() => install("5.0.0", glue)).toThrow(/not used|UNUSED_PATCH/);
  expect(() => install("4.16.1", glue.replace("wasm.__wbindgen_start();", "wasm.init();"))).toThrow(
    /Could not apply patch/,
  );
});
