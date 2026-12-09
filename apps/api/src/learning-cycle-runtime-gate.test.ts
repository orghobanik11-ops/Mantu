import { describe, expect, it } from "vitest";
import { evaluateLearningCycleRuntimeGate, type LearningCycleRuntimeGateInput } from "./learning-cycle-runtime-gate";

const readyInput: LearningCycleRuntimeGateInput = {
  pool: { status: "ready", serverVersion: 160004, isolation: "read committed", advisoryLocks: true, rolledBack: true },
  migration009Applied: true,
  migration010Applied: true,
  queueBindingConfigured: true,
  consumerWired: true,
  workerDeploymentVerified: true,
  databaseSecretConfigured: true,
  endToEndDeliveryVerified: true,
};

describe("Learning Cycle runtime activation gate", () => {
  it("opens only when every independently verified prerequisite is true", () => {
    expect(evaluateLearningCycleRuntimeGate(readyInput)).toEqual({ status: "ready", blockers: [] });
  });

  it("fails closed when every prerequisite is absent", () => {
    expect(evaluateLearningCycleRuntimeGate({
      pool: { status: "unavailable", reason: "connection_failed" },
      migration009Applied: false, migration010Applied: false, queueBindingConfigured: false,
      consumerWired: false, workerDeploymentVerified: false, databaseSecretConfigured: false,
      endToEndDeliveryVerified: false,
    })).toEqual({
      status: "blocked",
      blockers: [
        "pool_capability_unverified", "migration_009_not_applied", "migration_010_not_applied",
        "queue_binding_missing", "consumer_not_wired", "worker_deployment_unverified",
        "database_secret_missing", "end_to_end_delivery_unverified",
      ],
    });
  });

  it.each([
    ["migration009Applied", "migration_009_not_applied"],
    ["migration010Applied", "migration_010_not_applied"],
    ["queueBindingConfigured", "queue_binding_missing"],
    ["consumerWired", "consumer_not_wired"],
    ["workerDeploymentVerified", "worker_deployment_unverified"],
    ["databaseSecretConfigured", "database_secret_missing"],
    ["endToEndDeliveryVerified", "end_to_end_delivery_unverified"],
  ] as const)("blocks when %s is not positively verified", (key, blocker) => {
    const input = { ...readyInput, [key]: false };
    expect(evaluateLearningCycleRuntimeGate(input).blockers).toContain(blocker);
    expect(evaluateLearningCycleRuntimeGate(input).status).toBe("blocked");
  });

  it("does not accept an unavailable pool even if all other switches are true", () => {
    const input = { ...readyInput, pool: { status: "unavailable" as const, reason: "rollback_failed" as const } };
    expect(evaluateLearningCycleRuntimeGate(input).blockers).toEqual(["pool_capability_unverified"]);
  });

  it("does not accept a pool result that omitted rollback confirmation", () => {
    const input = { ...readyInput, pool: { ...readyInput.pool, rolledBack: false } };
    expect(evaluateLearningCycleRuntimeGate(input).blockers).toContain("pool_capability_unverified");
  });

  it("does not accept a pool without advisory-lock confirmation", () => {
    const input = { ...readyInput, pool: { ...readyInput.pool, advisoryLocks: false } };
    expect(evaluateLearningCycleRuntimeGate(input).blockers).toContain("pool_capability_unverified");
  });

  it("returns deterministic blocker order regardless of input object key order", () => {
    const first = evaluateLearningCycleRuntimeGate({ ...readyInput, migration009Applied: false, consumerWired: false });
    const second = evaluateLearningCycleRuntimeGate({ ...readyInput, consumerWired: false, migration009Applied: false });
    expect(first).toEqual(second);
  });

  it("does not mutate the caller's prerequisite record", () => {
    const input = { ...readyInput };
    evaluateLearningCycleRuntimeGate(input);
    expect(input).toEqual(readyInput);
  });

  it("rejects a null gate request with a stable error", () => {
    expect(() => evaluateLearningCycleRuntimeGate(null as never)).toThrow("learning_cycle_runtime_gate_input_invalid");
  });

  it("does not expose secret values or connection details in its output", () => {
    const result = evaluateLearningCycleRuntimeGate({ ...readyInput, databaseSecretConfigured: false });
    expect(JSON.stringify(result)).not.toMatch(/postgres|password|secret-value|connection-string/i);
  });
  it.each([0, 99999, 100000.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN])("rejects malformed or unsupported server version %s", serverVersion => {
    const input = { ...readyInput, pool: { ...readyInput.pool, serverVersion } };
    expect(evaluateLearningCycleRuntimeGate(input).blockers).toContain("pool_capability_unverified");
  });

  it("rejects a probe that reports an unexpected isolation level", () => {
    const input = { ...readyInput, pool: { ...readyInput.pool, isolation: "serializable" as never } };
    expect(evaluateLearningCycleRuntimeGate(input).blockers).toContain("pool_capability_unverified");
  });

  it("does not accept truthy strings in independent prerequisite flags", () => {
    const input = { ...readyInput, migration009Applied: "true" as never };
    expect(evaluateLearningCycleRuntimeGate(input).blockers).toContain("migration_009_not_applied");
  });

  it("does not mutate nested pool evidence while evaluating readiness", () => {
    const pool = { ...readyInput.pool };
    evaluateLearningCycleRuntimeGate({ ...readyInput, pool });
    expect(pool).toEqual(readyInput.pool);
  });

});
