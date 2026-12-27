const privateFields = new Set([
  "defaultCashAccountId",
  "birthMonth",
  "positions",
  "statePension",
  "relationships",
  "householdScenarios",
  "savingScenarios",
  "fundScenarios",
  "retirementDraft",
]);

// Only diagnostics use the redacted copy. The store and replay log stay intact.
export function serializeDiagnostic(value: unknown): string {
  return JSON.stringify(value, (key, field: unknown) =>
    privateFields.has(key) ? undefined : field,
  );
}

export function sanitizeDiagnostic<T>(value: T): T {
  return JSON.parse(serializeDiagnostic(value));
}
