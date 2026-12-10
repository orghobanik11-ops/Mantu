import type { EngineeringIndependentReview } from "./engineering-review-gate.js";
import { recordVerifiedEngineeringRunnerAttestation } from "./engineering-runner-attestation-store.js";
import { loadEngineeringRunnerSignedAttestations } from "./engineering-runner-session-store.js";
import type { EngineeringRunnerAttestation } from "./engineering-runner-attestation.js";
import { dispatchEngineeringTaskRunner, type EngineeringGitHubRunnerDispatcher } from "./engineering-runner-dispatch.js";
import { readAndVerifyEngineeringRunnerArtifact, type EngineeringRunnerArtifactReader } from "./engineering-runner-artifact.js";
import { verifyEngineeringRunnerAttestation, type VerifiedEngineeringRunnerEvidence } from "./engineering-runner-attestation.js";
import { loadEngineeringReviewsForCommit, persistEngineeringReview, type PersistEngineeringReviewResult } from "./engineering-review-store.js";
import type { ClaimedEngineeringTask, EngineeringQueueEnvelope } from "./engineering-worker.js";
import {
  claimEngineeringTask,
  claimVerifiedEngineeringTaskForReview,
  completeEngineeringTask,
  parseEngineeringQueueEnvelope,
  renewEngineeringTaskLease,
  retryEngineeringTask,
  saveEngineeringCheckpoint,
  recordEngineeringProviderUsage,
  type EngineeringProviderUsage,
} from "./engineering-worker.js";

type EngineeringSql = Parameters<typeof claimEngineeringTask>[0];
export type EngineeringQueueMessage = {
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
};
export type EngineeringExecutionContext = {
  task: ClaimedEngineeringTask;
  stage: "execute" | "runner-completed";
  renewLease(): Promise<boolean>;
  saveCheckpoint(checkpoint: Record<string, unknown>): Promise<boolean>;
  recordUsage(usage: EngineeringProviderUsage): Promise<{ recorded: boolean; budgetUsed: number }>;
  persistReview(baseHeadSha: string, review: EngineeringIndependentReview): Promise<PersistEngineeringReviewResult>;
  loadPersistedReviews(baseHeadSha: string, patchSha256: string): Promise<EngineeringIndependentReview[]>;
  verifyAndRecordRunnerAttestation(
    attestation: unknown,
    expected: { baseHeadSha: string; patchSha256: string },
  ): Promise<{ recorded: boolean; evidence: VerifiedEngineeringRunnerEvidence | null }>;
  loadRunnerAttestations(): Promise<EngineeringRunnerAttestation[]>;
};
export type EngineeringExecutionResult = {
  result: Record<string, unknown>;
  commitSha?: string;
  awaitingRunner?: boolean;
};
/** Creates the bounded executor used for the GitHub Actions implementation stage. */
export function createEngineeringRunnerDispatchExecutor(
  sql: EngineeringSql,
  github: EngineeringGitHubRunnerDispatcher,
): EngineeringTaskExecutor {
  return async (task, context) => {
    if (context.stage !== "execute") throw new Error("engineering_review_executor_not_configured");
    const dispatched = await dispatchEngineeringTaskRunner(sql, task, github);
    return {
      result: {
        runner_dispatched: true,
        branch: dispatched.branch,
        base_head_sha: dispatched.baseHeadSha,
        patch_sha256: dispatched.patchSha256,
        patch_count: dispatched.patchCount,
      },
      awaitingRunner: true,
    };
  };
}

export type EngineeringTaskExecutor = (
  task: ClaimedEngineeringTask,
  context: EngineeringExecutionContext,
) => Promise<EngineeringExecutionResult>;

export type EngineeringConsumeResult =
  | { status: "completed" | "runner_dispatched" | "retry_scheduled" | "failed" | "duplicate" | "invalid_message" | "stale_lease" }
  | { status: "deferred" | "infrastructure_error" };

function retryDelay(attempt: number): number {
  return Math.min(1800, 15 * (2 ** Math.min(7, Math.max(0, attempt - 1))));
}

function safeFailureCode(_error: unknown): string {
  // Never persist provider, runner, or transport exception text: it may contain
  // credentials, signed URLs, source fragments, or other sensitive material.
  return "engineering_execution_failed";
}

/**
 * Lease-aware queue consumer core. The executor is injected deliberately:
 * production must supply a reviewed, isolated implementation before enabling
 * queue consumption. No repository writes or arbitrary code execution happen here.
 */
export async function consumeEngineeringQueueMessage(
  sql: EngineeringSql,
  message: EngineeringQueueMessage,
  workerId: string,
  executor: EngineeringTaskExecutor | undefined,
  leaseSeconds = 300,
  trustedRunnerPublicKeyBase64?: string,
  runnerArtifactReader?: EngineeringRunnerArtifactReader,
): Promise<EngineeringConsumeResult> {
  if (!executor || !workerId.trim() || workerId.length > 128
    || !Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 1800) {
    message.retry({ delaySeconds: 60 });
    return { status: "deferred" };
  }

  let envelope: EngineeringQueueEnvelope;
  try {
    envelope = parseEngineeringQueueEnvelope(message.body);
  } catch {
    message.ack();
    return { status: "invalid_message" };
  }

  let task: ClaimedEngineeringTask | null;
  try {
    task = envelope.stage === "runner-completed"
      ? await claimVerifiedEngineeringTaskForReview(sql, envelope, workerId, leaseSeconds)
      : await claimEngineeringTask(sql, envelope, workerId, leaseSeconds);
  } catch {
    message.retry({ delaySeconds: 30 });
    return { status: "infrastructure_error" };
  }
  if (!task) {
    message.ack();
    return { status: "duplicate" };
  }

  const retryOptions = envelope.stage === "runner-completed"
    ? { stage: "runner-completed" as const, outboxId: envelope.outbox_id }
    : { stage: "execute" as const };

  const context: EngineeringExecutionContext = {
    task,
    stage: envelope.stage ?? "execute",
    renewLease: () => renewEngineeringTaskLease(sql, task!, leaseSeconds),
    saveCheckpoint: (checkpoint) => saveEngineeringCheckpoint(sql, task!, checkpoint),
    recordUsage: (usage) => recordEngineeringProviderUsage(sql, task!, usage),
    persistReview: (baseHeadSha, review) => persistEngineeringReview(sql, task!, baseHeadSha, review),
    loadPersistedReviews: (baseHeadSha, patchSha256) => loadEngineeringReviewsForCommit(sql, task!, baseHeadSha, patchSha256),
    verifyAndRecordRunnerAttestation: async (attestation, expected) => {
      if (!trustedRunnerPublicKeyBase64) throw new Error("engineering_runner_trust_key_unconfigured");
      const evidence = await verifyEngineeringRunnerAttestation(attestation, {
        runId: task!.run_id,
        taskId: task!.task_id,
        ownerUserId: task!.owner_user_id,
        baseHeadSha: expected.baseHeadSha,
        patchSha256: expected.patchSha256,
      }, trustedRunnerPublicKeyBase64);
      await readAndVerifyEngineeringRunnerArtifact(runnerArtifactReader, {
        runId: evidence.runId,
        taskId: evidence.taskId,
        attestationId: evidence.attestationId,
        ownerUserId: task!.owner_user_id,
        leaseToken: task!.lease_token,
        expectedSha256: evidence.evidenceSha256,
      }, evidence.evidenceSha256);
      const result = await recordVerifiedEngineeringRunnerAttestation(sql, task!, evidence);
      return { recorded: result.recorded, evidence };
    },
    loadRunnerAttestations: () => loadEngineeringRunnerSignedAttestations(sql, task!),
  };

  let execution: EngineeringExecutionResult;
  try {
    execution = await executor(task, context);
    if (!execution || typeof execution !== "object" || !execution.result
      || typeof execution.result !== "object" || Array.isArray(execution.result)) {
      throw new Error("engineering_execution_result_invalid");
    }
  } catch (error) {
    try {
      const transition = await retryEngineeringTask(
        sql,
        task,
        safeFailureCode(error),
        retryDelay(task.attempts),
        retryOptions,
      );
      if (transition === null) {
        // The lease may have expired before the fenced retry update. Preserve
        // this delivery so recovery or a subsequent claim can make progress.
        message.retry({ delaySeconds: 30 });
        return { status: "stale_lease" };
      }
      message.ack();
      return transition === "retry_wait"
        ? { status: "retry_scheduled" }
        : { status: "failed" };
    } catch {
      // The database may be unavailable. Queue redelivery is safe: the task
      // lease prevents a second worker from executing concurrently.
      message.retry({ delaySeconds: 30 });
      return { status: "infrastructure_error" };
    }
  }

  if (execution.awaitingRunner === true) {
    if (execution.commitSha !== undefined || execution.result.runner_dispatched !== true) {
      try {
        const transition = await retryEngineeringTask(sql, task, "engineering_runner_dispatch_result_invalid", retryDelay(task.attempts), retryOptions);
        if (transition === null) {
          message.retry({ delaySeconds: 30 });
          return { status: "stale_lease" };
        }
        message.ack();
        return transition === "retry_wait" ? { status: "retry_scheduled" } : { status: "failed" };
      } catch {
        message.retry({ delaySeconds: 30 });
        return { status: "infrastructure_error" };
      }
    }
    message.ack();
    return { status: "runner_dispatched" };
  }

  try {
    const completed = await completeEngineeringTask(sql, task, execution.result, execution.commitSha);
    if (!completed) {
      // A lost lease means this worker did not commit completion. Do not drop
      // the only queue delivery while the task may still need recovery.
      message.retry({ delaySeconds: 30 });
      return { status: "stale_lease" };
    }
    message.ack();
    return { status: "completed" };
  } catch {
    // If completion cannot be persisted, leave the lease to expire. Recovery
    // fences this worker and safely schedules another attempt.
    message.retry({ delaySeconds: 30 });
    return { status: "infrastructure_error" };
  }
}


const MAX_ENGINEERING_CONSUMER_BATCH = 10;

/** Processes queue deliveries sequentially with a hard per-invocation work cap. */
export async function consumeEngineeringQueueBatch(
  sql: EngineeringSql,
  messages: readonly EngineeringQueueMessage[],
  workerId: string,
  executor: EngineeringTaskExecutor | undefined,
  leaseSeconds = 300,
  trustedRunnerPublicKeyBase64?: string,
  runnerArtifactReader?: EngineeringRunnerArtifactReader,
): Promise<EngineeringConsumeResult[]> {
  const results: EngineeringConsumeResult[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    if (index >= MAX_ENGINEERING_CONSUMER_BATCH) {
      messages[index].retry({ delaySeconds: 60 });
      results.push({ status: "deferred" });
      continue;
    }
    results.push(await consumeEngineeringQueueMessage(
      sql, messages[index], workerId, executor, leaseSeconds, trustedRunnerPublicKeyBase64, runnerArtifactReader,
    ));
  }
  return results;
}
