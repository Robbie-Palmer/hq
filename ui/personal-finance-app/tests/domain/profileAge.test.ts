import { expect, it } from "vitest";
import type { Household } from "../../domain/household";
import { agesAtFi, validBirthMonth } from "../../domain/profileAge";

const home: Household = {
  id: "house",
  activeScope: { kind: "household" },
  members: [
    { id: "a", displayName: "Alex", birthMonth: "1990-02" },
    { id: "b", displayName: "Sam", birthMonth: "1992-01" },
    { id: "c", displayName: "Unknown" },
  ],
};
it.each([
  ["a", "age 49"],
  ["b", "age 48"],
  ["c", ""],
])("shows only the selected person's age for %s", (memberId, expected) => {
  expect(
    agesAtFi(
      { ...home, activeScope: { kind: "member", memberId } },
      "2040-01-15",
    ),
  ).toBe(expected);
});
it("names the known ages in household view", () =>
  expect(agesAtFi(home, "2040-01-15")).toBe("Alex age 49 · Sam age 48"));

it("shows a single age for a sole member and omits unknown projections", () => {
  expect(
    agesAtFi({ ...home, members: home.members.slice(0, 1) }, "2040-02-01"),
  ).toBe("age 50");
  expect(agesAtFi(undefined, "2040-02-01")).toBe("");
  expect(agesAtFi(home, "1980-12-01")).toBe("");
  expect(agesAtFi(home, "2125-02-01")).toBe("");
});

it.each([
  ["1906-05", false],
  ["1906-06", true],
  ["2026-06", true],
  ["2026-07", false],
  ["2025-13", false],
  ["1999-00", false],
  ["1999-01-01", false],
  [null, true],
])("validates birth month %s against the local calendar", (value, expected) => {
  expect(validBirthMonth(value, "2026-06-01")).toBe(expected);
});
