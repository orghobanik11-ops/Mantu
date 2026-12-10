import { describe, expect, it, vi } from "vitest";
import { claimEngineeringTask, claimVerifiedEngineeringTaskForReview, completeEngineeringTask, loadEngineeringTaskSpecification, parseEngineeringQueueEnvelope, recordEngineeringProviderUsage, renewEngineeringTaskLease, retryEngineeringTask, saveEngineeringCheckpoint, startEngineeringTaskImplementation } from "./engineering-worker.js";

const envelope = {
  outbox_id: "12", owner_user_id: "11111111-1111-4111-8111-111111111111",
  run_id: "22222222-2222-4222-8222-222222222222", task_id: "33333333-3333-4333-8333-333333333333",
  idempotency_key: "engineering:run:task:attempt:1",
};
const lease = { task_id: envelope.task_id, owner_user_id: envelope.owner_user_id, lease_token: "44444444-4444-4444-8444-444444444444" };
function mockSql(rows: unknown[][]) { return vi.fn(async () => rows.shift() ?? []) as any; }

describe("engineering queue envelope", () => {
  it("accepts and normalizes only the required message fields", () => {
    expect(parseEngineeringQueueEnvelope({ ...envelope, ignored: "field" })).toEqual(envelope);
  });
  it("accepts only the explicit runner-completed stage", () => {
    expect(parseEngineeringQueueEnvelope({ ...envelope, stage: "runner-completed" }).stage).toBe("runner-completed");
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, stage: "other" })).toThrow("engineering_queue_stage_invalid");
  });
  it("rejects malformed identifiers and oversized idempotency keys", () => {
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, task_id: "not-a-uuid" })).toThrow("engineering_queue_task_id_invalid");
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, outbox_id: "0" })).toThrow("engineering_queue_outbox_id_invalid");
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, idempotency_key: "x".repeat(301) })).toThrow("engineering_queue_idempotency_key_invalid");
  });
});

describe("engineering task lease fencing", () => {
  it("claims only a row returned by the atomic database claim", async () => {
    const sql = mockSql([[{ ...lease, run_id: envelope.run_id, attempts: 1, lease_expires_at: "2026-12-03T00:05:00Z" }]]);
    const claimed = await claimEngineeringTask(sql, envelope, "worker-a");
    expect(claimed).toEqual({ ...lease, run_id: envelope.run_id, attempts: 1, lease_expires_at: "2026-12-03T00:05:00Z" });
    const query = sql.mock.calls[0][0].join(" ");
    expect(query).toContain("for update of t skip locked");
    expect(query.indexOf("limit 1")).toBeLessThan(query.indexOf("for update of t skip locked"));
    expect(query).toContain("locked_run as materialized");
    expect(query).toContain("for update of r");
    expect(query).toContain("r.status in ('queued','running')");
    expect(query.indexOf("for update of t skip locked")).toBeLessThan(query.indexOf("for update of r"));
    expect(query).toContain("r.status in ('queued','running')");
    expect(query).toContain("lease_expires_at = clock_timestamp()");
  });
  it("returns null for duplicate, paused, expired, or otherwise ineligible deliveries", async () => {
    const sql = mockSql([[]]);
    await expect(claimEngineeringTask(sql, envelope, "worker-a")).resolves.toBeNull();
  });
  it("rejects invalid worker IDs and lease durations before database access", async () => {
    const sql = mockSql([]);
    await expect(claimEngineeringTask(sql, envelope, " ", 300)).rejects.toThrow("engineering_worker_id_invalid");
    await expect(claimEngineeringTask(sql, envelope, "worker-a", 10)).rejects.toThrow("engineering_lease_duration_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
  it("renews only when the database confirms the lease is still owned", async () => {
    const renewSql = mockSql([[{ id: lease.task_id }]]);
     await expect(renewEngineeringTaskLease(renewSql, lease)).resolves.toBe(true);
     expect(renewSql.mock.calls[0][0].join(" ")).toContain("lease_expires_at = clock_timestamp()");
    const renewQuery = renewSql.mock.calls[0][0].join(" ");
    expect(renewQuery).toContain("locked_task as materialized");
    expect(renewQuery).toContain("locked_run as materialized");
    expect(renewQuery).toContain("r.status in ('queued','running')");
    expect(renewQuery.indexOf("for update of t")).toBeLessThan(renewQuery.indexOf("for update of r"));
    await expect(renewEngineeringTaskLease(mockSql([[]]), lease)).resolves.toBe(false);
  });
  it("completes only under the current lease and rejects unsafe commit metadata", async () => {
    const sql = mockSql([[{ id: lease.task_id }]]);
    await expect(completeEngineeringTask(sql, lease, { summary: "done" }, "abcdef1234567")).resolves.toBe(true);
    const query = (sql.mock.calls[0]?.[0] as TemplateStringsArray | undefined)?.join(" ") ?? "";
    expect(query).toContain("then case when exists");
    expect(query).toContain("t.status = 'failed'");
    expect(query).toContain("locked_run as materialized");
    expect(query.indexOf("for update of t")).toBeLessThan(query.indexOf("for update of r"));
    expect(query).toContain("and r.status in ('queued','running')");
    await expect(completeEngineeringTask(mockSql([[]]), lease, { summary: "done" })).resolves.toBe(false);
    await expect(completeEngineeringTask(mockSql([]), lease, { summary: "done" }, "not-a-commit")).rejects.toThrow("engineering_commit_sha_invalid");
    await expect(completeEngineeringTask(mockSql([]), lease, { data: "x".repeat(30_001) })).rejects.toThrow("engineering_result_too_large");
  });
  it("retries with a bounded delay or marks the task failed when attempts are exhausted", async () => {
    const retrySql = mockSql([[{ status: "retry_wait" }]]);
    await expect(retryEngineeringTask(retrySql, lease, "temporary failure", 45)).resolves.toBe("retry_wait");
    const retryQuery = (retrySql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(retryQuery).toContain("locked_run as materialized");
    expect(retryQuery.indexOf("for update of t")).toBeLessThan(retryQuery.indexOf("for update of r"));
    expect(retryQuery).toContain("r.status in ('queued','running')");
    await expect(retryEngineeringTask(mockSql([[{ status: "failed" }]]), lease, "attempts exhausted", 45)).resolves.toBe("failed");
    await expect(retryEngineeringTask(mockSql([[]]), lease, "stale lease", 45)).resolves.toBeNull();
    await expect(retryEngineeringTask(mockSql([]), lease, "x".repeat(1001), 45)).rejects.toThrow("engineering_task_error_invalid");
    await expect(retryEngineeringTask(mockSql([]), lease, "failure", 1801)).rejects.toThrow("engineering_retry_delay_invalid");
    const reviewRetrySql = mockSql([[{ status: "retry_wait" }]]);
    await expect(retryEngineeringTask(reviewRetrySql, lease, "review needs another pass", 45, {
      stage: "runner-completed", outboxId: "12",
    })).resolves.toBe("retry_wait");
    const reviewRetryQuery = (reviewRetrySql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(reviewRetryQuery).toContain("':review:'");
    expect(reviewRetrySql.mock.calls[0]).toContain("runner-completed");
    expect(reviewRetrySql.mock.calls[0]).toContain("12");
    await expect(retryEngineeringTask(mockSql([]), lease, "review failure", 45, {
      stage: "runner-completed",
    })).rejects.toThrow("engineering_retry_outbox_id_invalid");
    await expect(retryEngineeringTask(mockSql([]), lease, "execute failure", 45, {
      stage: "execute", outboxId: "12",
    })).rejects.toThrow("engineering_retry_outbox_id_invalid");
  });
  it("persists bounded checkpoints only when the lease remains current", async () => {
    const checkpointSql = mockSql([[{ id: lease.task_id }]]);
    await expect(saveEngineeringCheckpoint(checkpointSql, lease, { phase: "planning" })).resolves.toBe(true);
    const checkpointQuery = (checkpointSql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(checkpointQuery).toContain("locked_task as materialized");
    expect(checkpointQuery).toContain("locked_run as materialized");
    expect(checkpointQuery).toContain("r.status in ('queued','running')");
    expect(checkpointQuery.indexOf("for update of t")).toBeLessThan(checkpointQuery.indexOf("for update of r"));
    await expect(saveEngineeringCheckpoint(mockSql([[]]), lease, { phase: "planning" })).resolves.toBe(false);
    await expect(saveEngineeringCheckpoint(mockSql([]), lease, { data: "x".repeat(30_001) })).rejects.toThrow("engineering_checkpoint_too_large");
  });
});


describe("engineering provider usage metering", () => {
  const usage = { provider: "gemini" as const, modelId: "gemini-test", requestId: "req-123", costUsd: 0.0123, inputTokens: 1200, outputTokens: 450 };

  it("records usage idempotently and returns the updated run budget", async () => {
    const sql = mockSql([[{ recorded: true, budget_used: "0.1123" }]]);
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: envelope.run_id }, usage))
      .resolves.toEqual({ recorded: true, budgetUsed: 0.1123 });
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("engineering_provider_usage");
    expect(query).toContain("on conflict (run_id, request_id) do nothing");
    expect(query).toContain("budget_used = r.budget_used + u.cost_usd");
    expect(query).toContain("t.lease_expires_at > clock_timestamp()");
    expect(query).toContain("locked_task as materialized");
    expect(query).toContain("for update of t");
    expect(query).toContain("for update of r");
    expect(query).toContain("r.status in ('queued','running')");
    expect(query.indexOf("for update of t")).toBeLessThan(query.indexOf("for update of r"));
  });

  it("preserves sub-cent provider costs to eight decimal places", async () => {
    const sql = mockSql([[{ recorded: true, budget_used: "0.00001234" }]]);
    await expect(recordEngineeringProviderUsage(
      sql, { ...lease, run_id: envelope.run_id },
      { ...usage, requestId: "req-sub-cent", costUsd: 0.00001234 },
    )).resolves.toEqual({ recorded: true, budgetUsed: 0.00001234 });
    expect(sql.mock.calls[0]).toContain("0.00001234");
  });

  it("accepts an exact duplicate request ID only under the live lease without double charging", async () => {
    const sql = mockSql([[{ recorded: true, budget_used: "0.1123" }]]);
    await expect(recordEngineeringProviderUsage(
      sql, { ...lease, run_id: envelope.run_id }, usage,
    )).resolves.toEqual({ recorded: true, budgetUsed: 0.1123 });
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("idempotent_match");
    expect(query).toContain("u.cost_usd =");
    expect(query).toContain("is not distinct from");
    expect(query).toContain("from valid_lease v");
  });

  it("rejects a duplicate request ID whose metadata differs", async () => {
    await expect(recordEngineeringProviderUsage(
      mockSql([[{ recorded: false, budget_used: "0.1123" }]]),
      { ...lease, run_id: envelope.run_id }, { ...usage, costUsd: 0.5 },
    )).resolves.toEqual({ recorded: false, budgetUsed: 0.1123 });
  });

  it("rejects invalid provider metadata, costs, and token counts before database access", async () => {
    const sql = mockSql([]);
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: envelope.run_id }, { ...usage, provider: "unknown" as any }))
      .rejects.toThrow("engineering_usage_provider_invalid");
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: envelope.run_id }, { ...usage, costUsd: -1 }))
      .rejects.toThrow("engineering_usage_cost_invalid");
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: envelope.run_id }, { ...usage, inputTokens: 1.5 }))
      .rejects.toThrow("engineering_usage_input_tokens_invalid");
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: envelope.run_id }, { ...usage, modelId: " " }))
      .rejects.toThrow("engineering_usage_model_invalid");
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: envelope.run_id }, { ...usage, modelId: "gemini\nadmin" }))
      .rejects.toThrow("engineering_usage_model_invalid");
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: envelope.run_id }, { ...usage, requestId: "req-123\u0000injected" }))
      .rejects.toThrow("engineering_usage_request_id_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});

describe("engineering worker boundary validation", () => {
  it("rejects queue idempotency keys containing control characters or whitespace only", () => {
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, idempotency_key: " \t " })).toThrow("engineering_queue_idempotency_key_invalid");
    expect(() => parseEngineeringQueueEnvelope({ ...envelope, idempotency_key: "key\ninjected" })).toThrow("engineering_queue_idempotency_key_invalid");
  });

  it("rejects worker identities containing control characters", async () => {
    const sql = mockSql([]);
    await expect(claimEngineeringTask(sql, envelope, "worker\nforged")).rejects.toThrow("engineering_worker_id_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("validates lease UUIDs before renew, retry, checkpoint and completion queries", async () => {
    const sql = mockSql([]);
    const invalid = { ...lease, lease_token: "not-a-uuid" };
    await expect(renewEngineeringTaskLease(sql, invalid)).rejects.toThrow("engineering_lease_identity_invalid");
    await expect(retryEngineeringTask(sql, invalid, "failure")).rejects.toThrow("engineering_lease_identity_invalid");
    await expect(saveEngineeringCheckpoint(sql, invalid, { phase: "plan" })).rejects.toThrow("engineering_lease_identity_invalid");
    await expect(completeEngineeringTask(sql, invalid, { summary: "done" })).rejects.toThrow("engineering_lease_identity_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects null and non-object completion results", async () => {
    const sql = mockSql([]);
    await expect(completeEngineeringTask(sql, lease, null as any)).rejects.toThrow("engineering_result_invalid");
    await expect(completeEngineeringTask(sql, lease, [] as any)).rejects.toThrow("engineering_result_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects cyclic completion results without leaking serialization errors", async () => {
    const cyclic: any = {}; cyclic.self = cyclic;
    await expect(completeEngineeringTask(mockSql([]), lease, cyclic)).rejects.toThrow("engineering_result_invalid");
  });

  it("rejects null and array checkpoints", async () => {
    const sql = mockSql([]);
    await expect(saveEngineeringCheckpoint(sql, lease, null as any)).rejects.toThrow("engineering_checkpoint_invalid");
    await expect(saveEngineeringCheckpoint(sql, lease, [] as any)).rejects.toThrow("engineering_checkpoint_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects control characters in retry failure reasons", async () => {
    const sql = mockSql([]);
    await expect(retryEngineeringTask(sql, lease, "bad\nreason")).rejects.toThrow("engineering_task_error_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects invalid usage identity and malformed usage payloads before SQL", async () => {
    const sql = mockSql([]);
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: "bad" }, {
      provider: "gemini", modelId: "m", requestId: "r", costUsd: 0.1,
    })).rejects.toThrow("engineering_usage_run_id_invalid");
    await expect(recordEngineeringProviderUsage(sql, { ...lease, run_id: envelope.run_id }, null as any))
      .rejects.toThrow("engineering_usage_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects malformed provider model and request identifiers", async () => {
    const sql = mockSql([]);
    const task = { ...lease, run_id: envelope.run_id };
    await expect(recordEngineeringProviderUsage(sql, task, {
      provider: "gemini", modelId: 7 as any, requestId: "r", costUsd: 0.1,
    })).rejects.toThrow("engineering_usage_model_invalid");
    await expect(recordEngineeringProviderUsage(sql, task, {
      provider: "gemini", modelId: "m", requestId: "r\nx", costUsd: 0.1,
    })).rejects.toThrow("engineering_usage_request_id_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});



describe("engineering task implementation transition", () => {
  it("moves only the current claimed lease to implementing", async () => {
    const sql = mockSql([[{ id: envelope.task_id }]]);
    await expect(startEngineeringTaskImplementation(sql, { ...lease, run_id: envelope.run_id })).resolves.toBe(true);
    const statement = sql.mock.calls[0][0].join("");
    expect(statement).toContain("status = 'implementing'");
    expect(statement).toContain("lease_expires_at > clock_timestamp()");
    expect(statement).toContain("status IN ('claimed', 'implementing')");
  });

  it("fails closed for stale or invalid lease identities", async () => {
    const sql = mockSql([[]]);
    await expect(startEngineeringTaskImplementation(sql, { ...lease, run_id: envelope.run_id })).resolves.toBe(false);
    await expect(startEngineeringTaskImplementation(sql, { ...lease, run_id: "invalid" })).rejects.toThrow("engineering_lease_run_identity_invalid");
  });
});


describe("claimVerifiedEngineeringTaskForReview", () => {
  it("claims only an unexpired task with seven verified runner attestations", async () => {
    const sql = mockSql([[{
      task_id: envelope.task_id, run_id: envelope.run_id, owner_user_id: envelope.owner_user_id,
      lease_token: lease.lease_token, attempts: 1, lease_expires_at: "2026-12-09T19:00:00.000Z",
    }]]);
    const message = { ...envelope, stage: "runner-completed" as const };
    await expect(claimVerifiedEngineeringTaskForReview(sql, message, "review-worker", 900))
      .resolves.toMatchObject({ task_id: envelope.task_id, run_id: envelope.run_id, lease_token: lease.lease_token });
    const statement = sql.mock.calls[0][0].join("");
    expect(statement).toContain("s.status = 'verified'");
    expect(statement).toContain("jsonb_array_length(s.signed_attestations) = 7");
    expect(statement).toContain("s.github_run_id");
    expect(statement).toContain("active_session.lease_token = t.lease_token");
    expect(statement).toContain("t.status = 'retry_wait'");
    expect(statement).toContain("s.patch_sha256 = t.checkpoint");
    expect(statement).toContain("status = 'reviewing'");
  });

  it("rejects non-review stage messages before database access", async () => {
    const sql = mockSql([]);
    await expect(claimVerifiedEngineeringTaskForReview(sql, envelope, "review-worker"))
      .rejects.toThrow("engineering_runner_review_stage_required");
    expect(sql).not.toHaveBeenCalled();
  });
});


describe("loadEngineeringTaskSpecification", () => {
  it("loads title, instructions, and bounded acceptance criteria under a live lease", async () => {
    const sql = mockSql([[{ title: "Implement feature", instructions: "Update the API safely", acceptance_criteria: ["Add tests", "Keep owner isolation"] }]]);
    await expect(loadEngineeringTaskSpecification(sql, { ...lease, run_id: envelope.run_id }))
      .resolves.toEqual({ title: "Implement feature", instructions: "Update the API safely", acceptanceCriteria: ["Add tests", "Keep owner isolation"] });
    expect(sql.mock.calls[0][0].join("")).toContain("lease_expires_at > clock_timestamp()");
  });

  it("rejects malformed acceptance criteria", async () => {
    const sql = mockSql([[{ title: "Task", instructions: "Instructions", acceptance_criteria: ["ok", ""] }]]);
    await expect(loadEngineeringTaskSpecification(sql, { ...lease, run_id: envelope.run_id }))
      .rejects.toThrow("engineering_task_acceptance_criteria_invalid");
  });
});
