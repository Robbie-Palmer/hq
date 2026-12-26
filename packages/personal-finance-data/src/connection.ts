import {
  closePostgresClient,
  createDrizzlePostgres,
  type DrizzlePostgresDatabase,
  type PostgresClient,
  resolvePostgresConnectionString,
} from "drizzle-postgres";
import type { PgInsertValue, PgTable } from "drizzle-orm/pg-core";
import { schema } from "./schema";

export type RuntimeDatabase = DrizzlePostgresDatabase<typeof schema>;
export type RuntimeTransaction = Parameters<Parameters<RuntimeDatabase["transaction"]>[0]>[0];
export type RuntimeWriter = RuntimeDatabase | RuntimeTransaction;
export type RuntimeDatabaseClient = PostgresClient;

export async function insertRows<Table extends PgTable>(
  tx: Pick<RuntimeDatabase, "insert">,
  table: Table,
  rows: PgInsertValue<Table>[],
) {
  // Keep large histories and child collections below the driver parameter limit.
  const batchSize = 1000;
  for (let start = 0; start < rows.length; start += batchSize) {
    await tx.insert(table).values(rows.slice(start, start + batchSize));
  }
}

export type RuntimeDatabaseEnv = {
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
};

export function createRuntimeDatabase(env: RuntimeDatabaseEnv) {
  const connectionString = resolvePostgresConnectionString(env);
  if (!connectionString) throw new Error("No database connection configured");
  return createDrizzlePostgres(connectionString, schema);
}

export function closeRuntimeDatabase(client: RuntimeDatabaseClient) {
  return closePostgresClient(client);
}

// Standalone reads must observe the same revision as the records they return.
// Composite readers call the inner functions with their existing transaction.
export function householdSnapshot<T>(
  read: (db: Pick<RuntimeDatabase, "select">, householdId: string, actorUserId: string) => Promise<T>,
) {
  return (db: RuntimeDatabase, householdId: string, actorUserId: string) => db.transaction(
    (tx) => read(tx, householdId, actorUserId),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
