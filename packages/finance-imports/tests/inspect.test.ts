import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it.each([
  ["Date,A,Total\n2024-01-01,10,10", false, 0],
  ["Date,A,Date,B,Total\n2024-01-01,10,2024-01-02,2,12", true, 1],
] as const)("sets the inspection exit status for %s", (csv, ambiguous, status) => {
  const dir = mkdtempSync(join(tmpdir(), "finance-inspect-"));
  try {
    const path = join(dir, "balances.csv");
    writeFileSync(path, csv);
    const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/inspect.ts", path], {
      cwd: new URL("../", import.meta.url),
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(status);
    expect(JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "")).toMatchObject({
      issues: [], totals: { ambiguous, differences: 0 },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
