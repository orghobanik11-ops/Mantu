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


export type EngineeringRunnerArtifactReadRequest = {
  runId: string;
  taskId: string;
  attestationId: string;
  ownerUserId: string;
  leaseToken: string;
  expectedSha256: string;
};

export type EngineeringRunnerArtifactReader = {
  /** Must resolve only task-scoped immutable objects through worker-controlled storage credentials. */
  readArtifact(request: EngineeringRunnerArtifactReadRequest): Promise<Uint8Array | ArrayBuffer | null>;
};

/** Retrieves the attestation's task-scoped object and verifies its actual bytes. */
export async function readAndVerifyEngineeringRunnerArtifact(
  reader: EngineeringRunnerArtifactReader | undefined,
  request: EngineeringRunnerArtifactReadRequest,
  expectedSha256: string,
): Promise<VerifiedEngineeringRunnerArtifact> {
  if (typeof expectedSha256 !== "string" || !SHA256.test(expectedSha256)
    || typeof request?.expectedSha256 !== "string" || !SHA256.test(request.expectedSha256)
    || request.expectedSha256.toLowerCase() !== expectedSha256.toLowerCase()) {
    throw new Error("engineering_runner_artifact_digest_context_mismatch");
  }
  if (!reader || typeof reader.readArtifact !== "function") {
    throw new Error("engineering_runner_artifact_storage_unconfigured");
  }
  const bytes = await reader.readArtifact({
    ...request,
    expectedSha256: expectedSha256.toLowerCase(),
  });
  if (bytes === null) throw new Error("engineering_runner_artifact_missing");
  return verifyEngineeringRunnerArtifactBytes(bytes, expectedSha256);
}
