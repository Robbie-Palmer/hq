import { expect, it } from "vitest";
import {
  purgeAndVerifyEncryptedObject,
  type EncryptedEnvelopeMetadata,
  type EncryptedObjectBucket,
} from "../src/object-storage";
import {
  generateWrappingKey,
  encrypt,
  rewrap,
  unwrap,
  parameters,
} from "../scripts/rehearsal/envelope";
import { objectStores } from "../src/store-inventory";

// Offline rehearsal of the envelope and object-store contracts only.
// Never connect these fixtures to a provider, production key or real bucket.
it("rewraps every synthetic object class and verifies both deletion paths", async () => {
  const original = await generateWrappingKey();
  const replacement = await generateWrappingKey();
  const accountId = crypto.randomUUID();
  const objects = new Map<string, { metadata: EncryptedEnvelopeMetadata; bytes: ArrayBuffer }>();
  const bucket: EncryptedObjectBucket = {
    async get(key) {
      return objects.get(key) ?? null;
    },
    async delete(key) {
      objects.delete(key);
    },
    async list({ prefix }) {
      const keys = [...objects.keys()].filter((key) => key.startsWith(prefix));
      return { objects: keys.map((key) => ({ key })), truncated: false };
    },
  };

  const marker = `inbox-signal-synthetic-${crypto.randomUUID()}`;
  const fixture = Buffer.from(marker);
  for (const { dataClass } of objectStores) {
    const { key, metadata, bytes } = await encrypt(accountId, dataClass, fixture, original);
    objects.set(key, { metadata, bytes });
  }
  expect(objects.size).toBe(objectStores.length);
  expect(new Set([...objects.values()].map(({ metadata }) => metadata.nonceBase64)).size).toBe(
    objects.size,
  );

  for (const [key, { metadata, bytes }] of objects) {
    expect(Buffer.from(bytes).includes(fixture)).toBe(false);
    expect(JSON.stringify(metadata)).not.toContain(marker);
    const dataKey = await unwrap(metadata, original, true);
    const plaintext = await crypto.subtle.decrypt(parameters(metadata), dataKey, bytes);
    expect(Buffer.from(plaintext)).toEqual(fixture);

    const rotated = await rewrap(metadata, original, replacement);
    objects.set(key, { metadata: rotated, bytes });
    const restored = await unwrap(rotated, replacement);
    const result = await crypto.subtle.decrypt(parameters(rotated), restored, bytes);
    expect(Buffer.from(result)).toEqual(fixture);
    await expect(unwrap(rotated, original)).rejects.toThrow();
    const otherAccount = { ...rotated, accountId: crypto.randomUUID() };
    await expect(
      crypto.subtle.decrypt(parameters(otherAccount), restored, bytes),
    ).rejects.toThrow();

    await purgeAndVerifyEncryptedObject(bucket, key);
    await purgeAndVerifyEncryptedObject(bucket, key);
  }
  expect(objects.size).toBe(0);
});
