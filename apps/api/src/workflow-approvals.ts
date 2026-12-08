import { createDatabase } from "@mantu/db";

type ApprovalSql = ReturnType<typeof createDatabase>["sql"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOOL_RE = /^[a-z][a-z0-9_.:-]{1,95}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,159}$/;

export type WorkflowApprovalInput = {
  ownerUserId: string;
  workflowRunId: string;
  taskId: string;
  requesterAgentId?: string | null;
  toolId: string;
  risk: "high" | "critical";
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

function validateIdentity(input: Pick<WorkflowApprovalInput, "ownerUserId" | "workflowRunId" | "taskId" | "requesterAgentId">) {
  if (!UUID_RE.test(input.ownerUserId) || !UUID_RE.test(input.workflowRunId) || !UUID_RE.test(input.taskId)
    || (input.requesterAgentId != null && !UUID_RE.test(input.requesterAgentId))) {
    throw new Error("approval_identity_invalid");
  }
}

/** Creates an approval bound to an exact, hashed action while the owner task is live. */
export async function createWorkflowApproval(sql: ApprovalSql, input: WorkflowApprovalInput) {
  validateIdentity(input);
  if (!TOOL_RE.test(input.toolId) || !["high", "critical"].includes(input.risk)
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
        and w.status = 'running'
        and t.status in ('running','reviewing')
      for update of w, t
    ), inserted as (
      insert into public.workflow_approvals (
        owner_user_id, workflow_run_id, task_id, requester_agent_id,
        tool_id, risk, action_summary, action_digest, idempotency_key, expires_at
      )
      select e.owner_user_id, e.workflow_run_id, e.task_id,
        ${input.requesterAgentId ?? null}::uuid, ${input.toolId}, ${input.risk},
        ${input.actionSummary.trim()}, ${actionDigest}, ${input.idempotencyKey},
        now() + (${ttlMs}::text || ' milliseconds')::interval
      from eligible e
      on conflict (owner_user_id, idempotency_key) do nothing
      returning id, status, action_digest, expires_at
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
    select id, status, action_digest, expires_at from inserted
    union all
    select id, status, action_digest, expires_at from exact_retry
    limit 1
  `;
  if (!rows.length) throw new Error("approval_owner_task_not_active_or_idempotency_conflict");
  return {
    id: String(rows[0].id),
    status: String(rows[0].status),
    actionDigest: String(rows[0].action_digest),
    expiresAt: String(rows[0].expires_at),
  };
}

/** Lists only the authenticated owner's approval requests and expires overdue requests. */
export async function listWorkflowApprovals(sql: ApprovalSql, ownerUserId: string) {
  if (!UUID_RE.test(ownerUserId)) throw new Error("approval_owner_invalid");
  await sql`
    update public.workflow_approvals
    set status = 'expired', decision_note = 'Approval expired',
        decided_at = now(), updated_at = now()
    where owner_user_id = ${ownerUserId}::uuid
      and status = 'pending' and expires_at <= now()
  `;
  return sql`
    select id, workflow_run_id, task_id, tool_id, risk, action_summary,
      action_digest, status, decision_note, expires_at, created_at, decided_at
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
  const rows = await sql`
    with expired as (
      update public.workflow_approvals
      set status = 'expired', decision_note = 'Approval expired',
          decided_at = now(), updated_at = now()
      where id = ${input.approvalId}::uuid
        and owner_user_id = ${input.ownerUserId}::uuid
        and status = 'pending' and expires_at <= now()
      returning id
    ), candidate as materialized (
      select id, owner_user_id, workflow_run_id, task_id
      from public.workflow_approvals
      where id = ${input.approvalId}::uuid
        and owner_user_id = ${input.ownerUserId}::uuid
        and status = 'pending' and expires_at > now()
      for update
    ), updated as (
      update public.workflow_approvals a
      set status = ${input.decision}, decision_note = ${note},
          decided_by = ${input.ownerUserId}::uuid, decided_at = now(), updated_at = now()
      from candidate c
      where a.id = c.id and a.owner_user_id = c.owner_user_id
      returning a.id, a.workflow_run_id, a.task_id, a.status, a.action_digest, a.decided_at
    ), audit as (
      insert into public.audit_logs (user_id, actor_type, action, resource_type, resource_id, details)
      select ${input.ownerUserId}::uuid, 'user',
        case when u.status = 'approved' then 'workflow_approval.approved' else 'workflow_approval.rejected' end,
        'workflow_approval', u.id::text,
        jsonb_build_object('workflow_run_id', u.workflow_run_id, 'task_id', u.task_id,
          'action_digest', u.action_digest, 'decision_note', ${note})
      from updated u
      returning id
    )
    select u.id, u.status, u.action_digest, u.decided_at
    from updated u where exists (select 1 from audit)
  `;
  if (rows.length) {
    return { found: true as const, status: String(rows[0].status), actionDigest: String(rows[0].action_digest), decidedAt: String(rows[0].decided_at) };
  }
  const current = await sql`
    select status, expires_at from public.workflow_approvals
    where id = ${input.approvalId}::uuid and owner_user_id = ${input.ownerUserId}::uuid
    limit 1
  `;
  if (!current.length) return { found: false as const, status: "not_found" };
  return { found: true as const, status: String(current[0].status), actionDigest: null, decidedAt: null };
}
