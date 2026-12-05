import { describe, expect, it, vi } from "vitest";
import {
  createManifestBackedEngineeringRunnerArtifactReader,
  finalizeEngineeringRunnerArtifact,
  reserveEngineeringRunnerArtifact,
} from "./engineering-runner-artifact-manifest.js";

const task = {
  task_id: "33333333-3333-4333-8333-333333333333",
  run_id: "22222222-2222-4222-8222-222222222222",
  owner_user_id: "11111111-1111-4111-8111-111111111111",
  lease_token: "44444444-4444-8444-8444-444444444444",
};
const attestationId = "55555555-5555-4555-8555-555555555555";
const digest = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
const objectKey = "runner-evidence/attestation-555555555555/log.txt";

function mockSql(responses: unknown[][]) {
  const sql = vi.fn(async () => responses.shift() ?? []);
  return sql as any;
}

describe("runner artifact manifest", () => {
  it("rejects invalid reservation input before database access", async () => {
    const sql = mockSql([]);
    await expect(reserveEngineeringRunnerArtifact(sql, task, attestationId, "../escape", digest, 5))
      .rejects.toThrow("engineering_runner_artifact_manifest_input_invalid");
    await expect(reserveEngineeringRunnerArtifact(sql, task, attestationId, "runner-evidence/attestation-555555555555/./log.txt", digest, 5))
      .rejects.toThrow("engineering_runner_artifact_manifest_input_invalid");
    await expect(reserveEngineeringRunnerArtifact(sql, task, attestationId, "runner-evidence/attestation-555555555555//log.txt", digest, 5))
      .rejects.toThrow("engineering_runner_artifact_manifest_input_invalid");
    expect(sql).not.toHaveBeenCalled();
  });

  it("reserves the canonical object key under the live task lease", async () => {
    const sql = mockSql([[{ object_key: objectKey, status: "pending" }]]);
    await expect(reserveEngineeringRunnerArtifact(sql, task, attestationId, objectKey, digest, 5))
      .resolves.toEqual({ reserved: true, objectKey, status: "pending" });
    expect(sql).toHaveBeenCalledOnce();
    expect(sql.mock.calls[0][0].join(" ")).toContain("lease_expires_at > clock_timestamp()");
    expect(sql.mock.calls[0][0].join(" ")).toContain("r.status in ('queued','running')");
    expect(sql.mock.calls[0][0].join(" ")).toContain("locked_task as materialized");
    expect(sql.mock.calls[0][0].join(" ")).toContain("for update of t");
    expect(sql.mock.calls[0][0].join(" ")).toContain("for update of r");
    expect(sql.mock.calls[0][0].join(" ").indexOf("for update of t")).toBeLessThan(sql.mock.calls[0][0].join(" ").indexOf("for update of r"));
    expect(sql.mock.calls[0][0].join(" ")).toContain("on conflict do nothing");
  });

  it("allows only exact digest and size retries to reuse the reserved key", async () => {
    const sql = mockSql([
      [],
      [{ object_key: objectKey, sha256: digest, size_bytes: 5, status: "pending" }],
    ]);
    await expect(reserveEngineeringRunnerArtifact(sql, task, attestationId, objectKey, digest, 5))
      .resolves.toEqual({ reserved: true, objectKey, status: "pending" });

    const conflictSql = mockSql([
      [],
      [{ object_key: objectKey, sha256: "f".repeat(64), size_bytes: 5, status: "pending" }],
    ]);
    await expect(reserveEngineeringRunnerArtifact(conflictSql, task, attestationId, objectKey, digest, 5))
      .resolves.toEqual({ reserved: false, objectKey: null, status: null });
  });

  it("finalizes only through the database lease-fenced function", async () => {
    const sql = mockSql([[{ finalized: true }]]);
    await expect(finalizeEngineeringRunnerArtifact(sql, task, attestationId)).resolves.toBe(true);
    expect(sql.mock.calls[0][0].join(" ")).toContain("finalize_engineering_runner_artifact");
    expect(sql.mock.calls[0]).toContain(task.lease_token);
  });

  it("reads only a ready manifest object and verifies its signed digest", async () => {
    const sql = mockSql([[
      { object_key: objectKey, sha256: digest, size_bytes: 5 },
    ]]);
    const objectStore = { readObject: vi.fn(async () => new TextEncoder().encode("hello")) };
    const reader = createManifestBackedEngineeringRunnerArtifactReader(sql, objectStore);
    const bytes = await reader.readArtifact({
      runId: task.run_id,
      taskId: task.task_id,
      ownerUserId: task.owner_user_id,
      leaseToken: task.lease_token,
      attestationId,
      expectedSha256: digest,
    });
    expect(bytes).toEqual(new TextEncoder().encode("hello"));
    expect(objectStore.readObject).toHaveBeenCalledWith(objectKey, 5);
    expect(sql.mock.calls[0][0].join(" ")).toContain("a.status = 'ready'");
    expect(sql.mock.calls[0][0].join(" ")).toContain("r.status in ('queued','running')");
    expect(sql.mock.calls[0][0].join(" ")).toContain("lease_expires_at > clock_timestamp()");
  });

  it("uses the manifest byte size as the streaming object-store limit", async () => {
    const sql = mockSql([[
      { object_key: objectKey, sha256: digest, size_bytes: 5 },
    ]]);
    const objectStore = { readObject: vi.fn(async (_key: string, maxBytes: number) => {
      expect(maxBytes).toBe(5);
      throw new Error("engineering_runner_r2_object_too_large");
    }) };
    const reader = createManifestBackedEngineeringRunnerArtifactReader(sql, objectStore);
    await expect(reader.readArtifact({
      runId: task.run_id,
      taskId: task.task_id,
      ownerUserId: task.owner_user_id,
      leaseToken: task.lease_token,
      attestationId,
      expectedSha256: digest,
    })).rejects.toThrow("engineering_runner_r2_object_too_large");
    expect(objectStore.readObject).toHaveBeenCalledOnce();
  });

  it("fails closed when the manifest digest differs from the signed digest", async () => {
    const sql = mockSql([[
      { object_key: objectKey, sha256: "f".repeat(64), size_bytes: 5 },
    ]]);
    const objectStore = { readObject: vi.fn(async () => new TextEncoder().encode("hello")) };
    const reader = createManifestBackedEngineeringRunnerArtifactReader(sql, objectStore);
    await expect(reader.readArtifact({
      runId: task.run_id,
      taskId: task.task_id,
      ownerUserId: task.owner_user_id,
      leaseToken: task.lease_token,
      attestationId,
      expectedSha256: digest,
    })).rejects.toThrow("engineering_runner_artifact_manifest_digest_mismatch");
    expect(objectStore.readObject).not.toHaveBeenCalled();
  });

  it("fails closed on an invalid manifest byte size before object storage access", async () => {
    const sql = mockSql([[
      { object_key: objectKey, sha256: digest, size_bytes: 10 * 1024 * 1024 + 1 },
    ]]);
    const objectStore = { readObject: vi.fn(async () => new Uint8Array([1])) };
    const reader = createManifestBackedEngineeringRunnerArtifactReader(sql, objectStore);
    await expect(reader.readArtifact({
      runId: task.run_id,
      taskId: task.task_id,
      ownerUserId: task.owner_user_id,
      leaseToken: task.lease_token,
      attestationId,
      expectedSha256: digest,
    })).rejects.toThrow("engineering_runner_artifact_manifest_size_invalid");
    expect(objectStore.readObject).not.toHaveBeenCalled();
  });

  it("rejects missing or incorrectly sized object bytes", async () => {
    const sql = mockSql([[
      { object_key: objectKey, sha256: digest, size_bytes: 5 },
    ]]);
    const objectStore = { readObject: vi.fn(async () => new TextEncoder().encode("oops")) };
    const reader = createManifestBackedEngineeringRunnerArtifactReader(sql, objectStore);
    await expect(reader.readArtifact({
      runId: task.run_id,
      taskId: task.task_id,
      ownerUserId: task.owner_user_id,
      leaseToken: task.lease_token,
      attestationId,
      expectedSha256: digest,
    })).rejects.toThrow("engineering_runner_artifact_manifest_size_mismatch");
  });
});
