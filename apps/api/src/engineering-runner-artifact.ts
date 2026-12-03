const SHA256 = /^[a-f0-9]{64}$/i;

export const MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES = 10 * 1024 * 1024;

export type VerifiedEngineeringRunnerArtifact = {
  sha256: string;
  sizeBytes: number;
};

/**
 * Recomputes the digest over the exact supplied byte range. Callers must fetch
 * bytes from trusted, task-scoped artifact storage; a signed digest alone is
 * not proof that the referenced artifact exists or has remained unchanged.
 */
export async function verifyEngineeringRunnerArtifactBytes(
  input: Uint8Array | ArrayBuffer,
  expectedSha256: string,
  maxBytes = MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES,
): Promise<VerifiedEngineeringRunnerArtifact> {
  if (typeof expectedSha256 !== "string" || !SHA256.test(expectedSha256)) {
    throw new Error("engineering_runner_artifact_digest_invalid");
  }
  if (!Number.isInteger(maxBytes) || maxBytes < 1
    || maxBytes > MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES) {
    throw new Error("engineering_runner_artifact_limit_invalid");
  }
  if (!(input instanceof Uint8Array) && !(input instanceof ArrayBuffer)) {
    throw new Error("engineering_runner_artifact_bytes_invalid");
  }

  const source = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (source.byteLength < 1 || source.byteLength > maxBytes) {
    throw new Error("engineering_runner_artifact_size_invalid");
  }

  // Copy the selected view so the digest covers only its byteOffset/byteLength
  // range and cannot be changed by a caller while WebCrypto is processing it.
  const ownedBytes = new Uint8Array(source.byteLength);
  ownedBytes.set(source);
  const digest = await crypto.subtle.digest("SHA-256", ownedBytes.buffer);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");

  if (sha256 !== expectedSha256.toLowerCase()) {
    throw new Error("engineering_runner_artifact_digest_mismatch");
  }

  return { sha256, sizeBytes: ownedBytes.byteLength };
}
