import { describe, expect, it } from "vitest";
import {
  HouseholdRelationshipSchema, projectedRelationship, SetHouseholdRelationshipSchema,
} from "../src/householdRelationships";

const couple = {memberId:"a",otherMemberId:"b",kind:"cohabiting"} as const;

describe("planned changes to a couple's status", () => {
  it.each([
    ["2030-06","2030-05-31","cohabiting"],
    ["2030-06","2030-06-30",undefined],
    ["2030-06","2030-07-01","married"],
    ["2030-04-06","2030-04-05","cohabiting"],
    ["2030-04-06","2030-04-06","married"],
  ])("resolves %s on %s without changing current status", (when, on, expected) => {
    const input = HouseholdRelationshipSchema.parse({...couple,plannedChange:{kind:"married",when}});
    expect(projectedRelationship(input,on)).toBe(expected);
    expect(input.kind).toBe("cohabiting");
  });

  it.each([
    ["married","2030-02-29"], ["married","2030-13"], ["married",""], ["cohabiting","2030-01"],
  ])("rejects a change to %s in %s", (kind, when) => {
    expect(SetHouseholdRelationshipSchema.safeParse({...couple, plannedChange:{kind,when}}).success).toBe(false);
  });
});
