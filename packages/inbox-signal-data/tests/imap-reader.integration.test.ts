import { expect, it } from "vitest";
import { exercise } from "./imap-fixture";

it("reads exact MIME bytes by UID over loopback STARTTLS without marking seen", async () => {
  const result = await exercise("ok");
  expect(result.unsafe).toBe(false);
  expect(result.verbs).toEqual(expect.arrayContaining(["STARTTLS", "LOGIN", "EXAMINE", "UID"]));
  expect(result.exact).toBe(true);
});
it.each(["untrusted", "downgrade", "login", "writable", "reset", "wrongUid", "size"])(
  "fails closed for %s",
  async (problem) => {
    const result = await exercise(problem);
    expect(result.unsafe).toBe(false);
    expect(result.accepted).toBe(false);
    if (problem === "downgrade" || problem === "untrusted")
      expect(result.verbs).not.toContain("LOGIN");
    if (!["wrongUid", "size"].includes(problem)) expect(result.verbs).not.toContain("UID");
    else expect(result.verbs).toContain("UID");
  },
);
