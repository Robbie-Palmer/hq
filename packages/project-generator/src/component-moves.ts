import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, rename, rmdir, readdir } from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { ownedPathSchema, type ProjectPlan } from "./contracts.js";
import { PLATFORM_MANIFEST_PATH, SHARED_MANIFEST_PATHS } from "./manifests.js";

const component = z.object({
  id: z.string(),
  stable_id: z.string(),
  path: z.string(),
});
const blueprint = z.object({
  project: z.object({ id: z.string() }),
  components: z.array(component),
  ownership: z.object({ owned_paths: z.array(z.string()) }),
});
const catalogSchema = z.object({
  catalog: z.object({
    records: z.array(z.object({
      id: z.string(),
      kind: z.string(),
      project: z.string().optional(),
      source_paths: z.array(z.string()).optional(),
    })),
  }),
});

export interface ComponentMove {
  stableId: string;
  from: string;
  to: string;
  inventoryDigest: string;
  preserved: string[];
  regenerated: string[];
  manualReferences: string[];
}

function overlaps(a: string, b: string) {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export async function checkDirectory(root: string, relative: string, absent = false) {
  let current = root;
  for (const segment of relative.split("/")) {
    current = path.join(current, segment);
    const stat = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!stat && absent) return;
    if (!stat?.isDirectory()) throw new Error(`Unsafe or missing directory: ${current}`);
  }
  if (absent) throw new Error(`Occupied migration target: ${relative}`);
}

async function validateCatalog(root: string, plan: ProjectPlan, { from, to, stableId }: MoveRoots) {
  const { catalog } = catalogSchema.parse(parse(await readFile(path.join(root, PLATFORM_MANIFEST_PATH), "utf8")));
  const owners = catalog.records.filter((record) => record.kind === "component" &&
    record.source_paths?.some((p) => overlaps(p, from) || overlaps(p, to)));
  const owner = owners[0];
  if (owners.length !== 1 || owner?.id !== stableId || owner.project !== `project:${plan.project_id}` ||
      !owner.source_paths?.includes(from) ||
      !plan.shared_manifest_edits.some((edit) => edit.kind === "catalog_record" &&
        edit.value.id === stableId && edit.value.project === owner.project &&
        Array.isArray(edit.value.source_paths) && edit.value.source_paths.includes(to) &&
        !edit.value.source_paths.includes(from))) {
    throw new Error(`Catalog ownership mismatch for ${stableId}`);
  }
}

function validateIdentities(...blueprints: z.infer<typeof blueprint>[]) {
  for (const { components } of blueprints) {
    if (new Set(components.map((item) => item.stable_id)).size !== components.length) {
      throw new Error("Duplicate stable component identity");
    }
  }
}

export async function componentMoves(root: string, previous: unknown, plan: ProjectPlan) {
  const before = blueprint.safeParse(previous);
  const after = blueprint.safeParse(plan.answers.blueprint);
  if (!before.success || !after.success) return [];
  validateIdentities(before.data, after.data);
  const moves = [];
  for (const target of after.data.components) {
    const old = before.data.components.find((item) => item.id === target.id);
    if (old && old.stable_id !== target.stable_id) {
      throw new Error(`Changed stable identity for ${target.id}`);
    }
    if (!old || old.path === target.path) continue;
    const from = ownedPathSchema.parse(old.path);
    const to = ownedPathSchema.parse(target.path);
    const stableId = target.stable_id;
    if (before.data.project.id !== plan.project_id || after.data.project.id !== plan.project_id ||
        stableId !== `component:${plan.project_id}/${target.id}` ||
        !before.data.ownership.owned_paths.includes(from) || !plan.owned_paths.includes(to) ||
        !after.data.ownership.owned_paths.includes(to)) {
      throw new Error(`Unverified component ownership for ${stableId}`);
    }
    const otherRoots = [
      ...before.data.components.filter((item) => item !== old).map((item) => item.path),
      ...after.data.components.filter((item) => item !== target).map((item) => item.path),
      ...SHARED_MANIFEST_PATHS,
    ];
    if (overlaps(from, to) || otherRoots.some((p) => overlaps(p, from) || overlaps(p, to))) {
      throw new Error(`Overlapping component roots for ${stableId}`);
    }
    await validateCatalog(root, plan, { from, to, stableId });
    moves.push({ stableId, from, to });
  }
  return moves;
}

export type MoveRoots = Pick<ComponentMove, "stableId" | "from" | "to">;
type Inventory = (root: string) => Promise<Map<string, string>>;

export async function inventoryMove(root: string, rendered: string, move: MoveRoots, inventory: Inventory) {
  await checkDirectory(root, move.from);
  await checkDirectory(root, move.to, true);
  const files = await inventory(path.join(root, move.from));
  const template = await inventory(path.join(rendered, move.from));
  if (!files.size) throw new Error(`Empty migration source: ${move.from}`);
  const preserved: string[] = [];
  const regenerated: string[] = [];
  const entries = [...files].sort(([a], [b]) => {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  });
  for (const [name, digest] of entries) {
    if (template.has(name) && template.get(name) !== digest) {
      throw new Error(`Review local template edits before moving ${move.from}/${name}`);
    }
    (template.has(name) ? regenerated : preserved).push(name);
  }
  const inventoryDigest = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
  return { ...move, preserved, regenerated, inventoryDigest, manualReferences: [] };
}

async function removeEmptyDirectories(directory: string) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) throw new Error(`Unexpected entry left in ${directory}: ${entry.name}`);
    await removeEmptyDirectories(path.join(directory, entry.name));
  }
  await rmdir(directory);
}

async function ensureDirectories(root: string, relative: string) {
  let current = root;
  for (const segment of relative.split("/")) {
    current = path.join(current, segment);
    await mkdir(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
    if (!(await lstat(current)).isDirectory()) throw new Error(`Unsafe directory: ${current}`);
  }
}

export async function finishMove(root: string, move: ComponentMove, inventory: Inventory) {
  const source = path.join(root, move.from);
  const target = path.join(root, move.to);
  await ensureDirectories(root, move.to);
  const remaining = await inventory(source);
  if (remaining.size !== move.preserved.length || move.preserved.some((name) => !remaining.has(name))) {
    throw new Error(`Unexpected Copier changes under ${move.from}`);
  }
  for (const name of move.preserved) {
    const destination = path.join(target, name);
    await checkDirectory(root, path.posix.join(move.to, name), true);
    await mkdir(path.dirname(destination), { recursive: true });
    await rename(path.join(source, name), destination);
  }
  if (remaining.size) await removeEmptyDirectories(source);
  return inventory(target);
}
