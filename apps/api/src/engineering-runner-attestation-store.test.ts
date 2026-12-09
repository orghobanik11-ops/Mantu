import { describe, expect, it, vi } from "vitest";
import { recordVerifiedEngineeringRunnerAttestation } from "./engineering-runner-attestation-store.js";
import type { VerifiedEngineeringRunnerEvidence } from "./engineering-runner-attestation.js";

const task = {
  task_id: "33333333-3333-4333-8333-333333333333",
  run_id: "22222222-2222-4222-8222-222222222222",
  owner_user_id: "11111111-1111-4111-8111-111111111111",
  lease_token: "44444444-4444-4444-8444-444444444444",
  attempts: 1,
  lease_expires_at: "2026-12-03T00:05:00.000Z",
};

function evidence(): VerifiedEngineeringRunnerEvidence {
  const issuedAt = new Date(Date.now() - 60_000).toISOString();
  const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
  return {
    attestationId: "55555555-5555-4555-8555-555555555555",
    runId: task.run_id,
    taskId: task.task_id,
    ownerUserId: task.owner_user_id,
    baseHeadSha: "a".repeat(40),
    patchSha256: "b".repeat(64),
    command: "npm test",
    exitCode: 0,
    evidenceSha256: "c".repeat(64),
    issuedAt,
    expiresAt,
  };
}

describe("durable runner attestation consumption", () => {
  it("records a fresh attestation under the live lease", async () => {
    const sql = vi.fn(async () => [{ attestation_id: "55555555-5555-4555-8555-555555555555" }]) as any;
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, evidence()))
      .resolves.toEqual({ recorded: true });
    const query = sql.mock.calls[0][0] as TemplateStringsArray;
    expect(query.join(" ")).toContain("engineering_runner_attestations");
    expect(query.join(" ")).toContain("lease_expires_at > clock_timestamp()");
    expect(query.join(" ")).toContain("r.status in ('queued','running')");
    expect(query.join(" ")).toContain("locked_task as materialized");
    expect(query.join(" ")).toContain("for update of t");
    expect(query.join(" ")).toContain("for update of r");
    expect(query.join(" ")).toContain("r.status in ('queued','running')");
    expect(query.join(" ").indexOf("for update of t")).toBeLessThan(query.join(" ").indexOf("for update of r"));
    expect(query.join(" ")).toContain("on conflict do nothing");
  });

  it("accepts an exact duplicate of the same signed evidence idempotently", async () => {
    const sql = vi.fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ attestation_id: "55555555-5555-4555-8555-555555555555" }]) as any;
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, evidence()))
      .resolves.toEqual({ recorded: true });
    expect(sql).toHaveBeenCalledTimes(2);
    expect(sql.mock.calls[1][0].join(" ")).toContain("evidence_sha256");
  });

  it("treats a duplicate evidence digest as an unrecorded replay", async () => {
    const sql = vi.fn(async () => []) as any;
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, {
      ...evidence(), attestationId: "66666666-6666-4666-8666-666666666666",
    })).resolves.toEqual({ recorded: false });
  });

  it("rejects malformed attestation IDs before touching the database", async () => {
    const sql = vi.fn(async () => []) as any;
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, {
      ...evidence(), attestationId: "not-a-uuid",
    })).rejects.toThrow("engineering_runner_attestation_context_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects evidence for another task before touching the database", async () => {
    const sql = vi.fn(async () => []) as any;
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, {
      ...evidence(), taskId: "66666666-6666-4666-8666-666666666666",
    })).rejects.toThrow("engineering_runner_attestation_context_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects arbitrary commands at the persistence boundary", async () => {
    const sql = vi.fn(async () => []) as any;
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, {
      ...evidence(), command: "true",
    })).rejects.toThrow("engineering_runner_attestation_context_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects expired, overlong, or failed-run evidence", async () => {
    const sql = vi.fn(async () => []) as any;
    const base = evidence();
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, {
      ...base, expiresAt: new Date(Date.now() - 1_000).toISOString(),
    })).rejects.toThrow("engineering_runner_attestation_context_invalid");
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, {
      ...base, expiresAt: new Date(Date.parse(base.issuedAt) + 16 * 60_000).toISOString(),
    })).rejects.toThrow("engineering_runner_attestation_context_invalid");
    await expect(recordVerifiedEngineeringRunnerAttestation(sql, task, {
      ...base, exitCode: 1 as unknown as 0,
    })).rejects.toThrow("engineering_runner_attestation_context_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});
