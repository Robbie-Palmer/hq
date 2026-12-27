import { describe, expect, it, vi } from "vitest";
import {
  parseR2BucketCredentials,
  runManagedR2CredentialProcess,
  type BrokerProcessRequest,
} from "../src/index";
import {
  parseManagedR2Arguments,
  resolveManagedR2Scopes,
  runManagedR2Cli,
} from "../src/r2-managed-credential-cli";

describe("managed R2 credentials", () => {
  it("parses the versioned credential bundle", () => {
    expect(parseR2BucketCredentials(JSON.stringify({
      schemaVersion: 1,
      accountId: "0123456789abcdef0123456789abcdef",
      jurisdiction: "eu",
      accessKeyId: "access",
      secretAccessKey: "secret",
    }))).toEqual({
      schemaVersion: 1,
      accountId: "0123456789abcdef0123456789abcdef",
      jurisdiction: "eu",
      accessKeyId: "access",
      secretAccessKey: "secret",
    });
  });

  it("defaults legacy managed bundles to the default jurisdiction", () => {
    expect(parseR2BucketCredentials(JSON.stringify({
      schemaVersion: 1,
      accountId: "0123456789abcdef0123456789abcdef",
      accessKeyId: "access",
      secretAccessKey: "secret",
    })).jurisdiction).toBe("default");
  });

  it("rejects unknown jurisdictions", () => {
    expect(() => parseR2BucketCredentials(JSON.stringify({
      schemaVersion: 1,
      accountId: "0123456789abcdef0123456789abcdef",
      jurisdiction: "moon",
      accessKeyId: "access",
      secretAccessKey: "secret",
    }))).toThrow("jurisdiction must be");
  });

  it("runs a process without exposing the serialized bundle", async () => {
    let request: BrokerProcessRequest | undefined;
    await runManagedR2CredentialProcess({
      command: "consumer",
      commandArguments: ["backup"],
      currentDirectory: "/workspace/consumer",
      environment: {
        PATH: "/tools",
        AGE_RECIPIENT: "recipient",
        CLOUDFLARE_R2_CREDENTIALS: "serialized-secret",
      },
      passEnvironment: ["AGE_RECIPIENT"],
      scopes: [{
        bucket: "database-backups",
        credentialEnvironment: "CLOUDFLARE_R2_CREDENTIALS",
        environmentPrefix: "AWS",
        credentials: {
          schemaVersion: 1,
          accountId: "0123456789abcdef0123456789abcdef",
          jurisdiction: "eu",
          accessKeyId: "access",
          secretAccessKey: "secret",
        },
      }],
    }, vi.fn(async (value) => {
      request = value;
      return { exitCode: 0, stdout: "", stderr: "" };
    }));
    expect(request?.environment).toMatchObject({
      AWS_ACCESS_KEY_ID: "access",
      AWS_SECRET_ACCESS_KEY: "secret",
      AWS_ENDPOINT: "https://0123456789abcdef0123456789abcdef.eu.r2.cloudflarestorage.com",
      AGE_RECIPIENT: "recipient",
      R2_BUCKET: "database-backups",
      R2_ENDPOINT: "https://0123456789abcdef0123456789abcdef.eu.r2.cloudflarestorage.com",
    });
    expect(request?.environment).not.toHaveProperty("CLOUDFLARE_R2_CREDENTIALS");
    expect(request?.currentDirectory).toBe("/workspace/consumer");
  });

  it("runs a legacy key pair without inventing an endpoint", async () => {
    let request: BrokerProcessRequest | undefined;
    await runManagedR2CredentialProcess({
      command: "consumer",
      commandArguments: [],
      environment: { AWS_ACCESS_KEY_ID: "ambient-secret" },
      passEnvironment: [],
      scopes: [{
        bucket: "dvc",
        credentialEnvironment: "CLOUDFLARE_R2_CREDENTIALS",
        environmentPrefix: "AWS",
        credentials: {
          schemaVersion: 1,
          accessKeyId: "legacy-access",
          secretAccessKey: "legacy-secret",
        },
      }],
    }, vi.fn(async (value) => {
      request = value;
      return { exitCode: 0, stdout: "", stderr: "" };
    }));
    expect(request?.environment).toMatchObject({
      AWS_ACCESS_KEY_ID: "legacy-access",
      AWS_SECRET_ACCESS_KEY: "legacy-secret",
      R2_BUCKET: "dvc",
    });
    expect(request?.environment).not.toHaveProperty("AWS_ENDPOINT");
    expect(request?.environment).not.toHaveProperty("R2_ENDPOINT");
  });

  it("rejects passing the serialized bundle to the consumer", async () => {
    await expect(runManagedR2CredentialProcess({
      command: "consumer",
      commandArguments: [],
      passEnvironment: ["CLOUDFLARE_R2_CREDENTIALS"],
      scopes: [{
        bucket: "dvc",
        credentialEnvironment: "CLOUDFLARE_R2_CREDENTIALS",
        environmentPrefix: "AWS",
        credentials: {
          schemaVersion: 1,
          accountId: "0123456789abcdef0123456789abcdef",
          accessKeyId: "access",
          secretAccessKey: "secret",
        },
      }],
    }, vi.fn())).rejects.toThrow("Refusing to pass protected");
  });

  it("validates managed scopes and consumer results", async () => {
    const credentials = {
      schemaVersion: 1 as const,
      accountId: "0123456789abcdef0123456789abcdef",
      accessKeyId: "access",
      secretAccessKey: "secret",
    };
    const scope = {
      bucket: "dvc",
      credentialEnvironment: "CLOUDFLARE_R2_CREDENTIALS",
      environmentPrefix: "AWS",
      credentials,
    };
    const run = (overrides: Partial<Parameters<typeof runManagedR2CredentialProcess>[0]>) =>
      runManagedR2CredentialProcess({
        command: "consumer",
        commandArguments: [],
        passEnvironment: [],
        scopes: [scope],
        ...overrides,
      }, vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" })));

    await expect(run({ scopes: [] })).rejects.toThrow("At least one");
    await expect(run({ command: " " })).rejects.toThrow("non-empty");
    await expect(run({ scopes: [{ ...scope, credentials: { ...credentials, accountId: "bad" } }] }))
      .rejects.toThrow("32-character");
    await expect(run({ scopes: [scope, {
      ...scope,
      bucket: "other",
      environmentPrefix: "OTHER",
      credentials: { ...credentials, accountId: "fedcba9876543210fedcba9876543210" },
    }] })).rejects.toThrow("same Cloudflare account");
    await expect(run({ scopes: [scope, {
      ...scope,
      bucket: "other",
      environmentPrefix: "OTHER",
      credentials: { ...credentials, jurisdiction: "eu" },
    }] })).rejects.toThrow("same R2 jurisdiction");
    await expect(run({ passEnvironment: ["AWS_REGION"] }))
      .rejects.toThrow("conflicts with a credential scope");
    await expect(run({ passEnvironment: ["lowercase"] }))
      .rejects.toThrow("is invalid");
    await expect(runManagedR2CredentialProcess({
      command: "consumer",
      commandArguments: [],
      passEnvironment: [],
      scopes: [scope],
    }, vi.fn(async () => ({ exitCode: 9, stdout: "", stderr: "" }))))
      .rejects.toThrow("exit code 9");
  });

  it("parses the CLI contract", () => {
    expect(parseManagedR2Arguments([
      "--scope", "AWS,CLOUDFLARE_R2_CREDENTIALS,dvc",
      "--pass-env", "GH_TOKEN",
      "--", "mise", "//ml-pipelines:dvc", "--", "pull",
    ])).toEqual({
      command: "mise",
      commandArguments: ["//ml-pipelines:dvc", "--", "pull"],
      passEnvironment: ["GH_TOKEN"],
      scopes: [{
        bucket: "dvc",
        credentialEnvironment: "CLOUDFLARE_R2_CREDENTIALS",
        environmentPrefix: "AWS",
      }],
    });
  });

  it("resolves managed bundles and legacy key pairs", () => {
    const parsed = parseManagedR2Arguments([
      "--scope", "AWS,CLOUDFLARE_R2_CREDENTIALS,dvc",
      "--", "consumer",
    ]);
    expect(resolveManagedR2Scopes(parsed, {
      AWS_ACCESS_KEY_ID: "legacy-access",
      AWS_SECRET_ACCESS_KEY: "legacy-secret",
    })[0]?.credentials).toEqual({
      schemaVersion: 1,
      accountId: undefined,
      accessKeyId: "legacy-access",
      secretAccessKey: "legacy-secret",
    });
    expect(resolveManagedR2Scopes(parsed, {
      CLOUDFLARE_R2_CREDENTIALS: JSON.stringify({
        schemaVersion: 1,
        accountId: "0123456789abcdef0123456789abcdef",
        accessKeyId: "managed-access",
        secretAccessKey: "managed-secret",
      }),
    })[0]?.credentials.accessKeyId).toBe("managed-access");
  });

  it("runs the managed CLI contract", async () => {
    let request: BrokerProcessRequest | undefined;
    await runManagedR2Cli([
      "--scope", "AWS,CLOUDFLARE_R2_CREDENTIALS,dvc",
      "--", "consumer", "pull",
    ], {
      AWS_ACCESS_KEY_ID: "legacy-access",
      AWS_SECRET_ACCESS_KEY: "legacy-secret",
      MISE_ORIGINAL_CWD: "/workspace/pipeline",
    }, vi.fn(async (value) => {
      request = value;
      return { exitCode: 0, stdout: "", stderr: "" };
    }));
    expect(request).toMatchObject({
      command: "consumer",
      arguments: ["pull"],
      currentDirectory: "/workspace/pipeline",
    });
  });

  it("rejects incomplete CLI inputs", () => {
    expect(() => parseManagedR2Arguments([])).toThrow("consumer command");
    expect(() => parseManagedR2Arguments([
      "--scope", "AWS,CLOUDFLARE_R2_CREDENTIALS,dvc,extra",
      "--", "consumer",
    ])).toThrow("ENV_PREFIX,CREDENTIAL_ENV,BUCKET");
    const parsed = parseManagedR2Arguments([
      "--scope", "AWS,CLOUDFLARE_R2_CREDENTIALS,dvc",
      "--", "consumer",
    ]);
    expect(() => resolveManagedR2Scopes(parsed, {})).toThrow("legacy AWS key pair");
  });
});
