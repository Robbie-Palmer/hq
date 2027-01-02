import { expect, it } from "vitest";
import { multipart, policy, policyState } from "../scripts/production/policy";

it("locks only raw and retained objects for seven days", () => {
  expect(policy.lock.map((r) => r.prefix)).toEqual([
    "inbox-signal/v1/raw_mime/",
    "inbox-signal/v1/retained_document/",
  ]);
  for (const rule of policy.lock)
    expect(rule).toMatchObject({
      enabled: true,
      condition: { type: "Age", maxAgeSeconds: 604800 },
    });
});

it("expires only bounded content and diagnostics, retaining the multipart backstop", () => {
  expect(policy.lifecycle).toContainEqual(multipart);
  const expiry = Object.fromEntries(
    policy.lifecycle.flatMap((rule) =>
      "deleteObjectsTransition" in rule
        ? [[rule.conditions.prefix, rule.deleteObjectsTransition.condition.maxAge / 86400]]
        : [],
    ),
  );
  expect(expiry).toEqual({
    "inbox-signal/v1/evaluation_sample/": 180,
    "inbox-signal/v1/export_bundle/": 1,
    "inbox-signal/v1/temporary_work/": 1,
    "operations/logs/": 14,
    "operations/traces/": 14,
    "operations/telemetry/": 30,
    "operations/receipts/": 400,
  });
});

it("accepts only exact policy or provider defaults and blocks unsafe replacement", () => {
  expect(policyState("lock", [])).toBe("initial");
  expect(policyState("lifecycle", [multipart])).toBe("initial");
  expect(policyState("lifecycle", [])).toBe("drift");
  expect(policyState("lifecycle", [...policy.lifecycle].reverse())).toBe("verified");
  expect(policyState("lifecycle", [...policy.lifecycle, { id: "expire-all" }])).toBe("drift");
  expect(
    policyState(
      "lock",
      policy.lock.map((r) => ({ ...r, enabled: false })),
    ),
  ).toBe("drift");
  expect(policyState("lock", policy.lock.slice(1))).toBe("drift");
});
