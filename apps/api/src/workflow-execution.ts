import { createDatabase } from "@mantu/db";

type ExecutionSql = ReturnType<typeof createDatabase>["sql"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type TokenUsageInput = {
  ownerUserId: string;
  workflowRunId: string;
  taskId: string;
  leaseToken: string;
  inputTokens: number;
  outputTokens: number;
};

/** Fenced token accounting. A stale worker cannot charge or complete a task after losing its lease. */
export async function recordWorkflowTokenUsage(sql: ExecutionSql, input: TokenUsageInput) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId)
    || !UUID_RE.test(input.taskId) || !UUID_RE.test(input.leaseToken)
    || !Number.isSafeInteger(input.inputTokens) || input.inputTokens < 0 || input.inputTokens > 1_000_000
    || !Number.isSafeInteger(input.outputTokens) || input.outputTokens < 0 || input.outputTokens > 1_000_000) {
    throw new Error("workflow_token_usage_invalid");
  }
  const total = input.inputTokens + input.outputTokens;
  const rows = await sql`
    with task_usage as (
      update public.agent_tasks t
      set input_tokens = t.input_tokens + ${input.inputTokens},
          output_tokens = t.output_tokens + ${input.outputTokens}
      from public.workflow_runs w
      where t.id = ${input.taskId}::uuid
        and t.workflow_run_id = ${input.workflowRunId}::uuid
        and t.lease_token = ${input.leaseToken}::uuid
        and t.status in ('running','reviewing')
        and w.id = t.workflow_run_id
        and w.user_id = ${input.ownerUserId}::uuid
        and w.status in ('queued','running')
      returning t.id, t.workflow_run_id
    ), budget_update as (
      update public.workflow_runs w
      set tokens_used = w.tokens_used + ${total}
      from task_usage u
      where w.id = u.workflow_run_id
        and w.deadline_at > now()
        and w.tokens_used + ${total} <= w.max_total_tokens
      returning w.id
    ), budget_failed as (
      update public.workflow_runs w
      set status = 'failed', completed_at = now()
      from task_usage u
      where w.id = u.workflow_run_id
        and w.status in ('queued','running')
        and (w.deadline_at <= now() or w.tokens_used + ${total} > w.max_total_tokens)
        and not exists (select 1 from budget_update)
      returning w.id, w.user_id
    ), failed_task as (
      update public.agent_tasks t
      set status = 'failed', error_report = 'Workflow token budget or deadline exceeded',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from budget_failed f
      where t.id = ${input.taskId}::uuid and t.workflow_run_id = f.id
      returning t.id, f.id as workflow_run_id, f.user_id
    ), cancelled_tasks as (
      update public.agent_tasks t
      set status = 'cancelled', error_report = 'Workflow stopped after execution budget exhaustion',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from budget_failed f
      where t.workflow_run_id = f.id and t.id <> ${input.taskId}::uuid
        and t.status not in ('completed','failed','cancelled')
      returning t.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select f.user_id, 'system', 'workflow.budget_exceeded', 'workflow_run', f.id::text,
        jsonb_build_object('task_id', ${input.taskId}, 'attempt_tokens', ${total},
          'input_tokens', ${input.inputTokens}, 'output_tokens', ${input.outputTokens})
      from budget_failed f returning id
    ), event as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select f.user_id, f.id, ${input.taskId}::uuid, 'workflow.failed',
        'Workflow stopped because its execution token budget or deadline was exceeded',
        jsonb_build_object('task_id', ${input.taskId}, 'attempt_tokens', ${total}),
        'workflow.failed:budget:' || f.id::text
      from budget_failed f
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select
      (select count(*)::int from task_usage) as lease_valid,
      (select count(*)::int from budget_update) as accepted,
      (select count(*)::int from budget_failed) as failed
  `;
  const row = rows[0] ?? {};
  return {
    leaseValid: Number(row.lease_valid ?? 0) > 0,
    accepted: Number(row.accepted ?? 0) > 0,
    failed: Number(row.failed ?? 0) > 0,
  };
}
