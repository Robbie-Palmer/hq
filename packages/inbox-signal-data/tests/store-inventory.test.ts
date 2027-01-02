import { describe, expect, it } from "vitest";
import { encryptedObjectKey, lifecycleRules } from "../src/object-storage";
import { encryptedContentClassEnum } from "../src/schema";
import { objectStores, storeInventory } from "../src/store-inventory";

describe("private mail store inventory", () => {
  it("identifies a unique location and all lifecycle controls for each store", () => {
    const locations = storeInventory.map((store) => store.location);
    expect(new Set(locations).size).toBe(locations.length);
    for (const store of storeInventory) {
      for (const field of [
        "owner", "location", "dataClass", "encryption", "retention",
        "restore", "deletion", "verification",
      ] as const) {
        expect(store[field].trim(), `${store.location} / ${field}`).not.toBe("");
      }
    }
  });

  it("covers each database object class and its actual R2 expiry policy", () => {
    expect(objectStores.map((store) => store.dataClass).sort()).toEqual(
      [...encryptedContentClassEnum.enumValues].sort(),
    );
    for (const store of objectStores) {
      const key = encryptedObjectKey({
        objectId: "018f3118-a1a8-7d8c-aeb1-804a29ae17af",
        accountId: "018f3118-8cba-7c21-a411-4a7b76f3e652",
        objectVersion: 1,
        contentClass: store.dataClass,
      });
      expect(store.location).toBe(`Private R2 / ${key.split("accounts/")[0]}`);
      expect(lifecycleRules.filter(({ prefix }) => key.startsWith(prefix))
        .map(({ expirationDays }) => expirationDays)).toEqual(
        store.expirationDays === null ? [] : [store.expirationDays],
      );
    }
  });
});
