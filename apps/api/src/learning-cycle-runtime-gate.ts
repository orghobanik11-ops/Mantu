import type { LearningCyclePoolProbeResult } from "./learning-cycle-pool-probe";

export type LearningCycleRuntimeGateInput = {
  pool: LearningCyclePoolProbeResult;
  migration009Applied: boolean;
  migration010Applied: boolean;
  queueBindingConfigured: boolean;
  consumerWired: boolean;
  workerDeploymentVerified: boolean;
  databaseSecretConfigured: boolean;
  endToEndDeliveryVerified: boolean;
};
export type LearningCycleRuntimeGate = {
  status: "ready" | "blocked";
  blockers: Array<
    | "pool_capability_unverified"
    | "migration_009_not_applied"
    | "migration_010_not_applied"
    | "queue_binding_missing"
    | "consumer_not_wired"
    | "worker_deployment_unverified"
    | "database_secret_missing"
    | "end_to_end_delivery_unverified"
  >;
};

/**
 * Explicit activation checklist. This helper never changes flags or deploys
 * resources; every prerequisite must be positively verified by its owner.
 */
export function evaluateLearningCycleRuntimeGate(input: LearningCycleRuntimeGateInput): LearningCycleRuntimeGate {
  if (!input || typeof input !== "object") throw new Error("learning_cycle_runtime_gate_input_invalid");
  const blockers: LearningCycleRuntimeGate["blockers"] = [];
  if (!input.pool || input.pool.status !== "ready" ||
      !Number.isSafeInteger(input.pool.serverVersion) || input.pool.serverVersion < 100000 ||
      input.pool.isolation !== "read committed" ||
      input.pool.rolledBack !== true || input.pool.advisoryLocks !== true) {
    blockers.push("pool_capability_unverified");
  }
  if (input.migration009Applied !== true) blockers.push("migration_009_not_applied");
  if (input.migration010Applied !== true) blockers.push("migration_010_not_applied");
  if (input.queueBindingConfigured !== true) blockers.push("queue_binding_missing");
  if (input.consumerWired !== true) blockers.push("consumer_not_wired");
  if (input.workerDeploymentVerified !== true) blockers.push("worker_deployment_unverified");
  if (input.databaseSecretConfigured !== true) blockers.push("database_secret_missing");
  if (input.endToEndDeliveryVerified !== true) blockers.push("end_to_end_delivery_unverified");
  return { status: blockers.length === 0 ? "ready" : "blocked", blockers };
}
