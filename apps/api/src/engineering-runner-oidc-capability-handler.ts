import { verifyEngineeringRunnerOidcToken } from "./engineering-runner-oidc.js";
import { loadEngineeringRunnerSessionForFinalization } from "./engineering-runner-session-store.js";
import { issueEngineeringRunnerUploadToken } from "./engineering-runner-upload-capability.js";
import type { LearningSql } from "./engineering-worker.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_BODY_BYTES = 8_192;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) {
    throw new Error("runner_capability_request_too_large");
  }
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) return null;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel("runner_capability_request_too_large").catch(() => undefined);
        throw new Error("runner_capability_request_too_large");
      }
      if (value.byteLength) chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

export async function handleEngineeringRunnerOidcCapabilityRequest(
  request: Request,
  dependencies: {
    sql: LearningSql;
    uploadHmacSecret?: string;
    verifyToken?: typeof verifyEngineeringRunnerOidcToken;
    loadSession?: typeof loadEngineeringRunnerSessionForFinalization;
    issueToken?: typeof issueEngineeringRunnerUploadToken;
    nowSeconds?: number;
  },
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return json({ error: "content_type_invalid" }, 415);
  }
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization);
  if (!match) return json({ error: "oidc_token_required" }, 401);
  const verifyToken = dependencies.verifyToken ?? verifyEngineeringRunnerOidcToken;
  const identity = await verifyToken(match[1], { purpose: "upload" });
  if (!identity) return json({ error: "oidc_token_invalid" }, 401);
  if (!dependencies.uploadHmacSecret || dependencies.uploadHmacSecret.length < 32) {
    return json({ error: "upload_signing_not_configured" }, 503);
  }

  let body: Record<string, unknown> | null;
  try { body = await readBody(request); }
  catch { return json({ error: "runner_capability_request_too_large" }, 413); }
  const allowed = ["runId", "taskId", "attestationId", "objectKey", "sha256", "sizeBytes"];
  if (!body || Object.keys(body).some((key) => !allowed.includes(key))
    || allowed.some((key) => !(key in body))
    || typeof body.runId !== "string" || !UUID.test(body.runId)
    || typeof body.taskId !== "string" || !UUID.test(body.taskId)
    || typeof body.attestationId !== "string" || !UUID.test(body.attestationId)
    || typeof body.objectKey !== "string" || !/^runner-evidence\/[A-Za-z0-9/._-]{16,480}$/.test(body.objectKey)
    || body.objectKey.includes("..") || body.objectKey.split("/").some((part) => part === "." || part === "")
    || typeof body.sha256 !== "string" || !SHA256.test(body.sha256)
    || !Number.isSafeInteger(body.sizeBytes) || Number(body.sizeBytes) < 1 || Number(body.sizeBytes) > 10 * 1024 * 1024) {
    return json({ error: "runner_capability_request_invalid" }, 400);
  }

  try {
    const loadSession = dependencies.loadSession ?? loadEngineeringRunnerSessionForFinalization;
    const session = await loadSession(dependencies.sql, identity, body.runId, body.taskId);
    const issueToken = dependencies.issueToken ?? issueEngineeringRunnerUploadToken;
    const issued = await issueToken(dependencies.sql, session.task, {
      attestationId: body.attestationId,
      objectKey: body.objectKey,
      sha256: body.sha256,
      sizeBytes: body.sizeBytes as number,
    }, dependencies.uploadHmacSecret, dependencies.nowSeconds);
    if (!issued) return json({ error: "task_lease_or_artifact_manifest_not_eligible" }, 409);
    return json({ token: issued.token, expires_at: issued.expiresAt, object_key: issued.objectKey }, 201);
  } catch (error) {
    const code = error instanceof Error && error.message.startsWith("engineering_runner_")
      ? error.message : "runner_capability_issuance_failed";
    const conflict = /not_found|not_active|lease_|session_|patch_/.test(code);
    return json({ error: code }, conflict ? 409 : 503);
  }
}
