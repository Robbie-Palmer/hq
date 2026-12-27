import { describe, expect, it, vi } from "vitest";
import {
  parseR2BucketCredentials,
  runManagedR2CredentialProcess,
  type BrokerProcessRequest,
} from "../src/index";
import { parseManagedR2Arguments } from "../src/r2-managed-credential-cli";

describe("managed R2 credentials", () => {
  it("parses the versioned credential bundle", () => {
    expect(parseR2BucketCredentials(JSON.stringify({
      schemaVersion: 1,
      accountId: "0123456789abcdef0123456789abcdef",
      accessKeyId: "access",
      secretAccessKey: "secret",
    }))).toEqual({
      schemaVersion: 1,
      accountId: "0123456789abcdef0123456789abcdef",
      accessKeyId: "access",
      secretAccessKey: "secret",
    });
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
      AGE_RECIPIENT: "recipient",
      R2_BUCKET: "database-backups",
    });
    expect(request?.environment).not.toHaveProperty("CLOUDFLARE_R2_CREDENTIALS");
    expect(request?.currentDirectory).toBe("/workspace/consumer");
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
});
