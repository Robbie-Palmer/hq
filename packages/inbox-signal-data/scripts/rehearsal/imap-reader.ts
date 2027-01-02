import { pinnedClient, type Source } from "../pinned-imap";
import type { ImapFlow } from "imapflow";

const limit = 1024 * 1024;
type Locator = { uidValidity: bigint; uid: number };

// Isolated loopback protocol verification only. The Vector count socket has
// no way to invoke this code or supply a command, credential or destination.
export async function readFixture(source: Source, locator: Locator) {
  let client: ImapFlow | undefined;
  try {
    const { uidValidity, uid } = locator;
    if (
      !Number.isInteger(source.port) ||
      source.port < 1024 ||
      source.port > 65535 ||
      source.port === 1143 ||
      source.port === 1025 ||
      !Number.isSafeInteger(uid) ||
      uid < 1 ||
      uid > 0xffffffff ||
      uidValidity < 1n ||
      uidValidity > 0xffffffffn
    )
      return null;
    client = pinnedClient(source);
    await client.connect();
    if (!client.secureConnection) return null;
    const mailbox = await client.mailboxOpen("INBOX", { readOnly: true });
    if (!mailbox.readOnly || mailbox.uidValidity !== uidValidity) return null;
    const result = await client.fetchOne(
      String(uid),
      { uid: true, size: true, source: true },
      { uid: true },
    );
    if (
      !result ||
      result.uid !== uid ||
      !result.source?.length ||
      result.size !== result.source.length ||
      result.size > limit ||
      !client.mailbox ||
      client.mailbox.uidValidity !== uidValidity
    )
      return null;
    return result.source;
  } catch {
    return null;
  } finally {
    client?.close();
  }
}
