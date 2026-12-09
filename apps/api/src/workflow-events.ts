import { createDatabase } from "@mantu/db";

type EventSql = ReturnType<typeof createDatabase>["sql"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EVENT_TYPES = new Set([
  "workflow.created", "workflow.started", "workflow.completed", "workflow.failed", "workflow.cancelled",
  "task.queued", "task.started", "task.completed", "task.failed", "task.retrying", "task.waiting_approval",
  "approval.requested", "approval.approved", "approval.rejected", "approval.expired",
  "agent.handoff", "review.completed",
] as const);
export type WorkflowEventType = typeof EVENT_TYPES extends Set<infer T> ? T : never;

export type WorkflowEventInput = {
  ownerUserId: string;
  workflowRunId: string;
  taskId?: string | null;
  eventType: WorkflowEventType;
  message: string;
  payload?: Record<string, unknown>;
  idempotencyKey?: string | null;
};

function validateEvent(input: WorkflowEventInput) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId)
    || (input.taskId != null && !UUID_RE.test(input.taskId))
    || !EVENT_TYPES.has(input.eventType)
    || typeof input.message !== "string" || !input.message.trim() || input.message.length > 1200
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.message)
    || (input.idempotencyKey != null && (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,199}$/.test(input.idempotencyKey)))) {
    throw new Error("workflow_event_invalid");
  }
  if (input.payload !== undefined && (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload))) {
    throw new Error("workflow_event_payload_invalid");
  }
  const serialized = JSON.stringify(input.payload ?? {});
  if (new TextEncoder().encode(serialized).byteLength > 16 * 1024) throw new Error("workflow_event_payload_too_large");
  return serialized;
}

/** Appends a bounded event only when the workflow and optional task belong to the owner. */
export async function recordWorkflowEvent(sql: EventSql, input: WorkflowEventInput) {
  const payload = validateEvent(input);
  const rows = await sql`
    with owned_run as materialized (
      select w.id, w.user_id
      from public.workflow_runs w
      where w.id = ${input.workflowRunId}::uuid
        and w.user_id = ${input.ownerUserId}::uuid
    ), valid_task as materialized (
      select t.id
      from public.agent_tasks t
      inner join owned_run w on w.id = t.workflow_run_id
      where t.id = ${input.taskId ?? null}::uuid
    ), inserted as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select w.user_id, w.id, ${input.taskId ?? null}::uuid, ${input.eventType},
        ${input.message.trim()}, ${payload}::jsonb, ${input.idempotencyKey ?? null}
      from owned_run w
      where ${input.taskId == null} or exists (select 1 from valid_task)
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select id from inserted
  `;
  return { recorded: rows.length > 0, id: rows.length ? String(rows[0].id) : null };
}

/** Returns the newest bounded event window in chronological order for one owner. */
export async function listWorkflowEvents(sql: EventSql, ownerUserId: string, workflowRunId: string, limit = 200) {
  if (!UUID_RE.test(ownerUserId) || !UUID_RE.test(workflowRunId)
    || !Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("workflow_event_query_invalid");
  }
  return sql`
    select id, task_id, event_type, message, payload, created_at
    from (
      select id, task_id, event_type, message, payload, created_at
      from public.workflow_events
      where owner_user_id = ${ownerUserId}::uuid and workflow_run_id = ${workflowRunId}::uuid
      order by created_at desc, id desc
      limit ${limit}
    ) recent
    order by created_at asc, id asc
  `;
}
