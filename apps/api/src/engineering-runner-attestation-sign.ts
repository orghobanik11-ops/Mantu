import { ENGINEERING_REQUIRED_RUNNER_COMMANDS, type EngineeringRunnerAttestation, type EngineeringRunnerAttestationPayload } from "./engineering-runner-attestation.js";

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA1 = /^[a-f0-9]{40}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function canonicalPayload(value: EngineeringRunnerAttestationPayload, nowMs: number): EngineeringRunnerAttestationPayload {
  if (!value || value.version !== 1 || !UUID.test(value.attestationId)
    || !UUID.test(value.runId) || !UUID.test(value.taskId) || !UUID.test(value.ownerUserId)
    || !SHA1.test(value.baseHeadSha) || !SHA256.test(value.patchSha256)
    || !SHA256.test(value.evidenceSha256) || typeof value.command !== "string"
    || !value.command.trim() || value.command.length > 500
    || !(ENGINEERING_REQUIRED_RUNNER_COMMANDS as readonly string[]).includes(value.command)
    || /[\u0000-\u001f\u007f]/.test(value.command) || value.exitCode !== 0
    || typeof value.issuedAt !== "string" || typeof value.expiresAt !== "string") {
    throw new Error("engineering_runner_attestation_payload_invalid");
  }
  const issuedAt = Date.parse(value.issuedAt);
  const expiresAt = Date.parse(value.expiresAt);
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt)
    || new Date(issuedAt).toISOString() !== value.issuedAt
    || new Date(expiresAt).toISOString() !== value.expiresAt
    || issuedAt > nowMs + 60_000 || expiresAt <= nowMs
    || expiresAt <= issuedAt || expiresAt - issuedAt > 15 * 60_000) {
    throw new Error("engineering_runner_attestation_time_invalid");
  }
  return {
    version: 1,
    attestationId: value.attestationId,
    runId: value.runId,
    taskId: value.taskId,
    ownerUserId: value.ownerUserId,
    baseHeadSha: value.baseHeadSha.toLowerCase(),
    patchSha256: value.patchSha256.toLowerCase(),
    command: value.command,
    exitCode: 0,
    evidenceSha256: value.evidenceSha256.toLowerCase(),
    issuedAt: value.issuedAt,
    expiresAt: value.expiresAt,
  };
}

/**
 * Signs a canonical task-bound evidence statement inside the trusted Worker.
 * The private key is a Worker secret and must never be sent to GitHub Actions.
 */
export async function signEngineeringRunnerAttestation(
  payload: EngineeringRunnerAttestationPayload,
  privateKeyPkcs8Base64: string,
  nowMs = Date.now(),
): Promise<EngineeringRunnerAttestation> {
  if (typeof privateKeyPkcs8Base64 !== "string" || !BASE64.test(privateKeyPkcs8Base64)) {
    throw new Error("engineering_runner_signing_key_invalid");
  }
  let privateKeyBytes: Uint8Array;
  try {
    privateKeyBytes = Uint8Array.from(atob(privateKeyPkcs8Base64), (char) => char.charCodeAt(0));
  } catch {
    throw new Error("engineering_runner_signing_key_invalid");
  }
  if (privateKeyBytes.length < 32 || privateKeyBytes.length > 256) {
    throw new Error("engineering_runner_signing_key_invalid");
  }
  const canonical = canonicalPayload(payload, nowMs);
  let privateKey: CryptoKey;
  try {
    privateKey = await crypto.subtle.importKey(
      "pkcs8",
      toArrayBuffer(privateKeyBytes),
      { name: "Ed25519" },
      false,
      ["sign"],
    );
  } catch {
    throw new Error("engineering_runner_signing_key_invalid");
  }
  const signedBytes = new TextEncoder().encode(JSON.stringify(canonical));
  const signature = await crypto.subtle.sign("Ed25519", privateKey, toArrayBuffer(signedBytes));
  const signatureBase64 = btoa(String.fromCharCode(...new Uint8Array(signature)));
  return { payload: canonical, signature: signatureBase64 };
}
