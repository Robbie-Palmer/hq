import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { requireCondition } from "../rehearsal/content-policy";
import { digest, namespace, planSchema, verifyCommand, type Plan } from "./owner-grant";
import { githubPin, signingPin } from "./owner-pin";

function run(program: string, args: string[], input?: string) {
  return execFileSync(program, args, {
    input,
    stdio: "pipe",
    timeout: 20000,
    encoding: "utf8",
    env: { HOME: homedir(), PATH: "/usr/bin:/bin", SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
  });
}

export async function issue(input: Plan) {
  const plan = planSchema.parse(input);
  const gh = process.platform === "darwin" ? "/opt/homebrew/bin/gh" : "/usr/bin/gh";
  const github = (path: string) => JSON.parse(run(gh, ["api", "--hostname", "github.com", path]));
  const user = github("user");
  requireCondition(
    user.type === "User" &&
      user.login === "Robbie-Palmer" &&
      Number.isSafeInteger(user.id) &&
      digest(`github.com:${user.id}`) === githubPin,
  );
  const file = join(homedir(), ".ssh", "id_ed25519.pub");
  const [type, key] = readFileSync(file, "utf8").trim().split(/\s+/);
  requireCondition(
    type === "ssh-ed25519" &&
      key &&
      digest(Buffer.from(key, "base64")) === signingPin &&
      github("users/Robbie-Palmer/keys").some(
        (entry: { key: string }) => entry.key === `${type} ${key}`,
      ) &&
      run("/usr/bin/ssh-add", ["-L"])
        .split("\n")
        .some((line) => line.split(" ")[1] === key),
  );
  // Pass only the public key file. OpenSSH delegates signing to the agent.
  const armor = run(
    "/usr/bin/ssh-keygen",
    ["-Y", "sign", "-f", file, "-n", namespace, "-O", "hashalg=sha512"],
    JSON.stringify(plan),
  );
  const proof = armor.trim().split("\n").slice(1, -1).join("");
  const raw = JSON.stringify({ plan, proof });
  await verifyCommand(raw, signingPin, plan.slot, plan.slot);
  return raw;
}
