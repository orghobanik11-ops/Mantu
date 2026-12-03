import { createDatabase } from "@mantu/db";

type EngineeringQueue = { send(message: unknown, options?: { contentType?: "json" | "text" | "bytes" | "v8" }): Promise<void> };
type DispatcherEnv = { LEARNING_DATABASE_URL?: string; ENGINEERING_QUEUE?: EngineeringQueue };

const MAX_BATCH = 10;
const LEASE_SECONDS = 120;
const MAX_BACKOFF_SECONDS = 1800;
const MAX_DISPATCH_ATTEMPTS = 10;

export function calculateEngineeringOutboxRetryDelay(attempts: number): number {
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error("engineering_dispatch_attempt_invalid");
  return Math.min(MAX_BACKOFF_SECONDS, 15 * (2 ** Math.min(7, attempts - 1)));
}

/** Publishes durable engineering outbox records at-least-once. Consumers must deduplicate by idempotency_key and claim task leases. */
export async function processEngineeringOutbox(env: DispatcherEnv): Promise<{ sent: number; deferred: number }> {
  if (!env.LEARNING_DATABASE_URL || !env.ENGINEERING_QUEUE) return { sent: 0, deferred: 0 };
  const { sql } = createDatabase(env.LEARNING_DATABASE_URL);
  let sent = 0;
  let deferred = 0;
  await sql`
    update learning.engineering_task_outbox
    set status = 'failed', lease_expires_at = null,
        last_error = coalesce(last_error, 'engineering_dispatch_attempts_exhausted')
    where attempts >= ${MAX_DISPATCH_ATTEMPTS}
      and (status in ('pending','failed') or (status = 'dispatching' and lease_expires_at < now()))
  `;
  for (let index = 0; index < MAX_BATCH; index += 1) {
    const claimed = await sql`
      with candidate as (
        select outbox.id from learning.engineering_task_outbox outbox
        inner join learning.engineering_tasks task
          on task.id = outbox.task_id and task.run_id = outbox.run_id and task.owner_user_id = outbox.owner_user_id
        inner join learning.engineering_runs eng_run
          on eng_run.id = outbox.run_id and eng_run.owner_user_id = outbox.owner_user_id
        where outbox.attempts < ${MAX_DISPATCH_ATTEMPTS}
          and task.status = 'queued' and eng_run.status in ('queued','running')
          and ((outbox.status in ('pending','failed') and outbox.next_attempt_at <= now())
            or (outbox.status = 'dispatching' and outbox.lease_expires_at < now()))
        order by outbox.id for update of outbox skip locked limit 1
      )
      update learning.engineering_task_outbox outbox
      set status = 'dispatching', attempts = attempts + 1,
          lease_expires_at = now() + (${LEASE_SECONDS}::text || ' seconds')::interval, last_error = null
      from candidate where outbox.id = candidate.id
      returning outbox.id, outbox.owner_user_id, outbox.run_id, outbox.task_id,
        outbox.idempotency_key, outbox.payload, outbox.attempts
    `;
    if (!claimed.length) break;
    const row = claimed[0];
    const payload = typeof row.payload === "string" ? JSON.parse(row.payload) as Record<string, unknown> : row.payload as Record<string, unknown>;
    const message = { ...payload, outbox_id: String(row.id), owner_user_id: String(row.owner_user_id), run_id: String(row.run_id), task_id: String(row.task_id), idempotency_key: String(row.idempotency_key) };
    try {
      await env.ENGINEERING_QUEUE.send(message, { contentType: "json" });
      const updated = await sql`
        update learning.engineering_task_outbox
        set status = 'sent', sent_at = now(), lease_expires_at = null, last_error = null
        where id = ${row.id} and status = 'dispatching' and lease_expires_at > now()
        returning id
      `;
      if (updated.length) sent += 1; else deferred += 1;
    } catch (error) {
      const attempts = Number(row.attempts ?? 1);
      const delaySeconds = calculateEngineeringOutboxRetryDelay(Math.max(1, attempts));
      const reason = error instanceof Error ? error.message.slice(0, 400) : "engineering_queue_send_failed";
      await sql`
        update learning.engineering_task_outbox set status = 'failed',
          next_attempt_at = now() + (${delaySeconds}::text || ' seconds')::interval,
          lease_expires_at = null, last_error = ${reason}
        where id = ${row.id} and status = 'dispatching'
      `;
      deferred += 1;
    }
  }
  return { sent, deferred };
}
