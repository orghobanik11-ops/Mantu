import { createDatabase } from "@mantu/db";

type DeadLetterSql = ReturnType<typeof createDatabase>["sql"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Failed platform tasks are the durable dead-letter record; only the owner can inspect them. */
export async function listWorkflowDeadLetters(sql: DeadLetterSql, ownerUserId: string, limit = 50) {
  if (!UUID_RE.test(ownerUserId) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new Error("workflow_dead_letter_query_invalid");
  }
  return sql`
    select task.id as task_id, task.workflow_run_id, workflow.status as workflow_status,
      coalesce(task.input->>'role','master_brain') as agent_role,
      task.task_name, task.error_report as failure_reason, task.retry_count,
      task.max_attempts, task.completed_at as failed_at,
      left(coalesce(task.input->>'prompt',''),2000) as prompt_excerpt,
      left(coalesce(task.output->>'content',''),2000) as output_excerpt,
      workflow.deadline_at, workflow.tokens_used, workflow.max_total_tokens,
      workflow.manual_retry_count,
      (
        workflow.status = 'failed' and workflow.deadline_at > now()
        and workflow.tokens_used < workflow.max_total_tokens and workflow.manual_retry_count < 2
        and not exists (select 1 from public.workflow_approvals approval
          where approval.workflow_run_id = workflow.id
            and approval.status in ('pending','rejected','expired','cancelled'))
        and not exists (select 1 from public.workflow_handoffs handoff
          where handoff.workflow_run_id = workflow.id
            and handoff.status in ('pending','dispatched','failed','expired'))
        and not exists (select 1 from public.agent_tasks terminal
          where terminal.workflow_run_id = workflow.id
            and terminal.status in ('failed','cancelled') and coalesce(terminal.deadline_at, workflow.deadline_at) <= now())
      ) as retryable
    from public.agent_tasks task
    inner join public.workflow_runs workflow on workflow.id = task.workflow_run_id
    where workflow.user_id = ${ownerUserId}::uuid and task.status = 'failed'
    order by task.completed_at desc nulls last, task.id
    limit ${limit}
  `;
}

/**
 * Reopens a failed workflow only when its deadline and token budget remain valid,
 * and no denied/expired approval or failed handoff would be bypassed. All failed
 * and cancelled tasks are reset together; dependency-ready tasks are returned for
 * immediate queue delivery. Manual retries are capped at two per workflow.
 */
export async function retryWorkflowDeadLetter(
  sql: DeadLetterSql,
  input: { ownerUserId: string; taskId: string },
) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.taskId)) {
    throw new Error("workflow_dead_letter_identity_invalid");
  }
  return sql`
    with eligible as materialized (
      select workflow.id, workflow.user_id, workflow.deadline_at as workflow_deadline_at
      from public.workflow_runs workflow
      inner join public.agent_tasks failed on failed.workflow_run_id = workflow.id
      where workflow.user_id = ${input.ownerUserId}::uuid
        and failed.id = ${input.taskId}::uuid
        and failed.status = 'failed'
        and workflow.status = 'failed'
        and workflow.deadline_at > now()
        and workflow.tokens_used < workflow.max_total_tokens
        and workflow.manual_retry_count < 2
        and not exists (
          select 1 from public.agent_tasks terminal
          where terminal.workflow_run_id = workflow.id
            and terminal.status in ('failed','cancelled')
            and terminal.deadline_at <= now()
        )
        and not exists (
          select 1 from public.workflow_approvals approval
          where approval.workflow_run_id = workflow.id
            and approval.status in ('pending','rejected','expired','cancelled')
        )
        and not exists (
          select 1 from public.workflow_handoffs handoff
          where handoff.workflow_run_id = workflow.id
            and handoff.status in ('pending','dispatched','failed','expired')
        )
      for update of workflow
    ), reset_tasks as (
      update public.agent_tasks task
      set status = 'queued', retry_count = 0, started_at = null, completed_at = null,
          deadline_at = coalesce(task.deadline_at, eligible.workflow_deadline_at),
          error_report = null, output = null, lease_token = null, lease_expires_at = null
      from eligible
      where task.workflow_run_id = eligible.id
        and task.status in ('failed','cancelled')
        and coalesce(task.deadline_at, eligible.workflow_deadline_at) > now()
      returning task.id, task.workflow_run_id
    ), reopened as (
      update public.workflow_runs workflow
      set status = 'queued', completed_at = null, result = null,
          manual_retry_count = workflow.manual_retry_count + 1
      from eligible
      where workflow.id = eligible.id
        and exists (select 1 from reset_tasks)
      returning workflow.id, workflow.user_id, workflow.manual_retry_count
    ), ready_tasks as (
      select task.id, task.workflow_run_id,
        coalesce(task.input->>'role','master_brain') as role
      from public.agent_tasks task
      inner join reset_tasks reset on reset.id = task.id
      where task.status = 'queued'
        and not exists (
          select 1 from public.task_dependencies dependency_link
          inner join public.agent_tasks dependency on dependency.id = dependency_link.depends_on_task_id
          where dependency_link.task_id = task.id and dependency.status <> 'completed'
        )
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select reopened.user_id, 'user', 'workflow.dead_letter.retried', 'workflow_run', reopened.id::text,
        jsonb_build_object('failed_task_id', ${input.taskId}, 'manual_retry_count', reopened.manual_retry_count,
          'requeued_task_count', (select count(*) from reset_tasks))
      from reopened
      returning id
    ), event as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, event_type, message, payload, idempotency_key
      )
      select reopened.user_id, reopened.id, 'workflow.retrying',
        'Owner requested a bounded retry from the dead-letter queue',
        jsonb_build_object('failed_task_id', ${input.taskId}, 'manual_retry_count', reopened.manual_retry_count),
        'workflow.dead-letter.retry:' || reopened.id::text || ':' || reopened.manual_retry_count::text
      from reopened
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select reopened.id as workflow_run_id, ready_tasks.id as task_id,
      case when ready_tasks.role = 'master_brain' then reviewer.id else null end as reviewer_task_id
    from reopened
    inner join ready_tasks on ready_tasks.workflow_run_id = reopened.id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = reopened.id and input->>'role' = 'reviewer' and status = 'queued'
      order by created_at desc limit 1
    ) reviewer on ready_tasks.role = 'master_brain'
  `;
}
