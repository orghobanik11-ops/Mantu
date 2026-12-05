import { describe, expect, it, vi } from "vitest";
import { createEngineeringRunnerR2UploadStore } from "./engineering-runner-r2-upload.js";

const key = "runner-evidence/attestation-555555555555/evidence.json";
const bytes = new TextEncoder().encode("immutable runner evidence");
const digest = "6e5e3d6e4e8a5f9b6d5c3a1e8d7f0a6c4b2e1d9f8a7c6b5d4e3f2a1b0c9d8e7f";

describe("Engineering runner R2 immutable upload adapter", () => {
  it("uses conditional create and verifies bytes before upload", async () => {
    const bucket = { put: vi.fn(async () => ({ etag: "object-etag" })) };
    const store = createEngineeringRunnerR2UploadStore(bucket);
    const actualDigest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (byte) => byte.toString(16).padStart(2, "0")).join("");
    await expect(store.createObject({
      objectKey: key, bytes, expectedSha256: actualDigest,
      expectedSizeBytes: bytes.byteLength, contentType: "application/json",
    })).resolves.toEqual({ created: true, etag: "object-etag" });
    expect(bucket.put).toHaveBeenCalledWith(key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json" },
    });
  });

  it("rejects digest and size mismatches without touching storage", async () => {
    const bucket = { put: vi.fn(async () => ({ etag: "etag" })) };
    const store = createEngineeringRunnerR2UploadStore(bucket);
    await expect(store.createObject({
      objectKey: key, bytes, expectedSha256: "a".repeat(64),
      expectedSizeBytes: bytes.byteLength,
    })).rejects.toThrow("engineering_runner_r2_digest_mismatch");
    await expect(store.createObject({
      objectKey: key, bytes, expectedSha256: "a".repeat(64),
      expectedSizeBytes: bytes.byteLength + 1,
    })).rejects.toThrow("engineering_runner_r2_size_invalid");
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("rejects traversal keys and fails closed when the key already exists", async () => {
    const bucket = { put: vi.fn(async () => null) };
    const store = createEngineeringRunnerR2UploadStore(bucket);
    const actualDigest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (byte) => byte.toString(16).padStart(2, "0")).join("");
    await expect(store.createObject({
      objectKey: "runner-evidence/../overwrite", bytes,
      expectedSha256: actualDigest, expectedSizeBytes: bytes.byteLength,
    })).rejects.toThrow("engineering_runner_r2_object_key_invalid");
    await expect(store.createObject({
      objectKey: key, bytes, expectedSha256: actualDigest,
      expectedSizeBytes: bytes.byteLength,
    })).rejects.toThrow("engineering_runner_r2_object_already_exists");
  });
});
