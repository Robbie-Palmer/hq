import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  linkSync, lstatSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

const prefix = (index: number) => String(index).padStart(4, "0");
const filename = (index: number) => `${prefix(index)}_snapshot.json`;

function readArchive(path: string, start: number): string[] {
  const names = execFileSync("tar", ["-tzf", path], { encoding: "utf8" }).trim().split("\n");
  return names.map((name, offset) => {
    assert.equal(name, filename(start + offset), `Unexpected archive entry in ${path}: ${name}`);
    return execFileSync("tar", ["-xOzf", path, name], { encoding: "utf8", maxBuffer: 16 << 20 });
  });
}

function checkpoint(original: string, parent: string) {
  const updated = original.replace(/("prevId"\s*:\s*")[^"]+"/, (_, key) => `${key}${parent}"`);
  assert.deepEqual(JSON.parse(updated), { ...JSON.parse(original), prevId: parent });
  return updated;
}

export function archiveSnapshots(dir: string, apply = false) {
  const meta = join(dir, "meta");
  const journal = JSON.parse(readFileSync(join(meta, "_journal.json"), "utf8"));
  assert(journal.version === "7" && journal.dialect === "postgresql", "Review the new Drizzle format first");
  const names: string[] = journal.entries.map(({ idx, tag }: { idx: number; tag: string }, i: number) => {
    assert(idx === i && tag.startsWith(`${prefix(i)}_`), `Invalid journal entry ${i}`);
    assert(lstatSync(join(dir, `${tag}.sql`)).isFile());
    return filename(i);
  });
  const active = readdirSync(meta).filter((name) => name.endsWith("_snapshot.json")).sort();
  const originals: string[] = [];
  for (const file of readdirSync(dir).filter((name) => name.startsWith("schema-snapshots-")).sort()) {
    const start = originals.length + 2;
    originals.push(...readArchive(join(dir, file), start));
    assert.equal(file, `schema-snapshots-${prefix(start)}-${prefix(originals.length + 1)}.tar.gz`);
  }

  // The first two snapshots predate this branch. The last archived snapshot
  // also remains active, with its parent changed to 0001.
  const start = originals.length + 2;
  const prior = originals.at(-1);
  assert.deepEqual(active, [...names.slice(0, 2), ...names.slice(prior ? start - 1 : start)]);
  const current = active.map((name) => {
    const path = join(meta, name);
    assert(lstatSync(path).isFile());
    return readFileSync(path, "utf8");
  });
  const history = [...current.slice(0, 2), ...originals, ...current.slice(prior ? 3 : 2)];
  assert.equal(history.length, names.length);
  let previous = "00000000-0000-0000-0000-000000000000";
  const ids = new Set([previous]);
  for (const [i, text] of history.entries()) {
    const { id, prevId, version, dialect } = JSON.parse(text);
    assert(version === "7" && dialect === "postgresql", `Unsupported format in ${names[i]}`);
    assert(typeof id === "string" && id && !ids.has(id) && prevId === previous, `Broken link at ${names[i]}`);
    ids.add(id);
    previous = id;
  }
  const base = history[1];
  assert(base, "Missing baseline snapshot 0001");
  const parent = JSON.parse(base).id;
  if (prior) {
    assert(current[2] === checkpoint(prior, parent), "Active checkpoint differs from archive");
  }
  if (start === names.length) return "Already up to date.";

  const latest = names.length - 1;
  const original = history[latest];
  assert(original, "Missing latest snapshot");
  const updated = checkpoint(original, parent);
  const archive = `schema-snapshots-${prefix(start)}-${prefix(latest)}.tar.gz`;
  const remove = active.slice(2, -1);
  const plan = `${archive}, keep ${filename(latest)}, remove ${remove.length} superseded snapshots`;
  if (!apply) return `Preview: ${plan}. Run again with --apply to write changes.`;

  const tmp = mkdtempSync(join(dir, ".checkpoint-"));
  try {
    const staged = join(tmp, archive);
    execFileSync("tar", [
      "--format=ustar", "--owner=0", "--group=0", "--numeric-owner", "--mtime=@0", "--mode=0644",
      "-czf", staged, "-C", meta, ...names.slice(start),
    ]);
    assert.deepEqual(readArchive(staged, start), history.slice(start), "Archive failed round-trip check");
    const next = join(tmp, filename(latest));
    writeFileSync(next, updated);
    for (const [i, name] of active.entries()) {
      assert(readFileSync(join(meta, name), "utf8") === current[i], `${name} changed during archiving`);
    }
    linkSync(staged, join(dir, archive));
    renameSync(next, join(meta, filename(latest)));
    for (const name of remove) unlinkSync(join(meta, name));
    return `Applied: ${plan}.`;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { apply: { type: "boolean" } } });
  console.log(archiveSnapshots("drizzle", values.apply));
}
