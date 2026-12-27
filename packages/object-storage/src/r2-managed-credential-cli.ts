#!/usr/bin/env node

import { pathToFileURL } from "node:url";
import { runBrokerProcess } from "./r2-temporary-credential-cli.js";
import { repeatedOption, splitConsumerArguments } from "./r2-cli-options.js";
import type { BrokerProcessRunner } from "./r2-broker-types.js";
import {
  parseR2BucketCredentials,
  runManagedR2CredentialProcess,
  type ManagedR2Credentials,
  type ManagedR2CredentialScope,
} from "./r2-managed-credential.js";

type ParsedManagedScope = {
  bucket: string;
  credentialEnvironment: string;
  environmentPrefix: string;
};

function parseScope(source: string): ParsedManagedScope {
  const [environmentPrefix, credentialEnvironment, bucket, ...extra] = source.split(",");
  if (!environmentPrefix || !credentialEnvironment || !bucket || extra.length > 0) {
    throw new Error("--scope must be ENV_PREFIX,CREDENTIAL_ENV,BUCKET");
  }
  return { bucket, credentialEnvironment, environmentPrefix };
}

export function parseManagedR2Arguments(arguments_: readonly string[]) {
  const { command, options } = splitConsumerArguments(
    arguments_,
    "Managed credential process requires a consumer command after --",
  );
  return {
    command: command[0] ?? "",
    commandArguments: command.slice(1),
    passEnvironment: repeatedOption(options, "--pass-env"),
    scopes: repeatedOption(options, "--scope").map(parseScope),
  };
}

export function resolveManagedR2Scopes(
  parsed: ReturnType<typeof parseManagedR2Arguments>,
  environment: Readonly<Record<string, string | undefined>>,
): ManagedR2CredentialScope[] {
  return parsed.scopes.map((scope) => {
    const source = environment[scope.credentialEnvironment];
    let credentials: ManagedR2Credentials;
    if (source) {
      credentials = parseR2BucketCredentials(source);
    } else {
      const accessKeyId = environment[`${scope.environmentPrefix}_ACCESS_KEY_ID`];
      const secretAccessKey = environment[`${scope.environmentPrefix}_SECRET_ACCESS_KEY`];
      if (!accessKeyId || !secretAccessKey) {
        throw new Error(
          `${scope.credentialEnvironment} or legacy ${scope.environmentPrefix} key pair is required`,
        );
      }
      credentials = {
        schemaVersion: 1,
        accountId: environment.CLOUDFLARE_ACCOUNT_ID || undefined,
        accessKeyId,
        secretAccessKey,
      };
    }
    return { ...scope, credentials };
  });
}

export async function runManagedR2Cli(
  arguments_: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  runProcess: BrokerProcessRunner,
): Promise<void> {
  const parsed = parseManagedR2Arguments(arguments_);
  const scopes = resolveManagedR2Scopes(parsed, environment);
  await runManagedR2CredentialProcess({
    command: parsed.command,
    commandArguments: parsed.commandArguments,
    currentDirectory: environment.MISE_ORIGINAL_CWD ?? process.cwd(),
    environment,
    passEnvironment: parsed.passEnvironment,
    scopes,
  }, runProcess);
}

async function main(): Promise<void> {
  await runManagedR2Cli(process.argv.slice(2), process.env, runBrokerProcess);
  process.stdout.write("Managed R2 consumer completed.\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
