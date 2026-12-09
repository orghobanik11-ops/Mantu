import type { LearningCycleSqlClient, LearningCycleSqlPool, LearningCycleSqlResult } from "./learning-cycle-pool";

export type HyperdriveBinding = { connectionString: string };
export type HyperdriveDriverClient = {
  connect(): Promise<void>;
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<LearningCycleSqlResult<Row>>;
  end(): Promise<void>;
};
export type HyperdriveClientFactory = (connectionString: string) => HyperdriveDriverClient;

const MAX_SQL_LENGTH = 64 * 1024;
const MAX_QUERY_PARAMETERS = 1_000;
const MAX_CONNECTION_STRING_LENGTH = 4_096;

function isValidHyperdriveConnectionString(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 ||
      value.length > MAX_CONNECTION_STRING_LENGTH ||
      value.trim() !== value || /[\\\u0000-\u0020\u007f]/.test(value)) return false;
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
      parsed.hostname.length > 0 && parsed.pathname.length > 1 &&
      parsed.pathname !== "/" && !parsed.hash;
  } catch {
    return false;
  }
}

/**
 * Adapts a Worker Hyperdrive binding to the Learning Cycle Pool contract.
 * One logical driver Client is pinned to each checkout. Query operations are
 * serialized per client, and release waits for an already-running query before
 * closing the driver connection. New queries are rejected as soon as release
 * begins.
 *
 * The factory is injected so unit tests do not pretend to prove Worker driver
 * compatibility. Production still requires a real Hyperdrive binding and a
 * Worker-compatible node-postgres Client factory.
 */
export function createHyperdriveLearningCyclePool(
  binding: HyperdriveBinding,
  createClient: HyperdriveClientFactory,
): LearningCycleSqlPool {
  if (!binding || !isValidHyperdriveConnectionString(binding.connectionString) ||
      typeof createClient !== "function") {
    throw new Error("learning_cycle_hyperdrive_binding_invalid");
  }
  return {
    async connect(): Promise<LearningCycleSqlClient> {
      let client: HyperdriveDriverClient | null = null;
      try {
        client = createClient(binding.connectionString);
        if (!client || typeof client.connect !== "function" ||
            typeof client.query !== "function" || typeof client.end !== "function") {
          throw new Error("invalid_driver_client");
        }
        await client.connect();
      } catch {
        if (client && typeof client.end === "function") {
          try { await client.end(); } catch { /* preserve normalized connection failure */ }
        }
        throw new Error("learning_cycle_hyperdrive_connect_failed");
      }

      const connectedClient = client;
      let closing = false;
      let releasePromise: Promise<void> | undefined;
      let operationTail: Promise<void> = Promise.resolve();

      return {
        async query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<LearningCycleSqlResult<Row>> {
          if (closing) throw new Error("learning_cycle_hyperdrive_client_released");
          if (typeof text !== "string" || !text.trim() || text.length > MAX_SQL_LENGTH ||
              (values !== undefined && (!Array.isArray(values) || values.length > MAX_QUERY_PARAMETERS))) {
            throw new Error("learning_cycle_hyperdrive_query_invalid");
          }

          const operation = operationTail.then(async () => {
            if (closing) throw new Error("learning_cycle_hyperdrive_client_released");
            const result = await connectedClient.query<Row>(text, values);
            if (!result || !Array.isArray(result.rows) ||
                (result.rowCount !== null &&
                  (!Number.isSafeInteger(result.rowCount) || result.rowCount < 0))) {
              throw new Error("learning_cycle_hyperdrive_query_result_invalid");
            }
            return result;
          });
          operationTail = operation.then(() => undefined, () => undefined);
          return operation;
        },
        async release(): Promise<void> {
          if (releasePromise) return releasePromise;
          closing = true;
          releasePromise = (async () => {
            await operationTail;
            await connectedClient.end();
          })();
          return releasePromise;
        },
      };
    },
  };
}
