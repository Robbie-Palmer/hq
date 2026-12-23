import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Fetch the files and checks for the same revision. The last commit can differ
// from the PR head on non-linear branches, so verify the SHA before sampling.
const query = `
  query($owner:String!, $repo:String!, $cursor:String) {
    repository(owner:$owner, name:$repo) {
      pullRequests(first:10, after:$cursor, baseRefName:"main", states:MERGED,
                   orderBy:{field:UPDATED_AT, direction:DESC}) {
        pageInfo { hasNextPage endCursor }
        nodes {
          number mergedAt changedFiles headRefOid
          files(first:100) { nodes { path } }
          commits(last:1) { nodes { commit {
            oid
            checkSuites(first:40) {
              pageInfo { hasNextPage }
              nodes {
                createdAt conclusion workflowRun { runAttempt event workflow { name } }
                checkRuns(first:30) {
                  pageInfo { hasNextPage }
                  nodes { name conclusion startedAt completedAt }
                }
              }
            }
          } } }
        }
      }
    }
  }`;

function recentPulls() {
  const [owner, repo] = (process.env.GITHUB_REPOSITORY ?? "Robbie-Palmer/hq").split("/");
  const pulls = new Map();
  let cursor;
  for (let page = 0; page < 5; page++) {
    const args = ["api", "graphql", "-f", `owner=${owner}`, "-f", `repo=${repo}`, "-f", `query=${query}`];
    if (cursor) args.push("-f", `cursor=${cursor}`);
    const response = execFileSync("gh", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    const { nodes, pageInfo } = JSON.parse(response).data.repository.pullRequests;
    for (const pr of nodes) pulls.set(pr.number, pr);
    if (!pageInfo.hasNextPage) break;
    cursor = pageInfo.endCursor;
  }
  return [...pulls.values()];
}

const ui = "UI CI";
const sonar = "SonarQube CI";
const pnpm = "pnpm compatibility";
const preview = "Preview Environment";

function readSuite(suite) {
  const jobs = suite.checkRuns.nodes.filter((job) => job.conclusion !== "SKIPPED");
  if (suite.conclusion !== "SUCCESS" || suite.workflowRun.runAttempt !== 1 ||
      suite.checkRuns.pageInfo.hasNextPage || !jobs.length ||
      jobs.some((job) => !job.startedAt || !job.completedAt)) return null;
  const start = Date.parse(suite.createdAt);
  const end = Math.max(...jobs.map((job) => Date.parse(job.completedAt)));
  const seconds = jobs.reduce((sum, job) =>
    sum + (Date.parse(job.completedAt) - Date.parse(job.startedAt)) / 1000, 0);
  return { start, end, duration: (end - start) / 1000, seconds, jobs: jobs.map((job) => job.name) };
}

export function measure(pr) {
  const commit = pr.commits.nodes[0]?.commit;
  if (!commit || commit.oid !== pr.headRefOid || commit.checkSuites.pageInfo.hasNextPage) return null;
  const runs = new Map();
  for (const suite of commit.checkSuites.nodes) {
    // Ignore post-merge cleanup, app checks, pushes and wholly skipped workflows.
    if (suite.workflowRun?.event !== "pull_request" || suite.createdAt >= pr.mergedAt ||
        suite.conclusion === "SKIPPED") continue;
    const name = suite.workflowRun.workflow.name;
    const run = readSuite(suite);
    if (!run || runs.has(name)) return null;
    runs.set(name, run);
  }
  if (![ui, sonar, pnpm].every((name) => runs.has(name))) return null;
  const all = [...runs.values()];
  const start = Math.min(...all.map((run) => run.start));
  const end = Math.max(...all.map((run) => run.end));
  return {
    pr: pr.number, merged: pr.mergedAt, elapsed: (end - start) / 1000,
    last: [...runs.keys()].filter((name) => runs.get(name).end === end),
    ui: runs.get(ui).duration, sonar: runs.get(sonar).duration, pnpm: runs.get(pnpm).duration,
    jobSeconds: [ui, sonar, pnpm, preview].reduce((sum, name) => sum + (runs.get(name)?.seconds ?? 0), 0),
    site: runs.get(ui).jobs.includes("ci"), bundle: runs.get(sonar).jobs.includes("Codecov bundle analysis"),
    preview: runs.has(preview),
  };
}

// Hold the sample definition constant even if the build selector changes.
// Include finance package edits alongside the app, but exclude mixed PRs.
export function collect(pulls, app = "ui/personal-finance-app/") {
  const samples = [];
  const excluded = [];
  for (const pr of pulls) {
    const paths = pr.files.nodes.map((file) => file.path);
    if (!paths.some((path) => path.startsWith(app))) continue;
    if (!paths.every((path) => path.startsWith(app) || /^packages\/(personal-)?finance-[^/]+\//.test(path))) continue;
    const sample = paths.length === pr.changedFiles && measure(pr);
    if (sample) samples.push(sample);
    else excluded.push(pr.number);
  }
  return { samples: samples.sort((a, b) => a.pr - b.pr), excluded };
}

function percentile(samples, metric, fraction) {
  const values = samples.map((sample) => sample[metric]).sort((a, b) => a - b);
  if (fraction === 0.5 && values.length > 0 && values.length % 2 === 0) {
    const middle = values.length / 2;
    return Math.round((values[middle - 1] + values[middle]) / 2);
  }
  return values[Math.ceil(values.length * fraction) - 1];
}

function duration(seconds) {
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export function summary(before, after) {
  const lines = [
    "## Finance app CI on merged pull requests",
    "",
    `Baseline from 22–23 Dec 2026 (${before.samples.length} PRs). Current sample includes ${after.samples.length} PRs.`,
    "",
    "| Metric | Before | After | Change |",
    "| --- | ---: | ---: | ---: |",
  ];
  for (const [label, key, fraction] of [
    ["All PR workflows · median", "elapsed", 0.5],
    ["All PR workflows · p90", "elapsed", 0.9],
    ["UI CI · median", "ui", 0.5],
    ["SonarQube CI · median", "sonar", 0.5],
    ["pnpm compatibility · median", "pnpm", 0.5],
    ["Combined job time · median", "jobSeconds", 0.5],
  ]) {
    const baseline = percentile(before.samples, key, fraction);
    const current = percentile(after.samples, key, fraction);
    const delta = current === undefined ? "—" : `${((current / baseline - 1) * 100).toFixed(1)}%`;
    lines.push(`| ${label} | ${duration(baseline)} | ${current === undefined ? "—" : duration(current)} | ${delta} |`);
  }
  lines.push("", "Combined job time sums UI, SonarQube, pnpm and preview jobs. Elapsed time includes queueing.", "");
  if (after.samples.length) {
    const count = (key) => after.samples.filter((row) => row[key]).length;
    lines.push(`PRs running the site job in UI CI · ${count("site")} | Bundle analysis · ${count("bundle")} | Preview · ${count("preview")}`);
    const unexpected = after.samples.filter((row) => row.site || row.bundle || row.preview);
    if (unexpected.length) lines.push(`Check the site filters for ${unexpected.map((row) => `#${row.pr}`).join(", ")}.`);
  } else {
    lines.push("Waiting for qualifying finance app PRs after the split.");
  }
  lines.push("", `Excluded ${after.excluded.length} incomplete, repeated or unsuccessful samples.`);
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const before = JSON.parse(readFileSync(new URL("./ci-timings-baseline.json", import.meta.url), "utf8"));
  const after = collect(recentPulls());
  const report = summary(before, after);
  console.log(report);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify({ before, after }, null, 2));
}
