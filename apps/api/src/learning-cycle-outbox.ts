import { connectLearningCycleClient, releaseLearningCycleClient, type LearningCycleSqlPool } from "./learning-cycle-pool";
export type LearningCycleOutboxPool = LearningCycleSqlPool;
export type LearningCycleQueue = {
  send(message: unknown, options?: { contentType?: "json" | "text" | "bytes" | "v8" }): Promise<void>;
};
type ClaimedOutboxRow = {
  id: string | number;
  idempotency_key: string;
  owner_user_id: string;
  cycle_id: string;
  event_id: string;
  event_type: string;
  aggregate_version: number;
  occurred_at: string | Date;
  attempts: number;
  lease_token: string;
  lease_expires_at: string;
  event: unknown;
};
const MAX_ATTEMPTS = 8;
const MAX_BATCH = 10;
const LEASE_SECONDS = 90;
const MAX_BACKOFF_SECONDS = 1280;

export function learningCycleOutboxRetryDelay(attempts: number): number {
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 1000) throw new Error("learning_cycle_outbox_attempt_invalid");
  return Math.min(MAX_BACKOFF_SECONDS, 10 * (2 ** Math.min(7, attempts - 1)));
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const EVENT_TYPES = new Set(["started", "paused", "resumed", "objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled", "completed", "cancelled"]);
const OBJECTIVE_EVENT_TYPES = new Set(["objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled"]);
function parseOutboxEvent(value: unknown, row: ClaimedOutboxRow): Record<string, unknown> {
  let parsed = value;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed) as unknown; } catch { throw new Error("learning_cycle_outbox_event_corrupt"); }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("learning_cycle_outbox_event_corrupt");
  const event = parsed as Record<string, unknown>;
  const expectedKey = `cycle-event:${String(row.owner_user_id).toLowerCase()}:${String(row.cycle_id).toLowerCase()}:${String(row.event_id).toLowerCase()}`;
  const normalizeTimestamp = (value: unknown): string | null => {
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
    if (typeof value === "string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
    return null;
  };
  const occurredAt = normalizeTimestamp(event.occurredAt);
  const rowTime = normalizeTimestamp(row.occurred_at);
  if (!UUID.test(row.owner_user_id) || !SLUG.test(row.cycle_id) || !SLUG.test(row.event_id) ||
      row.idempotency_key !== expectedKey || !Number.isSafeInteger(Number(row.aggregate_version)) || Number(row.aggregate_version) < 2 ||
      !EVENT_TYPES.has(row.event_type) || Object.keys(event).some(key => !["id", "cycleId", "ownerId", "type", "objectiveId", "occurredAt"].includes(key)) ||
      event.id !== row.event_id || event.cycleId !== row.cycle_id || event.ownerId !== row.owner_user_id ||
      event.type !== row.event_type || !occurredAt || occurredAt !== rowTime ||
      (OBJECTIVE_EVENT_TYPES.has(row.event_type)
        ? typeof event.objectiveId !== "string" || !SLUG.test(event.objectiveId)
        : event.objectiveId !== undefined)) {
    throw new Error("learning_cycle_outbox_event_corrupt");
  }
  return event;
}

/**
 * At-least-once outbox delivery. Claim is atomic (SKIP LOCKED), queue I/O happens
 * outside the SQL transaction, and every final state update is fenced by token.
 * Consumers must deduplicate using the stable idempotency_key.
 */
export async function dispatchLearningCycleOutbox(input: {
  pool: LearningCycleOutboxPool;
  queue: LearningCycleQueue;
  batchSize?: number;
}): Promise<{ sent: number; deferred: number; dead: number }> {
  const { pool, queue } = input;
  const batchSize = input.batchSize ?? MAX_BATCH;
  if (!pool || typeof pool.connect !== "function" || !queue || typeof queue.send !== "function" ||
      !Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH) {
    throw new Error("learning_cycle_outbox_dispatch_input_invalid");
  }
  const client = await connectLearningCycleClient(pool);
  let rows: ClaimedOutboxRow[] = [];
  let exhaustedCount = 0;
  try {
    await client.query("begin");
    const exhausted = await client.query(
      `update learning.learning_cycle_outbox
       set status = 'dead', lease_token = null, lease_expires_at = null,
           last_error = coalesce(last_error, 'delivery_attempts_exhausted')
       where attempts >= $1
         and (status = 'pending' or (status = 'leased' and lease_expires_at <= clock_timestamp()))
       returning id`,
      [MAX_ATTEMPTS]);
    exhaustedCount = exhausted.rowCount ?? exhausted.rows.length;
    const claimed = await client.query<ClaimedOutboxRow>(
      `with candidates as (
         select outbox.id
         from learning.learning_cycle_outbox outbox
         where outbox.attempts < $1
           and ((outbox.status = 'pending' and outbox.available_at <= clock_timestamp())
             or (outbox.status = 'leased' and outbox.lease_expires_at <= clock_timestamp()))
         order by outbox.id
         limit $2
         for update of outbox skip locked
       )
       update learning.learning_cycle_outbox outbox
       set status = 'leased', attempts = outbox.attempts + 1,
           lease_token = gen_random_uuid(),
           lease_expires_at = clock_timestamp() + ($3::text || ' seconds')::interval,
           last_error = null
       from candidates, learning.learning_cycle_events event
       where outbox.id = candidates.id
         and event.owner_user_id = outbox.owner_user_id
         and event.cycle_id = outbox.cycle_id
         and event.event_id = outbox.event_id
       returning outbox.id, outbox.idempotency_key, outbox.owner_user_id,
         outbox.cycle_id, outbox.event_id, outbox.event_type,
         outbox.aggregate_version, outbox.occurred_at, outbox.attempts,
         outbox.lease_token, outbox.lease_expires_at, event.event`,
      [MAX_ATTEMPTS, batchSize, LEASE_SECONDS]);
    rows = claimed.rows;
    await client.query("commit");
  } catch (error) {
    try { await client.query("rollback"); } catch { /* preserve original failure */ }
    throw error;
  } finally {
    await releaseLearningCycleClient(client);
  }

  let sent = 0, deferred = 0, dead = exhaustedCount;
  for (const row of rows) {
    let event: Record<string, unknown>;
    try { event = parseOutboxEvent(row.event, row); }
    catch {
      const poisonClient = await connectLearningCycleClient(pool);
      try {
        const poisoned = await poisonClient.query(
          `update learning.learning_cycle_outbox
           set status = 'dead', lease_token = null, lease_expires_at = null,
               last_error = 'event_payload_invalid'
           where id = $1 and status = 'leased' and lease_token = $2::uuid
             and lease_expires_at > clock_timestamp()`,
          [row.id, row.lease_token]);
        if (poisoned.rowCount === 1) dead += 1; else deferred += 1;
      } finally { await releaseLearningCycleClient(poisonClient); }
      continue;
    }
    const message = {
      idempotency_key: row.idempotency_key,
      owner_user_id: row.owner_user_id,
      cycle_id: row.cycle_id,
      event_id: row.event_id,
      event_type: row.event_type,
      aggregate_version: row.aggregate_version,
      event,
    };
    let deliveryFailed = false;
    try { await queue.send(message, { contentType: "json" }); }
    catch { deliveryFailed = true; }
    if (deliveryFailed) {
      const delay = learningCycleOutboxRetryDelay(Number(row.attempts));
      const failedClient = await connectLearningCycleClient(pool);
      try {
        const failed = await failedClient.query(
          `update learning.learning_cycle_outbox
           set status = case when attempts >= $3 then 'dead' else 'pending' end,
               available_at = clock_timestamp() + ($4::text || ' seconds')::interval,
               lease_token = null, lease_expires_at = null,
               last_error = 'queue_delivery_failed'
           where id = $1 and status = 'leased' and lease_token = $2::uuid
             and lease_expires_at > clock_timestamp()`,
          [row.id, row.lease_token, MAX_ATTEMPTS, delay]);
        if (failed.rowCount === 1) {
          if (Number(row.attempts) >= MAX_ATTEMPTS) dead += 1; else deferred += 1;
        } else deferred += 1;
      } finally { await releaseLearningCycleClient(failedClient); }
      continue;
    }
    // A successful send followed by an acknowledgement/database failure is
    // uncertain: do not mark it as a send failure. Let the lease expire and
    // retry at-least-once; the consumer deduplicates by idempotency_key.
    const ackClient = await connectLearningCycleClient(pool);
    try {
      const ack = await ackClient.query(
        `update learning.learning_cycle_outbox
         set status = 'delivered', delivered_at = clock_timestamp(),
             lease_token = null, lease_expires_at = null, last_error = null
         where id = $1 and status = 'leased' and lease_token = $2::uuid
           and lease_expires_at > clock_timestamp()`,
        [row.id, row.lease_token]);
      if (ack.rowCount === 1) sent += 1; else deferred += 1;
    } finally { await releaseLearningCycleClient(ackClient); }
  }
  return { sent, deferred, dead };
}
