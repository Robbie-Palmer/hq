import {
  encryptedObjectKey,
  expiresAt,
  purgeAndVerifyEncryptedObject,
  type EncryptedObjectBucket,
  type EncryptedObjectIdentity,
} from "./object-storage";

// One instance per authenticated request. The server supplies both the grant
// and a live catalogue check. Never let a client choose the storage key.
export function archiveReads(
  accountId: string,
  authorized: (object: Readonly<EncryptedObjectIdentity>) => Promise<boolean>,
) {
  const cache = new Map<string, Uint8Array>();
  let closed = false;
  let generation = 0;

  function invalidate(key: string) {
    generation++;
    cache.get(key)?.fill(0);
    cache.delete(key);
  }

  return {
    async read(object: EncryptedObjectIdentity, load: () => Promise<Uint8Array | null>) {
      const identity = Object.freeze({ ...object });
      const key = encryptedObjectKey(identity);
      const start = generation;
      const valid = () => !closed && start === generation && identity.accountId === accountId;
      if (!valid()) return null;
      let bytes = cache.get(key);
      try {
        if (!(await authorized(identity)) || !valid()) {
          invalidate(key);
          return null;
        }
        if (bytes) return bytes;
        bytes = (await load()) ?? undefined;
        if (!bytes) return null;
        if (!valid() || !(await authorized(identity)) || !valid() || cache.has(key)) {
          bytes.fill(0);
          return null;
        }
        cache.set(key, bytes);
        return bytes;
      } catch {
        bytes?.fill(0);
        invalidate(key);
        throw new Error("Archive read unavailable");
      }
    },
    invalidate(object: EncryptedObjectIdentity) {
      invalidate(encryptedObjectKey(object));
    },
    close() {
      closed = true;
      for (const key of cache.keys()) invalidate(key);
    },
  };
}

// This operation covers only the encrypted object. The caller still owns
// catalogue, DVC and cache reconciliation before issuing a deletion receipt.
export async function expireEncryptedObject(
  bucket: EncryptedObjectBucket,
  identity: EncryptedObjectIdentity,
  createdAt: Date,
  now: Date,
) {
  const key = encryptedObjectKey(identity);
  const deadline = expiresAt(identity.contentClass, createdAt);
  if (!deadline || !(now.getTime() >= deadline.getTime())) return false;
  await purgeAndVerifyEncryptedObject(bucket, key);
  return true;
}
