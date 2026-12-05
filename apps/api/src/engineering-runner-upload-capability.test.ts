import { describe, expect, it } from "vitest";
import { issueEngineeringRunnerUploadToken } from "./engineering-runner-upload-capability.js";
import { verifyEngineeringRunnerUploadToken } from "./engineering-runner-upload-auth.js";
import type { LearningSql } from "./engineering-worker.js";

const task = {
  task_id: "22222222-2222-4222-8222-222222222222",
  run_id: "11111111-1111-4111-8111-111111111111",
  owner_user_id: "33333333-3333-4333-8333-333333333333",
  lease_token: "44444444-4444-4444-8444-444444444444",
};
const input = {
  attestationId: "55555555-5555-4555-8555-555555555555",
  objectKey: "runner-evidence/attestation-555555555555/evidence.json",
  sha256: "a".repeat(64),
  sizeBytes: 128,
};
const secret = "test-only-worker-secret-that-is-at-least-32-bytes";

function sqlSequence(...results: Record<string, unknown>[][]) {
  let index = 0;
  return (async () => results[index++] ?? []) as unknown as LearningSql;
}

describe("Engineering runner upload capability issuer", () => {
  it("reserves the manifest and issues a short-lived token bound to the exact lease", async () => {
    const sql = sqlSequence([{ object_key: input.objectKey, status: "pending" }]);
    const issued = await issueEngineeringRunnerUploadToken(sql, task, input, secret, 1_900_000_000);
    expect(issued?.expiresAt).toBe(1_900_000_300);
    expect(issued?.objectKey).toBe(input.objectKey);
    const claims = await verifyEngineeringRunnerUploadToken(issued?.token, secret, 1_900_000_001);
    expect(claims).toMatchObject({
      runId: task.run_id,
      taskId: task.task_id,
      ownerUserId: task.owner_user_id,
      leaseToken: task.lease_token,
      attestationId: input.attestationId,
      objectKey: input.objectKey,
      sha256: input.sha256,
      sizeBytes: input.sizeBytes,
    });
  });

  it("does not issue a token if the manifest is ready, conflicting, or secret is absent", async () => {
    await expect(issueEngineeringRunnerUploadToken(
      sqlSequence([], [{ object_key: input.objectKey, sha256: input.sha256, size_bytes: input.sizeBytes, status: "ready" }]), task, input, secret, 1_900_000_000,
    )).resolves.toBeNull();
    await expect(issueEngineeringRunnerUploadToken(
      sqlSequence([], [{ object_key: "runner-evidence/other-attestation/evidence.json", sha256: input.sha256, size_bytes: input.sizeBytes, status: "pending" }]),
      task, input, secret, 1_900_000_000,
    )).resolves.toBeNull();
    await expect(issueEngineeringRunnerUploadToken(
      sqlSequence([{ object_key: input.objectKey, status: "pending" }]), task, input, undefined, 1_900_000_000,
    )).resolves.toBeNull();
  });
});
