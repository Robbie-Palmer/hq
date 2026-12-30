import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

// Starting a fresh Node process with tsx can take over five seconds during parallel sign-off.
const cliTimeout = 15_000;
it.each([
  ["Date,A,Total\n2024-01-01,10,10", false, 0, 0],
  ["Date,A,Date,B,Total\n2024-01-01,10,2024-01-02,2,12", true, 1, 0],
  ["Date,A,Total,,Date,B\n2024-01-01,10,10,,2024-01-01,2\n,,,,,5\n,,,,2024-01-03,6", null, 1, 1],
] as const)("sets the inspection exit status for %s", { timeout: cliTimeout + 5_000 }, (csv, ambiguous, status, issueCount) => {
  const dir = mkdtempSync(join(tmpdir(), "finance-inspect-"));
  try {
    const path = join(dir, "balances.csv");
    writeFileSync(path, csv);
    const result = spawnSync(process.execPath, ["--import", "tsx", "scripts/inspect.ts", path], {
      cwd: new URL("../", import.meta.url),
      encoding: "utf8",
      timeout: cliTimeout,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(status);
    const last = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "");
    expect(last.issues).toHaveLength(issueCount);
    if (ambiguous !== null) expect(last.totals).toMatchObject({ ambiguous, differences: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
