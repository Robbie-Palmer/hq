import { describe, expect, it, vi } from "vitest";
import {
  runR2CredentialSession,
  type BrokerProcessRequest,
  type R2ParentCredentials,
} from "../src/index";
import { parseR2CredentialSessionArguments } from "../src/r2-credential-session-cli";

const parentCredentials: R2ParentCredentials = {
  schemaVersion: 1,
  apiToken: "parent-api-token",
  accessKeyId: "parent-access-key",
  secretAccessKey: "parent-secret-key",
};

function responseFor(accessKeyId: string): Response {
  return new Response(JSON.stringify({
    success: true,
    result: {
      accessKeyId,
      secretAccessKey: `${accessKeyId}-secret`,
      sessionToken: `${accessKeyId}-session`,
    },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
}

describe("R2 credential session", () => {
  it("issues named scopes and exposes only allowed consumer environment", async () => {
    const bodies: unknown[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      return responseFor(String(body.bucket));
    });
    let consumer: BrokerProcessRequest | undefined;
    await runR2CredentialSession({
      accountId: "0123456789abcdef0123456789abcdef",
      command: "consumer",
      commandArguments: ["publish"],
      currentDirectory: "/workspace/consumer",
      parentCredentials,
      passEnvironment: ["PUBLIC_INPUT"],
      scopes: [
        { bucket: "raw-bucket", environmentPrefix: "RAW_R2", permission: "object-read-only" },
        { bucket: "model-bucket", environmentPrefix: "MODEL_R2", permission: "object-read-write" },
      ],
      ttlSeconds: 900,
      environment: {
        PATH: "/tools",
        PUBLIC_INPUT: "visible",
        PRIVATE_INPUT: "hidden",
        CLOUDFLARE_R2_PARENT_CREDENTIALS: "never-pass",
      },
    }, {
      fetch,
      runProcess: vi.fn(async (request) => {
        consumer = request;
        return { exitCode: 0, stdout: "", stderr: "" };
      }),
    });

    expect(bodies).toEqual([
      { bucket: "raw-bucket", parentAccessKeyId: "parent-access-key", permission: "object-read-only", ttlSeconds: 900 },
      { bucket: "model-bucket", parentAccessKeyId: "parent-access-key", permission: "object-read-write", ttlSeconds: 900 },
    ]);
    expect(consumer?.environment).toMatchObject({
      PATH: "/tools",
      PUBLIC_INPUT: "visible",
      RAW_R2_ACCESS_KEY_ID: "raw-bucket",
      RAW_R2_SESSION_TOKEN: "raw-bucket-session",
      RAW_R2_BUCKET: "raw-bucket",
      MODEL_R2_ACCESS_KEY_ID: "model-bucket",
      MODEL_R2_SESSION_TOKEN: "model-bucket-session",
      MODEL_R2_BUCKET: "model-bucket",
    });
    expect(consumer?.environment).not.toHaveProperty("PRIVATE_INPUT");
    expect(consumer?.environment).not.toHaveProperty("CLOUDFLARE_R2_PARENT_CREDENTIALS");
    expect(consumer?.currentDirectory).toBe("/workspace/consumer");
  });

  it("maps a single AWS scope to standard R2 process variables", async () => {
    let consumer: BrokerProcessRequest | undefined;
    await runR2CredentialSession({
      accountId: "0123456789abcdef0123456789abcdef",
      command: "consumer",
      commandArguments: [],
      parentCredentials,
      passEnvironment: [],
      scopes: [{ bucket: "dvc", environmentPrefix: "AWS", permission: "object-read-write" }],
      ttlSeconds: 1800,
    }, {
      fetch: vi.fn(async () => responseFor("temporary")),
      runProcess: vi.fn(async (request) => {
        consumer = request;
        return { exitCode: 0, stdout: "", stderr: "" };
      }),
    });
    expect(consumer?.environment).toMatchObject({
      AWS_ACCESS_KEY_ID: "temporary",
      AWS_SECRET_ACCESS_KEY: "temporary-secret",
      AWS_SESSION_TOKEN: "temporary-session",
      AWS_DEFAULT_REGION: "auto",
      R2_BUCKET: "dvc",
    });
  });

  it("rejects parent passthrough and duplicate credential prefixes", async () => {
    const base = {
      accountId: "0123456789abcdef0123456789abcdef",
      command: "consumer",
      commandArguments: [],
      parentCredentials,
      ttlSeconds: 1800,
    };
    await expect(runR2CredentialSession({
      ...base,
      passEnvironment: ["CLOUDFLARE_R2_PARENT_CREDENTIALS"],
      scopes: [{ bucket: "dvc", environmentPrefix: "AWS", permission: "object-read-write" }],
    }, { fetch, runProcess: vi.fn() })).rejects.toThrow("Refusing to pass protected");
    await expect(runR2CredentialSession({
      ...base,
      passEnvironment: [],
      scopes: [
        { bucket: "first", environmentPrefix: "AWS", permission: "object-read-only" },
        { bucket: "second", environmentPrefix: "AWS", permission: "object-read-write" },
      ],
    }, { fetch, runProcess: vi.fn() })).rejects.toThrow("duplicated");
  });
});

describe("R2 credential session CLI", () => {
  it("parses scopes, passthrough, TTL, and command", () => {
    expect(parseR2CredentialSessionArguments([
      "--scope", "RAW_R2,raw-bucket,object-read-only",
      "--scope", "MODEL_R2,model-bucket,object-read-write",
      "--pass-env", "CLOUDFLARE_ACCOUNT_ID",
      "--ttl-seconds", "900",
      "--", "consumer", "publish",
    ])).toEqual({
      command: "consumer",
      commandArguments: ["publish"],
      passEnvironment: ["CLOUDFLARE_ACCOUNT_ID"],
      scopes: [
        { bucket: "raw-bucket", environmentPrefix: "RAW_R2", permission: "object-read-only" },
        { bucket: "model-bucket", environmentPrefix: "MODEL_R2", permission: "object-read-write" },
      ],
      ttlSeconds: 900,
    });
  });
});
