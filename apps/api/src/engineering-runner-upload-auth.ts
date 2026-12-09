const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_TOKEN_LIFETIME_SECONDS = 5 * 60;
const CLOCK_SKEW_SECONDS = 30;

export type EngineeringRunnerUploadClaims = {
  v: 1;
  runId: string;
  taskId: string;
  ownerUserId: string;
  leaseToken: string;
  attestationId: string;
  objectKey: string;
  sha256: string;
  sizeBytes: number;
  exp: number;
};

function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > 12_000) {
    throw new Error("engineering_runner_upload_token_encoding_invalid");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function validClaims(value: unknown, nowSeconds: number): value is EngineeringRunnerUploadClaims {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const c = value as Record<string, unknown>;
  const allowed = ["v", "runId", "taskId", "ownerUserId", "leaseToken", "attestationId",
    "objectKey", "sha256", "sizeBytes", "exp"];
  if (Object.keys(c).some((key) => !allowed.includes(key)) || allowed.some((key) => !(key in c))) return false;
  if (c.v !== 1 || ![c.runId, c.taskId, c.ownerUserId, c.leaseToken, c.attestationId].every(
    (item) => typeof item === "string" && UUID.test(item),
  )) return false;
  if (typeof c.objectKey !== "string"
    || !/^runner-evidence\/[A-Za-z0-9/._-]{16,480}$/.test(c.objectKey)
    || c.objectKey.includes("..")
    || c.objectKey.split("/").some((segment) => segment === "." || segment === "")) return false;
  if (typeof c.sha256 !== "string" || !SHA256.test(c.sha256)) return false;
  if (!Number.isSafeInteger(c.sizeBytes) || Number(c.sizeBytes) < 1 || Number(c.sizeBytes) > MAX_BYTES) return false;
  if (!Number.isSafeInteger(c.exp) || Number(c.exp) <= nowSeconds - CLOCK_SKEW_SECONDS
    || Number(c.exp) > nowSeconds + MAX_TOKEN_LIFETIME_SECONDS + CLOCK_SKEW_SECONDS) return false;
  return true;
}

/**
 * Verify a short-lived, one-object upload capability. The HMAC secret stays
 * in the Worker; the isolated runner receives only the signed token. Claims
 * bind identity, live lease token, exact object key, digest, and byte length.
 */
export async function verifyEngineeringRunnerUploadToken(
  token: unknown,
  secret: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<EngineeringRunnerUploadClaims | null> {
  if (typeof token !== "string" || token.length > 16_384 || !secret || secret.length < 32) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  try {
    const payloadBytes = decodeBase64Url(parts[0]);
    const signature = decodeBase64Url(parts[1]);
    if (signature.byteLength !== 32) return null;
    const payloadText = new TextDecoder("utf-8", { fatal: true }).decode(payloadBytes);
    const payload: unknown = JSON.parse(payloadText);
    if (!validClaims(payload, nowSeconds)) return null;

    const keyBytes = new TextEncoder().encode(secret);
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const signatureBuffer = new ArrayBuffer(signature.byteLength);
    new Uint8Array(signatureBuffer).set(signature);
    const verified = await crypto.subtle.verify(
      "HMAC", key, signatureBuffer, new TextEncoder().encode(parts[0]),
    );
    return verified ? payload : null;
  } catch {
    return null;
  }
}
