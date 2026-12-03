import { describe, expect, it } from "vitest";
import {
  MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES,
  verifyEngineeringRunnerArtifactBytes,
} from "./engineering-runner-artifact.js";

const HELLO_SHA256 = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

describe("runner artifact byte verification", () => {
  it("recomputes SHA-256 for a Uint8Array", async () => {
    const bytes = new TextEncoder().encode("hello");
    await expect(verifyEngineeringRunnerArtifactBytes(bytes, HELLO_SHA256))
      .resolves.toEqual({ sha256: HELLO_SHA256, sizeBytes: 5 });
  });

  it("hashes only the supplied view range, not its backing buffer", async () => {
    const backing = new TextEncoder().encode("prefixhellosuffix");
    const view = backing.subarray(6, 11);
    await expect(verifyEngineeringRunnerArtifactBytes(view, HELLO_SHA256))
      .resolves.toEqual({ sha256: HELLO_SHA256, sizeBytes: 5 });
  });

  it("accepts an ArrayBuffer and a case-insensitive expected digest", async () => {
    const bytes = new TextEncoder().encode("hello");
    await expect(verifyEngineeringRunnerArtifactBytes(bytes.buffer, HELLO_SHA256.toUpperCase()))
      .resolves.toEqual({ sha256: HELLO_SHA256, sizeBytes: 5 });
  });

  it("rejects altered bytes instead of trusting the supplied digest", async () => {
    const bytes = new TextEncoder().encode("hell0");
    await expect(verifyEngineeringRunnerArtifactBytes(bytes, HELLO_SHA256))
      .rejects.toThrow("engineering_runner_artifact_digest_mismatch");
  });

  it("rejects empty, oversized, and malformed artifact inputs", async () => {
    await expect(verifyEngineeringRunnerArtifactBytes(new Uint8Array(), HELLO_SHA256))
      .rejects.toThrow("engineering_runner_artifact_size_invalid");
    await expect(verifyEngineeringRunnerArtifactBytes(
      new Uint8Array(6), HELLO_SHA256, 5,
    )).rejects.toThrow("engineering_runner_artifact_size_invalid");
    await expect(verifyEngineeringRunnerArtifactBytes(
      new Uint8Array(1), "not-a-digest",
    )).rejects.toThrow("engineering_runner_artifact_digest_invalid");
    await expect(verifyEngineeringRunnerArtifactBytes(
      new Uint8Array(1), "a".repeat(64), MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES + 1,
    )).rejects.toThrow("engineering_runner_artifact_limit_invalid");
    await expect(verifyEngineeringRunnerArtifactBytes(
      {} as unknown as Uint8Array, "a".repeat(64),
    )).rejects.toThrow("engineering_runner_artifact_bytes_invalid");
  });
});
