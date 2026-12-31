import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import {
  assertRepairTarget,
  assertRepairLockfile,
  planRenovateRepair,
  portCedarPatch,
} from "../packages/agent-coordinator-domain/src/renovate-repair.ts";

const read = (path) => readFileSync(path, "utf8");
const git = (...args) => execFileSync("/usr/bin/git", args, { encoding: "utf8" });
const digest = (text) => createHash("sha256").update(text).digest("hex");
const event = JSON.parse(read(process.env.GITHUB_EVENT_PATH));
const repo = event.repository.full_name;
const pr = JSON.parse(execFileSync("/usr/bin/gh", ["api", `repos/${repo}/pulls/${event.issue.number}`]));
const head = process.env.EXPECTED_HEAD || pr.head.sha;
assertRepairTarget(pr, event.repository.id, process.env.GITHUB_SHA, head);

function prepare() {
  // Read blobs as data only. No checkout, hooks, mise config or scripts from the PR.
  if (git("show", "-s", "--format=%P", head).trim() !== process.env.GITHUB_SHA) {
    throw new Error("Renovate must rebase onto current main");
  }
  const files = git("diff", "--raw", "--no-renames", "-z", "HEAD", head).split("\0");
  const changes = [];
  for (let i = 0; i < files.length - 1; i += 2) {
    if (!files[i].startsWith(":100644 100644 ") || !files[i].endsWith(" M")) {
      throw new Error("Unexpected file type or mode");
    }
    const path = files[i + 1];
    changes.push({
      path,
      before: git("show", `HEAD:${path}`),
      after: git("show", `${head}:${path}`),
    });
  }
  const workspace = "pnpm-workspace.yaml";
  const lock = "pnpm-lock.yaml";
  const readFromBase = read(lock);
  const plan = planRenovateRepair(event.comment.body, read(workspace), changes);
  const { name, from, to, patch, replacement, projects } = plan;
  const summary = `Repair ${name} ${from} → ${to} using ${patch}`;
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  for (const change of changes) writeFileSync(change.path, change.after);
  writeFileSync(workspace, plan.workspace);
  const paths = plan.selector === replacement ? [lock] : [workspace, lock];
  if (name === "@cedar-policy/cedar-wasm") {
    const original = read(patch);
    const port = portCedarPatch(original);
    if (port !== original) {
      writeFileSync(patch, port);
      paths.push(patch);
    }
  }
  // The trusted workflow resolves the pinned binary before reading PR data.
  const pnpm = process.argv[3];
  if (!pnpm?.startsWith("/") || !pnpm.endsWith("/pnpm")) {
    throw new Error("Expected an absolute pnpm path from mise");
  }
  const install = (flag) =>
    execFileSync(pnpm, ["install", "--ignore-scripts", ...flag], { stdio: "inherit" });
  install(["--lockfile-only", "--no-frozen-lockfile"]);
  assertRepairLockfile(readFromBase, read(lock), plan);
  install(["--frozen-lockfile"]);
  const additions = paths.map((path) => ({ path, contents: readFileSync(path, "base64") }));
  const candidate = JSON.stringify({ additions, summary, branch: pr.head.ref });
  const marker = randomUUID();
  console.log(`::stop-commands::${marker}`);
  try {
    execFileSync("/usr/bin/bash", ["scripts/test-renovate-repair.sh", ...projects], { stdio: "inherit" });
  } finally {
    console.log(`::${marker}::`);
  }
  writeFileSync("repair.json", candidate);
  appendFileSync(process.env.GITHUB_OUTPUT, `head=${head}\ndigest=${digest(candidate)}\n`);
}

function publish() {
  const candidate = read(`${process.env.RUNNER_TEMP}/renovate-candidate/repair.json`);
  if (!process.env.EXPECTED_HEAD || digest(candidate) !== process.env.EXPECTED_DIGEST) {
    throw new Error("Unverified repair");
  }
  const { additions, summary, branch } = JSON.parse(candidate);
  if (
    branch !== pr.head.ref ||
    !additions.every(
      ({ path }) =>
        ["pnpm-workspace.yaml", "pnpm-lock.yaml"].includes(path) ||
        /^patches\/@cedar-policy__cedar-wasm[\d.@]*\.patch$/.test(path),
    )
  ) {
    throw new Error("Unexpected branch or repair path");
  }
  const query = `mutation($input: CreateCommitOnBranchInput!) {
    createCommitOnBranch(input: $input) { commit { url } }
  }`;
  const input = {
    branch: { repositoryNameWithOwner: repo, branchName: branch },
    expectedHeadOid: head,
    message: { headline: summary },
    fileChanges: { additions },
  };
  execFileSync("/usr/bin/gh", ["api", "graphql", "--input", "-"], {
    input: JSON.stringify({ query, variables: { input } }),
    stdio: ["pipe", "inherit", "inherit"],
  });
}

if (process.argv[2] === "prepare") prepare();
else if (process.argv[2] === "publish") publish();
else throw new Error("Unknown repair operation");
