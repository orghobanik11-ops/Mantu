const SHA256 = /^[a-f0-9]{64}$/i;
const SHA1 = /^[a-f0-9]{40}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const MAX_ATTESTATION_LIFETIME_MS = 15 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;

export const ENGINEERING_REQUIRED_RUNNER_COMMANDS = [
  "node --check apps/storage-function/src/index.mjs",
  "npm run typecheck --workspace @mantu/api",
  "npm run build --workspace @mantu/api",
  "npm run build --workspace @mantu/web",
  "npm run typecheck --workspace @mantu/learning-core",
  "npm test",
  "node --test .mantu-runner-tools/scripts/apply-engineering-runner-patch.node-test.mjs",
] as const;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export type EngineeringRunnerAttestationPayload = {
  version: 1;
  attestationId: string;
  runId: string;
  taskId: string;
  ownerUserId: string;
  baseHeadSha: string;
  patchSha256: string;
  command: string;
  exitCode: 0;
  evidenceSha256: string;
  issuedAt: string;
  expiresAt: string;
};

export type EngineeringRunnerAttestation = {
  payload: EngineeringRunnerAttestationPayload;
  signature: string;
};

export type EngineeringRunnerAttestationExpectation = {
  runId: string;
  taskId: string;
  ownerUserId: string;
  baseHeadSha: string;
  patchSha256: string;
};

export type VerifiedEngineeringRunnerEvidence = {
  attestationId: string;
  runId: string;
  taskId: string;
  ownerUserId: string;
  baseHeadSha: string;
  patchSha256: string;
  command: string;
  exitCode: 0;
  evidenceSha256: string;
  issuedAt: string;
  expiresAt: string;
};

/**
 * Verifies an Ed25519-signed runner statement against a worker-configured
 * public key and the exact task/patch context. Never accept the public key
 * from the queue message, patch, runner output, or user request.
 *
 * This is a verification primitive only. Callers must still persist and
 * uniquely consume attestationId values before treating evidence as replay-safe.
 */
export async function verifyEngineeringRunnerAttestation(
  value: unknown,
  expected: EngineeringRunnerAttestationExpectation,
  trustedPublicKeyBase64: string,
  nowMs = Date.now(),
): Promise<VerifiedEngineeringRunnerEvidence> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("engineering_runner_attestation_invalid");
  }
  const outer = value as Record<string, unknown>;
  if (Object.keys(outer).sort().join(",") !== "payload,signature"
    || !outer.payload || typeof outer.payload !== "object" || Array.isArray(outer.payload)
    || typeof outer.signature !== "string" || !BASE64.test(outer.signature)) {
    throw new Error("engineering_runner_attestation_invalid");
  }
  const payload = outer.payload as Record<string, unknown>;
  const expectedKeys = [
    "version", "attestationId", "runId", "taskId", "ownerUserId",
    "baseHeadSha", "patchSha256", "command", "exitCode",
    "evidenceSha256", "issuedAt", "expiresAt",
  ];
  if (Object.keys(payload).sort().join(",") !== [...expectedKeys].sort().join(",")
    || payload.version !== 1
    || typeof payload.attestationId !== "string" || !UUID.test(payload.attestationId)
    || typeof payload.runId !== "string" || !UUID.test(payload.runId)
    || typeof payload.taskId !== "string" || !UUID.test(payload.taskId)
    || typeof payload.ownerUserId !== "string" || !UUID.test(payload.ownerUserId)
    || typeof payload.baseHeadSha !== "string" || !SHA1.test(payload.baseHeadSha)
    || typeof payload.patchSha256 !== "string" || !SHA256.test(payload.patchSha256)
    || typeof payload.command !== "string" || !payload.command.trim()
    || payload.command.length > 500 || /[\u0000-\u001f\u007f]/.test(payload.command)
    || payload.exitCode !== 0
    || typeof payload.evidenceSha256 !== "string" || !SHA256.test(payload.evidenceSha256)
    || typeof payload.issuedAt !== "string" || typeof payload.expiresAt !== "string") {
    throw new Error("engineering_runner_attestation_payload_invalid");
  }
  if (payload.runId !== expected.runId || payload.taskId !== expected.taskId
    || payload.ownerUserId !== expected.ownerUserId
    || payload.baseHeadSha.toLowerCase() !== expected.baseHeadSha.toLowerCase()
    || payload.patchSha256.toLowerCase() !== expected.patchSha256.toLowerCase()) {
    throw new Error("engineering_runner_attestation_context_mismatch");
  }
  if (!(ENGINEERING_REQUIRED_RUNNER_COMMANDS as readonly string[]).includes(payload.command as string)) {
    throw new Error("engineering_runner_command_not_allowed");
  }
  const issuedAt = Date.parse(payload.issuedAt);
  const expiresAt = Date.parse(payload.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)
    || new Date(issuedAt).toISOString() !== payload.issuedAt
    || new Date(expiresAt).toISOString() !== payload.expiresAt
    || issuedAt > nowMs + MAX_CLOCK_SKEW_MS
    || expiresAt <= nowMs
    || expiresAt <= issuedAt
    || expiresAt - issuedAt > MAX_ATTESTATION_LIFETIME_MS) {
    throw new Error("engineering_runner_attestation_expired_or_invalid_time");
  }
  if (typeof trustedPublicKeyBase64 !== "string" || !BASE64.test(trustedPublicKeyBase64)) {
    throw new Error("engineering_runner_trust_key_invalid");
  }
  let publicKeyBytes: Uint8Array;
  let signatureBytes: Uint8Array;
  try {
    publicKeyBytes = Uint8Array.from(atob(trustedPublicKeyBase64), (char) => char.charCodeAt(0));
    signatureBytes = Uint8Array.from(atob(outer.signature), (char) => char.charCodeAt(0));
  } catch {
    throw new Error("engineering_runner_attestation_encoding_invalid");
  }
  if (publicKeyBytes.length !== 32 || signatureBytes.length !== 64) {
    throw new Error("engineering_runner_attestation_encoding_invalid");
  }
  let publicKey: CryptoKey;
  try {
    publicKey = await crypto.subtle.importKey("raw", toArrayBuffer(publicKeyBytes), { name: "Ed25519" }, false, ["verify"]);
  } catch {
    throw new Error("engineering_runner_trust_key_invalid");
  }
  // Rebuild a fixed-order payload so extra keys and alternate serialization
  // cannot be smuggled into the signed message.
  const canonicalPayload: EngineeringRunnerAttestationPayload = {
    version: 1,
    attestationId: payload.attestationId as string,
    runId: payload.runId as string,
    taskId: payload.taskId as string,
    ownerUserId: payload.ownerUserId as string,
    baseHeadSha: (payload.baseHeadSha as string).toLowerCase(),
    patchSha256: (payload.patchSha256 as string).toLowerCase(),
    command: payload.command as string,
    exitCode: 0,
    evidenceSha256: (payload.evidenceSha256 as string).toLowerCase(),
    issuedAt: payload.issuedAt as string,
    expiresAt: payload.expiresAt as string,
  };
  const signedBytes = new TextEncoder().encode(JSON.stringify(canonicalPayload));
  const valid = await crypto.subtle.verify("Ed25519", publicKey, toArrayBuffer(signatureBytes), toArrayBuffer(signedBytes));
  if (!valid) throw new Error("engineering_runner_attestation_signature_invalid");
  return {
    attestationId: canonicalPayload.attestationId,
    runId: canonicalPayload.runId,
    taskId: canonicalPayload.taskId,
    ownerUserId: canonicalPayload.ownerUserId,
    baseHeadSha: canonicalPayload.baseHeadSha,
    patchSha256: canonicalPayload.patchSha256,
    command: canonicalPayload.command,
    exitCode: 0,
    evidenceSha256: canonicalPayload.evidenceSha256,
    issuedAt: canonicalPayload.issuedAt,
    expiresAt: canonicalPayload.expiresAt,
  };
}
