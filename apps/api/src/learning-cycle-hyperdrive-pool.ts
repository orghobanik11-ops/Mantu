import type { LearningCycleSqlClient, LearningCycleSqlPool, LearningCycleSqlResult } from "./learning-cycle-pool";

export type HyperdriveBinding = { connectionString: string };
export type HyperdriveDriverClient = {
  connect(): Promise<void>;
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<LearningCycleSqlResult<Row>>;
  end(): Promise<void>;
};
export type HyperdriveClientFactory = (connectionString: string) => HyperdriveDriverClient;

/**
 * Adapts a Worker Hyperdrive binding to the Learning Cycle Pool contract.
 * Hyperdrive owns the remote connection pool; each checkout creates one logical
 * driver Client, pins all transaction statements to it, then awaits Client.end().
 *
 * The factory is injected so unit tests do not pretend to prove Worker driver
 * compatibility. Production should use the documented node-postgres Client
 * factory and a real Hyperdrive binding.
 */
export function createHyperdriveLearningCyclePool(
  binding: HyperdriveBinding,
  createClient: HyperdriveClientFactory,
): LearningCycleSqlPool {
  if (!binding || typeof binding.connectionString !== "string" || !binding.connectionString.trim() ||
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
          try { await connectedClient.end(); } catch { /* preserve normalized connection failure */ }
        }
        throw new Error("learning_cycle_hyperdrive_connect_failed");
      }
      const connectedClient = client;
      let ended = false;
      return {
        async query<Row = Record<string, unknown>>(text: string, values?: unknown[]) {
          if (ended) throw new Error("learning_cycle_hyperdrive_client_released");
          const result = await connectedClient.query<Row>(text, values);
          if (!result || !Array.isArray(result.rows) ||
              (result.rowCount !== null && !Number.isSafeInteger(result.rowCount))) {
            throw new Error("learning_cycle_hyperdrive_query_result_invalid");
          }
          return result;
        },
        async release() {
          if (ended) return;
          ended = true;
          await client.end();
        },
      };
    },
  };
}
