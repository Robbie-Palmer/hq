// The clock, interrupted R2 operations and local SQL transport exist only in tests.
import type { Transaction } from "../scripts/private/catalogue";
import { serveArchive } from "../scripts/production/worker";
import type { Storage } from "../scripts/production/inventory";

type Harness = {
  SQL: { fetch(request: Request): Promise<Response> };
  ARCHIVE: Storage;
  TIME: number;
  KEY: string;
  POLICY: string;
  FAIL: string;
};
export default {
  async fetch(request: Request, env: Harness) {
    async function run(sql: string, values: string[] = []) {
      if (env.FAIL === "catalogue" && sql.startsWith("UPDATE provider_sync_state")) throw Error();
      const response = await env.SQL.fetch(
        new Request("https://fixture.invalid/", {
          method: "POST",
          body: JSON.stringify({ sql, values }),
        }),
      );
      if (!response.ok) throw Error();
      return (await response.json()) as Record<string, unknown>[];
    }
    const transaction: Transaction = async (fn) => {
      await run("BEGIN");
      try {
        const result = await fn(run);
        await run("COMMIT");
        return result;
      } catch (error) {
        await run("ROLLBACK");
        throw error;
      }
    };
    const r2 = env.ARCHIVE;
    const bucket: Storage = {
      get: (key) => r2.get(key),
      list: (options) => r2.list(options),
      async put(...args) {
        const result = await r2.put(...args);
        if (env.FAIL === "write" && args[0].startsWith("inbox-signal/")) throw Error();
        return result;
      },
      async delete(key) {
        await r2.delete(key);
        if (env.FAIL === "purge") throw Error();
      },
    };
    return serveArchive(
      request,
      {
        ARCHIVE: bucket,
        INBOX_SIGNAL_PRIVATE_POLICY: env.POLICY,
        INBOX_SIGNAL_CATALOGUE: "fixture",
        INBOX_SIGNAL_KEK_V1: env.KEY,
      },
      () => transaction,
      () => env.TIME,
    );
  },
};
