import { issueEngineeringRunnerUploadToken } from "./engineering-runner-upload-capability.js";
import type { LearningSql } from "./engineering-worker.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_BODY_BYTES = 8_192;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function handleEngineeringRunnerCapabilityRequest(
  request: Request,
  dependencies: {
    sql: LearningSql;
    uploadHmacSecret?: string;
    runnerControlSecret?: string;
    nowSeconds?: number;
  },
): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const authorization = request.headers.get("authorization") ?? "";
  if (!dependencies.runnerControlSecret || dependencies.runnerControlSecret.length < 32
    || authorization !== `Bearer ${dependencies.runnerControlSecret}`) {
    return json({ error: "runner_authentication_failed" }, 401);
  }
  if (!dependencies.uploadHmacSecret || dependencies.uploadHmacSecret.length < 32) {
    return json({ error: "upload_signing_not_configured" }, 503);
  }
  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") return json({ error: "content_type_must_be_json" }, 415);
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length < 2 || length > MAX_BODY_BYTES) {
    return json({ error: "capability_request_size_invalid" }, 413);
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength !== length) return json({ error: "capability_request_size_mismatch" }, 400);
    body = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_capability_request" }, 400);
  const row = body as Record<string, unknown>;
  const allowed = ["runId", "taskId", "ownerUserId", "leaseToken", "attestationId", "objectKey", "sha256", "sizeBytes"];
  if (Object.keys(row).some((key) => !allowed.includes(key)) || allowed.some((key) => !(key in row))) {
    return json({ error: "invalid_capability_request_fields" }, 400);
  }
  for (const key of ["runId", "taskId", "ownerUserId", "leaseToken", "attestationId"]) {
    if (typeof row[key] !== "string" || !UUID.test(row[key] as string)) {
      return json({ error: "invalid_capability_identity" }, 400);
    }
  }
  if (typeof row.objectKey !== "string" || !/^runner-evidence\/[A-Za-z0-9/._-]{16,480}$/.test(row.objectKey)
    || row.objectKey.includes("..") || row.objectKey.split("/").some((part) => part === "." || part === "")) {
    return json({ error: "invalid_capability_object_key" }, 400);
  }
  if (typeof row.sha256 !== "string" || !SHA256.test(row.sha256)
    || !Number.isSafeInteger(row.sizeBytes) || Number(row.sizeBytes) < 1 || Number(row.sizeBytes) > 10 * 1024 * 1024) {
    return json({ error: "invalid_capability_artifact_metadata" }, 400);
  }

  try {
    const issued = await issueEngineeringRunnerUploadToken(
      dependencies.sql,
      {
        task_id: row.taskId as string,
        run_id: row.runId as string,
        owner_user_id: row.ownerUserId as string,
        lease_token: row.leaseToken as string,
      },
      {
        attestationId: row.attestationId as string,
        objectKey: row.objectKey,
        sha256: row.sha256,
        sizeBytes: row.sizeBytes as number,
      },
      dependencies.uploadHmacSecret,
      dependencies.nowSeconds,
    );
    if (!issued) return json({ error: "task_lease_or_manifest_not_eligible" }, 409);
    return json({ token: issued.token, expires_at: issued.expiresAt, object_key: issued.objectKey }, 201);
  } catch {
    return json({ error: "capability_issuance_failed" }, 503);
  }
}
