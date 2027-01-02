import { X509Certificate } from "node:crypto";
import { checkServerIdentity } from "node:tls";
import { ImapFlow } from "imapflow";

const limit = 1024 * 1024;
export type Source = { port: number; certificate: Buffer; user: string; pass: string };

export function pinnedClient(source: Source) {
  const pin = new X509Certificate(source.certificate);
  const client = new ImapFlow({
    host: "127.0.0.1",
    port: source.port,
    secure: false,
    doSTARTTLS: true,
    tls: {
      minVersion: "TLSv1.2",
      ca: source.certificate,
      rejectUnauthorized: true,
      checkServerIdentity(host, peer) {
        if (!pin.raw.equals(peer.raw)) return new Error("Untrusted IMAP endpoint");
        return checkServerIdentity(host, peer);
      },
    },
    auth: { user: source.user, pass: source.pass, loginMethod: "LOGIN" },
    logger: false,
    logRaw: false,
    emitLogs: false,
    disableAutoIdle: true,
    disableAutoEnable: true,
    disableCompression: true,
    disableBinary: true,
    maxLiteralSize: limit,
    maxResponseSize: limit + 8192,
    connectionTimeout: 3000,
    greetingTimeout: 3000,
    socketTimeout: 5000,
  });
  client.on("error", () => client.close());
  return client;
}
