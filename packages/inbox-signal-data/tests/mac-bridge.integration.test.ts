import { expect, it, vi } from "vitest";
import { peerProcess } from "../scripts/production/mac-bridge";
import { runMac, uniqueLogin } from "../scripts/production/mac-status";
import { exercise } from "./imap-fixture";

it("requires explicit live status opt-in and a verified certificate before resolving the login", async () => {
  const cert = vi.fn(async () => Buffer.from("synthetic"));
  const login = vi.fn(() => true);
  for (const args of [[], ["--help"], ["--status-child"], ["--live-status", "--host"]])
    expect(await runMac(args, cert, login)).toBe(false);
  expect(cert).not.toHaveBeenCalled();
  expect(await runMac(["--preflight"], cert, login)).toBe(true);
  expect(
    await runMac(
      ["--live-status"],
      async () => {
        throw Error("certificate");
      },
      login,
    ),
  ).toBe(false);
  expect(login).not.toHaveBeenCalled();
  expect(await runMac(["--live-status"], cert, login)).toBe(true);
  expect(login).toHaveBeenCalledOnce();
});
it("requires exactly one named Mac login", () => {
  const item = { title: "Proton Mail Bridge Mac" };
  expect(uniqueLogin({ items: [item] })).toBe(true);
  for (const items of [
    [],
    [{}],
    [{ title: "Canary" }],
    [item, item],
    [item, { title: item.title.toLowerCase() }],
  ])
    expect(uniqueLogin({ items })).toBe(false);
});
it("finds only the same user's exact reverse TCP connection", () => {
  const client = "p31\nu501\nf2\nn127.0.0.1:60341->127.0.0.1:1143\n";
  const peer = "p59\nu501\nf1\nn127.0.0.1:1143->127.0.0.1:60341\n";
  expect(peerProcess(client + peer, 31, 501)).toBe("59");
  for (const other of ["", peer + peer, peer.replace("501", "502"), peer.replace("60341", "60342")])
    expect(() => peerProcess(client + other, 31, 501)).toThrow();
});
it.each(["ok", "invalidStatus", "untrusted", "downgrade", "login"])(
  "uses only encrypted aggregate status (%s)",
  async (problem) => {
    const result = await exercise(problem, true);
    expect(result.unsafe).toBe(false);
    expect(result.accepted).toBe(problem === "ok");
    expect(result.verbs.filter((verb) => verb === "STATUS")).toHaveLength(
      ["ok", "invalidStatus"].includes(problem) ? 1 : 0,
    );
    if (["untrusted", "downgrade"].includes(problem)) expect(result.verbs).not.toContain("LOGIN");
    expect(
      result.verbs.every((verb) =>
        ["CAPABILITY", "STARTTLS", "LOGIN", "LIST", "LSUB", "STATUS", "LOGOUT"].includes(verb),
      ),
    ).toBe(true);
  },
);
