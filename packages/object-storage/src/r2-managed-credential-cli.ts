#!/usr/bin/env node

import { pathToFileURL } from "node:url";
import { runBrokerProcess } from "./r2-temporary-credential-cli.js";
import {
  parseR2BucketCredentials,
  runManagedR2CredentialProcess,
  type ManagedR2CredentialScope,
} from "./r2-managed-credential.js";
import type { R2BucketCredentials } from "./r2-broker-types.js";

type ParsedManagedScope = {
  bucket: string;
  credentialEnvironment: string;
  environmentPrefix: string;
};

function repeatedOption(arguments_: readonly string[], name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    if (arguments_[index] !== name) continue;
    const value = arguments_[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
    values.push(value);
    index += 1;
  }
  return values;
}

function parseScope(source: string): ParsedManagedScope {
  const [environmentPrefix, credentialEnvironment, bucket, ...extra] = source.split(",");
  if (!environmentPrefix || !credentialEnvironment || !bucket || extra.length > 0) {
    throw new Error("--scope must be ENV_PREFIX,CREDENTIAL_ENV,BUCKET");
  }
  return { bucket, credentialEnvironment, environmentPrefix };
}

export function parseManagedR2Arguments(arguments_: readonly string[]) {
  const separator = arguments_.indexOf("--");
  if (separator < 0 || !arguments_[separator + 1]) {
    throw new Error("Managed credential process requires a consumer command after --");
  }
  const options = arguments_.slice(0, separator);
  const command = arguments_.slice(separator + 1);
  return {
    command: command[0] ?? "",
    commandArguments: command.slice(1),
    passEnvironment: repeatedOption(options, "--pass-env"),
    scopes: repeatedOption(options, "--scope").map(parseScope),
  };
}

async function main(): Promise<void> {
  const parsed = parseManagedR2Arguments(process.argv.slice(2));
  const scopes: ManagedR2CredentialScope[] = parsed.scopes.map((scope) => {
    const source = process.env[scope.credentialEnvironment];
    let credentials: R2BucketCredentials;
    if (source) {
      credentials = parseR2BucketCredentials(source);
    } else {
      const accessKeyId = process.env[`${scope.environmentPrefix}_ACCESS_KEY_ID`];
      const secretAccessKey =
        process.env[`${scope.environmentPrefix}_SECRET_ACCESS_KEY`];
      if (!accessKeyId || !secretAccessKey) {
        throw new Error(
          `${scope.credentialEnvironment} or legacy ${scope.environmentPrefix} key pair is required`,
        );
      }
      const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
      if (!accountId) {
        throw new Error("CLOUDFLARE_ACCOUNT_ID is required with legacy R2 key pairs");
      }
      credentials = { schemaVersion: 1, accountId, accessKeyId, secretAccessKey };
    }
    return {
      bucket: scope.bucket,
      credentialEnvironment: scope.credentialEnvironment,
      credentials,
      environmentPrefix: scope.environmentPrefix,
    };
  });
  await runManagedR2CredentialProcess({
    command: parsed.command,
    commandArguments: parsed.commandArguments,
    currentDirectory: process.env.MISE_ORIGINAL_CWD ?? process.cwd(),
    environment: process.env,
    passEnvironment: parsed.passEnvironment,
    scopes,
  }, runBrokerProcess);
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
