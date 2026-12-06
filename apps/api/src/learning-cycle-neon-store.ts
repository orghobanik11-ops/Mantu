import type { CycleOutboxRecord, LearningCycleRepository, LearningCycleUnitOfWork, StoredCycleEvent } from "@mantu/learning-core";
import type { CycleEvent, LearningCycle } from "@mantu/learning-core";

type QueryResult<Row> = { rows: Row[]; rowCount: number | null };
type SqlClient = {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResult<Row>>;
  release(): void;
};
export type NeonTransactionalPool = {
  connect(): Promise<SqlClient>;
};
type CycleRow = { aggregate: unknown };
type EventRow = { event: unknown; command_fingerprint: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
function assertOwnerUuid(value: string): void {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error("learning_cycle_owner_id_invalid");
}
function assertIdentifier(value: string, field: string): void {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) throw new Error(`learning_cycle_${field}_invalid`);
}
function jsonValue<T>(value: unknown, error: string): T {
  let parsed = value;
  if (typeof parsed === "string") {
    try { parsed = JSON.parse(parsed) as unknown; } catch { throw new Error(error); }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(error);
  return parsed as T;
}

/**
 * Concrete transaction adapter for Neon serverless Pool/PoolClient.
 * The caller owns pool lifecycle and must use a transaction-capable Pool,
 * not the stateless neon() HTTP query function.
 */
export function createNeonLearningCycleRepository(pool: NeonTransactionalPool): LearningCycleRepository {
  if (!pool || typeof pool.connect !== "function") throw new Error("learning_cycle_pool_invalid");
  return {
    async transaction<T>(work: (unit: LearningCycleUnitOfWork) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      let began = false;
      try {
        await client.query("begin");
        began = true;
        await client.query("set transaction isolation level read committed");
        const unit: LearningCycleUnitOfWork = {
          async getCycleForUpdate(ownerId, cycleId) {
            assertOwnerUuid(ownerId);
            assertIdentifier(cycleId, "cycle_id");
            const result = await client.query<CycleRow>(
              `select aggregate from learning.learning_cycles
               where owner_user_id = $1::uuid and id = $2
               for update`, [ownerId, cycleId]);
            if (!result.rows[0]) return null;
            const aggregate = jsonValue<LearningCycle>(result.rows[0].aggregate, "learning_cycle_aggregate_corrupt");
            if (aggregate.ownerId !== ownerId || aggregate.id !== cycleId) throw new Error("learning_cycle_aggregate_identity_corrupt");
            return aggregate;
          },
          async getEvent(ownerId, cycleId, eventId) {
            assertOwnerUuid(ownerId);
            assertIdentifier(cycleId, "cycle_id");
            assertIdentifier(eventId, "event_id");
            // Serialize commands for this aggregate before the replay lookup. Without
            // this transaction-scoped lock, concurrent identical commands could both
            // miss the event before one waits on SELECT FOR UPDATE.
            await client.query(
              `select pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))`,
              [ownerId, cycleId]);
            const result = await client.query<EventRow>(
              `select event, command_fingerprint from learning.learning_cycle_events
               where owner_user_id = $1::uuid and cycle_id = $2 and event_id = $3`,
              [ownerId, cycleId, eventId]);
            const row = result.rows[0];
            if (!row) return null;
            return {
              event: jsonValue<CycleEvent>(row.event, "learning_cycle_event_corrupt"),
              commandFingerprint: row.command_fingerprint,
            } satisfies StoredCycleEvent;
          },
          async saveCycle(ownerId, cycleId, expectedVersion, next) {
            assertOwnerUuid(ownerId);
            assertIdentifier(cycleId, "cycle_id");
            if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 ||
                next.ownerId !== ownerId || next.id !== cycleId || next.version !== expectedVersion + 1) {
              throw new Error("learning_cycle_save_identity_invalid");
            }
            const result = await client.query(
              `update learning.learning_cycles
               set aggregate = $4::jsonb, version = $5, status = $6, updated_at = now()
               where owner_user_id = $1::uuid and id = $2 and version = $3`,
              [ownerId, cycleId, expectedVersion, JSON.stringify(next), next.version, next.status]);
            return result.rowCount === 1;
          },
          async appendEvent(record) {
            const event = record.event;
            assertOwnerUuid(event.ownerId);
            assertIdentifier(event.cycleId, "cycle_id");
            assertIdentifier(event.id, "event_id");
            if (typeof record.commandFingerprint !== "string" || record.commandFingerprint.length < 1 || record.commandFingerprint.length > 1024 ||
                typeof event.type !== "string" || event.type.length > 40 ||
                typeof event.occurredAt !== "string" || !Number.isFinite(Date.parse(event.occurredAt))) {
              throw new Error("learning_cycle_event_record_invalid");
            }
            const result = await client.query(
              `insert into learning.learning_cycle_events
                (owner_user_id, cycle_id, event_id, event_type, occurred_at, event, command_fingerprint)
               values ($1::uuid, $2, $3, $4, $5::timestamptz, $6::jsonb, $7)
               on conflict (owner_user_id, cycle_id, event_id) do nothing`,
              [event.ownerId, event.cycleId, event.id, event.type, event.occurredAt, JSON.stringify(event), record.commandFingerprint]);
            return result.rowCount === 1;
          },
          async insertOutbox(record: CycleOutboxRecord) {
            assertOwnerUuid(record.ownerId);
            assertIdentifier(record.cycleId, "cycle_id");
            assertIdentifier(record.eventId, "event_id");
            const eventTypes = ["started", "paused", "resumed", "objective_started", "objective_completed", "objective_blocked", "objective_unblocked", "objective_retry_scheduled", "completed", "cancelled"];
            if (typeof record.idempotencyKey !== "string" || !record.idempotencyKey.trim() || record.idempotencyKey.length > 300 ||
                !Number.isSafeInteger(record.aggregateVersion) || record.aggregateVersion < 2 ||
                typeof record.occurredAt !== "string" || !Number.isFinite(Date.parse(record.occurredAt)) ||
                !eventTypes.includes(record.eventType)) {
              throw new Error("learning_cycle_outbox_record_invalid");
            }
            const result = await client.query(
              `insert into learning.learning_cycle_outbox
                (idempotency_key, owner_user_id, cycle_id, event_id, event_type, aggregate_version, occurred_at)
               values ($1, $2::uuid, $3, $4, $5, $6, $7::timestamptz)
               on conflict do nothing`,
              [record.idempotencyKey, record.ownerId, record.cycleId, record.eventId, record.eventType, record.aggregateVersion, record.occurredAt]);
            return result.rowCount === 1;
          },
        };
        const result = await work(unit);
        await client.query("commit");
        began = false;
        return result;
      } catch (error) {
        if (began) {
          try { await client.query("rollback"); } catch { /* preserve original failure */ }
        }
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

/** Stable owner-scoped keyset page; a cursor advances by timestamp then event ID. */
export async function listNeonLearningCycleEvents(
  pool: NeonTransactionalPool,
  input: { ownerId: string; cycleId: string; limit: number; cursor?: { occurredAt: string; eventId: string } },
): Promise<CycleEvent[]> {
  assertOwnerUuid(input.ownerId);
  assertIdentifier(input.cycleId, "cycle_id");
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) throw new Error("learning_cycle_page_limit_invalid");
  if (input.cursor) {
    assertIdentifier(input.cursor.eventId, "event_id");
    if (!Number.isFinite(Date.parse(input.cursor.occurredAt))) throw new Error("learning_cycle_cursor_invalid");
  }
  const client = await pool.connect();
  try {
    const result = await client.query<{ event: unknown }>(
      `select event from learning.learning_cycle_events
       where owner_user_id = $1::uuid and cycle_id = $2
         and ($3::timestamptz is null or (occurred_at, event_id) > ($3::timestamptz, $4))
       order by occurred_at asc, event_id asc limit $5`,
      [input.ownerId, input.cycleId, input.cursor?.occurredAt ?? null, input.cursor?.eventId ?? null, input.limit]);
    return result.rows.map(row => {
      const event = jsonValue<CycleEvent>(row.event, "learning_cycle_event_corrupt");
      if (event.ownerId !== input.ownerId || event.cycleId !== input.cycleId ||
          typeof event.id !== "string" || typeof event.type !== "string" ||
          typeof event.occurredAt !== "string" || !Number.isFinite(Date.parse(event.occurredAt))) {
        throw new Error("learning_cycle_event_identity_corrupt");
      }
      return event;
    });
  } finally {
    client.release();
  }
}
