import assert from "node:assert/strict";
import test from "node:test";
import { collect, measure, summary } from "./ci-timings.mjs";

function suite(name, seconds, jobName = name) {
  return {
    createdAt: "2026-12-23T10:00:00Z",
    conclusion: "SUCCESS",
    workflowRun: { event: "pull_request", runAttempt: 1, workflow: { name } },
    checkRuns: {
      pageInfo: { hasNextPage: false },
      nodes: [{
        name: jobName, conclusion: "SUCCESS", startedAt: "2026-12-23T10:00:05Z",
        completedAt: new Date(Date.parse("2026-12-23T10:00:00Z") + seconds * 1000).toISOString(),
      }],
    },
  };
}

function pull(...extra) {
  const nodes = [
    suite("UI CI", 90, "Test and build The Long Sum"),
    suite("SonarQube CI", 120), suite("pnpm compatibility", 60), ...extra,
  ];
  const commit = { oid: "head", checkSuites: { pageInfo: { hasNextPage: false }, nodes } };
  return {
    number: 88, mergedAt: "2026-12-23T10:10:00Z", headRefOid: "head",
    files: { nodes: [{ path: "ui/personal-finance-app/page.tsx" }] }, changedFiles: 1,
    commits: { nodes: [{ commit }] },
  };
}

test("times parallel PR workflows once, counting queueing only in elapsed time", () => {
  const cleanup = suite("Cleanup", 800);
  cleanup.createdAt = "2026-12-23T10:11:00Z";
  const pr = pull(suite("Knip", 150), cleanup);
  pr.commits.nodes[0].commit.checkSuites.nodes[0].checkRuns.nodes.push({ name: "ci", conclusion: "SKIPPED" });
  const sample = measure(pr);
  assert.equal(sample.elapsed, 150);
  assert.deepEqual(sample.last, ["Knip"]);
  assert.equal(sample.jobSeconds, 85 + 115 + 55);
  assert.equal(sample.site, false);
  assert.equal(sample.preview, false);
});

test("does not count mixed PRs, missing file pages or mismatched revisions", () => {
  const pr = pull(suite("Preview Environment", 45));
  pr.changedFiles++;
  assert.deepEqual(collect([pr]).excluded, [88]);
  pr.files.nodes.push({ path: "ui/app/page.tsx" });
  assert.deepEqual(collect([pr]), { samples: [], excluded: [] });
  pr.files.nodes[1].path = "packages/finance-portfolio/src/index.ts";
  assert.equal(collect([pr]).samples[0].preview, true);
  pr.headRefOid = "different";
  assert.deepEqual(collect([pr]).excluded, [88]);
});

test("discards reruns, unsuccessful runs, missing or repeated suites and truncated jobs", () => {
  const rerun = suite("Lint", 120);
  rerun.workflowRun.runAttempt = 2;
  const failed = suite("Lint", 120);
  failed.conclusion = "FAILURE";
  const truncated = suite("Lint", 120);
  truncated.checkRuns.pageInfo.hasNextPage = true;
  for (const extra of [rerun, failed, truncated, suite("UI CI", 130)]) {
    assert.equal(measure(pull(extra)), null);
  }
  const missing = pull();
  missing.commits.nodes[0].commit.checkSuites.nodes.pop();
  assert.equal(measure(missing), null);
});

test("reports the median, nearest-rank p90 and no gain without observations", () => {
  const before = collect([pull(), pull(suite("Lint", 240))]);
  const empty = summary(before, collect([]));
  assert.match(empty, /median \| 3m 00s \| — \| —/);
  assert.match(empty, /p90 \| 4m 00s \| — \| —/);
  assert.match(summary(before, collect([pull()])), /3m 00s \| 2m 00s \| -33.3%/);
});

test("identifies unexpected site jobs and previews by PR number", () => {
  const pr = pull(suite("Preview Environment", 45));
  const suites = pr.commits.nodes[0].commit.checkSuites.nodes;
  suites[0].checkRuns.nodes.push(...suite("ci", 60).checkRuns.nodes);
  suites[1].checkRuns.nodes.push(...suite("Codecov bundle analysis", 60).checkRuns.nodes);
  const data = collect([pr]);
  assert.match(summary(data, data), /site job in UI CI · 1 .*Bundle analysis · 1 .*Preview · 1/);
  assert.match(summary(data, data), /Check the site filters for #88/);
});
