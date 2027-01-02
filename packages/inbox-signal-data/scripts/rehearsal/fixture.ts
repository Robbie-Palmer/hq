import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import type { EncryptedContentClass } from "../../src/object-storage";

export const fixtureMarker = (operation: string) =>
  `synthetic-${createHash("sha256").update(`inbox-signal-fixture-${operation}`).digest("hex")}`;

// Both sides construct the bytes independently. No payload crosses the control channel.
export function fixtureBytes(
  kind: EncryptedContentClass,
  id: string,
  thread: string,
  marker: string,
  purge: boolean,
) {
  let data = Buffer.from(`${marker} ${kind} ${id}`);
  if (kind === "raw_mime") {
    data = Buffer.from(
      `Message-ID: <${id}@example.invalid>\r\nReferences: <${thread}@example.invalid>\r\n\r\n${marker}`,
    );
  } else if (kind === "attachment" && purge) {
    data = Buffer.concat([Buffer.from([0, 255, 0]), data]);
  }
  return data;
}
