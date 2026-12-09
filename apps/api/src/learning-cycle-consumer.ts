import { connectLearningCycleClient, releaseLearningCycleClient, type LearningCycleSqlClient, type LearningCycleSqlPool } from "./learning-cycle-pool";
type ConsumerSqlClient = LearningCycleSqlClient;
export type LearningCycleConsumerPool = LearningCycleSqlPool;
export type LearningCycleConsumerMessage = {
  idempotency_key: string;
  owner_user_id: string;
  cycle_id: string;
  event_id: string;
  event_type: string;
  aggregate_version: number;
  event: Record<string, unknown>;
};
export type LearningCycleQueueDelivery = {
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
};
export type LearningCycleDeadLetterQueue = { send(message: unknown, options?: { contentType?: "json" }): Promise<void> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const EVENT_TYPES = new Set(["started", "paused", "resumed", "objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled", "completed", "cancelled"]);
const CONSUMER_NAME = /^[a-z][a-z0-9_-]{1,62}$/;
const OBJECTIVE_EVENT_TYPES = new Set(["objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled"]);
const MESSAGE_FIELDS = new Set(["idempotency_key", "owner_user_id", "cycle_id", "event_id", "event_type", "aggregate_version", "event"]);
const EVENT_FIELDS = new Set(["id", "ownerId", "cycleId", "type", "objectiveId", "occurredAt"]);


function buildLearningCycleDeadLetterRecord(consumerName: string, reason: string, source: unknown): Record<string, unknown> {
  const record: Record<string, unknown> = {
    consumer_name: consumerName,
    reason: reason.slice(0, 100),
    received_at: new Date().toISOString(),
  };
  try {
    const serialized = typeof source === "string" ? source : JSON.stringify(source);
    if (typeof serialized === "string" && new TextEncoder().encode(serialized).byteLength <= 16 * 1024) {
      if (typeof source === "string") {
        try { record.source_message = JSON.parse(source) as unknown; }
        catch { record.source_message_raw = source; }
      } else {
        record.source_message = JSON.parse(serialized) as unknown;
      }
    } else {
      record.source_message_omitted = true;
    }
  } catch {
    record.source_message_omitted = true;
  }
  return record;
}

function parseLearningCycleDelivery(value: unknown): LearningCycleConsumerMessage {
  let body = value;
  if (typeof body === "string") {
    if (new TextEncoder().encode(body).byteLength > 16 * 1024) throw new Error("learning_cycle_message_too_large");
    try { body = JSON.parse(body) as unknown; } catch { throw new Error("learning_cycle_message_malformed"); }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("learning_cycle_message_malformed");
  const message = body as Record<string, unknown>;
  if (Object.keys(message).some(key => !MESSAGE_FIELDS.has(key))) throw new Error("learning_cycle_message_unknown_field");
  const event = message.event;
  if (typeof message.idempotency_key !== "string" || !message.idempotency_key.trim() ||
      message.idempotency_key.length > 300 || typeof message.owner_user_id !== "string" || !UUID.test(message.owner_user_id) ||
      typeof message.cycle_id !== "string" || !SLUG.test(message.cycle_id) ||
      typeof message.event_id !== "string" || !SLUG.test(message.event_id) ||
      typeof message.event_type !== "string" || !EVENT_TYPES.has(message.event_type) ||
      !Number.isSafeInteger(message.aggregate_version) || Number(message.aggregate_version) < 2 ||
      !event || typeof event !== "object" || Array.isArray(event)) {
    throw new Error("learning_cycle_message_malformed");
  }
  const payload = event as Record<string, unknown>;
  if (Object.keys(payload).some(key => !EVENT_FIELDS.has(key)) ||
      payload.ownerId !== message.owner_user_id || payload.cycleId !== message.cycle_id ||
      payload.id !== message.event_id || payload.type !== message.event_type ||
      typeof payload.occurredAt !== "string" || !Number.isFinite(Date.parse(payload.occurredAt)) ||
      new Date(payload.occurredAt).toISOString() !== payload.occurredAt ||
      (OBJECTIVE_EVENT_TYPES.has(String(message.event_type))
        ? typeof payload.objectiveId !== "string" || !SLUG.test(payload.objectiveId)
        : payload.objectiveId !== undefined)) {
    throw new Error("learning_cycle_message_identity_mismatch");
  }
  const expectedKey = `cycle-event:${String(message.owner_user_id).toLowerCase()}:${String(message.cycle_id).toLowerCase()}:${String(message.event_id).toLowerCase()}`;
  if (message.idempotency_key !== expectedKey) throw new Error("learning_cycle_idempotency_key_mismatch");
  const serialized = JSON.stringify(message);
  if (new TextEncoder().encode(serialized).byteLength > 16 * 1024) throw new Error("learning_cycle_message_too_large");
  return {
    idempotency_key: message.idempotency_key,
    owner_user_id: message.owner_user_id,
    cycle_id: message.cycle_id,
    event_id: message.event_id,
    event_type: message.event_type,
    aggregate_version: Number(message.aggregate_version),
    event: payload,
  };
}

/**
 * Consumer-side exactly-once effect boundary: receipt and the injected side
 * effect share one Postgres transaction. Queue delivery itself remains at-least-once.
 */
export async function consumeLearningCycleEvent(input: {
  pool: LearningCycleConsumerPool;
  consumerName: string;
  delivery: LearningCycleQueueDelivery;
  deadLetter?: LearningCycleDeadLetterQueue;
  apply(client: ConsumerSqlClient, message: LearningCycleConsumerMessage): Promise<void>;
}): Promise<"applied" | "duplicate" | "dead_lettered" | "retried"> {
  const { pool, delivery } = input;
  if (!pool || typeof pool.connect !== "function" || typeof input.apply !== "function" ||
      typeof input.consumerName !== "string" || !CONSUMER_NAME.test(input.consumerName) ||
      !delivery || typeof delivery.ack !== "function" || typeof delivery.retry !== "function") {
    throw new Error("learning_cycle_consumer_input_invalid");
  }
  let message: LearningCycleConsumerMessage;
  try {
    message = parseLearningCycleDelivery(delivery.body);
  } catch (error) {
    if (!input.deadLetter) {
      delivery.retry({ delaySeconds: 60 });
      return "retried";
    }
    try {
      await input.deadLetter.send(buildLearningCycleDeadLetterRecord(
        input.consumerName,
        error instanceof Error ? error.message : "learning_cycle_message_invalid",
        delivery.body,
      ), { contentType: "json" });
      delivery.ack();
      return "dead_lettered";
    } catch {
      delivery.retry({ delaySeconds: 60 });
      return "retried";
    }
  }

  let client: ConsumerSqlClient;
  try {
    client = await connectLearningCycleClient(pool);
  } catch {
    delivery.retry({ delaySeconds: 30 });
    return "retried";
  }
  let began = false;
  try {
    await client.query("begin");
    began = true;
    const source = await client.query(
      `select outbox.aggregate_version
       from learning.learning_cycle_outbox outbox
       join learning.learning_cycle_events event
         on event.owner_user_id = outbox.owner_user_id
        and event.cycle_id = outbox.cycle_id
        and event.event_id = outbox.event_id
       where outbox.idempotency_key = $1
         and outbox.owner_user_id = $2::uuid
         and outbox.cycle_id = $3
         and outbox.event_id = $4
         and outbox.event_type = $5
         and outbox.aggregate_version = $6
         and outbox.occurred_at = $7::timestamptz
         and event.event = $8::jsonb
       for update of outbox`,
      [message.idempotency_key, message.owner_user_id, message.cycle_id, message.event_id,
        message.event_type, message.aggregate_version, message.event.occurredAt, JSON.stringify(message.event)]);
    if (source.rowCount !== 1) throw new Error("learning_cycle_source_event_mismatch");
    const inserted = await client.query(
      `insert into learning.learning_cycle_consumer_receipts
        (consumer_name, idempotency_key, owner_user_id, cycle_id, event_id,
         event_type, aggregate_version, event_payload)
       values ($1, $2, $3::uuid, $4, $5, $6, $7, $8::jsonb)
       on conflict (consumer_name, idempotency_key) do nothing
       returning idempotency_key`,
      [input.consumerName, message.idempotency_key, message.owner_user_id, message.cycle_id,
        message.event_id, message.event_type, message.aggregate_version, JSON.stringify(message.event)]);
    if (inserted.rowCount === 1) {
      await input.apply(client, message);
      await client.query("commit");
      began = false;
      delivery.ack();
      return "applied";
    }
    const existing = await client.query(
      `select 1 from learning.learning_cycle_consumer_receipts
       where consumer_name = $1 and idempotency_key = $2
         and owner_user_id = $3::uuid and cycle_id = $4 and event_id = $5
         and event_type = $6 and aggregate_version = $7 and event_payload = $8::jsonb
       for update`,
      [input.consumerName, message.idempotency_key, message.owner_user_id, message.cycle_id,
        message.event_id, message.event_type, message.aggregate_version, JSON.stringify(message.event)]);
    if (existing.rowCount !== 1) throw new Error("learning_cycle_idempotency_conflict");
    await client.query("commit");
    began = false;
    delivery.ack();
    return "duplicate";
  } catch (error) {
    if (began) {
      try { await client.query("rollback"); } catch { /* preserve retry semantics */ }
      began = false;
    }
    const permanentFailure = error instanceof Error &&
      (error.message === "learning_cycle_source_event_mismatch" ||
       error.message === "learning_cycle_idempotency_conflict");
    if (permanentFailure && input.deadLetter) {
      try {
        await input.deadLetter.send(buildLearningCycleDeadLetterRecord(
          input.consumerName,
          error instanceof Error ? error.message : "learning_cycle_message_rejected",
          message,
        ), { contentType: "json" });
        delivery.ack();
        return "dead_lettered";
      } catch {
        delivery.retry({ delaySeconds: 30 });
        return "retried";
      }
    }
    delivery.retry({ delaySeconds: 30 });
    return "retried";
  } finally {
    await releaseLearningCycleClient(client);
  }
}
