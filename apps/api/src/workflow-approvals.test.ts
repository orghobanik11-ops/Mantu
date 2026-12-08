import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createWorkflowApproval,
  decideWorkflowApproval,
  expireWorkflowApprovals,
  listWorkflowApprovals,
} from "./workflow-approvals.js";

const owner = "33333333-3333-4333-8333-333333333333";
const workflow = "55555555-5555-4555-8555-555555555555";
const task = "77777777-7777-4777-8777-777777777777";
const approval = "88888888-8888-4888-8888-888888888888";

function fakeSql(handler: (query: string, values: unknown[]) => unknown[] = () => []) {
  const calls: Array<{ query: string; values: unknown[] }> = [];
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ query: strings.join(" "), values });
    return handler(strings.join(" "), values);
  });
  return { sql, calls };
}

describe("durable workflow approvals", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("creates a high-risk approval only for a live task owned by the same user", async () => {
    const { sql, calls } = fakeSql(() => [{
      id: approval, status: "pending", action_digest: "a".repeat(64),
      expires_at: "2026-12-08T12:00:00.000Z",
    }]);
    const result = await createWorkflowApproval(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, taskId: task, leaseToken: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      toolId: "github.repo.delete", risk: "critical",
      actionSummary: "Delete the selected repository",
      actionPayload: { repository: "orghobanik11-ops/demo", force: false },
      idempotencyKey: "delete-repo-approval-001",
    });
    expect(result.id).toBe(approval);
    expect(result.status).toBe("pending");
    expect(calls[0].query).toContain("w.user_id");
    expect(calls[0].query).toContain("w.status = 'running'");
    expect(calls[0].query).toContain("t.status in ('running','reviewing')");
    expect(calls[0].query).toContain("t.lease_token");
    expect(calls[0].query).toContain("t.lease_expires_at > now()");
    expect(calls[0].query).toContain("w.deadline_at > now()");
    expect(calls[0].query).toContain("on conflict (owner_user_id, idempotency_key) do nothing");
    expect(calls[0].query).toContain("action_digest");
    expect(calls[0].query).toContain("action_payload");
    expect(calls[0].values).toContain(JSON.stringify({ repository: "orghobanik11-ops/demo", force: false }));
    expect(calls[0].query).toContain("set status = 'waiting_approval'");
    expect(calls[0].values).toContain(owner);
    expect(calls[0].values).toContain(workflow);
    expect(calls[0].values).toContain(task);
  });

  it("uses a stable action digest when object key order changes", async () => {
    const digests: unknown[] = [];
    const { sql } = fakeSql((_query, values) => {
      if (_query.includes("insert into public.workflow_approvals")) digests.push(values.find(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value)));
      return [{ id: approval, status: "pending", action_digest: digests.at(-1), expires_at: "2026-12-08T12:00:00.000Z" }];
    });
    const base = {
      ownerUserId: owner, workflowRunId: workflow, taskId: task, leaseToken: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      toolId: "github.repo.archive", risk: "high" as const,
      actionSummary: "Archive repository",
      idempotencyKey: "archive-repo-approval-01",
    };
    await createWorkflowApproval(sql as any, { ...base, actionPayload: { repo: "demo", archive: true } });
    await createWorkflowApproval(sql as any, { ...base, actionPayload: { archive: true, repo: "demo" } });
    expect(digests[0]).toBe(digests[1]);
  });

  it("rejects invalid identity, unsafe risk, and invalid idempotency keys", async () => {
    const { sql } = fakeSql();
    const valid = {
      ownerUserId: owner, workflowRunId: workflow, taskId: task, leaseToken: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      toolId: "github.repo.delete", risk: "critical" as const,
      actionSummary: "Delete repository", actionPayload: { repo: "demo" },
      idempotencyKey: "delete-repo-approval-001",
    };
    await expect(createWorkflowApproval(sql as any, { ...valid, ownerUserId: "not-a-uuid" })).rejects.toThrow("approval_identity_invalid");
    await expect(createWorkflowApproval(sql as any, { ...valid, leaseToken: "not-a-uuid" })).rejects.toThrow("approval_identity_invalid");
    await expect(createWorkflowApproval(sql as any, { ...valid, risk: "safe" as any })).rejects.toThrow("approval_request_invalid");
    await expect(createWorkflowApproval(sql as any, { ...valid, idempotencyKey: "short" })).rejects.toThrow("approval_request_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("lists only the requested owner's approvals and expires overdue pending requests", async () => {
    const actionPayload = { repository: "orghobanik11-ops/demo", force: false };
    const { sql, calls } = fakeSql(query => query.includes("select id, workflow_run_id")
      ? [{ id: approval, owner_user_id: owner, action_payload: actionPayload, status: "pending" }]
      : []);
    const rows = await listWorkflowApprovals(sql as any, owner);
    expect(rows[0].action_payload).toEqual(actionPayload);
    expect(calls).toHaveLength(2);
    expect(calls[0].query).toContain("status = 'expired'");
    expect(calls[0].query).toContain("owner_user_id");
    expect(calls[1].query).toContain("where owner_user_id");
    expect(calls[1].query).toContain("action_payload");
    expect(calls[1].query).toContain("limit 100");
    expect(calls.every(call => call.values.includes(owner))).toBe(true);
  });

  it("records the owner's decision and audit event in one statement", async () => {
    const { sql, calls } = fakeSql(query => query.includes("task_transition")
      ? [{ id: approval, workflow_run_id: workflow, task_id: task, status: "approved", action_digest: "b".repeat(64), decided_at: "2026-12-08T12:00:00.000Z" }]
      : []);
    const result = await decideWorkflowApproval(sql as any, {
      approvalId: approval, ownerUserId: owner, decision: "approved", note: "Verified target and scope",
    });
    expect(result).toEqual({
      found: true, status: "approved", actionDigest: "b".repeat(64), decidedAt: "2026-12-08T12:00:00.000Z", workflowRunId: workflow, taskId: task,
    });
    const decisionQuery = calls.find(call => call.query.includes("task_transition"))!;
    expect(decisionQuery.query).toContain("owner_user_id");
    expect(decisionQuery.query).toContain("expires_at > now()");
    expect(decisionQuery.query).toContain("insert into public.audit_logs");
    expect(decisionQuery.query).toContain("workflow_approval.approved");
    expect(decisionQuery.query).toContain("task_transition");
    expect(decisionQuery.query).toContain("status = 'waiting_approval'");
    expect(decisionQuery.query).toContain("then 'queued' else 'failed'");
    expect(decisionQuery.query).toContain("cancelled_approvals");
    expect(decisionQuery.query).toMatch(/'decision_note',\s*::text/);
    expect(decisionQuery.query).toContain("retry_count = case when u.status = 'approved' then greatest(t.retry_count - 1, 0) else t.retry_count end");
    expect(decisionQuery.query).toContain("'_approved_tool_action'");
    expect(decisionQuery.query).toContain("'action_payload'");
    expect(decisionQuery.query).toContain("a.id <>");
    expect(decisionQuery.query).toContain("lease_token = null");
    expect(decisionQuery.query).toContain("t.status not in ('completed','failed','cancelled')");
    expect(decisionQuery.values).toContain(owner);
  });

  it("expires the exact approval before returning a late decision", async () => {
    const { sql, calls } = fakeSql(query => query.includes("select status, expires_at, action_digest, decided_at")
      ? [{ status: "expired", expires_at: "2026-12-08T11:00:00.000Z", action_digest: "c".repeat(64), decided_at: "2026-12-08T11:01:00.000Z" }]
      : []);
    const result = await decideWorkflowApproval(sql as any, {
      approvalId: approval, ownerUserId: owner, decision: "approved",
    });
    expect(result).toMatchObject({ found: true, status: "expired", actionDigest: "c".repeat(64) });
    expect(calls[0].query).toContain("id =");
    expect(calls[0].query).toContain("owner_user_id =");
    expect(calls[0].query).toContain("update public.agent_tasks");
    expect(calls[0].query).toContain("update public.workflow_runs");
    expect(calls[0].query).toContain("cancelled_approvals");
    expect(calls[0].query).toContain("not exists (select 1 from expired e where e.id = a.id)");
    expect(calls[0].values).toContain(approval);
    expect(calls[0].values).toContain(owner);
    expect(calls[1].query).toContain("expires_at > now()");
  });

  it("does not approve an action after its workflow or task has become terminal", async () => {
    const { sql, calls } = fakeSql(query => query.includes("select status, expires_at, action_digest, decided_at")
      ? [{ status: "cancelled", expires_at: "2026-12-08T12:00:00.000Z", action_digest: "d".repeat(64), decided_at: "2026-12-08T12:01:00.000Z" }]
      : []);
    const result = await decideWorkflowApproval(sql as any, {
      approvalId: approval, ownerUserId: owner, decision: "approved",
    });
    expect(result).toMatchObject({ found: true, status: "cancelled", actionDigest: "d".repeat(64) });
    const decisionQuery = calls.find(call => call.query.includes("task_transition"))!;
    expect(decisionQuery.query).toContain("with stale as");
    expect(decisionQuery.query).toContain("t.status = 'waiting_approval'");
    expect(decisionQuery.query).toContain("for update of w, t, a");
  });

  it("does not reveal another owner's approval", async () => {
    const { sql, calls } = fakeSql(() => []);
    const result = await decideWorkflowApproval(sql as any, {
      approvalId: approval, ownerUserId: owner, decision: "rejected",
    });
    expect(result).toEqual({ found: false, status: "not_found" });
    expect(calls[1].query).toContain("owner_user_id");
    expect(calls[2].query).toContain("owner_user_id");
  });

  it("expires approvals in bounded batches and fails suspended tasks", async () => {
    const { sql, calls } = fakeSql(() => [{ expired_count: 2 }]);
    const count = await expireWorkflowApprovals(sql as any, 25);
    expect(count).toBe(2);
    expect(calls[0].query).toContain("for update skip locked");
    expect(calls[0].query).toContain("t.status not in ('completed','failed','cancelled')");
    expect(calls[0].query).toContain("status = 'failed'");
    expect(calls[0].query).toContain("insert into public.audit_logs");
    expect(calls[0].query).toContain("cancelled_approvals");
    expect(calls[0].query).toContain("Workflow ended after another approval expired");
    await expect(expireWorkflowApprovals(sql as any, 501)).rejects.toThrow("approval_expiry_batch_invalid");
  });

  it("rejects malformed decisions before touching the database", async () => {
    const { sql } = fakeSql();
    await expect(decideWorkflowApproval(sql as any, {
      approvalId: approval, ownerUserId: owner, decision: "maybe" as any,
    })).rejects.toThrow("approval_decision_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});
