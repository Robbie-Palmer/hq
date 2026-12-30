import { beforeAll, describe, expect, it } from "vitest";
import {
  loadDomainRepository,
  resetDomainRepositoryCache,
} from "@/lib/repository";

describe("domain repository cache", () => {
  // Prime the full content graph once so only the reset test rebuilds it.
  beforeAll(() => {
    resetDomainRepositoryCache();
    loadDomainRepository();
  });

  it("returns the same instance across calls", () => {
    const first = loadDomainRepository();

    expect(loadDomainRepository()).toBe(first);
  });

  it("rebuilds after an explicit reset", () => {
    const first = loadDomainRepository();
    resetDomainRepositoryCache();
    const rebuilt = loadDomainRepository();

    expect(rebuilt).not.toBe(first);
    expect(loadDomainRepository()).toBe(rebuilt);
    expect(rebuilt.technologies.size).toBe(first.technologies.size);
    expect(rebuilt.projects.size).toBe(first.projects.size);
  });
});
