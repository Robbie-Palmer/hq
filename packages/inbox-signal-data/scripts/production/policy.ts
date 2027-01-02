import { isDeepStrictEqual } from "node:util";
import { lifecycleRules } from "../../src/object-storage";

const age = (days: number) => ({ type: "Age", maxAge: days * 86400 });
export const multipart = {
  id: "Default Multipart Abort Rule",
  enabled: true,
  conditions: {},
  abortMultipartUploadsTransition: { condition: age(7) },
};
export const policy = {
  lock: ["raw_mime", "retained_document"].map((kind) => ({
    id: `preserve-${kind}`,
    enabled: true,
    prefix: `inbox-signal/v1/${kind}/`,
    condition: { type: "Age", maxAgeSeconds: 604800 },
  })),
  lifecycle: [
    multipart,
    ...[
      ...lifecycleRules,
      { prefix: "operations/logs/", expirationDays: 14 },
      { prefix: "operations/traces/", expirationDays: 14 },
      { prefix: "operations/telemetry/", expirationDays: 30 },
      { prefix: "operations/receipts/", expirationDays: 400 },
    ].map(({ prefix, expirationDays }) => ({
      id: `expire-${prefix.split("/").at(-2)}`,
      enabled: true,
      conditions: { prefix },
      deleteObjectsTransition: { condition: age(expirationDays) },
    })),
  ],
};

export type Control = keyof typeof policy;
function ordered(rules: { id: string }[]) {
  return [...rules].sort((a, b) => a.id.localeCompare(b.id));
}
export function policyState(control: Control, rules: { id: string }[]) {
  if (isDeepStrictEqual(ordered(rules), ordered(policy[control]))) return "verified";
  if (isDeepStrictEqual(rules, control === "lock" ? [] : [multipart])) return "initial";
  return "drift";
}
