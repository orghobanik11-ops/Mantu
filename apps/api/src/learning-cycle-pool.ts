export type LearningCycleSqlResult<Row> = { rows: Row[]; rowCount: number | null };

export interface LearningCycleSqlClient {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<LearningCycleSqlResult<Row>>;
  release(): void | Promise<void>;
}
export interface LearningCycleSqlPool {
  connect(): Promise<LearningCycleSqlClient>;
}

/** Validate the transaction-capable Pool contract at the boundary, before SQL work. */
export async function connectLearningCycleClient(pool: LearningCycleSqlPool): Promise<LearningCycleSqlClient> {
  if (!pool || typeof pool.connect !== "function") throw new Error("learning_cycle_pool_invalid");
  let client: unknown;
  try { client = await pool.connect(); }
  catch { throw new Error("learning_cycle_pool_connection_failed"); }
  if (!client || typeof client !== "object" ||
      typeof (client as LearningCycleSqlClient).query !== "function" ||
      typeof (client as LearningCycleSqlClient).release !== "function") {
    try {
      const release = client && typeof client === "object" ? (client as { release?: unknown }).release : undefined;
      if (typeof release === "function") await release.call(client);
    } catch { /* malformed client cannot be safely reused */ }
    throw new Error("learning_cycle_pool_client_invalid");
  }
  return client as LearningCycleSqlClient;
}

/** A release failure must not mask the database result or the original exception. */
export async function releaseLearningCycleClient(client: LearningCycleSqlClient): Promise<boolean> {
  try { await client.release(); return true; }
  catch { return false; }
}

export async function withLearningCycleClient<T>(
  pool: LearningCycleSqlPool,
  work: (client: LearningCycleSqlClient) => Promise<T>,
): Promise<T> {
  if (typeof work !== "function") throw new Error("learning_cycle_pool_callback_invalid");
  const client = await connectLearningCycleClient(pool);
  try { return await work(client); }
  finally { await releaseLearningCycleClient(client); }
}

/**
 * Executes work on one checked-out client. Aggregate writes, event append and
 * outbox insert must all happen in this callback. A commit error is an uncertain
 * outcome; callers must use the command idempotency key on retry.
 */
export async function withLearningCycleTransaction<T>(
  pool: LearningCycleSqlPool,
  work: (client: LearningCycleSqlClient) => Promise<T>,
): Promise<T> {
  if (typeof work !== "function") throw new Error("learning_cycle_pool_callback_invalid");
  const client = await connectLearningCycleClient(pool);
  let began = false;
  try {
    await client.query("begin");
    began = true;
    await client.query("set transaction isolation level read committed");
    const result = await work(client);
    await client.query("commit");
    began = false;
    return result;
  } catch (error) {
    if (began) {
      try { await client.query("rollback"); } catch { /* retain original failure; outcome may be uncertain */ }
    }
    throw error;
  } finally {
    await releaseLearningCycleClient(client);
  }
}
