import postgres from "postgres";
import { requireCondition as ensure } from "../rehearsal/content-policy";
import type { Transaction } from "./catalogue";

export function catalogue(connection: string): Transaction {
  const url = new URL(connection);
  ensure(
    url.protocol === "postgresql:" &&
      url.hostname.endsWith(".neon.tech") &&
      (!url.port || url.port === "5432") &&
      url.username === "inbox_signal_content" &&
      url.pathname === "/inbox_signal_production" &&
      url.password,
  );
  url.search = "";
  return async (fn) => {
    const db = postgres(url.href, {
      max: 1,
      prepare: false,
      ssl: { rejectUnauthorized: true },
      onnotice: () => {},
      connect_timeout: 8,
    });
    try {
      const result = await db.begin(async (sql) => ({
        value: await fn(async (text, values = []) => Array.from(await sql.unsafe(text, values))),
      }));
      return result.value;
    } finally {
      await db.end({ timeout: 2 });
    }
  };
}
