import { connectLearningCycleClient, releaseLearningCycleClient, type LearningCycleSqlClient, type LearningCycleSqlPool } from "./learning-cycle-pool";

export type LearningCyclePoolProbeResult =
  | { status: "ready"; serverVersion: number; isolation: "read committed"; advisoryLocks: true; rolledBack: true }
  | { status: "unavailable"; reason: "pool_invalid" | "connection_failed" | "transaction_begin_failed" | "transaction_capability_missing" | "server_version_unsupported" | "advisory_lock_unavailable" | "rollback_failed" | "release_failed" | "isolation_check_failed" | "version_check_failed" };

const MINIMUM_POSTGRES_VERSION = 100000;
type ProbeFailure = Extract<LearningCyclePoolProbeResult, { status: "unavailable" }>["reason"];

/**
 * A read-only capability probe for a transaction-capable Postgres pool.
 * It deliberately rolls back and never reads or writes application tables.
 * A successful probe is necessary, not sufficient, for enabling queue workers.
 */
export async function probeLearningCyclePool(pool: LearningCycleSqlPool): Promise<LearningCyclePoolProbeResult> {
  if (!pool || typeof pool.connect !== "function") return { status: "unavailable", reason: "pool_invalid" };
  let client: LearningCycleSqlClient;
  try {
    client = await connectLearningCycleClient(pool);
  } catch {
    return { status: "unavailable", reason: "connection_failed" };
  }

  let began = false;
  let failure: ProbeFailure | null = null;
  let serverVersion = 0;
  try {
    await client.query("begin");
    began = true;
  } catch {
    failure = "transaction_begin_failed";
  }

  if (began && !failure) {
    try {
      const isolation = await client.query<{ transaction_isolation?: unknown }>("show transaction_isolation");
      if (isolation.rows?.[0]?.transaction_isolation !== "read committed") {
        failure = "transaction_capability_missing";
      }
    } catch {
      failure = "isolation_check_failed";
    }
  }

  if (began && !failure) {
    try {
      const version = await client.query<{ server_version_num?: unknown }>(
        "select current_setting('server_version_num') as server_version_num",
      );
      const parsedVersion = Number(version.rows?.[0]?.server_version_num);
      if (!Number.isSafeInteger(parsedVersion) || parsedVersion < MINIMUM_POSTGRES_VERSION) {
        failure = "server_version_unsupported";
      } else {
        serverVersion = parsedVersion;
      }
    } catch {
      failure = "version_check_failed";
    }
  }

  if (began && !failure) {
    try {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", ["mantu-learning-cycle-pool-probe"]);
    } catch {
      failure = "advisory_lock_unavailable";
    }
  }

  let rollbackSucceeded = false;
  if (began) {
    try {
      await client.query("rollback");
      rollbackSucceeded = true;
    } catch {
      failure = "rollback_failed";
    }
  }
  const released = await releaseLearningCycleClient(client);
  if (!released) failure = "release_failed";

  if (failure) return { status: "unavailable", reason: failure };
  if (!rollbackSucceeded) return { status: "unavailable", reason: "rollback_failed" };
  return { status: "ready", serverVersion, isolation: "read committed", advisoryLocks: true, rolledBack: true };
}
