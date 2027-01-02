import { afterEach, describe, expect, it, vi } from "vitest";
import { guestVoterId } from "../application/guest-session";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("anonymous playlist voters", () => {
  it("reads only the current playlist's UUID", () => {
    const id = crypto.randomUUID();
    vi.spyOn(document, "cookie", "get").mockReturnValue(
      "other=value; wedding-voter-party=" + id,
    );
    const set = vi
      .spyOn(document, "cookie", "set")
      .mockImplementation(() => {});
    expect(guestVoterId("party")).toBe(id);
    const other = guestVoterId("other");
    expect(other).not.toBe(id);
    expect(set).toHaveBeenCalledWith(
      "wedding-voter-other=" +
        other +
        "; Path=/wedding-planner/playlist; Secure; SameSite=Strict",
    );
  });
  it("allows an in-page identity when cookies are blocked", () => {
    vi.spyOn(document, "cookie", "get").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(guestVoterId("party")).toMatch(/^[a-f0-9-]{36}$/);
  });
});
