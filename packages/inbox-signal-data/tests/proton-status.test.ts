import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { protonStatus, statusArguments } from "../../../homelab/hosts/vector-development/scripts/inbox-signal-status";
import { runStatus } from "../scripts/proton-status";

const optIn = ["--live-status"];
const request = Buffer.from("INBOX-COUNTS/1\n");
function vector() {
  return {
    hostname: () => "vector-development",
    userInfo: () => ({ username: "robbie", uid: 1000 }),
    readStatus: vi.fn(async () => "* STATUS INBOX (MESSAGES 7 UNSEEN 2)\r\n"),
  };
}

describe("Proton status", () => {
  it("requires a single explicit opt-in before inspecting the host", async () => {
    const query = vi.fn();
    for (const args of [[], ["--live"], [...optIn, "--host", "example.invalid"]]) {
      expect(await runStatus(args, query)).toEqual({ error: "live_status_opt_in_required" });
    }
    expect(query).not.toHaveBeenCalled();
    query.mockRejectedValueOnce(new Error("sensitive"));
    expect(await runStatus(optIn, query)).toEqual({ error: "bridge_status_unavailable" });
    expect(query).toHaveBeenCalledWith("/run/vector-inbox-signal/status.sock");
  });

  it("rejects any other operation and trailing bytes before accessing the host", async () => {
    const system = vector();
    for (const value of ["", "INBOX-COUNTS/1", "LOGIN", "INBOX-COUNTS/1\nFETCH", "INBOX-COUNTS/1\n\0"]) {
      expect(await protonStatus(Buffer.from(value), system)).toBe("ERR\n");
    }
    expect(system.readStatus).not.toHaveBeenCalled();
  });

  it("rejects the pod, other users and root before reading credentials", async () => {
    for (const override of [
      { hostname: () => "pod" },
      { userInfo: () => ({ username: "agent", uid: 1000 }) },
      { userInfo: () => ({ username: "robbie", uid: 0 }) },
    ]) {
      const system = { ...vector(), ...override };
      expect(await protonStatus(request, system)).toBe("ERR\n");
      expect(system.readStatus).not.toHaveBeenCalled();
    }
  });

  it("returns only aggregate counts, including for an empty mailbox", async () => {
    const system = vector();
    expect(await protonStatus(request, system)).toBe("OK 7 2\n");
    system.readStatus.mockResolvedValue('* STATUS "INBOX" (unseen 0 messages 0)');
    expect(await protonStatus(request, system)).toBe("OK 0 0\n");
  });

  it("suppresses transport errors and malformed or unsolicited server data", async () => {
    const system = vector();
    const failure = "ERR\n";
    system.readStatus.mockRejectedValueOnce(new Error("synthetic-private-marker"));
    expect(await protonStatus(request, system)).toEqual(failure);
    for (const response of [
      "",
      "* STATUS INBOX (MESSAGES 1 UNSEEN 0)\r\nsynthetic-private-marker",
      "* STATUS INBOX (MESSAGES 0 UNSEEN 1)",
      "* STATUS INBOX (MESSAGES 4294967296 UNSEEN 0)",
      "* STATUS INBOX (MESSAGES 1 messages 0)",
      "* STATUS INBOX (MESSAGES -1 UNSEEN 0)",
      "* STATUS other (MESSAGES 1 UNSEEN 0)",
    ]) {
      system.readStatus.mockResolvedValueOnce(response);
      expect(await protonStatus(request, system)).toEqual(failure);
    }
  });
});

describe("Bridge runtime files", () => {
  const uid = userInfo().uid;
  let directory: string;
  afterEach(() => {
    chmodSync(directory, 0o700);
    rmSync(directory, { recursive: true, force: true });
  });

  it("requires read-only service credentials with the expected owner", () => {
    directory = mkdtempSync(join(tmpdir(), "bridge-files-"));
    const netrc = join(directory, "bridge.netrc");
    const pem = join(directory, "bridge.pem");
    writeFileSync(netrc, "fixture", { mode: 0o600 });
    writeFileSync(pem, "fixture", { mode: 0o600 });
    chmodSync(directory, 0o550);
    expect(() => statusArguments(directory, uid + 1)).toThrow("Invalid Bridge directory");
    chmodSync(directory, 0o755);
    expect(() => statusArguments(directory, uid)).toThrow("Invalid Bridge directory");
    chmodSync(directory, 0o550);
    chmodSync(netrc, 0o444);
    expect(() => statusArguments(directory, uid)).toThrow("Invalid Bridge file");
    chmodSync(netrc, 0o440);
    chmodSync(directory, 0o700);
    rmSync(pem);
    symlinkSync(netrc, pem);
    chmodSync(directory, 0o550);
    expect(() => statusArguments(directory, uid)).toThrow("Invalid Bridge file");
  });
});
