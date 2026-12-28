import { safeCredentialEnvironment } from "./r2-broker-process.js";
import type {
  BrokerProcessRunner,
  R2BucketCredentials,
  R2Jurisdiction,
} from "./r2-broker-types.js";

export type ManagedR2CredentialScope = {
  bucket: string;
  credentialEnvironment: string;
  credentials: ManagedR2Credentials;
  environmentPrefix: string;
};

export type ManagedR2Credentials = Omit<
  R2BucketCredentials,
  "accountId" | "jurisdiction"
> & {
  accountId?: string;
  jurisdiction?: R2Jurisdiction;
};

const bucketPattern = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const environmentNamePattern = /^[A-Z][A-Z0-9_]*$/;
const r2Jurisdictions = new Set<R2Jurisdiction>([
  "default",
  "eu",
  "us",
  "fedramp",
  "fedramp-high",
]);
const protectedEnvironmentNames = new Set([
  "CLOUDFLARE_R2_PARENT_CREDENTIALS",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
]);

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function jurisdiction(value: unknown): R2Jurisdiction {
  if (value === undefined) return "default";
  if (typeof value === "string" && r2Jurisdictions.has(value as R2Jurisdiction)) {
    return value as R2Jurisdiction;
  }
  throw new Error("jurisdiction must be default, eu, us, fedramp, or fedramp-high");
}

export function parseR2BucketCredentials(source: string): R2BucketCredentials {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw new Error("Managed R2 credentials must be valid JSON");
  }
  if (typeof value !== "object" || value === null) {
    throw new Error("Managed R2 credentials must be an object");
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.schemaVersion !== 1) {
    throw new Error("Managed R2 credentials schemaVersion must be 1");
  }
  return {
    schemaVersion: 1,
    accountId: requiredString(candidate.accountId, "accountId"),
    jurisdiction: jurisdiction(candidate.jurisdiction),
    accessKeyId: requiredString(candidate.accessKeyId, "accessKeyId"),
    secretAccessKey: requiredString(candidate.secretAccessKey, "secretAccessKey"),
  };
}

function validateManagedScopes(
  scopes: readonly ManagedR2CredentialScope[],
  accountId: string | undefined,
  r2Jurisdiction: R2Jurisdiction,
): { credentialEnvironments: Set<string>; prefixes: Set<string> } {
  const prefixes = new Set<string>();
  const credentialEnvironments = new Set<string>();
  for (const scope of scopes) {
    if (scope.credentials.accountId !== accountId) {
      throw new Error("Managed R2 scopes must belong to the same Cloudflare account");
    }
    if ((scope.credentials.jurisdiction ?? "default") !== r2Jurisdiction) {
      throw new Error("Managed R2 scopes must belong to the same R2 jurisdiction");
    }
    if (!bucketPattern.test(scope.bucket)) {
      throw new Error(`R2 bucket '${scope.bucket}' is invalid`);
    }
    if (!environmentNamePattern.test(scope.environmentPrefix)) {
      throw new Error(`Credential environment prefix '${scope.environmentPrefix}' is invalid`);
    }
    if (!environmentNamePattern.test(scope.credentialEnvironment)) {
      throw new Error(`Credential environment '${scope.credentialEnvironment}' is invalid`);
    }
    if (prefixes.has(scope.environmentPrefix)) {
      throw new Error(`Credential environment prefix '${scope.environmentPrefix}' is duplicated`);
    }
    prefixes.add(scope.environmentPrefix);
    credentialEnvironments.add(scope.credentialEnvironment);
  }
  return { credentialEnvironments, prefixes };
}

function validatePassedEnvironment(
  names: readonly string[],
  credentialEnvironments: ReadonlySet<string>,
  prefixes: ReadonlySet<string>,
): void {
  for (const name of names) {
    if (!environmentNamePattern.test(name)) {
      throw new Error(`Passed environment variable '${name}' is invalid`);
    }
    if (protectedEnvironmentNames.has(name) || credentialEnvironments.has(name)) {
      throw new Error(`Refusing to pass protected environment variable ${name}`);
    }
    for (const prefix of prefixes) {
      if (name.startsWith(`${prefix}_`)) {
        throw new Error(`Passed environment variable ${name} conflicts with a credential scope`);
      }
    }
  }
}

export async function runManagedR2CredentialProcess(input: {
  command: string;
  commandArguments: readonly string[];
  currentDirectory?: string;
  environment?: Readonly<Record<string, string | undefined>>;
  passEnvironment: readonly string[];
  scopes: readonly ManagedR2CredentialScope[];
}, runProcess: BrokerProcessRunner): Promise<void> {
  if (input.scopes.length === 0) throw new Error("At least one R2 scope is required");
  const accountId = input.scopes[0]?.credentials.accountId;
  const r2Jurisdiction = input.scopes[0]?.credentials.jurisdiction ?? "default";
  if (accountId !== undefined && !/^[a-f0-9]{32}$/i.test(accountId)) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID must be a 32-character hexadecimal ID");
  }
  if (!input.command.trim()) throw new Error("consumer command must be a non-empty string");
  const { credentialEnvironments, prefixes } = validateManagedScopes(
    input.scopes,
    accountId,
    r2Jurisdiction,
  );
  validatePassedEnvironment(input.passEnvironment, credentialEnvironments, prefixes);
  const sourceEnvironment = input.environment ?? process.env;
  const endpoint = accountId
    ? `https://${accountId}${r2Jurisdiction === "default" ? "" : `.${r2Jurisdiction}`}.r2.cloudflarestorage.com`
    : undefined;
  const consumer = await runProcess({
    command: input.command,
    arguments: input.commandArguments,
    currentDirectory: input.currentDirectory,
    environment: safeCredentialEnvironment(
      sourceEnvironment,
      input.passEnvironment,
      endpoint,
      input.scopes.map((scope) => ({
        bucket: scope.bucket,
        environmentPrefix: scope.environmentPrefix,
        value: scope.credentials,
      })),
    ),
    inheritOutput: true,
  });
  if (consumer.exitCode !== 0) {
    throw new Error(`Managed R2 consumer failed with exit code ${consumer.exitCode}`);
  }
}
