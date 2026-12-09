import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";

export const MAX_ENGINEERING_EVIDENCE_BYTES = 10 * 1024 * 1024;
const SHA256_HEX = /^[a-f0-9]{64}$/i;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

function constantTimeSecretMatch(expected, provided) {
  const left = Buffer.from(expected);
  const right = Buffer.from(provided);
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] || 0) ^ (right[index] || 0);
  }
  return difference === 0;
}

export function validEngineeringRunnerObjectKey(value) {
  return typeof value === "string"
    && /^runner-(?:evidence|patches)\/[A-Za-z0-9/._-]{16,480}$/.test(value)
    && !value.includes("..")
    && !value.split("/").some((part) => part === "." || part === "");
}

export const validRunnerEvidenceKey = validEngineeringRunnerObjectKey;

async function readRunnerEvidenceBody(request, expectedSize) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        await reader.cancel("runner_evidence_chunk_invalid").catch(() => undefined);
        return null;
      }
      total += value.byteLength;
      if (total > expectedSize || total > MAX_ENGINEERING_EVIDENCE_BYTES) {
        await reader.cancel("runner_evidence_too_large").catch(() => undefined);
        return null;
      }
      if (value.byteLength) chunks.push(Buffer.from(value));
    }
  } catch {
    await reader.cancel("runner_evidence_read_failed").catch(() => undefined);
    return null;
  } finally {
    reader.releaseLock();
  }
  if (total !== expectedSize) return null;
  return Buffer.concat(chunks, total);
}

/**
 * Internal, service-token-only gateway to the branch-local private Neon bucket.
 * The Worker is the only caller; the runner never receives Neon storage credentials.
 */
export async function handleInternalRunnerEvidence(request, dependencies) {
  const expectedToken = dependencies.serviceToken || "";
  const authorization = request.headers.get("authorization") || "";
  const provided = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!expectedToken || expectedToken.length < 32 || !constantTimeSecretMatch(expectedToken, provided)) {
    return json({ error: "internal_service_unauthorized" }, 401);
  }
  if (!dependencies.s3) return json({ error: "storage_not_configured" }, 503);

  const objectKey = request.headers.get("x-object-key") || "";
  if (!validRunnerEvidenceKey(objectKey)) return json({ error: "object_key_invalid" }, 400);
  const bucket = dependencies.bucket || "mantu-files";

  if (request.method === "PUT") {
    const expectedSize = Number(request.headers.get("x-evidence-size-bytes"));
    const expectedDigest = request.headers.get("x-content-sha256") || "";
    const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== "application/octet-stream" && contentType !== "application/json") {
      return json({ error: "content_type_invalid" }, 415);
    }
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 1
      || expectedSize > MAX_ENGINEERING_EVIDENCE_BYTES || !SHA256_HEX.test(expectedDigest)) {
      return json({ error: "evidence_metadata_invalid" }, 400);
    }
    const bytes = await readRunnerEvidenceBody(request, expectedSize);
    if (!bytes) return json({ error: "evidence_body_invalid" }, 400);
    const actualDigest = createHash("sha256").update(bytes).digest("hex");
    if (actualDigest !== expectedDigest.toLowerCase()) return json({ error: "evidence_digest_mismatch" }, 400);
    if (objectKey.startsWith("runner-patches/") && !objectKey.endsWith(`/${actualDigest}.json`)) {
      return json({ error: "patch_object_key_digest_mismatch" }, 400);
    }

    try {
      const existing = await dependencies.s3.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey }));
      if (Number(existing.ContentLength) === expectedSize
        && String(existing.Metadata?.sha256 || "").toLowerCase() === actualDigest) {
        return json({ error: "object_already_exists" }, 409);
      }
      return json({ error: "object_conflict" }, 409);
    } catch (error) {
      const status = error?.$metadata?.httpStatusCode;
      const name = error?.name;
      if (status !== 404 && name !== "NotFound" && name !== "NoSuchKey") {
        return json({ error: "object_check_failed" }, 502);
      }
    }

    try {
      const stored = await dependencies.s3.send(new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: bytes,
        ContentLength: expectedSize,
        ContentType: contentType,
        Metadata: { sha256: actualDigest },
      }));
      return json({ status: "created", size_bytes: expectedSize }, 201, {
        etag: stored.ETag || actualDigest,
        "x-content-sha256": actualDigest,
      });
    } catch {
      return json({ error: "object_write_failed" }, 502);
    }
  }

  if (request.method === "GET") {
    try {
      const object = await dependencies.s3.send(new GetObjectCommand({ Bucket: bucket, Key: objectKey }));
      const expectedSize = Number(object.ContentLength);
      const expectedDigest = String(object.Metadata?.sha256 || "").toLowerCase();
      if (!object.Body || !Number.isSafeInteger(expectedSize) || expectedSize < 1
        || expectedSize > MAX_ENGINEERING_EVIDENCE_BYTES || !SHA256_HEX.test(expectedDigest)) {
        return json({ error: "stored_object_metadata_invalid" }, 502);
      }
      if (objectKey.startsWith("runner-patches/") && !objectKey.endsWith(`/${expectedDigest}.json`)) {
        return json({ error: "stored_patch_key_digest_mismatch" }, 502);
      }
      const bytes = await object.Body.transformToByteArray();
      if (bytes.byteLength !== expectedSize
        || createHash("sha256").update(bytes).digest("hex") !== expectedDigest) {
        return json({ error: "stored_object_integrity_failed" }, 502);
      }
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": ["application/octet-stream", "application/json"].includes(
            String(object.ContentType || "").split(";")[0].trim().toLowerCase(),
          ) ? String(object.ContentType).split(";")[0].trim().toLowerCase() : "application/octet-stream",
          "content-length": String(bytes.byteLength),
          "cache-control": "no-store",
          "x-content-sha256": expectedDigest,
          etag: object.ETag || expectedDigest,
          "x-content-type-options": "nosniff",
        },
      });
    } catch (error) {
      const status = error?.$metadata?.httpStatusCode;
      const name = error?.name;
      if (status === 404 || name === "NoSuchKey" || name === "NotFound") {
        return json({ error: "object_not_found" }, 404);
      }
      return json({ error: "object_read_failed" }, 502);
    }
  }

  return json({ error: "method_not_allowed" }, 405);
}
