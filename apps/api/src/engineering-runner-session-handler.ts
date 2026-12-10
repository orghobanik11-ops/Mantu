import { verifyEngineeringRunnerOidcToken } from "./engineering-runner-oidc.js";
import {
  claimEngineeringRunnerSession,
  type EngineeringRunnerSessionClaim,
} from "./engineering-runner-session-store.js";
import {
  readEngineeringRunnerPatch,
  type EngineeringRunnerObjectStore,
} from "./engineering-runner-patch-store.js";
import type { LearningSql } from "./engineering-worker.js";

type Dependencies = {
  sql: LearningSql;
  bucket: EngineeringRunnerObjectStore;
  verifyToken?: typeof verifyEngineeringRunnerOidcToken;
  claimSession?: typeof claimEngineeringRunnerSession;
  readPatch?: typeof readEngineeringRunnerPatch;
  completionQueueConfigured?: boolean;
  reviewConsumerEnabled?: boolean;
  dispatchEnabled?: boolean;
};

const MAX_REQUEST_BYTES = 8 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function bearerToken(request: Request): string | null {
  const value = request.headers.get("authorization") || "";
  const match = /^Bearer\s+([^\s]+)$/i.exec(value);
  return match?.[1] || null;
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_REQUEST_BYTES)) {
    throw new Error("engineering_runner_request_too_large");
  }
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) return null;
      total += value.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        await reader.cancel("runner_session_request_too_large").catch(() => undefined);
        throw new Error("engineering_runner_request_too_large");
      }
      if (value.byteLength) chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export async function handleEngineeringRunnerSessionClaim(
  request: Request,
  dependencies: Dependencies,
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return json({ error: "content_type_invalid" }, 415);
  }
  const token = bearerToken(request);
  if (!token) return json({ error: "oidc_token_required" }, 401);
  const verifyToken = dependencies.verifyToken || verifyEngineeringRunnerOidcToken;
  const identity = await verifyToken(token);
  if (!identity) return json({ error: "oidc_token_invalid" }, 401);
  if (!dependencies.completionQueueConfigured || !dependencies.reviewConsumerEnabled) {
    return json({ error: "engineering_review_queue_not_ready" }, 503);
  }
  if (!dependencies.dispatchEnabled) return json({ error: "engineering_dispatch_disabled" }, 503);
  let body: Record<string, unknown> | null;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    if (error instanceof Error && error.message === "engineering_runner_request_too_large") {
      return json({ error: "runner_session_request_too_large" }, 413);
    }
    return json({ error: "runner_session_request_invalid" }, 400);
  }
  if (!body || Object.keys(body).some((key) => !["runId", "taskId"].includes(key))
    || typeof body.runId !== "string" || !UUID.test(body.runId)
    || typeof body.taskId !== "string" || !UUID.test(body.taskId)) {
    return json({ error: "runner_session_request_invalid" }, 400);
  }
  try {
    const claimSession = dependencies.claimSession || claimEngineeringRunnerSession;
    const readPatch = dependencies.readPatch || readEngineeringRunnerPatch;
    const claim: EngineeringRunnerSessionClaim = await claimSession(
      dependencies.sql,
      identity,
      body.runId,
      body.taskId,
    );
    const patch = await readPatch(dependencies.bucket, claim.patchCheckpoint);
    return json({
      session_id: claim.sessionId,
      run_id: claim.runId,
      task_id: claim.taskId,
      base_head_sha: claim.baseHeadSha,
      patch_sha256: claim.patchSha256,
      patch_count: claim.patchCheckpoint.patchCount,
      expires_at: claim.expiresAt,
      patch_set: patch.patches,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "engineering_runner_claim_failed";
    const conflict = /not_found|not_active|lease_(?:expired|lost|invalid)|session_conflict|patch_(?:key_mismatch|digest_mismatch|object_digest_mismatch|canonical_digest_mismatch|object_missing|object_conflict|manifest_mismatch)/.test(message);
    return json({ error: message.startsWith("engineering_runner_") ? message : "engineering_runner_claim_failed" }, conflict ? 409 : 503);
  }
}
