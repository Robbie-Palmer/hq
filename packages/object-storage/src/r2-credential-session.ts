import { safeCredentialEnvironment } from "./r2-broker-process.js";
import type {
  BrokerProcessRunner,
  R2CredentialSessionInput,
} from "./r2-broker-types.js";
import { CloudflareR2AdminClient } from "./r2-cloudflare-admin.js";

const accountIdPattern = /^[a-f0-9]{32}$/i;
const bucketPattern = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const environmentNamePattern = /^[A-Z][A-Z0-9_]*$/;
const environmentPrefixPattern = /^[A-Z][A-Z0-9_]*$/;
const temporaryCredentialTtlMaximum = 604_800;
const protectedEnvironmentNames = new Set([
  "CLOUDFLARE_R2_PARENT_CREDENTIALS",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
]);

function validateScopes(input: R2CredentialSessionInput): Set<string> {
  const prefixes = new Set<string>();
  for (const scope of input.scopes) {
    if (!bucketPattern.test(scope.bucket)) {
      throw new Error(`R2 bucket '${scope.bucket}' is invalid`);
    }
    if (!environmentPrefixPattern.test(scope.environmentPrefix)) {
      throw new Error(`Credential environment prefix '${scope.environmentPrefix}' is invalid`);
    }
    if (prefixes.has(scope.environmentPrefix)) {
      throw new Error(`Credential environment prefix '${scope.environmentPrefix}' is duplicated`);
    }
    prefixes.add(scope.environmentPrefix);
  }
  return prefixes;
}

function validatePassedEnvironment(
  names: readonly string[],
  prefixes: ReadonlySet<string>,
): void {
  for (const name of names) {
    if (!environmentNamePattern.test(name)) {
      throw new Error(`Passed environment variable '${name}' is invalid`);
    }
    if (protectedEnvironmentNames.has(name)) {
      throw new Error(`Refusing to pass protected environment variable ${name}`);
    }
    for (const prefix of prefixes) {
      if (name.startsWith(`${prefix}_`)) {
        throw new Error(`Passed environment variable ${name} conflicts with credential ${prefix}`);
      }
    }
  }
}

function validateSessionInput(input: R2CredentialSessionInput): void {
  if (!accountIdPattern.test(input.accountId)) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID must be a 32-character hexadecimal ID");
  }
  if (
    !Number.isSafeInteger(input.ttlSeconds) ||
    input.ttlSeconds < 1 ||
    input.ttlSeconds > temporaryCredentialTtlMaximum
  ) {
    throw new Error("Temporary credential TTL must be between 1 and 604800 seconds");
  }
  if (!input.command.trim()) throw new Error("consumer command must be a non-empty string");
  if (input.scopes.length === 0) throw new Error("At least one R2 scope is required");
  validatePassedEnvironment(input.passEnvironment, validateScopes(input));
}

export async function runR2CredentialSession(
  input: R2CredentialSessionInput,
  dependencies: { fetch?: typeof fetch; runProcess: BrokerProcessRunner },
): Promise<void> {
  validateSessionInput(input);
  const sourceEnvironment = input.environment ?? process.env;
  const client = new CloudflareR2AdminClient(
    input.accountId,
    input.parentCredentials.apiToken,
    dependencies.fetch ?? globalThis.fetch,
  );
  const credentials = [];
  for (const scope of input.scopes) {
    credentials.push({
      bucket: scope.bucket,
      environmentPrefix: scope.environmentPrefix,
      value: await client.createTemporaryCredentials(
        scope.bucket,
        input.parentCredentials.accessKeyId,
        input.ttlSeconds,
        scope.permission,
      ),
    });
  }
  const endpoint = `https://${input.accountId}.r2.cloudflarestorage.com`;
  const consumer = await dependencies.runProcess({
    command: input.command,
    arguments: input.commandArguments,
    currentDirectory: input.currentDirectory,
    environment: safeCredentialEnvironment(
      sourceEnvironment,
      input.passEnvironment,
      endpoint,
      credentials,
    ),
    inheritOutput: true,
  });
  if (consumer.exitCode !== 0) {
    throw new Error(`R2 credential session consumer failed with exit code ${consumer.exitCode}`);
  }
}
