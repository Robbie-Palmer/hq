import { Buffer } from "node:buffer";
import {
  ciphertextAlgorithm,
  currentEnvelopeVersion,
  encryptedObjectKey,
  encryptionAdditionalData,
  keyWrapAlgorithm,
  type EncryptedContentClass,
  validateEnvelopeMetadata,
  type EncryptedEnvelopeMetadata,
} from "../../src/object-storage";
const dataAlgorithm = { name: "AES-GCM", length: 256 };
export const generateWrappingKey = () =>
  crypto.subtle.generateKey({ name: "AES-KW", length: 256 }, false, ["wrapKey", "unwrapKey"]);

export function unwrap(metadata: EncryptedEnvelopeMetadata, key: CryptoKey, forRotation = false) {
  validateEnvelopeMetadata(metadata);
  return crypto.subtle.unwrapKey(
    "raw",
    Buffer.from(metadata.wrappedDataKeyBase64, "base64"),
    key,
    "AES-KW",
    dataAlgorithm,
    forRotation,
    ["decrypt"],
  );
}

export function parameters(metadata: EncryptedEnvelopeMetadata) {
  if (metadata.envelopeVersion !== currentEnvelopeVersion) {
    throw new Error("Unknown fixture envelope version");
  }
  return {
    name: "AES-GCM",
    iv: Buffer.from(metadata.nonceBase64, "base64"),
    additionalData: new TextEncoder().encode(
      encryptionAdditionalData(metadata, metadata.envelopeVersion),
    ),
  };
}

export async function encrypt(
  accountId: string,
  dataClass: EncryptedContentClass,
  fixture: Buffer<ArrayBuffer>,
  original: CryptoKey,
  objectId: string = crypto.randomUUID(),
) {
  const dataKey = await crypto.subtle.generateKey(dataAlgorithm, true, ["encrypt", "decrypt"]);
  const metadata: EncryptedEnvelopeMetadata = {
    accountId,
    objectId,
    objectVersion: 1,
    contentClass: dataClass,
    ciphertextAlgorithm,
    keyWrapAlgorithm,
    envelopeVersion: currentEnvelopeVersion,
    keyVersion: "fixture-v1",
    nonceBase64: Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString("base64"),
    wrappedDataKeyBase64: Buffer.from(
      await crypto.subtle.wrapKey("raw", dataKey, original, "AES-KW"),
    ).toString("base64"),
  };
  const bytes = await crypto.subtle.encrypt(parameters(metadata), dataKey, fixture);
  return { metadata, bytes, key: encryptedObjectKey(metadata) };
}

export async function rewrap(
  metadata: EncryptedEnvelopeMetadata,
  original: CryptoKey,
  replacement: CryptoKey,
) {
  const dataKey = await unwrap(metadata, original, true);
  return {
    ...metadata,
    keyVersion: "fixture-v2",
    wrappedDataKeyBase64: Buffer.from(
      await crypto.subtle.wrapKey("raw", dataKey, replacement, "AES-KW"),
    ).toString("base64"),
  };
}
