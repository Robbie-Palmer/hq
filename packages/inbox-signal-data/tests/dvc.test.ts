import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { sampleStore } from "../scripts/rehearsal/dvc";

vi.mock("node:child_process", async (load) => ({
  ...(await load<typeof import("node:child_process")>()),
  execFileSync: vi.fn(),
}));

it.each(["owned", "foreign", "collision"])(
  "limits failed DVC cleanup to verified ciphertext (%s)",
  async (mode) => {
    let key = "";
    let present = mode === "collision";
    const bytes = new Uint8Array([1, 2, 3]);
    const bucket = {
      list: async ({ prefix }: { prefix: string }) => {
        if (!key) key = `${prefix}files/md5/ab/${"a".repeat(30)}`;
        return { objects: present ? [{ key }] : [], truncated: false };
      },
      get: async () => (present ? (mode === "owned" ? bytes : new Uint8Array([4])) : null),
      delete: vi.fn(async () => {
        present = false;
      }),
      put: vi.fn(),
    };
    vi.mocked(execFileSync).mockImplementation((_cmd, args) => {
      if (Array.isArray(args) && args[0] === "push") {
        present = true;
        throw new Error("ambiguous upload");
      }
      return Buffer.alloc(0);
    });
    const store = sampleStore({
      bucket,
      account: "a".repeat(32),
      accessKeyId: "fixture",
      secretAccessKey: "fixture",
    });
    await expect(store.stage(bytes)).rejects.toThrow(
      mode === "collision" ? "nonempty DVC prefix" : "ambiguous upload",
    );
    expect(execFileSync).toHaveBeenCalledWith(
      join(userInfo().homedir, ".local/bin/dvc"),
      ["init", "--no-scm"],
      expect.objectContaining({ env: expect.objectContaining({ PATH: "/usr/bin:/bin" }) }),
    );
    if (mode === "foreign") await expect(store.dispose()).rejects.toThrow("ownership");
    else await store.dispose();
    expect(bucket.delete).toHaveBeenCalledTimes(mode === "owned" ? 1 : 0);
  },
);
