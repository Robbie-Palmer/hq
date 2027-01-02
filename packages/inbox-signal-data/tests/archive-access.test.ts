import { expect, it, vi } from "vitest";
import { archiveReads, expireEncryptedObject } from "../src/archive-access";
import {
  encryptedContentClasses,
  encryptedObjectKey,
  type EncryptedObjectIdentity,
} from "../src/object-storage";

const object: EncryptedObjectIdentity = {
  accountId: crypto.randomUUID(),
  objectId: crypto.randomUUID(),
  objectVersion: 1,
  contentClass: "raw_mime",
};

it("checks account, version and live authorization even on warm reads", async () => {
  let active = true;
  const cache = archiveReads(object.accountId, async (id) => active && id.objectVersion === 1);
  const bytes = new Uint8Array([3]);
  const load = vi.fn(async () => bytes);
  expect(await cache.read({ ...object, accountId: crypto.randomUUID() }, load)).toBeNull();
  expect(await cache.read({ ...object, objectVersion: 2 }, load)).toBeNull();
  expect(await cache.read(object, load)).toBe(bytes);
  expect(await cache.read(object, load)).toBe(bytes);
  active = false;
  expect(await cache.read(object, load)).toBeNull();
  expect(bytes[0]).toBe(0);
  expect(await cache.read(object, load)).toBeNull();
  expect(load).toHaveBeenCalledOnce();
});

it.each(["invalidate", "close", "revoke"])("blocks a read in flight on %s", async (action) => {
  let active = true;
  const cache = archiveReads(object.accountId, async () => active);
  const bytes = new Uint8Array([9]);
  const result = await cache.read(object, async () => {
    if (action === "invalidate") cache.invalidate(object);
    else if (action === "close") cache.close();
    else active = false;
    return bytes;
  });
  expect(result).toBeNull();
  expect(bytes[0]).toBe(0);
});

it.each(encryptedContentClasses)(
  "applies explicit expiry only when due for %s",
  async (contentClass) => {
    const id = { ...object, contentClass };
    const bucket = {
      delete: vi.fn(async () => {}),
      get: async () => null,
      list: async () => ({ objects: [], truncated: false }),
    };
    const days = contentClass === "evaluation_sample" ? 180 : 1;
    const due = days * 86400000;
    const expiring = ["temporary_work", "export_bundle", "evaluation_sample"].includes(
      contentClass,
    );
    for (const time of [NaN, due - 1]) {
      expect(await expireEncryptedObject(bucket, id, new Date(0), new Date(time))).toBe(false);
    }
    expect(bucket.delete).not.toHaveBeenCalled();
    expect(await expireEncryptedObject(bucket, id, new Date(0), new Date(due))).toBe(expiring);
    if (expiring) expect(bucket.delete).toHaveBeenCalledWith(encryptedObjectKey(id));
    else expect(bucket.delete).not.toHaveBeenCalled();
  },
);
