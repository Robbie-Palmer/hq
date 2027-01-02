import { createConnection } from "node:net";

const socketPath = "/run/vector-inbox-signal/status.sock";

export async function requestCounts(path: string) {
  const socket = createConnection(path);
  const deadline = setTimeout(() => socket.destroy(new Error("Timeout")), 30_000);
  try {
    socket.end("INBOX-COUNTS/1\n");
    let response = "";
    for await (const chunk of socket) {
      response += chunk.toString("latin1");
      if (response.length > 32) throw new Error("Oversized reply");
    }
    const match = /^OK ([0-9]{1,10}) ([0-9]{1,10})\n$/.exec(response);
    if (!match) throw new Error("Status unavailable");
    const messages = Number(match[1]);
    const unseen = Number(match[2]);
    if (messages > 0xffffffff || unseen > messages) throw new Error("Invalid counts");
    return { provider: "proton_bridge", messages, unseen };
  } finally {
    clearTimeout(deadline);
    socket.destroy();
  }
}

export async function runStatus(args: string[], query = requestCounts) {
  if (args.length !== 1 || args[0] !== "--live-status") {
    return { error: "live_status_opt_in_required" };
  }
  try {
    return await query(socketPath);
  } catch {
    return { error: "bridge_status_unavailable" };
  }
}

if (import.meta.main) {
  const result = await runStatus(process.argv.slice(2));
  if ("error" in result) {
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(result));
  }
}
