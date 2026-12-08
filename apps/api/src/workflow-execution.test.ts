import { describe, expect, it, vi } from "vitest";
import {
  expireOverdueWorkflowRuns,
  recordWorkflowTokenUsage,
  recoverExpiredTaskLeases,
} from "./workflow-execution.js";

const owner = "33333333-3333-4333-8333-333333333333";
const workflow = "55555555-5555-4555-8555-555555555555";
const task = "77777777-7777-4777-8777-777777777777";
const lease = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function fakeSql(handler: (query: string, values: unknown[]) => unknown[] = () => []) {
  const calls: Array<{ query: string; values: unknown[] }> = [];
  const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ query: strings.join(" "), values });
    return handler(strings.join(" "), values);
  });
  return { sql, calls };
}

describe("workflow execution budgets and leases", () => {
  it("records token usage only for the current task lease and within the workflow budget", async () => {
    const { sql, calls } = fakeSql(() => [{ lease_valid: 1, accepted: 1, failed: 0 }]);
    const result = await recordWorkflowTokenUsage(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, taskId: task, leaseToken: lease,
      inputTokens: 1200, outputTokens: 800,
    });
    expect(result).toEqual({ leaseValid: true, accepted: true, failed: false });
    expect(calls[0].query).toContain("t.lease_token");
    expect(calls[0].query).toContain("tokens_used +");
    expect(calls[0].query).toContain("max_total_tokens");
    expect(calls[0].query).toMatch(/jsonb_build_object\('task_id',\s*::uuid/);
    expect(calls[0].query.match(/'attempt_tokens',\s*::integer/g)).toHaveLength(2);
    expect(calls[0].query).toMatch(/'input_tokens',\s*::integer/);
    expect(calls[0].query).toMatch(/'output_tokens',\s*::integer/);
    expect(calls[0].values).toContain(lease);
    expect(calls[0].values).toContain(2000);
  });

  it("fails and cancels the workflow when the token ceiling would be exceeded", async () => {
    const { sql, calls } = fakeSql(() => [{ lease_valid: 1, accepted: 0, failed: 1 }]);
    const result = await recordWorkflowTokenUsage(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, taskId: task, leaseToken: lease,
      inputTokens: 5000, outputTokens: 5000,
    });
    expect(result).toEqual({ leaseValid: true, accepted: false, failed: true });
    expect(calls[0].query).toContain("status = case when e.will_fail then 'failed'");
    expect(calls[0].query).toContain("set status = 'cancelled'");
    expect(calls[0].query).toContain("workflow.budget_exceeded");
    expect(calls[0].query).toContain("tokens_used = w.tokens_used +");
    expect(calls[0].query).toContain("eligible_workflow as materialized");
    expect(calls[0].query).toContain("for update of w, t");
    expect(calls[0].query).toContain("update public.workflow_approvals");
    expect(calls[0].query).toContain("decided_at = now()");
    expect(calls[0].query).toContain("cancelled_approval_count");
    expect(calls[0].query).toContain("insert into public.workflow_events");
  });

  it("ignores stale workers whose lease token no longer matches", async () => {
    const { sql } = fakeSql(() => [{ lease_valid: 0, accepted: 0, failed: 0 }]);
    const result = await recordWorkflowTokenUsage(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, taskId: task, leaseToken: lease,
      inputTokens: 10, outputTokens: 20,
    });
    expect(result).toEqual({ leaseValid: false, accepted: false, failed: false });
  });

  it("rejects invalid token counters before database access", async () => {
    const { sql } = fakeSql();
    await expect(recordWorkflowTokenUsage(sql as any, {
      ownerUserId: owner, workflowRunId: workflow, taskId: task, leaseToken: lease,
      inputTokens: -1, outputTokens: 20,
    })).rejects.toThrow("workflow_token_usage_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("recovers expired task leases with bounded retries and SKIP LOCKED", async () => {
    const { sql, calls } = fakeSql(() => [{
      task_id: task, workflow_run_id: workflow, user_id: owner, status: "queued", retry_count: 2, role: "researcher",
    }]);
    const rows = await recoverExpiredTaskLeases(sql as any, 25);
    expect(rows[0]).toMatchObject({ task_id: task, status: "queued", role: "researcher" });
    expect(calls[0].query).toContain("lease_expires_at <= now()");
    expect(calls[0].query).toContain("for update of t, w skip locked");
    expect(calls[0].query).toContain("t.retry_count < t.max_attempts");
    expect(calls[0].query).toContain("lease_token = null");
    expect(calls[0].query).toContain("task.lease-expired:");
    expect(calls[0].query).toContain("t.manual_retry_count::text");
    expect(calls[0].query).toContain("f.manual_retry_count::text");
    expect(calls[0].query).toContain("h.workflow_run_id = f.id");
    expect(calls[0].query).toContain("update public.workflow_approvals");
    expect(calls[0].query).toContain("exhausted_workflows as materialized");
    expect(calls[0].query).toContain("c.deadline_at is not null");
    expect(calls[0].query).toContain("not exists (select 1 from transitioned tr where tr.task_id = t.id)");
  });

  it("fails workflows that exceed deadline, retry ceilings, or token budgets", async () => {
    const { sql, calls } = fakeSql(() => [{ failed_count: 3 }]);
    const count = await expireOverdueWorkflowRuns(sql as any, 20);
    expect(count).toBe(3);
    expect(calls[0].query).toContain("w.deadline_at <= now()");
    expect(calls[0].query).toContain("w.tokens_used >= w.max_total_tokens");
    expect(calls[0].query).toContain("t.retry_count >= t.max_attempts");
    expect(calls[0].query).toContain("insert into public.workflow_events");
    expect(calls[0].query).toContain("update public.workflow_approvals");
    expect(calls[0].query).toContain("h.workflow_run_id = f.id");
    expect(calls[0].query).toContain("f.manual_retry_count::text");
  });
});
