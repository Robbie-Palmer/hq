import { parseSourceInventory } from "platform-contracts/source-inventory";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isScalar, isSeq, parseDocument, type Document, type YAMLSeq } from "yaml";
import type { JsonValue, SharedManifestEdit } from "./contracts.js";
import { runCommand } from "./process.js";

export const REPOSITORY_LAYOUT_PATH =
  "ui/content/projects/personal-engineering-platform/repository-layout.yaml";
export const PLATFORM_MANIFEST_PATH =
  "ui/content/projects/personal-engineering-platform/platform.yaml";
export const SOURCE_INVENTORY_PATH =
  "ui/content/projects/personal-engineering-platform/source-inventory.yaml";
export const SHARED_MANIFEST_PATHS = new Set([
  ".mise.toml",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  REPOSITORY_LAYOUT_PATH,
  PLATFORM_MANIFEST_PATH,
  SOURCE_INVENTORY_PATH,
]);

function parseYaml(source: string, manifestPath: string): Document {
  const document = parseDocument(source);
  if (document.errors.length > 0) {
    throw new Error(
      `Cannot edit ${manifestPath}: ${document.errors.map(({ message }) => message).join("; ")}`,
    );
  }
  return document;
}

function sequenceAt(
  document: Document,
  fieldPath: readonly string[],
  manifestPath: string,
): YAMLSeq {
  const sequence = document.getIn(fieldPath, true);
  if (!isSeq(sequence)) {
    throw new Error(
      `Cannot edit ${manifestPath}: '${fieldPath.join(".")}' is not a sequence`,
    );
  }
  return sequence;
}

function sequenceValues(sequence: YAMLSeq): JsonValue[] {
  return sequence.items.map((item) =>
    (item as { toJSON: () => JsonValue }).toJSON(),
  );
}

function workspacePatternMatches(pattern: string, value: string): boolean {
  const patternSegments = pattern.split("/");
  const valueSegments = value.split("/");
  const matches = (
    remainingPattern: readonly string[],
    remainingValue: readonly string[],
  ): boolean => {
    const [segment, ...rest] = remainingPattern;
    if (segment === undefined) return remainingValue.length === 0;
    if (segment === "**") {
      return (
        matches(rest, remainingValue) ||
        (remainingValue.length > 0 &&
          matches(remainingPattern, remainingValue.slice(1)))
      );
    }
    if (remainingValue.length === 0) return false;
    return (
      (segment === "*" || segment === remainingValue[0]) &&
      matches(rest, remainingValue.slice(1))
    );
  };
  return matches(patternSegments, valueSegments);
}

function workspaceIncludes(
  patterns: readonly JsonValue[],
  value: string,
): boolean {
  let included = false;
  for (const candidate of patterns) {
    if (typeof candidate !== "string") continue;
    const excluded = candidate.startsWith("!");
    const pattern = excluded ? candidate.slice(1) : candidate;
    if (workspacePatternMatches(pattern, value)) included = !excluded;
  }
  return included;
}

function upsertWorkspacePath(sequence: YAMLSeq, value: string): boolean {
  const values = sequenceValues(sequence);
  if (workspaceIncludes(values, value)) return false;
  sequence.flow = false;
  sequence.add(value);
  return true;
}

function upsertRecord(
  document: Document,
  sequence: YAMLSeq,
  value: Record<string, JsonValue>,
  expected: Record<string, JsonValue> | null,
  manifestPath: string,
): boolean {
  const values = sequenceValues(sequence);
  const index = values.findIndex(
    (candidate) =>
      candidate !== null &&
      !Array.isArray(candidate) &&
      typeof candidate === "object" &&
      candidate.id === value.id,
  );
  if (index === -1) {
    if (expected !== null) {
      throw new Error(
        `Cannot edit ${manifestPath}: expected record '${String(value.id)}' is absent`,
      );
    }
    sequence.flow = false;
    sequence.add(document.createNode(value));
    return true;
  }
  const current = values[index];
  if (isDeepStrictEqual(current, value)) return false;
  if (expected === null || !isDeepStrictEqual(current, expected)) {
    throw new Error(
      `Cannot edit ${manifestPath}: record '${String(value.id)}' has an unexpected current value`,
    );
  }
  sequence.items[index] = document.createNode(value);
  return true;
}

function addMiseConfigRoot(source: string, value: string): string {
  const section = /\[monorepo\]([\s\S]*?)(?:\n\[|$)/.exec(source)?.[1];
  if (!section) throw new Error("Cannot edit .mise.toml: missing [monorepo] section");
  const listPattern = /config_roots\s*=\s*\[([\s\S]*?)\]/;
  const list = listPattern.exec(section);
  if (!list) {
    throw new Error("Cannot edit .mise.toml: missing monorepo.config_roots array");
  }
  const configured = [...(list[1] ?? "").matchAll(/"([^"]+)"/g)].map(
    (match) => match[1],
  );
  if (configured.includes(value)) return source;
  const updatedSection = section.replace(
    listPattern,
    (matched) => matched.replace(/\n?\]$/, `\n    ${JSON.stringify(value)},\n]`),
  );
  return source.replace(section, updatedSection);
}

async function editYamlSequence(
  repositoryRoot: string,
  manifestPath: string,
  fieldPath: readonly string[],
  edit: SharedManifestEdit,
): Promise<boolean> {
  const absolutePath = path.join(repositoryRoot, manifestPath);
  const source = await readFile(absolutePath, "utf8");
  const document = parseYaml(source, manifestPath);
  const sequence = sequenceAt(document, fieldPath, manifestPath);
  let changed = false;
  if (edit.kind === "pnpm_workspace_package") {
    changed = upsertWorkspacePath(sequence, edit.value);
  } else if (edit.kind === "repository_project") {
    changed = upsertRecord(
      document,
      sequence,
      edit.value,
      edit.expected,
      manifestPath,
    );
  } else if (edit.kind === "catalog_record") {
    changed = upsertRecord(
      document,
      sequence,
      edit.value,
      edit.expected,
      manifestPath,
    );
  }
  if (changed) await writeFile(absolutePath, String(document), "utf8");
  return changed;
}

export function manifestPathForEdit(edit: SharedManifestEdit): string {
  switch (edit.kind) {
    case "pnpm_lockfile":
      return "pnpm-lock.yaml";
    case "mise_config_root":
      return ".mise.toml";
    case "pnpm_workspace_package":
      return "pnpm-workspace.yaml";
    case "repository_project":
      return REPOSITORY_LAYOUT_PATH;
    case "catalog_record":
      return PLATFORM_MANIFEST_PATH;
  }
}

export async function applySharedManifestEdits(
  repositoryRoot: string,
  edits: readonly SharedManifestEdit[],
): Promise<string[]> {
  const changedPaths: string[] = [];
  for (const edit of edits) {
    const manifestPath = manifestPathForEdit(edit);
    let changed: boolean;
    if (edit.kind === "pnpm_lockfile") {
      const absolutePath = path.join(repositoryRoot, manifestPath);
      const before = await readFile(absolutePath, "utf8").catch(() => "");
      await runCommand(
        "pnpm",
        ["install", "--lockfile-only", "--ignore-scripts"],
        { cwd: repositoryRoot },
      );
      const after = await readFile(absolutePath, "utf8");
      changed = before !== after;
    } else if (edit.kind === "mise_config_root") {
      const absolutePath = path.join(repositoryRoot, manifestPath);
      const source = await readFile(absolutePath, "utf8");
      const updated = addMiseConfigRoot(source, edit.value);
      changed = source !== updated;
      if (changed) await writeFile(absolutePath, updated, "utf8");
    } else if (edit.kind === "pnpm_workspace_package") {
      changed = await editYamlSequence(
        repositoryRoot,
        manifestPath,
        ["packages"],
        edit,
      );
    } else if (edit.kind === "repository_project") {
      changed = await editYamlSequence(
        repositoryRoot,
        manifestPath,
        ["projects"],
        edit,
      );
    } else {
      changed = await editYamlSequence(
        repositoryRoot,
        manifestPath,
        ["catalog", "records"],
        edit,
      );
    }
    if (changed) changedPaths.push(manifestPath);
  }
  return changedPaths;
}

async function replaceMiseRoot(root: string, from: string, to: string) {
  const file = path.join(root, ".mise.toml");
  const source = await readFile(file, "utf8");
  const updated = source.replace(/\[monorepo\][^[]*?config_roots\s*=\s*\[[^\]]*\]/, (list) => {
    const literal = JSON.stringify(from);
    if (list.split(literal).length !== 2 || list.includes(JSON.stringify(to))) {
      throw new Error(`Unexpected mise registration for ${from}`);
    }
    return list.replace(literal, JSON.stringify(to));
  });
  if (updated === source) throw new Error(`Missing mise registration for ${from}`);
  await writeFile(file, updated);
}

export async function replaceRegisteredRoots(
  root: string,
  moves: readonly { from: string; to: string }[],
  edits: readonly SharedManifestEdit[],
) {
  for (const { from, to } of moves) {
    if (edits.some((edit) => edit.kind === "mise_config_root" && edit.value === to)) {
      await replaceMiseRoot(root, from, to);
    }
    if (edits.some((edit) => edit.kind === "pnpm_workspace_package" && edit.value === to)) {
      const file = path.join(root, "pnpm-workspace.yaml");
      const doc = parseYaml(await readFile(file, "utf8"), file);
      const packages = sequenceAt(doc, ["packages"], file);
      const values = sequenceValues(packages);
      if (!workspaceIncludes(values, from)) throw new Error(`Missing workspace registration for ${from}`);
      const index = values.indexOf(from);
      if (index >= 0) packages.items.splice(index, 1);
      if (upsertWorkspacePath(packages, to) || index >= 0) await writeFile(file, String(doc));
    }
  }
}

export async function replaceInventoryRoot(
  root: string,
  projectId: string,
  move: { stableId: string; from: string; to: string },
) {
  const file = path.join(root, SOURCE_INVENTORY_PATH);
  const source = await readFile(file, "utf8");
  const doc = parseYaml(source, file);
  const { components } = parseSourceInventory(doc.toJS());
  const index = components.findIndex(({ id }) => id === move.stableId);
  const owner = components[index];
  if (
    owner?.project !== `project:${projectId}` ||
    owner.adoption.state !== "managed" ||
    owner.receipt?.path !== `.copier/projects/${projectId}.yml` ||
    !owner.paths.includes(move.from) ||
    components.some(({ paths }) => paths.includes(move.to))
  ) {
    throw new Error(`Unexpected source inventory ownership for ${move.stableId}`);
  }
  const node = doc.getIn(["components", index, "paths", owner.paths.indexOf(move.from)], true);
  if (!isScalar(node) || !node.range) throw new Error("Missing inventory path range");
  const [start, end] = node.range;
  const updated = source.slice(0, start) + JSON.stringify(move.to) + source.slice(end);
  parseSourceInventory(parseYaml(updated, file).toJS());
  await writeFile(file, updated);
}
