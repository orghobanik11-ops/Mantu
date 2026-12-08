import { createDatabase } from "@mantu/db";
import { recordWorkflowEvent } from "./workflow-events.js";

type ApprovalSql = ReturnType<typeof createDatabase>["sql"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOOL_RE = /^[a-z][a-z0-9_.:-]{1,95}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/;

export type WorkflowApprovalInput = {
  ownerUserId: string;
  workflowRunId: string;
  taskId: string;
  leaseToken: string;
  requesterAgentId?: string | null;
  toolId: string;
  risk: "moderate" | "high" | "critical";
  actionSummary: string;
  actionPayload: Record<string, unknown>;
  idempotencyKey: string;
  ttlMs?: number;
};

export type WorkflowApprovalDecision = {
  approvalId: string;
  ownerUserId: string;
  decision: "approved" | "rejected";
  note?: string;
};

function stableJson(value: unknown, depth = 0): string {
  if (depth > 8) throw new Error("approval_payload_too_deep");
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length > 100) throw new Error("approval_payload_too_large");
    return `[${value.map(item => stableJson(item, depth + 1)).join(",")}]`;
  }
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    throw new Error("approval_payload_invalid");
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length > 100) throw new Error("approval_payload_too_large");
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item, depth + 1)}`).join(",")}}`;
}

async function digestAction(input: Pick<WorkflowApprovalInput, "toolId" | "risk" | "actionSummary" | "actionPayload">) {
  const canonical = stableJson({
    toolId: input.toolId,
    risk: input.risk,
    actionSummary: input.actionSummary.trim(),
    actionPayload: input.actionPayload,
  });
  if (new TextEncoder().encode(canonical).byteLength > 32 * 1024) throw new Error("approval_payload_too_large");
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function validateIdentity(input: Pick<WorkflowApprovalInput, "ownerUserId" | "workflowRunId" | "taskId" | "leaseToken" | "requesterAgentId">) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId) || !UUID_RE.test(input.taskId)
    || !UUID_RE.test(input.leaseToken) || (input.requesterAgentId != null && !UUID_RE.test(input.requesterAgentId))) {
    throw new Error("approval_identity_invalid");
  }
}

/** Creates an approval bound to an exact, hashed action while the owner task is live. */
export async function createWorkflowApproval(sql: ApprovalSql, input: WorkflowApprovalInput) {
  validateIdentity(input);
  if (!TOOL_RE.test(input.toolId) || !["moderate", "high", "critical"].includes(input.risk)
    || typeof input.actionSummary !== "string" || !input.actionSummary.trim()
    || input.actionSummary.length > 1200 || /[\u0000-\u001f\u007f]/.test(input.actionSummary)
    || !IDEMPOTENCY_RE.test(input.idempotencyKey)
    || !input.actionPayload || typeof input.actionPayload !== "object" || Array.isArray(input.actionPayload)) {
    throw new Error("approval_request_invalid");
  }
  const ttlMs = input.ttlMs ?? 30 * 60_000;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 30_000 || ttlMs > 24 * 60 * 60_000) {
    throw new Error("approval_ttl_invalid");
  }
  const actionDigest = await digestAction(input);
  const rows = await sql`
    with eligible as materialized (
      select w.id as workflow_run_id, w.user_id as owner_user_id, t.id as task_id
      from public.workflow_runs w
      inner join public.agent_tasks t on t.workflow_run_id = w.id
      where w.id = ${input.workflowRunId}::uuid
        and w.user_id = ${input.ownerUserId}::uuid
        and t.id = ${input.taskId}::uuid
        and t.lease_token = ${input.leaseToken}::uuid
        and t.lease_expires_at > now()
        and w.status = 'running'
        and w.deadline_at > now()
        and t.status in ('running','reviewing')
      for update of w, t
    ), inserted as (
      insert into public.workflow_approvals (
        owner_user_id, workflow_run_id, task_id, requester_agent_id,
        tool_id, risk, action_summary, action_payload, action_digest, idempotency_key, expires_at
      )
      select e.owner_user_id, e.workflow_run_id, e.task_id,
        ${input.requesterAgentId ?? null}::uuid, ${input.toolId}, ${input.risk},
        ${input.actionSummary.trim()}, ${JSON.stringify(input.actionPayload)}::jsonb,
        ${actionDigest}, ${input.idempotencyKey},
        now() + (${ttlMs}::text || ' milliseconds')::interval
      from eligible e
      on conflict (owner_user_id, idempotency_key) do nothing
      returning id, status, action_digest, expires_at
    ), paused_task as (
      update public.agent_tasks t
      set status = 'waiting_approval', error_report = 'Awaiting owner approval', lease_token = null, lease_expires_at = null
      from inserted i
      where t.id = ${input.taskId}::uuid
        and t.workflow_run_id = ${input.workflowRunId}::uuid
        and t.status in ('running','reviewing')
      returning t.id
    ), exact_retry as (
      select a.id, a.status, a.action_digest, a.expires_at
      from public.workflow_approvals a
      where a.owner_user_id = ${input.ownerUserId}::uuid
        and a.idempotency_key = ${input.idempotencyKey}
        and a.workflow_run_id = ${input.workflowRunId}::uuid
        and a.task_id = ${input.taskId}::uuid
        and a.tool_id = ${input.toolId}
        and a.action_digest = ${actionDigest}
    )
    select id, status, action_digest, expires_at from inserted where exists (select 1 from paused_task)
    union all
    select id, status, action_digest, expires_at from exact_retry
    limit 1
  `;
  if (!rows.length) throw new Error("approval_owner_task_not_active_or_idempotency_conflict");
  try {
    await recordWorkflowEvent(sql, {
      ownerUserId: input.ownerUserId, workflowRunId: input.workflowRunId, taskId: input.taskId,
      eventType: "approval.requested", message: input.actionSummary.trim(),
      payload: { tool_id: input.toolId, risk: input.risk, action_digest: actionDigest },
      idempotencyKey: `approval.requested:${String(rows[0].id)}`,
    });
    await recordWorkflowEvent(sql, {
      ownerUserId: input.ownerUserId, workflowRunId: input.workflowRunId, taskId: input.taskId,
      eventType: "task.waiting_approval", message: "Task paused until owner approval",
      payload: { approval_id: String(rows[0].id), tool_id: input.toolId, risk: input.risk },
      idempotencyKey: `task.waiting_approval:${input.taskId}:${String(rows[0].id)}`,
    });
  } catch { /* Approval state is authoritative; event history is best-effort. */ }
  return {
    id: String(rows[0].id),
    status: String(rows[0].status),
    actionDigest: String(rows[0].action_digest),
    expiresAt: String(rows[0].expires_at),
  };
}

/** Expires overdue approvals, fails their suspended task, and stops the affected workflow. */
export async function expireWorkflowApprovals(
  sql: ApprovalSql,
  batchSize = 100,
  target?: { approvalId?: string; ownerUserId?: string },
) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 500) throw new Error("approval_expiry_batch_invalid");
  if (target && ((!target.approvalId && !target.ownerUserId) || (target.approvalId !== undefined && !UUID_RE.test(target.approvalId)) || (target.ownerUserId !== undefined && !UUID_RE.test(target.ownerUserId)))) {
    throw new Error("approval_expiry_target_invalid");
  }
  const rows = await sql`
    with candidate as materialized (
      select id, owner_user_id, workflow_run_id, task_id
      from public.workflow_approvals
      where status = 'pending' and expires_at <= now()
        and (${target?.approvalId ?? null}::uuid is null or id = ${target?.approvalId ?? null}::uuid)
        and (${target?.ownerUserId ?? null}::uuid is null or owner_user_id = ${target?.ownerUserId ?? null}::uuid)
      order by expires_at asc, id
      limit ${batchSize}
      for update skip locked
    ), expired as (
      update public.workflow_approvals a
      set status = 'expired', decision_note = 'Approval expired', decided_at = now(), updated_at = now()
      from candidate c where a.id = c.id and a.owner_user_id = c.owner_user_id
      returning a.id, a.owner_user_id, a.workflow_run_id, a.task_id
    ), failed_tasks as (
      update public.agent_tasks t
      set status = 'failed', error_report = 'Owner approval expired', completed_at = now(), lease_token = null, lease_expires_at = null
      from expired e where t.id = e.task_id and t.workflow_run_id = e.workflow_run_id
        and t.status not in ('completed','failed','cancelled')
      returning t.id, t.workflow_run_id, e.owner_user_id, e.id as approval_id
    ), cancelled_tasks as (
      update public.agent_tasks t
      set status = 'cancelled', error_report = 'Workflow stopped after approval expired',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from failed_tasks f where t.workflow_run_id = f.workflow_run_id and t.id <> f.id
        and t.status not in ('completed','failed','cancelled')
      returning t.id
    ), stopped_runs as (
      update public.workflow_runs w set status = 'failed', completed_at = now()
      from failed_tasks f where w.id = f.workflow_run_id and w.user_id = f.owner_user_id
        and w.status in ('queued','running')
      returning w.id, w.user_id
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended after another approval expired',
          decided_at = now(), updated_at = now()
      from stopped_runs w where a.workflow_run_id = w.id and a.owner_user_id = w.user_id
        and a.status = 'pending'
        and not exists (select 1 from expired e where e.id = a.id)
      returning a.id
    ), failed_handoffs as (
      update public.workflow_handoffs h set status = 'failed', completed_at = now()
      from stopped_runs w where h.workflow_run_id = w.id and h.status in ('pending','dispatched')
      returning h.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select f.owner_user_id, 'system', 'workflow_approval.expired', 'workflow_approval', f.approval_id::text,
        jsonb_build_object('workflow_run_id', f.workflow_run_id, 'task_id', f.id,
          'cancelled_approval_count', (select count(*) from cancelled_approvals))
      from failed_tasks f inner join stopped_runs r on r.id = f.workflow_run_id
      returning id
    ), events as (
      insert into public.workflow_events (
        owner_user_id, workflow_run_id, task_id, event_type, message, payload, idempotency_key
      )
      select f.owner_user_id, f.workflow_run_id, v.task_id, v.event_type, v.message, v.payload, v.idempotency_key
      from failed_tasks f
      inner join stopped_runs r on r.id = f.workflow_run_id
      cross join lateral (values
        (f.id, 'approval.expired', 'Owner approval expired',
          jsonb_build_object('approval_id', f.approval_id),
          'approval.expired:' || f.approval_id::text),
        (f.id, 'task.failed', 'Task failed because owner approval expired',
          jsonb_build_object('approval_id', f.approval_id),
          'task.failed:' || f.id::text || ':approval-expired'),
        (null::uuid, 'workflow.failed', 'Workflow failed because owner approval expired',
          jsonb_build_object('approval_id', f.approval_id, 'task_id', f.id),
          'workflow.failed:' || f.workflow_run_id::text || ':approval-expired')
      ) as v(task_id, event_type, message, payload, idempotency_key)
      on conflict (owner_user_id, idempotency_key) where idempotency_key is not null do nothing
      returning id
    )
    select count(*)::int as expired_count from expired
  `;
  return Number(rows[0]?.expired_count ?? 0);
}

/** Lists only the authenticated owner's approval requests and expires overdue requests. */
export async function listWorkflowApprovals(sql: ApprovalSql, ownerUserId: string) {
  if (!UUID_RE.test(ownerUserId)) throw new Error("approval_owner_invalid");
  await expireWorkflowApprovals(sql, 100, { ownerUserId });
  return sql`
    select id, workflow_run_id, task_id, tool_id, risk, action_summary, action_payload,
      status, decision_note, expires_at, created_at, decided_at
    from public.workflow_approvals
    where owner_user_id = ${ownerUserId}::uuid
    order by created_at desc
    limit 100
  `;
}

/** Records an owner's decision atomically and audits it; an approval is never reusable for a changed action. */
export async function decideWorkflowApproval(sql: ApprovalSql, input: WorkflowApprovalDecision) {
  if (!UUID_RE.test(input.approvalId) || !UUID_RE.test(input.ownerUserId)
    || !["approved", "rejected"].includes(input.decision)
    || (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 1000
      || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(input.note)))) {
    throw new Error("approval_decision_invalid");
  }
  const note = input.note?.trim() || null;
  await expireWorkflowApprovals(sql, 1, { approvalId: input.approvalId, ownerUserId: input.ownerUserId });
  const rows = await sql`
    with stale as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow is no longer active',
          decided_at = now(), updated_at = now()
      where a.id = ${input.approvalId}::uuid and a.owner_user_id = ${input.ownerUserId}::uuid
        and a.status = 'pending'
        and not exists (
          select 1 from public.workflow_runs w
          inner join public.agent_tasks t on t.workflow_run_id = w.id
          where w.id = a.workflow_run_id and w.user_id = a.owner_user_id
            and t.id = a.task_id and w.status in ('queued','running')
            and w.deadline_at > now() and t.status = 'waiting_approval'
        )
      returning a.id
    ), candidate as materialized (
      select a.id, a.owner_user_id, a.workflow_run_id, a.task_id
      from public.workflow_approvals a
      inner join public.workflow_runs w on w.id = a.workflow_run_id and w.user_id = a.owner_user_id
      inner join public.agent_tasks t on t.id = a.task_id and t.workflow_run_id = a.workflow_run_id
      where a.id = ${input.approvalId}::uuid and a.owner_user_id = ${input.ownerUserId}::uuid
        and a.status = 'pending' and a.expires_at > now()
        and w.status in ('queued','running') and w.deadline_at > now()
        and t.status = 'waiting_approval'
        and not exists (select 1 from stale)
      for update of w, t, a
    ), updated as (
      update public.workflow_approvals a
      set status = ${input.decision}, decision_note = ${note},
          decided_by = ${input.ownerUserId}::uuid, decided_at = now(), updated_at = now()
      from candidate c where a.id = c.id and a.owner_user_id = c.owner_user_id
      returning a.id, a.workflow_run_id, a.task_id, a.owner_user_id, a.status, a.tool_id, a.action_digest, a.action_payload, a.decided_at
    ), task_transition as (
      update public.agent_tasks t
      set status = case when u.status = 'approved' then 'queued' else 'failed' end,
          input = case when u.status = 'approved' then
            coalesce(t.input, '{}'::jsonb) || jsonb_build_object('_approved_tool_action',
              jsonb_build_object('approval_id', u.id, 'tool_id', u.tool_id,
                'action_digest', u.action_digest, 'action_payload', u.action_payload))
            else t.input end,
          retry_count = case when u.status = 'approved' then greatest(t.retry_count - 1, 0) else t.retry_count end,
          error_report = case when u.status = 'approved' then null else 'Owner rejected the requested action' end,
          started_at = case when u.status = 'approved' then null else t.started_at end,
          completed_at = case when u.status = 'approved' then null else now() end,
          lease_token = null, lease_expires_at = null
      from updated u where t.id = u.task_id and t.workflow_run_id = u.workflow_run_id
        and t.status = 'waiting_approval'
      returning t.id, t.workflow_run_id, t.status
    ), cancelled_tasks as (
      update public.agent_tasks t
      set status = 'cancelled', error_report = 'Workflow stopped after approval rejection',
          completed_at = now(), lease_token = null, lease_expires_at = null
      from updated u where u.status = 'rejected' and t.workflow_run_id = u.workflow_run_id
        and t.id <> u.task_id and t.status not in ('completed','failed','cancelled')
      returning t.id
    ), stopped_workflows as (
      update public.workflow_runs w set status = 'failed', completed_at = now()
      from updated u where u.status = 'rejected' and w.id = u.workflow_run_id
        and w.user_id = u.owner_user_id and w.status in ('queued','running')
      returning w.id, w.user_id
    ), cancelled_approvals as (
      update public.workflow_approvals a
      set status = 'cancelled', decision_note = 'Workflow ended after another approval was rejected',
          decided_at = now(), updated_at = now()
      from stopped_workflows w where a.workflow_run_id = w.id and a.owner_user_id = w.user_id
        and a.status = 'pending' and a.id <> ${input.approvalId}::uuid
      returning a.id
    ), failed_handoffs as (
      update public.workflow_handoffs h set status = 'failed', completed_at = now()
      from stopped_workflows w where h.workflow_run_id = w.id and h.status in ('pending','dispatched')
      returning h.id
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select u.owner_user_id, 'user',
        case when u.status = 'approved' then 'workflow_approval.approved' else 'workflow_approval.rejected' end,
        'workflow_approval', u.id::text,
        jsonb_build_object('workflow_run_id', u.workflow_run_id, 'task_id', u.task_id,
          'action_digest', u.action_digest, 'decision_note', ${note}::text, 'resumed_task', u.status = 'approved',
          'cancelled_approval_count', (select count(*) from cancelled_approvals))
      from updated u inner join task_transition t on t.id = u.task_id returning id
    )
    select u.id, u.workflow_run_id, u.task_id, u.status, u.action_digest, u.decided_at
    from updated u where exists (select 1 from audit)
  `;
  if (rows.length) {
    try {
      await recordWorkflowEvent(sql, {
        ownerUserId: input.ownerUserId,
        workflowRunId: String(rows[0].workflow_run_id),
        taskId: String(rows[0].task_id),
        eventType: input.decision === "approved" ? "approval.approved" : "approval.rejected",
        message: input.decision === "approved" ? "Owner approved the requested action" : "Owner rejected the requested action",
        payload: { approval_id: input.approvalId, action_digest: String(rows[0].action_digest) },
        idempotencyKey: `approval.decided:${input.approvalId}`,
      });
      await recordWorkflowEvent(sql, {
        ownerUserId: input.ownerUserId, workflowRunId: String(rows[0].workflow_run_id),
        taskId: String(rows[0].task_id),
        eventType: input.decision === "approved" ? "task.queued" : "task.failed",
        message: input.decision === "approved" ? "Approved task returned to the execution queue" : "Task failed after owner rejected the action",
        payload: { approval_id: input.approvalId },
        idempotencyKey: `approval.task-transition:${input.approvalId}`,
      });
      if (input.decision === "rejected") {
        await recordWorkflowEvent(sql, {
          ownerUserId: input.ownerUserId, workflowRunId: String(rows[0].workflow_run_id),
          eventType: "workflow.failed", message: "Workflow stopped after owner rejected an action",
          payload: { approval_id: input.approvalId },
          idempotencyKey: `workflow.failed:${String(rows[0].workflow_run_id)}`,
        });
      }
    } catch { /* Decision and audit state remain authoritative. */ }
    return { found: true as const, status: String(rows[0].status), actionDigest: String(rows[0].action_digest), decidedAt: String(rows[0].decided_at), workflowRunId: String(rows[0].workflow_run_id), taskId: String(rows[0].task_id) };
  }
  const current = await sql`
    select status, expires_at, action_digest, decided_at from public.workflow_approvals
    where id = ${input.approvalId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
    limit 1
  `;
  if (!current.length) return { found: false as const, status: "not_found" };
  return { found: true as const, status: String(current[0].status), actionDigest: current[0].action_digest ? String(current[0].action_digest) : null, decidedAt: current[0].decided_at ? String(current[0].decided_at) : null };
}
