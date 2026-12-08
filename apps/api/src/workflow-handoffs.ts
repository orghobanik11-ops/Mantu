import { createDatabase } from "@mantu/db";
import { createAgentHandoff, parseAgentHandoff } from "@mantu/orchestrator";
import { recordWorkflowEvent } from "./workflow-events.js";

type HandoffSql = ReturnType<typeof createDatabase>["sql"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const AGENT_TYPE_RE = /^[a-z][a-z0-9_]{1,63}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/;

function canonical(value: unknown, depth = 0): string {
  if (depth > 8) throw new Error("workflow_handoff_payload_invalid");
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length > 100) throw new Error("workflow_handoff_payload_too_large");
    return `[${value.map(item => canonical(item, depth + 1)).join(",")}]`;
  }
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("workflow_handoff_payload_invalid");
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length > 100) throw new Error("workflow_handoff_payload_too_large");
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item, depth + 1)}`).join(",")}}`;
}

async function digest(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export type CreateWorkflowHandoffInput = {
  ownerUserId: string;
  workflowRunId: string;
  sourceTaskId: string;
  sourceLeaseToken: string;
  sourceAgentType: string;
  targetAgentType: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  ttlMs?: number;
};

export async function createWorkflowHandoff(sql: HandoffSql, input: CreateWorkflowHandoffInput) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId)
    || !UUID_RE.test(input.sourceTaskId) || !UUID_RE.test(input.sourceLeaseToken)
    || !AGENT_TYPE_RE.test(input.sourceAgentType) || !AGENT_TYPE_RE.test(input.targetAgentType)
    || input.sourceAgentType === "reviewer" || input.targetAgentType === "reviewer" || input.targetAgentType === "master_brain"
    || input.sourceAgentType === input.targetAgentType || !IDEMPOTENCY_RE.test(input.idempotencyKey)
    || !input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)
    || typeof input.payload.prompt !== "string" || !input.payload.prompt.trim() || input.payload.prompt.length > 4000) {
    throw new Error("workflow_handoff_invalid");
  }
  const evidenceRefs = input.payload.evidence_refs ?? [];
  if (!Array.isArray(evidenceRefs) || evidenceRefs.length > 50
    || evidenceRefs.some(ref => typeof ref !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(ref))
    || new Set(evidenceRefs).size !== evidenceRefs.length) {
    throw new Error("workflow_handoff_evidence_refs_invalid");
  }
  const normalizedPayload = { ...input.payload, evidence_refs: [...evidenceRefs] as string[] };
  const payloadJson = canonical(normalizedPayload);
  if (new TextEncoder().encode(payloadJson).byteLength > 32 * 1024) throw new Error("workflow_handoff_payload_too_large");
  const ttlMs = input.ttlMs ?? 5 * 60_000;
  const now = Date.now();
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 30_000 || ttlMs > 24 * 60 * 60_000) throw new Error("workflow_handoff_ttl_invalid");
  const payloadDigest = await digest(payloadJson);
  const envelope = parseAgentHandoff(createAgentHandoff({
    handoffId: input.idempotencyKey,
    runId: input.workflowRunId,
    taskId: input.sourceTaskId,
    sourceAgentId: input.sourceAgentType,
    targetAgentId: input.targetAgentType,
    idempotencyKey: input.idempotencyKey,
    payload: normalizedPayload,
    evidenceRefs: evidenceRefs as string[],
  }, { now, ttlMs }), now);

  const rows = await sql`
    with eligible as materialized (
      select w.id as workflow_run_id, w.user_id as owner_user_id, w.deadline_at,
        s.id as source_task_id, s.priority
      from public.workflow_runs w
      inner join public.agent_tasks s on s.workflow_run_id = w.id
      where w.id = ${input.workflowRunId}::uuid
        and w.user_id = ${input.ownerUserId}::uuid
        and w.status in ('queued','running') and w.deadline_at > now()
        and s.id = ${input.sourceTaskId}::uuid
        and s.status in ('running','reviewing')
        and s.lease_token = ${input.sourceLeaseToken}::uuid
        and s.lease_expires_at > now()
        and coalesce(s.input->>'role','master_brain') = ${input.sourceAgentType}
      for update of w, s
    ), existing as materialized (
      select id, target_task_id, status, expires_at, payload_digest
      from public.workflow_handoffs
      where owner_user_id = ${input.ownerUserId}::uuid
        and idempotency_key = ${input.idempotencyKey}
    ), reserved_agent as materialized (
      update public.agents a
      set active_task_count = a.active_task_count + 1, last_assigned_at = now()
      where a.id = (
        select candidate.id
        from public.agents candidate
        inner join eligible e on true
        where candidate.agent_type = ${input.targetAgentType}
          and candidate.enabled = true
          and (candidate.user_id is null or candidate.user_id = e.owner_user_id)
          and candidate.active_task_count < case
            when nullif(candidate.config #>> '{manifest,maxConcurrentTasks}', '') is not null
              and translate(candidate.config #>> '{manifest,maxConcurrentTasks}', '0123456789', '') = ''
              and length(candidate.config #>> '{manifest,maxConcurrentTasks}') <= 3
              and (candidate.config #>> '{manifest,maxConcurrentTasks}')::int between 1 and 100
              then (candidate.config #>> '{manifest,maxConcurrentTasks}')::int
            else 3
          end
          and not exists (select 1 from existing)
        order by
          (candidate.user_id is not null) desc,
          case
            when nullif(candidate.config #>> '{manifest,priority}', '') is not null
              and translate(candidate.config #>> '{manifest,priority}', '0123456789', '') = ''
              and length(candidate.config #>> '{manifest,priority}') <= 4
              and (candidate.config #>> '{manifest,priority}')::int between 0 and 1000
              then (candidate.config #>> '{manifest,priority}')::int
            else 0
          end desc,
          candidate.active_task_count::numeric / case
            when nullif(candidate.config #>> '{manifest,maxConcurrentTasks}', '') is not null
              and translate(candidate.config #>> '{manifest,maxConcurrentTasks}', '0123456789', '') = ''
              and length(candidate.config #>> '{manifest,maxConcurrentTasks}') <= 3
              and (candidate.config #>> '{manifest,maxConcurrentTasks}')::int between 1 and 100
              then (candidate.config #>> '{manifest,maxConcurrentTasks}')::int
            else 3
          end asc,
          candidate.last_assigned_at asc nulls first,
          candidate.id
        limit 1
        for update of candidate skip locked
      )
      returning a.id, a.agent_type, a.user_id
    ), target_task as (
      insert into public.agent_tasks (
        workflow_run_id, agent_id, task_name, task_description, input, status, priority,
        deadline_at, max_attempts, capacity_reserved
      )
      select e.workflow_run_id, a.id, ${"Handoff: " + input.targetAgentType},
        ${String(input.payload.prompt).slice(0, 500)},
        ${JSON.stringify({
          role: input.targetAgentType,
          prompt: input.payload.prompt,
          handoff_id: envelope.handoffId,
          source_task_id: input.sourceTaskId,
          handoff_payload: normalizedPayload,
        })}::jsonb,
        'queued', e.priority, least(e.deadline_at, to_timestamp(${envelope.expiresAt / 1000})), 2, true
      from eligible e cross join reserved_agent a
      where not exists (select 1 from existing)
      returning id, workflow_run_id
    ), paused_source as (
      update public.agent_tasks s
      set status = 'waiting_handoff', error_report = 'Awaiting agent handoff',
          lease_token = null, lease_expires_at = null
      from target_task t, eligible e
      where s.id = e.source_task_id and s.workflow_run_id = t.workflow_run_id
        and s.status in ('running','reviewing') and s.lease_token = ${input.sourceLeaseToken}::uuid
      returning s.id
    ), inserted as (
      insert into public.workflow_handoffs (
        owner_user_id, workflow_run_id, source_task_id, target_task_id,
        source_agent_type, target_agent_type, handoff_id, idempotency_key,
        payload, payload_digest, expires_at
      )
      select e.owner_user_id, e.workflow_run_id, e.source_task_id, t.id,
        ${input.sourceAgentType}, ${input.targetAgentType}, ${envelope.handoffId},
        ${input.idempotencyKey}, ${payloadJson}::jsonb, ${payloadDigest},
        to_timestamp(${envelope.expiresAt / 1000})
      from eligible e inner join target_task t on t.workflow_run_id = e.workflow_run_id
      where exists (select 1 from paused_source)
      on conflict (owner_user_id, idempotency_key) do nothing
      returning id, target_task_id, status, expires_at, result
    ), exact_retry as (
      select h.id, h.target_task_id, h.status, h.expires_at, h.result
      from public.workflow_handoffs h
      where h.owner_user_id = ${input.ownerUserId}::uuid
        and h.idempotency_key = ${input.idempotencyKey}
        and h.workflow_run_id = ${input.workflowRunId}::uuid
        and h.source_task_id = ${input.sourceTaskId}::uuid
        and h.target_agent_type = ${input.targetAgentType}
        and h.payload_digest = ${payloadDigest}
    ), retry_pause as (
      update public.agent_tasks source
      set status = 'waiting_handoff', error_report = 'Awaiting agent handoff',
          lease_token = null, lease_expires_at = null
      from exact_retry handoff
      where handoff.status in ('pending','dispatched')
        and source.id = ${input.sourceTaskId}::uuid
        and source.workflow_run_id = ${input.workflowRunId}::uuid
        and source.status in ('running','reviewing')
        and source.lease_token = ${input.sourceLeaseToken}::uuid
        and source.lease_expires_at > now()
      returning source.id
    )
    select id, target_task_id, status, expires_at, result from inserted
    union all
    select id, target_task_id, status, expires_at, result from exact_retry
    limit 1
  `;
  if (!rows.length) throw new Error("workflow_handoff_source_or_target_not_eligible");
  try {
    await recordWorkflowEvent(sql, {
      ownerUserId: input.ownerUserId, workflowRunId: input.workflowRunId, taskId: input.sourceTaskId,
      eventType: "agent.handoff", message: `Task handed from ${input.sourceAgentType} to ${input.targetAgentType}`,
      payload: { target_task_id: String(rows[0].target_task_id), handoff_id: envelope.handoffId, payload_digest: payloadDigest, evidence_refs: envelope.evidenceRefs ?? [] },
      idempotencyKey: `handoff.created:${String(rows[0].id)}`,
    });
  } catch { /* Durable handoff row and task state remain authoritative. */ }
  return {
    id: String(rows[0].id),
    targetTaskId: String(rows[0].target_task_id),
    status: String(rows[0].status),
    expiresAt: String(rows[0].expires_at),
    handoffId: envelope.handoffId,
    payloadDigest,
    result: rows[0].result && typeof rows[0].result === "object" ? rows[0].result as Record<string, unknown> : null,
  };
}

export type CompleteWorkflowHandoffInput = {
  ownerUserId: string;
  workflowRunId: string;
  targetTaskId: string;
  handoffId: string;
  result: Record<string, unknown>;
};

export async function completeWorkflowHandoff(sql: HandoffSql, input: CompleteWorkflowHandoffInput) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId) || !UUID_RE.test(input.targetTaskId)
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(input.handoffId)
    || !input.result || typeof input.result !== "object" || Array.isArray(input.result)) {
    throw new Error("workflow_handoff_result_invalid");
  }
  const resultJson = canonical(input.result);
  if (new TextEncoder().encode(resultJson).byteLength > 32 * 1024) throw new Error("workflow_handoff_result_too_large");
  const rows = await sql`
    with eligible as materialized (
      select h.id, h.workflow_run_id, h.source_task_id, h.target_task_id,
        h.owner_user_id, h.source_agent_type
      from public.workflow_handoffs h
      inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
      inner join public.agent_tasks target on target.id = h.target_task_id
        and target.workflow_run_id = h.workflow_run_id and target.status = 'completed'
      inner join public.agent_tasks source on source.id = h.source_task_id
        and source.workflow_run_id = h.workflow_run_id and source.status = 'waiting_handoff'
      where h.owner_user_id = ${input.ownerUserId}::uuid
        and h.workflow_run_id = ${input.workflowRunId}::uuid
        and h.target_task_id = ${input.targetTaskId}::uuid
        and h.handoff_id = ${input.handoffId}
        and h.status in ('pending','dispatched') and h.expires_at > now()
        and w.status in ('queued','running')
      for update of h, source
    ), completed as (
      update public.workflow_handoffs h
      set status = 'completed', result = ${resultJson}::jsonb, completed_at = now()
      from eligible e where h.id = e.id
      returning h.id, h.workflow_run_id, h.source_task_id, h.target_task_id, h.owner_user_id
    ), resumed as (
      update public.agent_tasks source
      set input = jsonb_set(coalesce(source.input, '{}'::jsonb), '{handoff_result}', ${resultJson}::jsonb, true),
          status = 'queued', error_report = null, completed_at = null,
          lease_token = null, lease_expires_at = null
      from completed h
      where source.id = h.source_task_id and source.workflow_run_id = h.workflow_run_id
        and source.status = 'waiting_handoff'
      returning source.id, source.workflow_run_id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select h.owner_user_id, h.workflow_run_id, h.source_task_id, 'agent.handoff',
        'Agent handoff completed; source task resumed',
        jsonb_build_object('handoff_id', h.id, 'target_task_id', h.target_task_id),
        'handoff.completed:' || h.id::text
      from completed h inner join resumed r on r.id = h.source_task_id
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select h.id as handoff_id, r.id as source_task_id, r.workflow_run_id
    from completed h inner join resumed r on r.id = h.source_task_id
    where exists (select 1 from events)
  `;
  if (!rows.length) return null;
  return {
    handoffId: String(rows[0].handoff_id),
    sourceTaskId: String(rows[0].source_task_id),
    workflowRunId: String(rows[0].workflow_run_id),
  };
}

export async function markWorkflowHandoffDispatched(
  sql: HandoffSql,
  input: { ownerUserId: string; handoffId: string; delivery: "target" | "source" },
) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.handoffId)) throw new Error("workflow_handoff_dispatch_invalid");
  if (input.delivery === "target") {
    await sql`
      update public.workflow_handoffs
      set status = 'dispatched', target_dispatched_at = coalesce(target_dispatched_at, now())
      where id = ${input.handoffId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
        and status in ('pending','dispatched') and target_dispatched_at is null
    `;
  } else {
    await sql`
      update public.workflow_handoffs
      set source_dispatched_at = coalesce(source_dispatched_at, now())
      where id = ${input.handoffId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
        and status = 'completed' and source_dispatched_at is null
    `;
  }
}

export async function recoverWorkflowHandoffDeliveries(sql: HandoffSql, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("workflow_handoff_recovery_limit_invalid");
  return sql`
    select h.id as handoff_id, h.owner_user_id, h.workflow_run_id,
      h.target_task_id as task_id, 'target'::text as delivery,
      reviewer.id as reviewer_task_id
    from public.workflow_handoffs h
    inner join public.agent_tasks t on t.id = h.target_task_id and t.status = 'queued'
    inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = h.workflow_run_id and input->>'role' = 'reviewer'
        and status not in ('completed','failed','cancelled')
      order by created_at desc limit 1
    ) reviewer on true
    where h.status in ('pending','dispatched') and h.target_dispatched_at is null
      and h.expires_at > now() and w.status in ('queued','running')
    union all
    select h.id as handoff_id, h.owner_user_id, h.workflow_run_id,
      h.source_task_id as task_id, 'source'::text as delivery,
      reviewer.id as reviewer_task_id
    from public.workflow_handoffs h
    inner join public.agent_tasks t on t.id = h.source_task_id and t.status = 'queued'
    inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = h.workflow_run_id and input->>'role' = 'reviewer'
        and status not in ('completed','failed','cancelled')
      order by created_at desc limit 1
    ) reviewer on true
    where h.status = 'completed' and h.source_dispatched_at is null
      and h.expires_at > now() and w.status in ('queued','running')
    order by delivery, handoff_id
    limit ${limit}
  `;
}


/** Expires stalled handoffs and fails their suspended source tasks safely. */
export async function expireWorkflowHandoffs(sql: HandoffSql, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("workflow_handoff_expiry_limit_invalid");
  const rows = await sql`
    with candidate as materialized (
      select h.id, h.owner_user_id, h.workflow_run_id, h.source_task_id, h.target_task_id
      from public.workflow_handoffs h
      inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
      where h.status in ('pending','dispatched') and h.expires_at <= now()
        and w.status in ('queued','running')
      order by h.expires_at asc, h.id
      limit ${limit}
      for update of h, w skip locked
    ), expired as (
      update public.workflow_handoffs h
      set status = 'expired', completed_at = now()
      from candidate c where h.id = c.id
      returning h.id, h.owner_user_id, h.workflow_run_id, h.source_task_id, h.target_task_id
    ), failed_runs as (
      update public.workflow_runs w
      set status = 'failed', completed_at = now()
      from expired e where w.id = e.workflow_run_id and w.user_id = e.owner_user_id
        and w.status in ('queued','running')
      returning w.id, w.user_id
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended after agent handoff expired',
          decided_at = now(), updated_at = now()
      from failed_runs w where a.workflow_run_id = w.id and a.owner_user_id = w.user_id
        and a.status = 'pending'
      returning a.id
    ), failed_handoffs as (
      update public.workflow_handoffs h
      set status = 'failed', completed_at = now()
      from failed_runs w where h.workflow_run_id = w.id and h.owner_user_id = w.user_id
        and h.status in ('pending','dispatched')
        and not exists (select 1 from expired e where e.id = h.id)
      returning h.id
    ), failed_tasks as (
      update public.agent_tasks t
      set status = 'failed', error_report = 'Agent handoff expired',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from expired e
      where t.id in (e.source_task_id, e.target_task_id)
        and t.workflow_run_id = e.workflow_run_id
        and t.status not in ('completed','failed','cancelled')
      returning t.id, t.workflow_run_id
    ), cancelled_tasks as (
      update public.agent_tasks t
      set status = 'cancelled', error_report = 'Workflow stopped after handoff expiry',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from failed_runs f
      where t.workflow_run_id = f.id and t.status not in ('completed','failed','cancelled')
        and not exists (select 1 from expired e where e.workflow_run_id = t.workflow_run_id
          and t.id in (e.source_task_id, e.target_task_id))
      returning t.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select e.owner_user_id, 'system', 'workflow.handoff_expired', 'workflow_handoff', e.id::text,
        jsonb_build_object('source_task_id', e.source_task_id, 'target_task_id', e.target_task_id,
          'cancelled_approval_count', (select count(*) from cancelled_approvals),
          'failed_handoff_count', (select count(*) from failed_handoffs))
      from expired e returning id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select e.owner_user_id, e.workflow_run_id, e.source_task_id, 'agent.handoff',
        'Agent handoff expired; workflow stopped',
        jsonb_build_object('handoff_id', e.id, 'target_task_id', e.target_task_id),
        'handoff.expired:' || e.id::text
      from expired e
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select count(*)::int as expired_count from expired
  `;
  return Number(rows[0]?.expired_count ?? 0);
}

              then (candidate.config #>> '{manifest,maxConcurrentTasks}')::int
            else 3
          end
          and not exists (select 1 from existing)
        order by
          (candidate.user_id is not null) desc,
          case
            when candidate.config #>> '{manifest,priority}' ~ '^(1000|[1-9][0-9]{0,2}|0)
        for update of candidate skip locked
      )
      returning a.id, a.agent_type, a.user_id
    ), target_task as (
      insert into public.agent_tasks (
        workflow_run_id, agent_id, task_name, task_description, input, status, priority,
        deadline_at, max_attempts, capacity_reserved
      )
      select e.workflow_run_id, a.id, ${"Handoff: " + input.targetAgentType},
        ${String(input.payload.prompt).slice(0, 500)},
        ${JSON.stringify({
          role: input.targetAgentType,
          prompt: input.payload.prompt,
          handoff_id: envelope.handoffId,
          source_task_id: input.sourceTaskId,
          handoff_payload: normalizedPayload,
        })}::jsonb,
        'queued', e.priority, least(e.deadline_at, to_timestamp(${envelope.expiresAt / 1000})), 2, true
      from eligible e cross join reserved_agent a
      where not exists (select 1 from existing)
      returning id, workflow_run_id
    ), paused_source as (
      update public.agent_tasks s
      set status = 'waiting_handoff', error_report = 'Awaiting agent handoff',
          lease_token = null, lease_expires_at = null
      from target_task t, eligible e
      where s.id = e.source_task_id and s.workflow_run_id = t.workflow_run_id
        and s.status in ('running','reviewing') and s.lease_token = ${input.sourceLeaseToken}::uuid
      returning s.id
    ), inserted as (
      insert into public.workflow_handoffs (
        owner_user_id, workflow_run_id, source_task_id, target_task_id,
        source_agent_type, target_agent_type, handoff_id, idempotency_key,
        payload, payload_digest, expires_at
      )
      select e.owner_user_id, e.workflow_run_id, e.source_task_id, t.id,
        ${input.sourceAgentType}, ${input.targetAgentType}, ${envelope.handoffId},
        ${input.idempotencyKey}, ${payloadJson}::jsonb, ${payloadDigest},
        to_timestamp(${envelope.expiresAt / 1000})
      from eligible e inner join target_task t on t.workflow_run_id = e.workflow_run_id
      where exists (select 1 from paused_source)
      on conflict (owner_user_id, idempotency_key) do nothing
      returning id, target_task_id, status, expires_at, result
    ), exact_retry as (
      select h.id, h.target_task_id, h.status, h.expires_at, h.result
      from public.workflow_handoffs h
      where h.owner_user_id = ${input.ownerUserId}::uuid
        and h.idempotency_key = ${input.idempotencyKey}
        and h.workflow_run_id = ${input.workflowRunId}::uuid
        and h.source_task_id = ${input.sourceTaskId}::uuid
        and h.target_agent_type = ${input.targetAgentType}
        and h.payload_digest = ${payloadDigest}
    ), retry_pause as (
      update public.agent_tasks source
      set status = 'waiting_handoff', error_report = 'Awaiting agent handoff',
          lease_token = null, lease_expires_at = null
      from exact_retry handoff
      where handoff.status in ('pending','dispatched')
        and source.id = ${input.sourceTaskId}::uuid
        and source.workflow_run_id = ${input.workflowRunId}::uuid
        and source.status in ('running','reviewing')
        and source.lease_token = ${input.sourceLeaseToken}::uuid
        and source.lease_expires_at > now()
      returning source.id
    )
    select id, target_task_id, status, expires_at, result from inserted
    union all
    select id, target_task_id, status, expires_at, result from exact_retry
    limit 1
  `;
  if (!rows.length) throw new Error("workflow_handoff_source_or_target_not_eligible");
  try {
    await recordWorkflowEvent(sql, {
      ownerUserId: input.ownerUserId, workflowRunId: input.workflowRunId, taskId: input.sourceTaskId,
      eventType: "agent.handoff", message: `Task handed from ${input.sourceAgentType} to ${input.targetAgentType}`,
      payload: { target_task_id: String(rows[0].target_task_id), handoff_id: envelope.handoffId, payload_digest: payloadDigest, evidence_refs: envelope.evidenceRefs ?? [] },
      idempotencyKey: `handoff.created:${String(rows[0].id)}`,
    });
  } catch { /* Durable handoff row and task state remain authoritative. */ }
  return {
    id: String(rows[0].id),
    targetTaskId: String(rows[0].target_task_id),
    status: String(rows[0].status),
    expiresAt: String(rows[0].expires_at),
    handoffId: envelope.handoffId,
    payloadDigest,
    result: rows[0].result && typeof rows[0].result === "object" ? rows[0].result as Record<string, unknown> : null,
  };
}

export type CompleteWorkflowHandoffInput = {
  ownerUserId: string;
  workflowRunId: string;
  targetTaskId: string;
  handoffId: string;
  result: Record<string, unknown>;
};

export async function completeWorkflowHandoff(sql: HandoffSql, input: CompleteWorkflowHandoffInput) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId) || !UUID_RE.test(input.targetTaskId)
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(input.handoffId)
    || !input.result || typeof input.result !== "object" || Array.isArray(input.result)) {
    throw new Error("workflow_handoff_result_invalid");
  }
  const resultJson = canonical(input.result);
  if (new TextEncoder().encode(resultJson).byteLength > 32 * 1024) throw new Error("workflow_handoff_result_too_large");
  const rows = await sql`
    with eligible as materialized (
      select h.id, h.workflow_run_id, h.source_task_id, h.target_task_id,
        h.owner_user_id, h.source_agent_type
      from public.workflow_handoffs h
      inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
      inner join public.agent_tasks target on target.id = h.target_task_id
        and target.workflow_run_id = h.workflow_run_id and target.status = 'completed'
      inner join public.agent_tasks source on source.id = h.source_task_id
        and source.workflow_run_id = h.workflow_run_id and source.status = 'waiting_handoff'
      where h.owner_user_id = ${input.ownerUserId}::uuid
        and h.workflow_run_id = ${input.workflowRunId}::uuid
        and h.target_task_id = ${input.targetTaskId}::uuid
        and h.handoff_id = ${input.handoffId}
        and h.status in ('pending','dispatched') and h.expires_at > now()
        and w.status in ('queued','running')
      for update of h, source
    ), completed as (
      update public.workflow_handoffs h
      set status = 'completed', result = ${resultJson}::jsonb, completed_at = now()
      from eligible e where h.id = e.id
      returning h.id, h.workflow_run_id, h.source_task_id, h.target_task_id, h.owner_user_id
    ), resumed as (
      update public.agent_tasks source
      set input = jsonb_set(coalesce(source.input, '{}'::jsonb), '{handoff_result}', ${resultJson}::jsonb, true),
          status = 'queued', error_report = null, completed_at = null,
          lease_token = null, lease_expires_at = null
      from completed h
      where source.id = h.source_task_id and source.workflow_run_id = h.workflow_run_id
        and source.status = 'waiting_handoff'
      returning source.id, source.workflow_run_id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select h.owner_user_id, h.workflow_run_id, h.source_task_id, 'agent.handoff',
        'Agent handoff completed; source task resumed',
        jsonb_build_object('handoff_id', h.id, 'target_task_id', h.target_task_id),
        'handoff.completed:' || h.id::text
      from completed h inner join resumed r on r.id = h.source_task_id
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select h.id as handoff_id, r.id as source_task_id, r.workflow_run_id
    from completed h inner join resumed r on r.id = h.source_task_id
    where exists (select 1 from events)
  `;
  if (!rows.length) return null;
  return {
    handoffId: String(rows[0].handoff_id),
    sourceTaskId: String(rows[0].source_task_id),
    workflowRunId: String(rows[0].workflow_run_id),
  };
}

export async function markWorkflowHandoffDispatched(
  sql: HandoffSql,
  input: { ownerUserId: string; handoffId: string; delivery: "target" | "source" },
) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.handoffId)) throw new Error("workflow_handoff_dispatch_invalid");
  if (input.delivery === "target") {
    await sql`
      update public.workflow_handoffs
      set status = 'dispatched', target_dispatched_at = coalesce(target_dispatched_at, now())
      where id = ${input.handoffId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
        and status in ('pending','dispatched') and target_dispatched_at is null
    `;
  } else {
    await sql`
      update public.workflow_handoffs
      set source_dispatched_at = coalesce(source_dispatched_at, now())
      where id = ${input.handoffId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
        and status = 'completed' and source_dispatched_at is null
    `;
  }
}

export async function recoverWorkflowHandoffDeliveries(sql: HandoffSql, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("workflow_handoff_recovery_limit_invalid");
  return sql`
    select h.id as handoff_id, h.owner_user_id, h.workflow_run_id,
      h.target_task_id as task_id, 'target'::text as delivery,
      reviewer.id as reviewer_task_id
    from public.workflow_handoffs h
    inner join public.agent_tasks t on t.id = h.target_task_id and t.status = 'queued'
    inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = h.workflow_run_id and input->>'role' = 'reviewer'
        and status not in ('completed','failed','cancelled')
      order by created_at desc limit 1
    ) reviewer on true
    where h.status in ('pending','dispatched') and h.target_dispatched_at is null
      and h.expires_at > now() and w.status in ('queued','running')
    union all
    select h.id as handoff_id, h.owner_user_id, h.workflow_run_id,
      h.source_task_id as task_id, 'source'::text as delivery,
      reviewer.id as reviewer_task_id
    from public.workflow_handoffs h
    inner join public.agent_tasks t on t.id = h.source_task_id and t.status = 'queued'
    inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = h.workflow_run_id and input->>'role' = 'reviewer'
        and status not in ('completed','failed','cancelled')
      order by created_at desc limit 1
    ) reviewer on true
    where h.status = 'completed' and h.source_dispatched_at is null
      and h.expires_at > now() and w.status in ('queued','running')
    order by delivery, handoff_id
    limit ${limit}
  `;
}


/** Expires stalled handoffs and fails their suspended source tasks safely. */
export async function expireWorkflowHandoffs(sql: HandoffSql, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("workflow_handoff_expiry_limit_invalid");
  const rows = await sql`
    with candidate as materialized (
      select h.id, h.owner_user_id, h.workflow_run_id, h.source_task_id, h.target_task_id
      from public.workflow_handoffs h
      inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
      where h.status in ('pending','dispatched') and h.expires_at <= now()
        and w.status in ('queued','running')
      order by h.expires_at asc, h.id
      limit ${limit}
      for update of h, w skip locked
    ), expired as (
      update public.workflow_handoffs h
      set status = 'expired', completed_at = now()
      from candidate c where h.id = c.id
      returning h.id, h.owner_user_id, h.workflow_run_id, h.source_task_id, h.target_task_id
    ), failed_runs as (
      update public.workflow_runs w
      set status = 'failed', completed_at = now()
      from expired e where w.id = e.workflow_run_id and w.user_id = e.owner_user_id
        and w.status in ('queued','running')
      returning w.id, w.user_id
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended after agent handoff expired',
          decided_at = now(), updated_at = now()
      from failed_runs w where a.workflow_run_id = w.id and a.owner_user_id = w.user_id
        and a.status = 'pending'
      returning a.id
    ), failed_handoffs as (
      update public.workflow_handoffs h
      set status = 'failed', completed_at = now()
      from failed_runs w where h.workflow_run_id = w.id and h.owner_user_id = w.user_id
        and h.status in ('pending','dispatched')
        and not exists (select 1 from expired e where e.id = h.id)
      returning h.id
    ), failed_tasks as (
      update public.agent_tasks t
      set status = 'failed', error_report = 'Agent handoff expired',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from expired e
      where t.id in (e.source_task_id, e.target_task_id)
        and t.workflow_run_id = e.workflow_run_id
        and t.status not in ('completed','failed','cancelled')
      returning t.id, t.workflow_run_id
    ), cancelled_tasks as (
      update public.agent_tasks t
      set status = 'cancelled', error_report = 'Workflow stopped after handoff expiry',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from failed_runs f
      where t.workflow_run_id = f.id and t.status not in ('completed','failed','cancelled')
        and not exists (select 1 from expired e where e.workflow_run_id = t.workflow_run_id
          and t.id in (e.source_task_id, e.target_task_id))
      returning t.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select e.owner_user_id, 'system', 'workflow.handoff_expired', 'workflow_handoff', e.id::text,
        jsonb_build_object('source_task_id', e.source_task_id, 'target_task_id', e.target_task_id,
          'cancelled_approval_count', (select count(*) from cancelled_approvals),
          'failed_handoff_count', (select count(*) from failed_handoffs))
      from expired e returning id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select e.owner_user_id, e.workflow_run_id, e.source_task_id, 'agent.handoff',
        'Agent handoff expired; workflow stopped',
        jsonb_build_object('handoff_id', e.id, 'target_task_id', e.target_task_id),
        'handoff.expired:' || e.id::text
      from expired e
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select count(*)::int as expired_count from expired
  `;
  return Number(rows[0]?.expired_count ?? 0);
}

              then (candidate.config #>> '{manifest,priority}')::int
            else 0
          end desc,
          candidate.active_task_count::numeric / case
            when candidate.config #>> '{manifest,maxConcurrentTasks}' ~ '^([1-9]|[1-9][0-9]|100)
        for update of candidate skip locked
      )
      returning a.id, a.agent_type, a.user_id
    ), target_task as (
      insert into public.agent_tasks (
        workflow_run_id, agent_id, task_name, task_description, input, status, priority,
        deadline_at, max_attempts, capacity_reserved
      )
      select e.workflow_run_id, a.id, ${"Handoff: " + input.targetAgentType},
        ${String(input.payload.prompt).slice(0, 500)},
        ${JSON.stringify({
          role: input.targetAgentType,
          prompt: input.payload.prompt,
          handoff_id: envelope.handoffId,
          source_task_id: input.sourceTaskId,
          handoff_payload: normalizedPayload,
        })}::jsonb,
        'queued', e.priority, least(e.deadline_at, to_timestamp(${envelope.expiresAt / 1000})), 2, true
      from eligible e cross join reserved_agent a
      where not exists (select 1 from existing)
      returning id, workflow_run_id
    ), paused_source as (
      update public.agent_tasks s
      set status = 'waiting_handoff', error_report = 'Awaiting agent handoff',
          lease_token = null, lease_expires_at = null
      from target_task t, eligible e
      where s.id = e.source_task_id and s.workflow_run_id = t.workflow_run_id
        and s.status in ('running','reviewing') and s.lease_token = ${input.sourceLeaseToken}::uuid
      returning s.id
    ), inserted as (
      insert into public.workflow_handoffs (
        owner_user_id, workflow_run_id, source_task_id, target_task_id,
        source_agent_type, target_agent_type, handoff_id, idempotency_key,
        payload, payload_digest, expires_at
      )
      select e.owner_user_id, e.workflow_run_id, e.source_task_id, t.id,
        ${input.sourceAgentType}, ${input.targetAgentType}, ${envelope.handoffId},
        ${input.idempotencyKey}, ${payloadJson}::jsonb, ${payloadDigest},
        to_timestamp(${envelope.expiresAt / 1000})
      from eligible e inner join target_task t on t.workflow_run_id = e.workflow_run_id
      where exists (select 1 from paused_source)
      on conflict (owner_user_id, idempotency_key) do nothing
      returning id, target_task_id, status, expires_at, result
    ), exact_retry as (
      select h.id, h.target_task_id, h.status, h.expires_at, h.result
      from public.workflow_handoffs h
      where h.owner_user_id = ${input.ownerUserId}::uuid
        and h.idempotency_key = ${input.idempotencyKey}
        and h.workflow_run_id = ${input.workflowRunId}::uuid
        and h.source_task_id = ${input.sourceTaskId}::uuid
        and h.target_agent_type = ${input.targetAgentType}
        and h.payload_digest = ${payloadDigest}
    ), retry_pause as (
      update public.agent_tasks source
      set status = 'waiting_handoff', error_report = 'Awaiting agent handoff',
          lease_token = null, lease_expires_at = null
      from exact_retry handoff
      where handoff.status in ('pending','dispatched')
        and source.id = ${input.sourceTaskId}::uuid
        and source.workflow_run_id = ${input.workflowRunId}::uuid
        and source.status in ('running','reviewing')
        and source.lease_token = ${input.sourceLeaseToken}::uuid
        and source.lease_expires_at > now()
      returning source.id
    )
    select id, target_task_id, status, expires_at, result from inserted
    union all
    select id, target_task_id, status, expires_at, result from exact_retry
    limit 1
  `;
  if (!rows.length) throw new Error("workflow_handoff_source_or_target_not_eligible");
  try {
    await recordWorkflowEvent(sql, {
      ownerUserId: input.ownerUserId, workflowRunId: input.workflowRunId, taskId: input.sourceTaskId,
      eventType: "agent.handoff", message: `Task handed from ${input.sourceAgentType} to ${input.targetAgentType}`,
      payload: { target_task_id: String(rows[0].target_task_id), handoff_id: envelope.handoffId, payload_digest: payloadDigest, evidence_refs: envelope.evidenceRefs ?? [] },
      idempotencyKey: `handoff.created:${String(rows[0].id)}`,
    });
  } catch { /* Durable handoff row and task state remain authoritative. */ }
  return {
    id: String(rows[0].id),
    targetTaskId: String(rows[0].target_task_id),
    status: String(rows[0].status),
    expiresAt: String(rows[0].expires_at),
    handoffId: envelope.handoffId,
    payloadDigest,
    result: rows[0].result && typeof rows[0].result === "object" ? rows[0].result as Record<string, unknown> : null,
  };
}

export type CompleteWorkflowHandoffInput = {
  ownerUserId: string;
  workflowRunId: string;
  targetTaskId: string;
  handoffId: string;
  result: Record<string, unknown>;
};

export async function completeWorkflowHandoff(sql: HandoffSql, input: CompleteWorkflowHandoffInput) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId) || !UUID_RE.test(input.targetTaskId)
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(input.handoffId)
    || !input.result || typeof input.result !== "object" || Array.isArray(input.result)) {
    throw new Error("workflow_handoff_result_invalid");
  }
  const resultJson = canonical(input.result);
  if (new TextEncoder().encode(resultJson).byteLength > 32 * 1024) throw new Error("workflow_handoff_result_too_large");
  const rows = await sql`
    with eligible as materialized (
      select h.id, h.workflow_run_id, h.source_task_id, h.target_task_id,
        h.owner_user_id, h.source_agent_type
      from public.workflow_handoffs h
      inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
      inner join public.agent_tasks target on target.id = h.target_task_id
        and target.workflow_run_id = h.workflow_run_id and target.status = 'completed'
      inner join public.agent_tasks source on source.id = h.source_task_id
        and source.workflow_run_id = h.workflow_run_id and source.status = 'waiting_handoff'
      where h.owner_user_id = ${input.ownerUserId}::uuid
        and h.workflow_run_id = ${input.workflowRunId}::uuid
        and h.target_task_id = ${input.targetTaskId}::uuid
        and h.handoff_id = ${input.handoffId}
        and h.status in ('pending','dispatched') and h.expires_at > now()
        and w.status in ('queued','running')
      for update of h, source
    ), completed as (
      update public.workflow_handoffs h
      set status = 'completed', result = ${resultJson}::jsonb, completed_at = now()
      from eligible e where h.id = e.id
      returning h.id, h.workflow_run_id, h.source_task_id, h.target_task_id, h.owner_user_id
    ), resumed as (
      update public.agent_tasks source
      set input = jsonb_set(coalesce(source.input, '{}'::jsonb), '{handoff_result}', ${resultJson}::jsonb, true),
          status = 'queued', error_report = null, completed_at = null,
          lease_token = null, lease_expires_at = null
      from completed h
      where source.id = h.source_task_id and source.workflow_run_id = h.workflow_run_id
        and source.status = 'waiting_handoff'
      returning source.id, source.workflow_run_id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select h.owner_user_id, h.workflow_run_id, h.source_task_id, 'agent.handoff',
        'Agent handoff completed; source task resumed',
        jsonb_build_object('handoff_id', h.id, 'target_task_id', h.target_task_id),
        'handoff.completed:' || h.id::text
      from completed h inner join resumed r on r.id = h.source_task_id
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select h.id as handoff_id, r.id as source_task_id, r.workflow_run_id
    from completed h inner join resumed r on r.id = h.source_task_id
    where exists (select 1 from events)
  `;
  if (!rows.length) return null;
  return {
    handoffId: String(rows[0].handoff_id),
    sourceTaskId: String(rows[0].source_task_id),
    workflowRunId: String(rows[0].workflow_run_id),
  };
}

export async function markWorkflowHandoffDispatched(
  sql: HandoffSql,
  input: { ownerUserId: string; handoffId: string; delivery: "target" | "source" },
) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.handoffId)) throw new Error("workflow_handoff_dispatch_invalid");
  if (input.delivery === "target") {
    await sql`
      update public.workflow_handoffs
      set status = 'dispatched', target_dispatched_at = coalesce(target_dispatched_at, now())
      where id = ${input.handoffId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
        and status in ('pending','dispatched') and target_dispatched_at is null
    `;
  } else {
    await sql`
      update public.workflow_handoffs
      set source_dispatched_at = coalesce(source_dispatched_at, now())
      where id = ${input.handoffId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
        and status = 'completed' and source_dispatched_at is null
    `;
  }
}

export async function recoverWorkflowHandoffDeliveries(sql: HandoffSql, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("workflow_handoff_recovery_limit_invalid");
  return sql`
    select h.id as handoff_id, h.owner_user_id, h.workflow_run_id,
      h.target_task_id as task_id, 'target'::text as delivery,
      reviewer.id as reviewer_task_id
    from public.workflow_handoffs h
    inner join public.agent_tasks t on t.id = h.target_task_id and t.status = 'queued'
    inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = h.workflow_run_id and input->>'role' = 'reviewer'
        and status not in ('completed','failed','cancelled')
      order by created_at desc limit 1
    ) reviewer on true
    where h.status in ('pending','dispatched') and h.target_dispatched_at is null
      and h.expires_at > now() and w.status in ('queued','running')
    union all
    select h.id as handoff_id, h.owner_user_id, h.workflow_run_id,
      h.source_task_id as task_id, 'source'::text as delivery,
      reviewer.id as reviewer_task_id
    from public.workflow_handoffs h
    inner join public.agent_tasks t on t.id = h.source_task_id and t.status = 'queued'
    inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = h.workflow_run_id and input->>'role' = 'reviewer'
        and status not in ('completed','failed','cancelled')
      order by created_at desc limit 1
    ) reviewer on true
    where h.status = 'completed' and h.source_dispatched_at is null
      and h.expires_at > now() and w.status in ('queued','running')
    order by delivery, handoff_id
    limit ${limit}
  `;
}


/** Expires stalled handoffs and fails their suspended source tasks safely. */
export async function expireWorkflowHandoffs(sql: HandoffSql, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("workflow_handoff_expiry_limit_invalid");
  const rows = await sql`
    with candidate as materialized (
      select h.id, h.owner_user_id, h.workflow_run_id, h.source_task_id, h.target_task_id
      from public.workflow_handoffs h
      inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
      where h.status in ('pending','dispatched') and h.expires_at <= now()
        and w.status in ('queued','running')
      order by h.expires_at asc, h.id
      limit ${limit}
      for update of h, w skip locked
    ), expired as (
      update public.workflow_handoffs h
      set status = 'expired', completed_at = now()
      from candidate c where h.id = c.id
      returning h.id, h.owner_user_id, h.workflow_run_id, h.source_task_id, h.target_task_id
    ), failed_runs as (
      update public.workflow_runs w
      set status = 'failed', completed_at = now()
      from expired e where w.id = e.workflow_run_id and w.user_id = e.owner_user_id
        and w.status in ('queued','running')
      returning w.id, w.user_id
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended after agent handoff expired',
          decided_at = now(), updated_at = now()
      from failed_runs w where a.workflow_run_id = w.id and a.owner_user_id = w.user_id
        and a.status = 'pending'
      returning a.id
    ), failed_handoffs as (
      update public.workflow_handoffs h
      set status = 'failed', completed_at = now()
      from failed_runs w where h.workflow_run_id = w.id and h.owner_user_id = w.user_id
        and h.status in ('pending','dispatched')
        and not exists (select 1 from expired e where e.id = h.id)
      returning h.id
    ), failed_tasks as (
      update public.agent_tasks t
      set status = 'failed', error_report = 'Agent handoff expired',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from expired e
      where t.id in (e.source_task_id, e.target_task_id)
        and t.workflow_run_id = e.workflow_run_id
        and t.status not in ('completed','failed','cancelled')
      returning t.id, t.workflow_run_id
    ), cancelled_tasks as (
      update public.agent_tasks t
      set status = 'cancelled', error_report = 'Workflow stopped after handoff expiry',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from failed_runs f
      where t.workflow_run_id = f.id and t.status not in ('completed','failed','cancelled')
        and not exists (select 1 from expired e where e.workflow_run_id = t.workflow_run_id
          and t.id in (e.source_task_id, e.target_task_id))
      returning t.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select e.owner_user_id, 'system', 'workflow.handoff_expired', 'workflow_handoff', e.id::text,
        jsonb_build_object('source_task_id', e.source_task_id, 'target_task_id', e.target_task_id,
          'cancelled_approval_count', (select count(*) from cancelled_approvals),
          'failed_handoff_count', (select count(*) from failed_handoffs))
      from expired e returning id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select e.owner_user_id, e.workflow_run_id, e.source_task_id, 'agent.handoff',
        'Agent handoff expired; workflow stopped',
        jsonb_build_object('handoff_id', e.id, 'target_task_id', e.target_task_id),
        'handoff.expired:' || e.id::text
      from expired e
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select count(*)::int as expired_count from expired
  `;
  return Number(rows[0]?.expired_count ?? 0);
}

              then (candidate.config #>> '{manifest,maxConcurrentTasks}')::int
            else 3
          end asc,
          candidate.last_assigned_at asc nulls first,
          candidate.id
        for update of candidate skip locked
      )
      returning a.id, a.agent_type, a.user_id
    ), target_task as (
      insert into public.agent_tasks (
        workflow_run_id, agent_id, task_name, task_description, input, status, priority,
        deadline_at, max_attempts, capacity_reserved
      )
      select e.workflow_run_id, a.id, ${"Handoff: " + input.targetAgentType},
        ${String(input.payload.prompt).slice(0, 500)},
        ${JSON.stringify({
          role: input.targetAgentType,
          prompt: input.payload.prompt,
          handoff_id: envelope.handoffId,
          source_task_id: input.sourceTaskId,
          handoff_payload: normalizedPayload,
        })}::jsonb,
        'queued', e.priority, least(e.deadline_at, to_timestamp(${envelope.expiresAt / 1000})), 2, true
      from eligible e cross join reserved_agent a
      where not exists (select 1 from existing)
      returning id, workflow_run_id
    ), paused_source as (
      update public.agent_tasks s
      set status = 'waiting_handoff', error_report = 'Awaiting agent handoff',
          lease_token = null, lease_expires_at = null
      from target_task t, eligible e
      where s.id = e.source_task_id and s.workflow_run_id = t.workflow_run_id
        and s.status in ('running','reviewing') and s.lease_token = ${input.sourceLeaseToken}::uuid
      returning s.id
    ), inserted as (
      insert into public.workflow_handoffs (
        owner_user_id, workflow_run_id, source_task_id, target_task_id,
        source_agent_type, target_agent_type, handoff_id, idempotency_key,
        payload, payload_digest, expires_at
      )
      select e.owner_user_id, e.workflow_run_id, e.source_task_id, t.id,
        ${input.sourceAgentType}, ${input.targetAgentType}, ${envelope.handoffId},
        ${input.idempotencyKey}, ${payloadJson}::jsonb, ${payloadDigest},
        to_timestamp(${envelope.expiresAt / 1000})
      from eligible e inner join target_task t on t.workflow_run_id = e.workflow_run_id
      where exists (select 1 from paused_source)
      on conflict (owner_user_id, idempotency_key) do nothing
      returning id, target_task_id, status, expires_at, result
    ), exact_retry as (
      select h.id, h.target_task_id, h.status, h.expires_at, h.result
      from public.workflow_handoffs h
      where h.owner_user_id = ${input.ownerUserId}::uuid
        and h.idempotency_key = ${input.idempotencyKey}
        and h.workflow_run_id = ${input.workflowRunId}::uuid
        and h.source_task_id = ${input.sourceTaskId}::uuid
        and h.target_agent_type = ${input.targetAgentType}
        and h.payload_digest = ${payloadDigest}
    ), retry_pause as (
      update public.agent_tasks source
      set status = 'waiting_handoff', error_report = 'Awaiting agent handoff',
          lease_token = null, lease_expires_at = null
      from exact_retry handoff
      where handoff.status in ('pending','dispatched')
        and source.id = ${input.sourceTaskId}::uuid
        and source.workflow_run_id = ${input.workflowRunId}::uuid
        and source.status in ('running','reviewing')
        and source.lease_token = ${input.sourceLeaseToken}::uuid
        and source.lease_expires_at > now()
      returning source.id
    )
    select id, target_task_id, status, expires_at, result from inserted
    union all
    select id, target_task_id, status, expires_at, result from exact_retry
    limit 1
  `;
  if (!rows.length) throw new Error("workflow_handoff_source_or_target_not_eligible");
  try {
    await recordWorkflowEvent(sql, {
      ownerUserId: input.ownerUserId, workflowRunId: input.workflowRunId, taskId: input.sourceTaskId,
      eventType: "agent.handoff", message: `Task handed from ${input.sourceAgentType} to ${input.targetAgentType}`,
      payload: { target_task_id: String(rows[0].target_task_id), handoff_id: envelope.handoffId, payload_digest: payloadDigest, evidence_refs: envelope.evidenceRefs ?? [] },
      idempotencyKey: `handoff.created:${String(rows[0].id)}`,
    });
  } catch { /* Durable handoff row and task state remain authoritative. */ }
  return {
    id: String(rows[0].id),
    targetTaskId: String(rows[0].target_task_id),
    status: String(rows[0].status),
    expiresAt: String(rows[0].expires_at),
    handoffId: envelope.handoffId,
    payloadDigest,
    result: rows[0].result && typeof rows[0].result === "object" ? rows[0].result as Record<string, unknown> : null,
  };
}

export type CompleteWorkflowHandoffInput = {
  ownerUserId: string;
  workflowRunId: string;
  targetTaskId: string;
  handoffId: string;
  result: Record<string, unknown>;
};

export async function completeWorkflowHandoff(sql: HandoffSql, input: CompleteWorkflowHandoffInput) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId) || !UUID_RE.test(input.targetTaskId)
    || !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(input.handoffId)
    || !input.result || typeof input.result !== "object" || Array.isArray(input.result)) {
    throw new Error("workflow_handoff_result_invalid");
  }
  const resultJson = canonical(input.result);
  if (new TextEncoder().encode(resultJson).byteLength > 32 * 1024) throw new Error("workflow_handoff_result_too_large");
  const rows = await sql`
    with eligible as materialized (
      select h.id, h.workflow_run_id, h.source_task_id, h.target_task_id,
        h.owner_user_id, h.source_agent_type
      from public.workflow_handoffs h
      inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
      inner join public.agent_tasks target on target.id = h.target_task_id
        and target.workflow_run_id = h.workflow_run_id and target.status = 'completed'
      inner join public.agent_tasks source on source.id = h.source_task_id
        and source.workflow_run_id = h.workflow_run_id and source.status = 'waiting_handoff'
      where h.owner_user_id = ${input.ownerUserId}::uuid
        and h.workflow_run_id = ${input.workflowRunId}::uuid
        and h.target_task_id = ${input.targetTaskId}::uuid
        and h.handoff_id = ${input.handoffId}
        and h.status in ('pending','dispatched') and h.expires_at > now()
        and w.status in ('queued','running')
      for update of h, source
    ), completed as (
      update public.workflow_handoffs h
      set status = 'completed', result = ${resultJson}::jsonb, completed_at = now()
      from eligible e where h.id = e.id
      returning h.id, h.workflow_run_id, h.source_task_id, h.target_task_id, h.owner_user_id
    ), resumed as (
      update public.agent_tasks source
      set input = jsonb_set(coalesce(source.input, '{}'::jsonb), '{handoff_result}', ${resultJson}::jsonb, true),
          status = 'queued', error_report = null, completed_at = null,
          lease_token = null, lease_expires_at = null
      from completed h
      where source.id = h.source_task_id and source.workflow_run_id = h.workflow_run_id
        and source.status = 'waiting_handoff'
      returning source.id, source.workflow_run_id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select h.owner_user_id, h.workflow_run_id, h.source_task_id, 'agent.handoff',
        'Agent handoff completed; source task resumed',
        jsonb_build_object('handoff_id', h.id, 'target_task_id', h.target_task_id),
        'handoff.completed:' || h.id::text
      from completed h inner join resumed r on r.id = h.source_task_id
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select h.id as handoff_id, r.id as source_task_id, r.workflow_run_id
    from completed h inner join resumed r on r.id = h.source_task_id
    where exists (select 1 from events)
  `;
  if (!rows.length) return null;
  return {
    handoffId: String(rows[0].handoff_id),
    sourceTaskId: String(rows[0].source_task_id),
    workflowRunId: String(rows[0].workflow_run_id),
  };
}

export async function markWorkflowHandoffDispatched(
  sql: HandoffSql,
  input: { ownerUserId: string; handoffId: string; delivery: "target" | "source" },
) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.handoffId)) throw new Error("workflow_handoff_dispatch_invalid");
  if (input.delivery === "target") {
    await sql`
      update public.workflow_handoffs
      set status = 'dispatched', target_dispatched_at = coalesce(target_dispatched_at, now())
      where id = ${input.handoffId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
        and status in ('pending','dispatched') and target_dispatched_at is null
    `;
  } else {
    await sql`
      update public.workflow_handoffs
      set source_dispatched_at = coalesce(source_dispatched_at, now())
      where id = ${input.handoffId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
        and status = 'completed' and source_dispatched_at is null
    `;
  }
}

export async function recoverWorkflowHandoffDeliveries(sql: HandoffSql, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("workflow_handoff_recovery_limit_invalid");
  return sql`
    select h.id as handoff_id, h.owner_user_id, h.workflow_run_id,
      h.target_task_id as task_id, 'target'::text as delivery,
      reviewer.id as reviewer_task_id
    from public.workflow_handoffs h
    inner join public.agent_tasks t on t.id = h.target_task_id and t.status = 'queued'
    inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = h.workflow_run_id and input->>'role' = 'reviewer'
        and status not in ('completed','failed','cancelled')
      order by created_at desc limit 1
    ) reviewer on true
    where h.status in ('pending','dispatched') and h.target_dispatched_at is null
      and h.expires_at > now() and w.status in ('queued','running')
    union all
    select h.id as handoff_id, h.owner_user_id, h.workflow_run_id,
      h.source_task_id as task_id, 'source'::text as delivery,
      reviewer.id as reviewer_task_id
    from public.workflow_handoffs h
    inner join public.agent_tasks t on t.id = h.source_task_id and t.status = 'queued'
    inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
    left join lateral (
      select id from public.agent_tasks
      where workflow_run_id = h.workflow_run_id and input->>'role' = 'reviewer'
        and status not in ('completed','failed','cancelled')
      order by created_at desc limit 1
    ) reviewer on true
    where h.status = 'completed' and h.source_dispatched_at is null
      and h.expires_at > now() and w.status in ('queued','running')
    order by delivery, handoff_id
    limit ${limit}
  `;
}


/** Expires stalled handoffs and fails their suspended source tasks safely. */
export async function expireWorkflowHandoffs(sql: HandoffSql, limit = 50) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("workflow_handoff_expiry_limit_invalid");
  const rows = await sql`
    with candidate as materialized (
      select h.id, h.owner_user_id, h.workflow_run_id, h.source_task_id, h.target_task_id
      from public.workflow_handoffs h
      inner join public.workflow_runs w on w.id = h.workflow_run_id and w.user_id = h.owner_user_id
      where h.status in ('pending','dispatched') and h.expires_at <= now()
        and w.status in ('queued','running')
      order by h.expires_at asc, h.id
      limit ${limit}
      for update of h, w skip locked
    ), expired as (
      update public.workflow_handoffs h
      set status = 'expired', completed_at = now()
      from candidate c where h.id = c.id
      returning h.id, h.owner_user_id, h.workflow_run_id, h.source_task_id, h.target_task_id
    ), failed_runs as (
      update public.workflow_runs w
      set status = 'failed', completed_at = now()
      from expired e where w.id = e.workflow_run_id and w.user_id = e.owner_user_id
        and w.status in ('queued','running')
      returning w.id, w.user_id
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended after agent handoff expired',
          decided_at = now(), updated_at = now()
      from failed_runs w where a.workflow_run_id = w.id and a.owner_user_id = w.user_id
        and a.status = 'pending'
      returning a.id
    ), failed_handoffs as (
      update public.workflow_handoffs h
      set status = 'failed', completed_at = now()
      from failed_runs w where h.workflow_run_id = w.id and h.owner_user_id = w.user_id
        and h.status in ('pending','dispatched')
        and not exists (select 1 from expired e where e.id = h.id)
      returning h.id
    ), failed_tasks as (
      update public.agent_tasks t
      set status = 'failed', error_report = 'Agent handoff expired',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from expired e
      where t.id in (e.source_task_id, e.target_task_id)
        and t.workflow_run_id = e.workflow_run_id
        and t.status not in ('completed','failed','cancelled')
      returning t.id, t.workflow_run_id
    ), cancelled_tasks as (
      update public.agent_tasks t
      set status = 'cancelled', error_report = 'Workflow stopped after handoff expiry',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from failed_runs f
      where t.workflow_run_id = f.id and t.status not in ('completed','failed','cancelled')
        and not exists (select 1 from expired e where e.workflow_run_id = t.workflow_run_id
          and t.id in (e.source_task_id, e.target_task_id))
      returning t.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select e.owner_user_id, 'system', 'workflow.handoff_expired', 'workflow_handoff', e.id::text,
        jsonb_build_object('source_task_id', e.source_task_id, 'target_task_id', e.target_task_id,
          'cancelled_approval_count', (select count(*) from cancelled_approvals),
          'failed_handoff_count', (select count(*) from failed_handoffs))
      from expired e returning id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select e.owner_user_id, e.workflow_run_id, e.source_task_id, 'agent.handoff',
        'Agent handoff expired; workflow stopped',
        jsonb_build_object('handoff_id', e.id, 'target_task_id', e.target_task_id),
        'handoff.expired:' || e.id::text
      from expired e
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select count(*)::int as expired_count from expired
  `;
  return Number(rows[0]?.expired_count ?? 0);
}
