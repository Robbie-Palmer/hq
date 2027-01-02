import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { launch, importChild } from "../scripts/private/mac-import";
import { endpoint, now } from "../scripts/private/protocol";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  stat: vi.fn(),
  read: vi.fn(),
  close: vi.fn(),
  pin: vi.fn(),
  bridge: vi.fn(),
  sync: vi.fn(),
}));
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  openSync: mocks.open,
  fstatSync: mocks.stat,
  readFileSync: mocks.read,
  closeSync: mocks.close,
}));
vi.mock("../scripts/production/mac-bridge", () => ({ macCertificate: mocks.pin }));
vi.mock("../scripts/production/mac-status", () => ({ withBridge: mocks.bridge }));
vi.mock("../scripts/private/adapter", () => ({ sync: mocks.sync }));
const platform = process.platform;
const key = { kty: "EC", crv: "P-256", x: "A".repeat(43), y: "B".repeat(43) };
const scope = {
  account: crypto.randomUUID(),
  adapter: crypto.randomUUID(),
  owner: crypto.randomUUID(),
  ownerKey: key,
  adapterKey: { ...key, x: "C".repeat(43) },
  mailbox: "a".repeat(64),
  revision: 1,
  after: 0,
  uids: [7],
  uidValidity: 37,
  importUntil: now() + 3600,
};
const file = { uid: process.getuid?.(), nlink: 1, mode: 0o600, size: 1000, isFile: () => true };
beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(process, "platform", { value: "darwin" });
  mocks.stat.mockReturnValue(file);
  mocks.read.mockReturnValue(JSON.stringify(scope));
});
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform });
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("requires the explicit import argument, a current batch and signed Bridge before vault access", async () => {
  for (const args of [[], ["--live-status"], ["--import-approved", "extra"]])
    expect(await launch(args)).toBe(false);
  expect(mocks.open).not.toHaveBeenCalled();
  const args = ["--import-approved"];
  for (const change of [{ uids: [] }, { importUntil: 0 }]) {
    mocks.read.mockReturnValueOnce(JSON.stringify({ ...scope, ...change }));
    expect(await launch(args)).toBe(false);
  }
  expect(mocks.pin).not.toHaveBeenCalled();
  mocks.pin.mockRejectedValueOnce(Error("untrusted"));
  await expect(launch(args)).rejects.toThrow("untrusted");
  expect(mocks.bridge).not.toHaveBeenCalled();
  const pin = Buffer.from("fixture");
  mocks.pin.mockResolvedValueOnce(pin);
  mocks.bridge.mockReturnValue(true);
  expect(await launch(args)).toBe(true);
  expect(mocks.bridge).toHaveBeenCalledWith(pin, true);
});
it.each([{ mode: 0o644 }, { uid: -1 }, { nlink: 2 }, { size: 8193 }, { isFile: () => false }])(
  "closes an unsafe policy file before authentication",
  async (change) => {
    mocks.stat.mockReturnValueOnce({ ...file, ...change });
    await expect(launch(["--import-approved"])).rejects.toThrow();
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.pin).not.toHaveBeenCalled();
  },
);
it("clears credentials before sync and refuses redirects", async () => {
  const send = vi.fn();
  vi.stubGlobal("fetch", send);
  const names = ["IMPORT_KEY", "BRIDGE_USER", "BRIDGE_PASS", "BRIDGE_CERT"];
  for (const name of names) vi.stubEnv(name, name === "IMPORT_KEY" ? "{}" : "fixture");
  mocks.sync.mockImplementation(async (_source, _policy, _key, upload) => {
    expect(names.slice(0, 3).every((name) => !(name in process.env))).toBe(true);
    await upload(new Request(endpoint));
  });
  await importChild();
  expect(send).toHaveBeenCalledWith(
    expect.any(Request),
    expect.objectContaining({ redirect: "error" }),
  );
});
