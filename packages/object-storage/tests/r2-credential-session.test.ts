import { describe, expect, it, vi } from "vitest";
import {
  runR2CredentialSession,
  type BrokerProcessRequest,
  type R2ParentCredentials,
} from "../src/index";
import {
  parseR2CredentialSessionArguments,
  runR2CredentialSessionCli,
} from "../src/r2-credential-session-cli";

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

  it("validates session inputs and consumer results", async () => {
    const scope = {
      bucket: "dvc",
      environmentPrefix: "AWS",
      permission: "object-read-only" as const,
    };
    const base = {
      accountId: "0123456789abcdef0123456789abcdef",
      command: "consumer",
      commandArguments: [],
      parentCredentials,
      passEnvironment: [] as string[],
      scopes: [scope],
      ttlSeconds: 900,
    };
    const run = (overrides: Partial<typeof base>) => runR2CredentialSession(
      { ...base, ...overrides },
      { fetch: vi.fn(async () => responseFor("temporary")), runProcess: vi.fn() },
    );
    await expect(run({ accountId: "bad" })).rejects.toThrow("32-character");
    await expect(run({ ttlSeconds: 0 })).rejects.toThrow("between 1 and 604800");
    await expect(run({ command: " " })).rejects.toThrow("non-empty");
    await expect(run({ scopes: [] })).rejects.toThrow("At least one");
    await expect(run({ scopes: [{ ...scope, bucket: "bad_bucket" }] }))
      .rejects.toThrow("bucket");
    await expect(run({ scopes: [{ ...scope, environmentPrefix: "bad" }] }))
      .rejects.toThrow("prefix");
    await expect(run({ passEnvironment: ["lowercase"] })).rejects.toThrow("is invalid");
    await expect(run({ passEnvironment: ["AWS_REGION"] })).rejects.toThrow("conflicts");
    await expect(runR2CredentialSession(base, {
      fetch: vi.fn(async () => responseFor("temporary")),
      runProcess: vi.fn(async () => ({ exitCode: 7, stdout: "", stderr: "" })),
    })).rejects.toThrow("exit code 7");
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

  it("rejects malformed options and scopes", () => {
    expect(() => parseR2CredentialSessionArguments([])).toThrow("consumer command");
    expect(() => parseR2CredentialSessionArguments([
      "--scope", "AWS,dvc,invalid",
      "--", "consumer",
    ])).toThrow("object-read-only");
    expect(() => parseR2CredentialSessionArguments([
      "--ttl-seconds", "900",
      "--ttl-seconds", "1800",
      "--", "consumer",
    ])).toThrow("may be passed once");
    expect(() => parseR2CredentialSessionArguments([
      "--pass-env", "--",
      "consumer",
    ])).toThrow("requires a value");
  });

  it("runs the session CLI contract", async () => {
    let request: BrokerProcessRequest | undefined;
    await runR2CredentialSessionCli([
      "--scope", "AWS,dvc,object-read-only",
      "--ttl-seconds", "900",
      "--", "consumer", "pull",
    ], {
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      CLOUDFLARE_R2_PARENT_CREDENTIALS: JSON.stringify(parentCredentials),
      MISE_ORIGINAL_CWD: "/workspace/pipeline",
    }, {
      fetch: vi.fn(async () => responseFor("temporary")),
      runProcess: vi.fn(async (value) => {
        request = value;
        return { exitCode: 0, stdout: "", stderr: "" };
      }),
    });
    expect(request).toMatchObject({
      command: "consumer",
      arguments: ["pull"],
      currentDirectory: "/workspace/pipeline",
    });
  });

  it("requires session CLI credentials", async () => {
    const arguments_ = ["--scope", "AWS,dvc,object-read-only", "--", "consumer"];
    await expect(runR2CredentialSessionCli(arguments_, {}, {
      runProcess: vi.fn(),
    })).rejects.toThrow("CLOUDFLARE_ACCOUNT_ID is required");
    await expect(runR2CredentialSessionCli(arguments_, {
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
    }, {
      runProcess: vi.fn(),
    })).rejects.toThrow("CLOUDFLARE_R2_PARENT_CREDENTIALS is required");
  });
});
