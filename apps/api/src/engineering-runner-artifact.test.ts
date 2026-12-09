import { describe, expect, it, vi } from "vitest";
import {
  MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES,
  readAndVerifyEngineeringRunnerArtifact,
  verifyEngineeringRunnerArtifactBytes,
} from "./engineering-runner-artifact.js";


describe("runner artifact byte verification", () => {
  const helloDigest = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

  it("recomputes SHA-256 for a Uint8Array", async () => {
    const bytes = new TextEncoder().encode("hello");
    await expect(verifyEngineeringRunnerArtifactBytes(bytes, helloDigest))
      .resolves.toEqual({ sha256: helloDigest, sizeBytes: 5 });
  });

  it("hashes only the supplied view range, not its backing buffer", async () => {
    const backing = new TextEncoder().encode("prefixhellosuffix");
    await expect(verifyEngineeringRunnerArtifactBytes(backing.subarray(6, 11), helloDigest))
      .resolves.toEqual({ sha256: helloDigest, sizeBytes: 5 });
  });

  it("accepts an ArrayBuffer and case-insensitive expected digest", async () => {
    const bytes = new TextEncoder().encode("hello");
    await expect(verifyEngineeringRunnerArtifactBytes(bytes.buffer, helloDigest.toUpperCase()))
      .resolves.toEqual({ sha256: helloDigest, sizeBytes: 5 });
  });

  it("rejects altered bytes, empty content, oversized content, and malformed inputs", async () => {
    await expect(verifyEngineeringRunnerArtifactBytes(new TextEncoder().encode("hell0"), helloDigest))
      .rejects.toThrow("engineering_runner_artifact_digest_mismatch");
    await expect(verifyEngineeringRunnerArtifactBytes(new Uint8Array(), helloDigest))
      .rejects.toThrow("engineering_runner_artifact_size_invalid");
    await expect(verifyEngineeringRunnerArtifactBytes(new Uint8Array(6), helloDigest, 5))
      .rejects.toThrow("engineering_runner_artifact_size_invalid");
    await expect(verifyEngineeringRunnerArtifactBytes(new Uint8Array(1), "not-a-digest"))
      .rejects.toThrow("engineering_runner_artifact_digest_invalid");
    await expect(verifyEngineeringRunnerArtifactBytes(
      new Uint8Array(1), "a".repeat(64), MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES + 1,
    )).rejects.toThrow("engineering_runner_artifact_limit_invalid");
    await expect(verifyEngineeringRunnerArtifactBytes(
      {} as unknown as Uint8Array, "a".repeat(64),
    )).rejects.toThrow("engineering_runner_artifact_bytes_invalid");
  });
});

const digestOf = async (value: string) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

describe("task-scoped runner artifact retrieval", () => {
  const request = {
    runId: "11111111-1111-4111-8111-111111111111",
    taskId: "22222222-2222-4222-8222-222222222222",
    attestationId: "33333333-3333-4333-8333-333333333333",
    ownerUserId: "44444444-4444-4444-8444-444444444444",
    leaseToken: "55555555-5555-4555-8555-555555555555",
    expectedSha256: "a".repeat(64),
  };

  it("retrieves bytes by trusted task identity and verifies the signed digest", async () => {
    const bytes = new TextEncoder().encode("immutable runner evidence");
    const expected = await digestOf("immutable runner evidence");
    const reader = { readArtifact: vi.fn(async () => bytes) };
    await expect(readAndVerifyEngineeringRunnerArtifact(
      reader, { ...request, expectedSha256: expected }, expected,
    ))
      .resolves.toEqual({ sha256: expected, sizeBytes: bytes.byteLength });
    expect(reader.readArtifact).toHaveBeenCalledWith({ ...request, expectedSha256: expected });
  });

  it("rejects a mismatch between the manifest lookup digest and verifier digest before storage access", async () => {
    const reader = { readArtifact: vi.fn(async () => new TextEncoder().encode("hello")) };
    await expect(readAndVerifyEngineeringRunnerArtifact(
      reader, request, await digestOf("hello"),
    )).rejects.toThrow("engineering_runner_artifact_digest_context_mismatch");
    expect(reader.readArtifact).not.toHaveBeenCalled();
  });

  it("rejects missing storage, missing objects, and altered object bytes", async () => {
    await expect(readAndVerifyEngineeringRunnerArtifact(undefined, request, "a".repeat(64)))
      .rejects.toThrow("engineering_runner_artifact_storage_unconfigured");
    await expect(readAndVerifyEngineeringRunnerArtifact(
      { readArtifact: async () => null }, request, "a".repeat(64),
    )).rejects.toThrow("engineering_runner_artifact_missing");
    const originalDigest = await digestOf("original");
    await expect(readAndVerifyEngineeringRunnerArtifact(
      { readArtifact: async () => new TextEncoder().encode("altered") },
      { ...request, expectedSha256: originalDigest },
      originalDigest,
    )).rejects.toThrow("engineering_runner_artifact_digest_mismatch");
  });

  it("rejects a storage object that exceeds the hard byte cap", async () => {
    const tooLarge = new Uint8Array(10 * 1024 * 1024 + 1);
    await expect(verifyEngineeringRunnerArtifactBytes(tooLarge, "a".repeat(64)))
      .rejects.toThrow("engineering_runner_artifact_size_invalid");
  });
});
