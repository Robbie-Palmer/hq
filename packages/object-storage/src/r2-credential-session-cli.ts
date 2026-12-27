#!/usr/bin/env node

import { pathToFileURL } from "node:url";
import { repeatedOption, splitConsumerArguments } from "./r2-cli-options.js";
import { runBrokerProcess } from "./r2-temporary-credential-cli.js";
import {
  parseR2ParentCredentials,
  type R2CredentialPermission,
  type R2CredentialScope,
} from "./r2-temporary-credential.js";
import { runR2CredentialSession } from "./r2-credential-session.js";
import type { BrokerProcessRunner } from "./r2-broker-types.js";

type ParsedSessionArguments = {
  command: string;
  commandArguments: readonly string[];
  passEnvironment: readonly string[];
  scopes: readonly R2CredentialScope[];
  ttlSeconds: number;
};

function parseScope(source: string): R2CredentialScope {
  const [environmentPrefix, bucket, permission, ...extra] = source.split(",");
  if (
    !environmentPrefix ||
    !bucket ||
    extra.length > 0 ||
    (permission !== "object-read-only" && permission !== "object-read-write")
  ) {
    throw new Error(
      "--scope must be ENV_PREFIX,BUCKET,object-read-only or ENV_PREFIX,BUCKET,object-read-write",
    );
  }
  return { bucket, environmentPrefix, permission: permission as R2CredentialPermission };
}

export function parseR2CredentialSessionArguments(
  arguments_: readonly string[],
): ParsedSessionArguments {
  const { command, options } = splitConsumerArguments(
    arguments_,
    "Credential session requires a consumer command after --",
  );
  const ttlValues = repeatedOption(options, "--ttl-seconds");
  if (ttlValues.length > 1) throw new Error("--ttl-seconds may be passed once");
  const ttlSeconds = Number(ttlValues[0] ?? "1800");
  const scopes = repeatedOption(options, "--scope").map(parseScope);
  return {
    command: command[0] ?? "",
    commandArguments: command.slice(1),
    passEnvironment: repeatedOption(options, "--pass-env"),
    scopes,
    ttlSeconds,
  };
}

export async function runR2CredentialSessionCli(
  arguments_: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  dependencies: { fetch?: typeof fetch; runProcess: BrokerProcessRunner },
): Promise<void> {
  const input = parseR2CredentialSessionArguments(arguments_);
  const accountId = environment.CLOUDFLARE_ACCOUNT_ID;
  const parent = environment.CLOUDFLARE_R2_PARENT_CREDENTIALS;
  if (!accountId) throw new Error("CLOUDFLARE_ACCOUNT_ID is required");
  if (!parent) throw new Error("CLOUDFLARE_R2_PARENT_CREDENTIALS is required");
  await runR2CredentialSession(
    {
      ...input,
      accountId,
      currentDirectory: environment.MISE_ORIGINAL_CWD ?? process.cwd(),
      parentCredentials: parseR2ParentCredentials(parent),
      environment,
    },
    dependencies,
  );
}

async function main(): Promise<void> {
  await runR2CredentialSessionCli(
    process.argv.slice(2),
    process.env,
    { runProcess: runBrokerProcess },
  );
  process.stdout.write("R2 credential session completed.\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
