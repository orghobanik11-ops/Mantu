import { describe, expect, it, vi } from "vitest";
import {
  readAndVerifyEngineeringRunnerArtifact,
  verifyEngineeringRunnerArtifactBytes,
} from "./engineering-runner-artifact.js";

const digestOf = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

describe("task-scoped runner artifact retrieval", () => {
  const request = {
    runId: "11111111-1111-4111-8111-111111111111",
    taskId: "22222222-2222-4222-8222-222222222222",
    attestationId: "33333333-3333-4333-8333-333333333333",
  };

  it("retrieves bytes by trusted task identity and verifies the signed digest", async () => {
    const bytes = new TextEncoder().encode("immutable runner evidence");
    const expected = await digestOf("immutable runner evidence");
    const reader = { readArtifact: vi.fn(async () => bytes) };
    await expect(readAndVerifyEngineeringRunnerArtifact(reader, request, expected))
      .resolves.toEqual({ sha256: expected, sizeBytes: bytes.byteLength });
    expect(reader.readArtifact).toHaveBeenCalledWith(request);
  });

  it("rejects missing storage, missing objects, and altered object bytes", async () => {
    await expect(readAndVerifyEngineeringRunnerArtifact(undefined, request, "a".repeat(64)))
      .rejects.toThrow("engineering_runner_artifact_storage_unconfigured");
    await expect(readAndVerifyEngineeringRunnerArtifact(
      { readArtifact: async () => null }, request, "a".repeat(64),
    )).rejects.toThrow("engineering_runner_artifact_missing");
    await expect(readAndVerifyEngineeringRunnerArtifact(
      { readArtifact: async () => new TextEncoder().encode("altered") },
      request,
      await digestOf("original"),
    )).rejects.toThrow("engineering_runner_artifact_digest_mismatch");
  });

  it("rejects a storage object that exceeds the hard byte cap", async () => {
    const tooLarge = new Uint8Array(10 * 1024 * 1024 + 1);
    await expect(verifyEngineeringRunnerArtifactBytes(tooLarge, "a".repeat(64)))
      .rejects.toThrow("engineering_runner_artifact_size_invalid");
  });
});
