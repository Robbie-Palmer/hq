import { execFileSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { readFileSync, rmSync } from "node:fs";

const file = ".terraform/inbox-signal.tfplan";
const workspace = "personal-site-inbox-signal";
const { TF_API_TOKEN, NEON_ORG_ID, NEON_API_KEY, CLOUDFLARE_API_TOKEN } = process.env;

function check(ok) {
  if (!ok) throw new Error("Invalid Inbox Signal state");
}

async function read(url, token) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  check(response.ok);
  return response.json();
}

function validatePlan(plan, action, expected, account) {
  check(plan.applyable !== false || action === "plan");
  check(!plan.errored && plan.complete && !plan.deferred_changes?.length);
  check(Object.keys(plan.output_changes ?? {}).length === 0);
  let imports = 0;
  for (const { address, change } of plan.resource_changes) {
    const entry = expected.get(address);
    check(entry && expected.delete(address));
    console.log(address, change.importing ? "import" : "tracked", change.actions.join(","));
    check(change.actions.length === 1 && change.actions[0] === "no-op");
    check(change.after.name === entry.name);
    if (address.startsWith("neon_project.")) {
      check(change.after.id === entry.id && change.after.org_id === NEON_ORG_ID);
    } else {
      check(change.after.account_id === account);
    }
    if (change.importing) {
      check(change.importing.id === entry.id);
      imports++;
    }
  }
  check(expected.size === 0);
  return imports;
}

async function run(action) {
  const terraform = process.env.INBOX_SIGNAL_TERRAFORM;
  check(terraform && isAbsolute(terraform) && terraform.endsWith("/terraform"));
  check(["adopt", "plan"].includes(action));
  if (action === "plan") rmSync(file, { force: true });
  const account = /^cloudflare_account_id\s*=\s*"([0-9a-f]{32})"/m.exec(
    readFileSync("../public-platform/terraform.tfvars", "utf8"),
  )?.[1];
  check(account && NEON_ORG_ID && NEON_API_KEY && CLOUDFLARE_API_TOKEN && TF_API_TOKEN);
  const { data } = await read(
    `https://app.terraform.io/api/v2/organizations/robbie-palmer/workspaces/${workspace}`,
    TF_API_TOKEN,
  );
  const settings = data.attributes;
  check(
    settings.name === workspace &&
      settings["execution-mode"] === "local" &&
      settings["auto-apply"] === false &&
      settings["global-remote-state"] === false &&
      !settings.locked,
  );
  const ids = {};
  const expected = new Map();
  for (const target of ["production", "rehearsal"]) {
    const name = `inbox-signal-${target}`;
    const params = new URLSearchParams({ org_id: NEON_ORG_ID, search: name });
    const { projects } = await read(
      `https://console.neon.tech/api/v2/projects?${params}`,
      NEON_API_KEY,
    );
    const matches = projects.filter((p) => p.name === name && p.org_id === NEON_ORG_ID);
    check(matches.length === 1 && matches[0].id);
    ids[target] = matches[0].id;
    expected.set(`neon_project.inbox_signal_${target}`, {
      name,
      id: ids[target],
    });
    expected.set(`cloudflare_r2_bucket.inbox_signal_${target}`, {
      name,
      id: `${account}/${name}`,
    });
  }
  function tf(...args) {
    return execFileSync(terraform, args, {
      env: {
        PATH: "/usr/bin:/bin",
        HOME: process.env.HOME,
        TF_TOKEN_app_terraform_io: TF_API_TOKEN,
        TF_VAR_cloudflare_account_id: account,
        TF_VAR_neon_org_id: NEON_ORG_ID,
        TF_VAR_project_ids: JSON.stringify(ids),
        CLOUDFLARE_API_TOKEN,
        NEON_API_KEY,
      },
      encoding: "utf8",
      stdio: "pipe",
    });
  }
  check(tf("workspace", "show").trim() === workspace);
  if (action === "plan") tf("plan", "-input=false", "-no-color", `-out=${file}`);
  const plan = JSON.parse(tf("show", "-json", file));
  const imports = validatePlan(plan, action, expected, account);
  if (action === "adopt") {
    check(imports > 0);
    tf("apply", "-input=false", "-no-color", file);
    console.log("Imports applied. Run plan again to verify.");
  } else if (imports) {
    console.log("Import-only plan saved for review.");
    return;
  } else {
    console.log("Full plan clean. All four identities verified.");
  }
  rmSync(file, { force: true });
}

try {
  await run(process.argv[2]);
} catch {
  rmSync(file, { force: true });
  console.error(
    "Inbox Signal state check failed. Inspect identity, provider drift and plan scope.",
  );
  process.exitCode = 1;
}
