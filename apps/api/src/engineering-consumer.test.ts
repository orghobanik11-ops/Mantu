import { describe, expect, it, vi } from "vitest";
import type { EngineeringRunnerAttestationPayload } from "./engineering-runner-attestation.js";
import {
  consumeEngineeringQueueMessage,
  consumeEngineeringQueueBatch,
  type EngineeringQueueMessage,
  type EngineeringExecutionContext,
} from "./engineering-consumer.js";

const envelope = {
  outbox_id: "12",
  owner_user_id: "11111111-1111-4111-8111-111111111111",
  run_id: "22222222-2222-4222-8222-222222222222",
  task_id: "33333333-3333-4333-8333-333333333333",
  idempotency_key: "engineering:run:task:attempt:1",
};
const task = {
  task_id: envelope.task_id,
  run_id: envelope.run_id,
  owner_user_id: envelope.owner_user_id,
  lease_token: "44444444-4444-4444-8444-444444444444",
  attempts: 1,
  lease_expires_at: "2026-12-03T00:05:00Z",
};

function mockSql(rows: unknown[][]) {
  return vi.fn(async () => rows.shift() ?? []) as any;
}
function mockMessage(body: unknown = envelope) {
  const message: EngineeringQueueMessage & { ack: ReturnType<typeof vi.fn>; retry: ReturnType<typeof vi.fn> } = {
    body,
    ack: vi.fn(),
    retry: vi.fn(),
  };
  return message;
}

describe("lease-aware engineering queue consumer core", () => {
  it("defers without claiming when no reviewed executor is supplied", async () => {
    const sql = mockSql([]);
    const message = mockMessage();
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", undefined))
      .resolves.toEqual({ status: "deferred" });
    expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(message.ack).not.toHaveBeenCalled();
    expect(sql).not.toHaveBeenCalled();
  });

  it("acknowledges malformed poison messages without touching the database", async () => {
    const sql = mockSql([]);
    const message = mockMessage({ ...envelope, task_id: "bad" });
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", async () => ({ result: {} })))
      .resolves.toEqual({ status: "invalid_message" });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(sql).not.toHaveBeenCalled();
  });

  it("acknowledges duplicate or ineligible deliveries when no lease can be claimed", async () => {
    const sql = mockSql([[]]);
    const message = mockMessage();
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", async () => ({ result: {} })))
      .resolves.toEqual({ status: "duplicate" });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
  });

  it("runs the injected executor under a lease and atomically completes the task", async () => {
    const sql = mockSql([
      [{ ...task }],
      [{ id: task.task_id }],
      [{ id: task.task_id }],
      [{ recorded: true, budget_used: "0.00125000" }],
      [{ id: task.task_id }],
    ]);
    const message = mockMessage();
    const executor = vi.fn(async (_claimed: import("./engineering-worker.js").ClaimedEngineeringTask, context: EngineeringExecutionContext) => {
      await expect(context.renewLease()).resolves.toBe(true);
      await expect(context.saveCheckpoint({ phase: "testing" })).resolves.toBe(true);
      await expect(context.recordUsage({
        provider: "gemini",
        modelId: "gemini-test",
        requestId: "request-123",
        costUsd: 0.00125,
        inputTokens: 100,
        outputTokens: 50,
      })).resolves.toEqual({ recorded: true, budgetUsed: 0.00125 });
      return { result: { summary: "validated" }, commitSha: "a".repeat(40) };
    });

    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", executor))
      .resolves.toEqual({ status: "completed" });
    expect(executor).toHaveBeenCalledOnce();
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(sql).toHaveBeenCalledTimes(5);
  });

  it("exposes durable review persistence fenced by the claimed lease", async () => {
    const sql = mockSql([
      [{ ...task }],
      [{ id: "review-row", recorded: true }],
      [{ id: task.task_id }],
    ]);
    const message = mockMessage();
    const review = {
      reviewerId: "gemini:review-1",
      provider: "gemini" as const,
      modelId: "gemini-review",
      requestId: "request-1",
      verdict: "approve" as const,
      acceptanceCriteriaCovered: true,
      patchSha256: "a".repeat(64),
      testEvidence: [{ runId: "ci-1", command: "npm test", exitCode: 0, evidenceSha256: "b".repeat(64) }],
      findings: [],
      unsupportedClaims: [],
    };
    const executor = vi.fn(async (_claimed: any, context: EngineeringExecutionContext) => {
      await expect(context.persistReview("c".repeat(40), review))
        .resolves.toEqual({ recorded: true, reviewId: "review-row" });
      return { result: { summary: "review persisted" } };
    });
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", executor))
      .resolves.toEqual({ status: "completed" });
    const query = (sql.mock.calls[1][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("engineering_reviews");
    expect(query).toContain("engineering_provider_usage");
    expect(query).toContain("lease_expires_at > clock_timestamp()");
    expect(sql).toHaveBeenCalledTimes(3);
  });

  it("loads only durable reviews for the exact base and patch under the active lease", async () => {
    const rows = [
      { reviewerId: "reviewer-a", provider: "gemini", modelId: "gemini-review", requestId: "req-a" },
      { reviewerId: "reviewer-b", provider: "openrouter", modelId: "openrouter-review", requestId: "req-b" },
    ];
    const sql = mockSql([[{ ...task }], rows, [{ id: task.task_id }]]);
    const message = mockMessage();
    const executor = vi.fn(async (_claimed: any, context: EngineeringExecutionContext) => {
      await expect(context.loadPersistedReviews("a".repeat(40), "b".repeat(64)))
        .resolves.toEqual(rows);
      return { result: { summary: "durable reviews loaded" } };
    });
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", executor))
      .resolves.toEqual({ status: "completed" });
    const query = (sql.mock.calls[1][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("engineering_reviews");
    expect(query).toContain("lease_expires_at > clock_timestamp()");
    expect(query).toContain("base_head_sha");
    expect(query).toContain("patch_sha256");
  });

  it("verifies and consumes a signed runner attestation under the active lease", async () => {
    const sql = mockSql([
      [{ ...task }],
      [{ attestation_id: "55555555-5555-4555-8555-555555555555" }],
      [{ id: task.task_id }],
    ]);
    const message = mockMessage();
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const payload: EngineeringRunnerAttestationPayload = {
      version: 1,
      attestationId: "55555555-5555-4555-8555-555555555555",
      runId: task.run_id,
      taskId: task.task_id,
      ownerUserId: task.owner_user_id,
      baseHeadSha: "a".repeat(40),
      patchSha256: "b".repeat(64),
      command: "npm test",
      exitCode: 0,
      evidenceSha256: "c".repeat(64),
      issuedAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    };
    const signature = await crypto.subtle.sign(
      "Ed25519", pair.privateKey, new TextEncoder().encode(JSON.stringify(payload)),
    );
    const attestation = {
      payload,
      signature: btoa(Array.from(new Uint8Array(signature), (byte) => String.fromCharCode(byte)).join("")),
    };
    const trustedKey = btoa(Array.from(publicKey, (byte) => String.fromCharCode(byte)).join(""));
    const artifactReader = { readArtifact: vi.fn(async () => new TextEncoder().encode("runner log bytes")) };
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("runner log bytes"));
    const expectedDigest = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    payload.evidenceSha256 = expectedDigest;
    const resign = await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(JSON.stringify(payload)));
    attestation.signature = btoa(Array.from(new Uint8Array(resign), (byte) => String.fromCharCode(byte)).join(""));
    const artifactExecutor = vi.fn(async (_claimed: any, context: EngineeringExecutionContext) => {
      await expect(context.verifyAndRecordRunnerAttestation(attestation, {
        baseHeadSha: payload.baseHeadSha,
        patchSha256: payload.patchSha256,
      })).resolves.toMatchObject({ recorded: true, evidence: { evidenceSha256: expectedDigest } });
      return { result: { summary: "attestation consumed" } };
    });
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", artifactExecutor, 300, trustedKey, artifactReader))
      .resolves.toEqual({ status: "completed" });
    const query = (sql.mock.calls[1][0] as TemplateStringsArray).join(" ");
    expect(artifactReader.readArtifact).toHaveBeenCalledWith({ runId: payload.runId, taskId: payload.taskId, attestationId: payload.attestationId, ownerUserId: task.owner_user_id, leaseToken: task.lease_token, expectedSha256: expectedDigest });
    expect(query).toContain("engineering_runner_attestations");
    expect(query).toContain("lease_expires_at > clock_timestamp()");
    expect(query).toContain("on conflict do nothing");
    expect(sql).toHaveBeenCalledTimes(3);
  });

  it("does not persist an attestation when trusted artifact storage is unavailable", async () => {
    const sql = mockSql([
      [{ ...task }],
      [{ status: "retry_wait" }],
    ]);
    const message = mockMessage();
    const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    const payload: EngineeringRunnerAttestationPayload = {
      version: 1,
      attestationId: "66666666-6666-4666-8666-666666666666",
      runId: task.run_id,
      taskId: task.task_id,
      ownerUserId: task.owner_user_id,
      baseHeadSha: "a".repeat(40),
      patchSha256: "b".repeat(64),
      command: "npm test",
      exitCode: 0,
      evidenceSha256: "c".repeat(64),
      issuedAt: new Date(Date.now() - 30_000).toISOString(),
      expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    };
    const signature = await crypto.subtle.sign(
      "Ed25519", pair.privateKey, new TextEncoder().encode(JSON.stringify(payload)),
    );
    const attestation = {
      payload,
      signature: btoa(Array.from(new Uint8Array(signature), (byte) => String.fromCharCode(byte)).join("")),
    };
    const trustedKey = btoa(Array.from(publicKey, (byte) => String.fromCharCode(byte)).join(""));
    const executor = async (_claimed: any, context: EngineeringExecutionContext) => {
      await context.verifyAndRecordRunnerAttestation(attestation, {
        baseHeadSha: payload.baseHeadSha,
        patchSha256: payload.patchSha256,
      });
      return { result: { summary: "must not reach completion" } };
    };

    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", executor, 300, trustedKey))
      .resolves.toEqual({ status: "retry_scheduled" });
    expect(sql).toHaveBeenCalledTimes(2);
    expect((sql.mock.calls[1][0] as TemplateStringsArray).join(" "))
      .not.toContain("engineering_runner_attestations");
    expect(message.ack).toHaveBeenCalledOnce();
  });

  it("uses lease-fenced retry transitions for executor failures", async () => {
    const sql = mockSql([
      [{ ...task }],
      [{ status: "retry_wait" }],
    ]);
    const message = mockMessage();
    const executor = vi.fn(async () => { throw new Error("sandbox_test_failed"); });

    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", executor))
      .resolves.toEqual({ status: "retry_scheduled" });
    expect(sql.mock.calls[1][0].join(" ")).toContain("t.lease_token");
    expect(sql.mock.calls[1][0].join(" ")).toContain("t.lease_expires_at > clock_timestamp()");
    expect(message.ack).toHaveBeenCalledOnce();
  });

  it("preserves runner-completed stage and outbox identity when review execution is retried", async () => {
    const sql = mockSql([[{ ...task }], [{ status: "retry_wait" }]]);
    const message = mockMessage({ ...envelope, stage: "runner-completed" });
    const executor = vi.fn(async () => { throw new Error("review_executor_failed"); });
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", executor))
      .resolves.toEqual({ status: "retry_scheduled" });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(sql.mock.calls[1]).toContain("runner-completed");
    expect(sql.mock.calls[1]).toContain(envelope.outbox_id);
  });

  it("acks a dispatched runner job without prematurely completing the task", async () => {
    const sql = mockSql([[{ ...task }]]);
    const message = mockMessage();
    const executor = vi.fn(async () => ({ result: { runner_dispatched: true }, awaitingRunner: true }));
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", executor))
      .resolves.toEqual({ status: "runner_dispatched" });
    expect(message.ack).toHaveBeenCalledOnce();
    expect(message.retry).not.toHaveBeenCalled();
    expect(sql).toHaveBeenCalledOnce();
  });

  it("does not expose arbitrary exception text in persisted task errors", async () => {
    const sql = mockSql([[{ ...task }], [{ status: "failed" }]]);
    const message = mockMessage();
    const executor = async () => { throw new Error("token=super-secret value"); };
    await expect(consumeEngineeringQueueMessage(sql, message, "worker-a", executor))
      .resolves.toEqual({ status: "failed" });
    expect(sql.mock.calls[1]).toContain("engineering_execution_failed");
    expect(sql.mock.calls[1]).not.toContain("token=super-secret value");
  });

  it("redelivers on database failures and lets lease recovery handle uncertain completion", async () => {
    const claimSql = vi.fn(async () => { throw new Error("database_unavailable"); }) as any;
    const claimMessage = mockMessage();
    await expect(consumeEngineeringQueueMessage(claimSql, claimMessage, "worker-a", async () => ({ result: {} })))
      .resolves.toEqual({ status: "infrastructure_error" });
    expect(claimMessage.retry).toHaveBeenCalledWith({ delaySeconds: 30 });

    let completionCalls = 0;
    const completionSql = vi.fn(async () => {
      completionCalls += 1;
      if (completionCalls === 1) return [{ ...task }];
      throw new Error("database_unavailable");
    }) as any;
    const completionMessage = mockMessage();
    await expect(consumeEngineeringQueueMessage(
      completionSql, completionMessage, "worker-a",
      async () => ({ result: { summary: "done" } }),
    )).resolves.toEqual({ status: "infrastructure_error" });
    expect(completionMessage.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
  });

  it("redelivers when the lease is lost before a failure transition or completion", async () => {
    const failureSql = mockSql([[{ ...task }], []]);
    const failureMessage = mockMessage();
    await expect(consumeEngineeringQueueMessage(
      failureSql, failureMessage, "worker-a",
      async () => { throw new Error("executor_failed_after_lease_loss"); },
    )).resolves.toEqual({ status: "stale_lease" });
    expect(failureMessage.ack).not.toHaveBeenCalled();
    expect(failureMessage.retry).toHaveBeenCalledWith({ delaySeconds: 30 });

    const completionSql = mockSql([[{ ...task }], []]);
    const completionMessage = mockMessage();
    await expect(consumeEngineeringQueueMessage(
      completionSql, completionMessage, "worker-a",
      async () => ({ result: { summary: "completed after lease expiry" } }),
    )).resolves.toEqual({ status: "stale_lease" });
    expect(completionMessage.ack).not.toHaveBeenCalled();
    expect(completionMessage.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
  });

  it("rejects missing worker identity before claiming", async () => {
    const sql = mockSql([]);
    const message = mockMessage();
    await expect(consumeEngineeringQueueMessage(sql, message, " ", async () => ({ result: {} })))
      .resolves.toEqual({ status: "deferred" });
    expect(sql).not.toHaveBeenCalled();
  });

  it("defers invalid worker configuration instead of hot-looping database retries", async () => {
    const sql = mockSql([]);
    const tooLongWorkerId = mockMessage();
    await expect(consumeEngineeringQueueMessage(sql, tooLongWorkerId, "w".repeat(129), async () => ({ result: {} })))
      .resolves.toEqual({ status: "deferred" });
    const invalidLease = mockMessage();
    await expect(consumeEngineeringQueueMessage(sql, invalidLease, "worker-a", async () => ({ result: {} }), 5))
      .resolves.toEqual({ status: "deferred" });
    expect(tooLongWorkerId.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(invalidLease.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(sql).not.toHaveBeenCalled();
  });
});


describe("bounded engineering queue batches", () => {
  it("caps each invocation at ten claims and defers the remainder", async () => {
    const sql = mockSql(Array.from({ length: 10 }, () => []));
    const messages = Array.from({ length: 12 }, () => mockMessage());
    const results = await consumeEngineeringQueueBatch(
      sql, messages, "worker-a", async () => ({ result: {} }),
    );
    expect(results).toHaveLength(12);
    expect(results.slice(0, 10)).toEqual(Array.from({ length: 10 }, () => ({ status: "duplicate" })));
    expect(results.slice(10)).toEqual([{ status: "deferred" }, { status: "deferred" }]);
    expect(sql).toHaveBeenCalledTimes(10);
    for (const message of messages.slice(0, 10)) expect(message.ack).toHaveBeenCalledOnce();
    for (const message of messages.slice(10)) expect(message.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
  });

  it("does not run more than one executor concurrently within a batch", async () => {
    const secondTask = {
      ...task,
      task_id: "55555555-5555-4555-8555-555555555555",
      lease_token: "66666666-6666-4666-8666-666666666666",
    };
    const sql = mockSql([
      [{ ...task }], [{ id: task.task_id }],
      [{ ...secondTask }], [{ id: secondTask.task_id }],
    ]);
    const messages = [mockMessage(), mockMessage({ ...envelope, task_id: secondTask.task_id })];
    let active = 0;
    let maxActive = 0;
    const executor = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
      return { result: {} };
    };
    await consumeEngineeringQueueBatch(sql, messages, "worker-a", executor);
    expect(maxActive).toBe(1);
    expect(sql).toHaveBeenCalledTimes(4);
  });
});
