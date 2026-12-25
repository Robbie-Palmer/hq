import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { packTar, unpackTar } from "modern-tar";
import { expect, it } from "vitest";
import { archiveSnapshots } from "../scripts/archive-snapshots";

it("preserves the original history across checkpoints and refuses to discard edits", async ({ onTestFinished }) => {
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
  expect(await archiveSnapshots(dir)).toContain("Preview");
  expect(readdirSync(meta)).toHaveLength(5);
  await archiveSnapshots(dir, true);
  expect(await archiveSnapshots(dir, true)).toContain("Already up to date");
  append();
  const old = join(meta, "0003_snapshot.json");
  const saved = readFileSync(old, "utf8");
  writeFileSync(old, saved.replace('"tables":{}', '"tables":{"extra":{}}'));
  await expect(archiveSnapshots(dir, true)).rejects.toThrow("Active checkpoint differs");
  expect(readFileSync(old, "utf8")).toContain("extra");
  writeFileSync(old, saved);
  await archiveSnapshots(dir, true);

  // Simulate losing power just after publishing the archive. An edited
  // superseded file must stop recovery before any other file is replaced.
  const newest = join(meta, "0004_snapshot.json");
  const pending = originals.get("0004_snapshot.json");
  if (!pending) throw new Error("Missing fixture");
  writeFileSync(newest, pending);
  writeFileSync(old, `${saved} `);
  await expect(archiveSnapshots(dir, true)).rejects.toThrow("Active checkpoint differs");
  expect(readFileSync(newest, "utf8")).toEqual(pending);
  writeFileSync(old, saved);
  expect(await archiveSnapshots(dir)).toContain("Resume checkpoint");
  expect(await archiveSnapshots(dir, true)).toContain("Applied");
  writeFileSync(old, saved);
  await archiveSnapshots(dir, true);
  expect(readdirSync(meta).sort()).toEqual([
    "0000_snapshot.json", "0001_snapshot.json", "0004_snapshot.json", "_journal.json",
  ]);
  expect(JSON.parse(readFileSync(join(meta, "0004_snapshot.json"), "utf8")).prevId).toBe("1");
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".tar.gz"))) {
    const entries = await unpackTar(gunzipSync(readFileSync(join(dir, file))), { strict: true });
    for (const { header, data } of entries) {
      expect(header.mtime).toEqual(new Date(0));
      expect(originals.has(header.name)).toBe(true);
      expect(Buffer.from(data ?? []).toString()).toBe(originals.get(header.name));
      originals.delete(header.name);
    }
  }
  expect([...originals.keys()]).toEqual(["0000_snapshot.json", "0001_snapshot.json"]);

  const archive = join(dir, "schema-snapshots-0002-0003.tar.gz");
  const before = readFileSync(join(meta, "0004_snapshot.json"));
  for (const [header, error] of [
    [{ name: "0003_snapshot.json", size: 0 }, "Unexpected archive entry"],
    [{ name: "0002_snapshot.json", size: 0, type: "symlink", linkname: "other" }, "Expected a regular file"],
  ] as const) {
    writeFileSync(archive, gzipSync(await packTar([{ header }])));
    await expect(archiveSnapshots(dir, true)).rejects.toThrow(error);
    expect(readFileSync(join(meta, "0004_snapshot.json"))).toEqual(before);
  }
});
