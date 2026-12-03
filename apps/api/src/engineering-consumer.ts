import type { ClaimedEngineeringTask, EngineeringQueueEnvelope } from "./engineering-worker.js";
import {
  claimEngineeringTask,
  completeEngineeringTask,
  parseEngineeringQueueEnvelope,
  renewEngineeringTaskLease,
  retryEngineeringTask,
  saveEngineeringCheckpoint,
} from "./engineering-worker.js";

type EngineeringSql = Parameters<typeof claimEngineeringTask>[0];
export type EngineeringQueueMessage = {
  body: unknown;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
};
export type EngineeringExecutionContext = {
  task: ClaimedEngineeringTask;
  renewLease(): Promise<boolean>;
  saveCheckpoint(checkpoint: Record<string, unknown>): Promise<boolean>;
};
export type EngineeringExecutionResult = {
  result: Record<string, unknown>;
  commitSha?: string;
};
export type EngineeringTaskExecutor = (
  task: ClaimedEngineeringTask,
  context: EngineeringExecutionContext,
) => Promise<EngineeringExecutionResult>;

export type EngineeringConsumeResult =
  | { status: "completed" | "retry_scheduled" | "failed" | "duplicate" | "invalid_message" | "stale_lease" }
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
): Promise<EngineeringConsumeResult> {
  if (!executor || !workerId.trim() || workerId.length > 128\n    || !Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 900) {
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
    task = await claimEngineeringTask(sql, envelope, workerId, leaseSeconds);
  } catch {
    message.retry({ delaySeconds: 30 });
    return { status: "infrastructure_error" };
  }
  if (!task) {
    message.ack();
    return { status: "duplicate" };
  }

  const context: EngineeringExecutionContext = {
    task,
    renewLease: () => renewEngineeringTaskLease(sql, task!, leaseSeconds),
    saveCheckpoint: (checkpoint) => saveEngineeringCheckpoint(sql, task!, checkpoint),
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
      );
      message.ack();
      return transition === "retry_wait"
        ? { status: "retry_scheduled" }
        : transition === "failed"
          ? { status: "failed" }
          : { status: "stale_lease" };
    } catch {
      // The database may be unavailable. Queue redelivery is safe: the task
      // lease prevents a second worker from executing concurrently.
      message.retry({ delaySeconds: 30 });
      return { status: "infrastructure_error" };
    }
  }

  try {
    const completed = await completeEngineeringTask(sql, task, execution.result, execution.commitSha);
    message.ack();
    return completed ? { status: "completed" } : { status: "stale_lease" };
  } catch {
    // If completion cannot be persisted, leave the lease to expire. Recovery
    // fences this worker and safely schedules another attempt.
    message.retry({ delaySeconds: 30 });
    return { status: "infrastructure_error" };
  }
}
