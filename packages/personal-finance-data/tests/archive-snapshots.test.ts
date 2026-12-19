import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { archiveSnapshots } from "../scripts/archive-snapshots";

it("preserves the original history across checkpoints and refuses to discard edits", ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "finance-migrations-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const meta = join(dir, "meta");
  mkdirSync(meta);
  const format = { dialect: "postgresql", version: "7" };
  const entries: { idx: number; tag: string }[] = [];
  const originals = new Map<string, string>();
  function append() {
    const idx = entries.length;
    const tag = `000${idx}_add_test_table`;
    entries.push({ idx, tag });
    writeFileSync(join(dir, `${tag}.sql`), "SELECT 1;");
    writeFileSync(join(meta, "_journal.json"), JSON.stringify({ ...format, entries }));
    const name = `000${idx}_snapshot.json`;
    const prevId = idx ? String(idx - 1) : "00000000-0000-0000-0000-000000000000";
    const text = JSON.stringify({ ...format, id: String(idx), prevId, tables: {} });
    originals.set(name, text);
    writeFileSync(join(meta, name), text);
  }

  for (let i = 0; i < 4; i++) append();
  expect(archiveSnapshots(dir)).toContain("Preview");
  expect(readdirSync(meta)).toHaveLength(5);
  archiveSnapshots(dir, true);
  expect(archiveSnapshots(dir, true)).toContain("Already up to date");
  append();
  const old = join(meta, "0003_snapshot.json");
  const saved = readFileSync(old, "utf8");
  writeFileSync(old, saved.replace('"tables":{}', '"tables":{"extra":{}}'));
  expect(() => archiveSnapshots(dir, true)).toThrow("Active checkpoint differs");
  expect(readFileSync(old, "utf8")).toContain("extra");
  writeFileSync(old, saved);
  archiveSnapshots(dir, true);

  expect(readdirSync(meta).sort()).toEqual([
    "0000_snapshot.json", "0001_snapshot.json", "0004_snapshot.json", "_journal.json",
  ]);
  expect(JSON.parse(readFileSync(join(meta, "0004_snapshot.json"), "utf8")).prevId).toBe("1");
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".tar.gz"))) {
    execFileSync("tar", ["-xzf", join(dir, file), "-C", meta]);
  }
  for (const [name, original] of originals) expect(readFileSync(join(meta, name), "utf8")).toBe(original);
});
