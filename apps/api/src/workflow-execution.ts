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
    with eligible_workflow as materialized (
      select w.id as workflow_run_id, w.user_id, t.id as task_id,
        (w.deadline_at <= now() or w.tokens_used + ${total} > w.max_total_tokens) as will_fail
      from public.workflow_runs w
      inner join public.agent_tasks t on t.workflow_run_id = w.id
      where t.id = ${input.taskId}::uuid
        and t.workflow_run_id = ${input.workflowRunId}::uuid
        and t.lease_token = ${input.leaseToken}::uuid
        and t.status in ('running','reviewing')
        and w.id = t.workflow_run_id
        and w.user_id = ${input.ownerUserId}::uuid
        and w.status in ('queued','running')
      for update of w, t
    ), task_usage as (
      update public.agent_tasks t
      set input_tokens = t.input_tokens + ${input.inputTokens},
          output_tokens = t.output_tokens + ${input.outputTokens},
          status = case when e.will_fail then 'failed' else t.status end,
          error_report = case when e.will_fail then 'Workflow token budget or deadline exceeded' else t.error_report end,
          completed_at = case when e.will_fail then now() else t.completed_at end,
          lease_token = case when e.will_fail then null else t.lease_token end,
          lease_expires_at = case when e.will_fail then null else t.lease_expires_at end
      from eligible_workflow e
      where t.id = e.task_id and t.workflow_run_id = e.workflow_run_id
      returning t.id, t.workflow_run_id, e.user_id, e.will_fail
    ), budget_update as (
      update public.workflow_runs w
      set tokens_used = w.tokens_used + ${total}
      from task_usage u
      where w.id = u.workflow_run_id and not u.will_fail
      returning w.id
    ), budget_failed as (
      update public.workflow_runs w
      set status = 'failed', completed_at = now(), tokens_used = w.tokens_used + ${total}
      from task_usage u
      where w.id = u.workflow_run_id and u.will_fail
        and w.status in ('queued','running')
      returning w.id, w.user_id, w.manual_retry_count
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended before approval',
          decided_at = now(), updated_at = now()
      from budget_failed f
      where a.workflow_run_id = f.id and a.owner_user_id = f.user_id and a.status = 'pending'
      returning a.id
    ), failed_handoffs as (
      update public.workflow_handoffs h
      set status = 'failed', completed_at = now()
      from budget_failed f
      where h.workflow_run_id = f.id and h.owner_user_id = f.user_id
        and h.status in ('pending','dispatched')
      returning h.id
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
        jsonb_build_object('task_id', ${input.taskId}::uuid, 'attempt_tokens', ${total}::integer,
          'input_tokens', ${input.inputTokens}::integer, 'output_tokens', ${input.outputTokens}::integer,
          'cancelled_approval_count', (select count(*) from cancelled_approvals))
      from budget_failed f returning id
    ), event as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select f.user_id, f.id, ${input.taskId}::uuid, 'workflow.failed',
        'Workflow stopped because its execution token budget or deadline was exceeded',
        jsonb_build_object('task_id', ${input.taskId}::uuid, 'attempt_tokens', ${total}::integer),
        'workflow.failed:budget:' || f.id::text || ':' || f.manual_retry_count::text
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



/** Requeues tasks whose worker lease expired, or fails them when attempts/deadlines are exhausted. */
export async function recoverExpiredTaskLeases(sql: ExecutionSql, batchSize = 50) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 200) throw new Error("workflow_lease_batch_invalid");
  return sql`
    with candidate as materialized (
      select t.id, t.workflow_run_id, w.user_id, t.retry_count, t.max_attempts,
        t.deadline_at, w.deadline_at as workflow_deadline_at, w.tokens_used, w.max_total_tokens,
        w.manual_retry_count, coalesce(t.input->>'role','master_brain') as role
      from public.agent_tasks t
      inner join public.workflow_runs w on w.id = t.workflow_run_id
      where t.status in ('running','reviewing') and t.lease_expires_at <= now()
        and w.status in ('queued','running')
      order by t.lease_expires_at asc, t.id
      limit ${batchSize}
      for update of t, w skip locked
    ), exhausted_workflows as materialized (
      select distinct c.workflow_run_id
      from candidate c
      where not (
        c.retry_count < c.max_attempts and c.deadline_at is not null and c.deadline_at > now()
        and c.workflow_deadline_at > now() and c.tokens_used < c.max_total_tokens
      )
    ), transitioned as (
      update public.agent_tasks t
      set status = case
            when exhausted.workflow_run_id is not null then 'failed'
            when t.retry_count < t.max_attempts and t.deadline_at is not null and t.deadline_at > now()
              and c.workflow_deadline_at > now() and c.tokens_used < c.max_total_tokens
            then 'queued' else 'failed' end,
          error_report = case
            when exhausted.workflow_run_id is not null then 'Workflow stopped because a worker lease exhausted retry/deadline/budget limits'
            when t.retry_count < t.max_attempts and t.deadline_at > now()
              and c.workflow_deadline_at > now() and c.tokens_used < c.max_total_tokens
            then 'Worker lease expired; retry scheduled'
            else 'Worker lease expired after retry/deadline/budget limit' end,
          lease_token = null, lease_expires_at = null,
          completed_at = case
            when exhausted.workflow_run_id is not null then now()
            when t.retry_count < t.max_attempts and t.deadline_at > now()
              and c.workflow_deadline_at > now() and c.tokens_used < c.max_total_tokens
            then null else now() end
      from candidate c
      left join exhausted_workflows exhausted on exhausted.workflow_run_id = c.workflow_run_id
      where t.id = c.id and t.status in ('running','reviewing')
        and t.lease_expires_at <= now()
      returning t.id as task_id, t.workflow_run_id, c.user_id,
        t.status, t.retry_count, c.role, c.manual_retry_count
    ), failed_runs as (
      update public.workflow_runs w
      set status = 'failed', completed_at = now()
      from transitioned t
      where t.workflow_run_id = w.id and t.status = 'failed'
        and w.status in ('queued','running')
      returning w.id, w.user_id, w.manual_retry_count
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended before approval',
          decided_at = now(), updated_at = now()
      from failed_runs f
      where a.workflow_run_id = f.id and a.owner_user_id = f.user_id and a.status = 'pending'
      returning a.id
    ), failed_handoffs as (
      update public.workflow_handoffs h
      set status = 'failed', completed_at = now()
      from failed_runs f
      where h.workflow_run_id = f.id and h.owner_user_id = f.user_id
        and h.status in ('pending','dispatched')
      returning h.id
    ), cancelled_tasks as (
      update public.agent_tasks t
      set status = 'cancelled', error_report = 'Workflow stopped after a task lease was exhausted',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from failed_runs f
      where t.workflow_run_id = f.id and t.status not in ('completed','failed','cancelled')
        and not exists (select 1 from transitioned tr where tr.task_id = t.id)
      returning t.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select f.user_id, 'system', 'workflow.lease_expired', 'workflow_run', f.id::text,
        jsonb_build_object('failed_task_ids', jsonb_agg(t.task_id),
          'cancelled_approval_count', (select count(*) from cancelled_approvals))
      from failed_runs f inner join transitioned t on t.workflow_run_id = f.id
      group by f.user_id, f.id
      returning id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select t.user_id, t.workflow_run_id, t.task_id,
        case when t.status = 'queued' then 'task.retrying' else 'task.failed' end,
        case when t.status = 'queued' then 'Worker lease expired; retry scheduled' else 'Task failed after worker lease expiry' end,
        jsonb_build_object('attempt', t.retry_count, 'role', t.role),
        'task.lease-expired:' || t.task_id::text || ':' || t.retry_count::text || ':' || t.manual_retry_count::text
      from transitioned t
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    ), failed_events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, event_type, message, payload, idempotency_key
      )
      select f.user_id, f.id, 'workflow.failed', 'Workflow failed after a task lease expired',
        jsonb_build_object('reason','retry_or_deadline_limit'),
        'workflow.failed:lease-expired:' || f.id::text || ':' || f.manual_retry_count::text
      from failed_runs f
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select task_id, workflow_run_id, user_id, status, retry_count, role
    from transitioned
  `;
}

/** Stops workflows that have exceeded their deadline, token ceiling, or task retry ceiling. */
export async function expireOverdueWorkflowRuns(sql: ExecutionSql, batchSize = 50) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 200) throw new Error("workflow_expiry_batch_invalid");
  const rows = await sql`
    with candidate as materialized (
      select w.id, w.user_id, w.manual_retry_count
      from public.workflow_runs w
      where w.status in ('queued','running')
        and (
          w.deadline_at <= now()
          or w.tokens_used >= w.max_total_tokens
          or exists (
            select 1 from public.agent_tasks t
            where t.workflow_run_id = w.id
              and t.status not in ('completed','failed','cancelled')
              and (t.deadline_at <= now() or t.retry_count >= t.max_attempts)
          )
        )
      order by w.deadline_at asc, w.id
      limit ${batchSize}
      for update skip locked
    ), failed_runs as (
      update public.workflow_runs w
      set status = 'failed', completed_at = now()
      from candidate c where w.id = c.id and w.status in ('queued','running')
      returning w.id, w.user_id, w.manual_retry_count
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended before approval',
          decided_at = now(), updated_at = now()
      from failed_runs f
      where a.workflow_run_id = f.id and a.owner_user_id = f.user_id and a.status = 'pending'
      returning a.id
    ), failed_tasks as (
      update public.agent_tasks t
      set status = 'failed', error_report = 'Workflow deadline, retry, or token budget exhausted',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from failed_runs f
      where t.workflow_run_id = f.id and t.status not in ('completed','failed','cancelled')
      returning t.id, t.workflow_run_id
    ), failed_handoffs as (
      update public.workflow_handoffs h
      set status = 'failed', completed_at = now()
      from failed_runs f
      where h.workflow_run_id = f.id and h.owner_user_id = f.user_id
        and h.status in ('pending','dispatched')
      returning h.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select f.user_id, 'system', 'workflow.execution_limit_exceeded', 'workflow_run', f.id::text,
        jsonb_build_object('failed_task_count', count(t.id),
          'cancelled_approval_count', (select count(*) from cancelled_approvals))
      from failed_runs f left join failed_tasks t on t.workflow_run_id = f.id
      group by f.user_id, f.id
      returning id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, event_type, message, payload, idempotency_key
      )
      select f.user_id, f.id, 'workflow.failed',
        'Workflow stopped after deadline, retry, or token budget exhaustion',
        jsonb_build_object('reason','execution_limit_exceeded'),
        'workflow.failed:execution-limit:' || f.id::text || ':' || f.manual_retry_count::text
      from failed_runs f
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select count(*)::int as failed_count from failed_runs
  `;
  return Number(rows[0]?.failed_count ?? 0);
}
