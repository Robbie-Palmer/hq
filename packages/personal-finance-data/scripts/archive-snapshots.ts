import assert from "node:assert/strict";
import {
  linkSync, lstatSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";
import { packTar, unpackTar } from "modern-tar";

const prefix = (index: number) => String(index).padStart(4, "0");
const filename = (index: number) => `${prefix(index)}_snapshot.json`;

async function readArchive(path: string, start: number) {
  const tar = gunzipSync(readFileSync(path), { maxOutputLength: 256 << 20 });
  const entries = await unpackTar(tar, { strict: true });
  assert(entries.length, `Empty archive: ${path}`);
  return entries.map(({ header, data }, offset) => {
    assert.equal(header.name, filename(start + offset), `Unexpected archive entry in ${path}: ${header.name}`);
    assert(header.type === "file" && data, `Expected a regular file: ${header.name}`);
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  });
}

function checkpoint(original: string, parent: string) {
  const updated = original.replace(/("prevId"\s*:\s*")[^"]+"/, (_, key) => `${key}${parent}"`);
  assert.deepEqual(JSON.parse(updated), { ...JSON.parse(original), prevId: parent });
  return updated;
}

async function snapshotFiles(dir: string) {
  const meta = join(dir, "meta");
  const journal = JSON.parse(readFileSync(join(meta, "_journal.json"), "utf8"));
  assert(journal.version === "7" && journal.dialect === "postgresql", "Review the new Drizzle format first");
  const names: string[] = journal.entries.map(({ idx, tag }: { idx: number; tag: string }, i: number) => {
    assert(idx === i && tag.startsWith(`${prefix(i)}_`), `Invalid journal entry ${i}`);
    assert(lstatSync(join(dir, `${tag}.sql`)).isFile());
    return filename(i);
  });
  const active = readdirSync(meta)
    .filter((name) => name.endsWith("_snapshot.json"))
    .sort((a, b) => a.localeCompare(b));
  const originals: string[] = [];
  const archives = readdirSync(dir)
    .filter((name) => name.startsWith("schema-snapshots-"))
    .sort((a, b) => a.localeCompare(b));
  for (const file of archives) {
    const start = originals.length + 2;
    originals.push(...await readArchive(join(dir, file), start));
    assert.equal(file, `schema-snapshots-${prefix(start)}-${prefix(originals.length + 1)}.tar.gz`);
  }

  return { meta, names, active, originals };
}

function validateHistory(names: string[], history: string[]) {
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
  return JSON.parse(base).id as string;
}

function verifyCheckpoint(
  files: Awaited<ReturnType<typeof snapshotFiles>>, parent: string, current: string[], recovering: boolean,
) {
  const { names, active, originals } = files;
  for (const [index, name] of active.entries()) {
    const ordinal = names.indexOf(name);
    if (index < 2 || ordinal >= originals.length + 2) continue;
    const archived = originals[ordinal - 2];
    assert(archived && (current[index] === checkpoint(archived, parent) ||
      (recovering && current[index] === archived)), "Active checkpoint differs from archive");
  }
}

async function writeArchive(staged: string, history: string[], start: number) {
  const tar = await packTar(history.slice(start).map((text, offset) => {
    const body = Buffer.from(text);
    return {
      header: { name: filename(start + offset), size: body.length, mtime: new Date(0), mode: 0o644 },
      body,
    };
  }));
  writeFileSync(staged, gzipSync(tar));
  assert.deepEqual(await readArchive(staged, start), history.slice(start), "Archive failed round-trip check");
}

async function inspectSnapshots(dir: string) {
  const files = await snapshotFiles(dir);
  const { meta, names, active, originals } = files;
  // The first two snapshots predate this branch. The last archived snapshot
  // also remains active, with its parent changed to 0001.
  const start = originals.length + 2;
  const prior = originals.at(-1);
  const required = [...names.slice(0, 2), ...names.slice(prior ? start - 1 : start)];
  // A published archive can outlive an interrupted checkpoint rename or cleanup.
  const superseded = active.filter(name => !required.includes(name));
  assert.deepEqual(active.filter(name => required.includes(name)), required);
  const recovering = prior != null && start === names.length;
  if (!recovering) assert.equal(superseded.length, 0, "Unexpected active snapshots");
  const current = active.map((name) => {
    const path = join(meta, name);
    assert(lstatSync(path).isFile());
    return readFileSync(path, "utf8");
  });
  const history = [...current.slice(0, 2), ...originals, ...current.slice((prior ? 3 : 2) + superseded.length)];
  assert.equal(history.length, names.length);
  const parent = validateHistory(names, history);
  if (prior) {
    verifyCheckpoint(files, parent, current, recovering);
    if (recovering && !superseded.length && current[2] === checkpoint(prior, parent))
      return null;
  } else if (start === names.length) return null;

  return { meta, active, current, start, history, recovering, parent };
}

export async function archiveSnapshots(dir: string, apply = false) {
  const snapshots = await inspectSnapshots(dir);
  if (!snapshots) return "Already up to date.";
  const { meta, active, current, start, history, recovering, parent } = snapshots;
  const latest = history.length - 1;
  const original = history[latest];
  assert(original, "Missing latest snapshot");
  const updated = checkpoint(original, parent);
  const archive = `schema-snapshots-${prefix(start)}-${prefix(latest)}.tar.gz`;
  const remove = active.slice(2, -1);
  const plan = `${recovering ? "Resume checkpoint" : archive}, keep ${filename(latest)}, remove ${remove.length} superseded snapshots`;
  if (!apply) return `Preview: ${plan}. Run again with --apply to write changes.`;

  const tmp = mkdtempSync(join(dir, ".checkpoint-"));
  try {
    const staged = join(tmp, archive);
    if (!recovering) {
      await writeArchive(staged, history, start);
    }
    const next = join(tmp, filename(latest));
    writeFileSync(next, updated);
    for (const [i, name] of active.entries()) {
      assert(readFileSync(join(meta, name), "utf8") === current[i], `${name} changed during archiving`);
    }
    if (!recovering) linkSync(staged, join(dir, archive));
    renameSync(next, join(meta, filename(latest)));
    for (const name of remove) unlinkSync(join(meta, name));
    return `Applied: ${plan}.`;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { apply: { type: "boolean" } } });
  console.log(await archiveSnapshots("drizzle", values.apply));
}
