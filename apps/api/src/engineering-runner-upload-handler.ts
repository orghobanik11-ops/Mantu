import { createEngineeringRunnerR2ObjectStore } from "./engineering-runner-r2-store.js";
import { verifyEngineeringRunnerArtifactBytes } from "./engineering-runner-artifact.js";
import { createEngineeringRunnerR2UploadStore, type EngineeringRunnerR2WritableBucket } from "./engineering-runner-r2-upload.js";
import { finalizeEngineeringRunnerArtifact, reserveEngineeringRunnerArtifact } from "./engineering-runner-artifact-manifest.js";
import { verifyEngineeringRunnerUploadToken } from "./engineering-runner-upload-auth.js";
import type { LearningSql } from "./engineering-worker.js";

const MAX_BYTES = 10 * 1024 * 1024;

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

async function readBoundedBody(request: Request, expectedSize: number): Promise<Uint8Array | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let cancelled = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        throw new Error("engineering_upload_chunk_invalid");
      }
      total += value.byteLength;
      if (total > expectedSize || total > MAX_BYTES) {
        cancelled = true;
        try {
          await reader.cancel("engineering_upload_body_too_large");
        } catch {
          // Preserve the signed-size rejection if cancellation fails.
        }
        return null;
      }
      if (value.byteLength) chunks.push(value);
    }
  } catch (error) {
    if (!cancelled) {
      try {
        cancelled = true;
        await reader.cancel("engineering_upload_body_read_failed");
      } catch {
        // Preserve the original stream or validation error.
      }
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (total !== expectedSize) return null;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Capability-only upload boundary. It deliberately does not accept user JWTs,
 * arbitrary object keys, metadata, or a caller-selected owner/task identity.
 */
export async function handleEngineeringRunnerUpload(
  request: Request,
  dependencies: {
    sql: LearningSql;
    bucket: EngineeringRunnerR2WritableBucket & {
      get?: (key: string) => Promise<{ body: ReadableStream<Uint8Array> | null } | null>;
    };
    hmacSecret?: string;
    nowSeconds?: number;
  },
): Promise<Response> {
  if (request.method !== "PUT") return json({ error: "method_not_allowed" }, 405);
  const authorization = request.headers.get("authorization") ?? "";
  if (!authorization.startsWith("Bearer ")) return json({ error: "upload_capability_required" }, 401);

  const claims = await verifyEngineeringRunnerUploadToken(
    authorization.slice(7), dependencies.hmacSecret, dependencies.nowSeconds,
  );
  if (!claims) return json({ error: "upload_capability_invalid" }, 401);

  const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType !== "application/octet-stream") return json({ error: "content_type_must_be_octet_stream" }, 415);

  const contentLength = request.headers.get("content-length");
  if (contentLength !== String(claims.sizeBytes)) {
    return json({ error: "upload_content_length_mismatch" }, 400);
  }

  const task = {
    task_id: claims.taskId,
    run_id: claims.runId,
    owner_user_id: claims.ownerUserId,
    lease_token: claims.leaseToken,
  };
  let reservation;
  try {
    reservation = await reserveEngineeringRunnerArtifact(
      dependencies.sql, task, claims.attestationId, claims.objectKey, claims.sha256, claims.sizeBytes,
    );
  } catch {
    return json({ error: "upload_manifest_unavailable" }, 503);
  }
  if (!reservation.reserved || (reservation.status !== "pending" && reservation.status !== "ready")
    || reservation.objectKey !== claims.objectKey) {
    return json({ error: "upload_lease_or_manifest_invalid" }, 409);
  }

  let bytes: Uint8Array | null;
  try {
    bytes = await readBoundedBody(request, claims.sizeBytes);
  } catch {
    return json({ error: "upload_body_invalid" }, 400);
  }
  if (!bytes) return json({ error: "upload_body_size_mismatch" }, 400);

  // A duplicate request may arrive after the first request fully finalized.
  // Treat it as idempotent only when both the retried body and the ready R2
  // object independently match the immutable manifest capability.
  if (reservation.status === "ready") {
    try {
      await verifyEngineeringRunnerArtifactBytes(bytes, claims.sha256, claims.sizeBytes);
      if (typeof dependencies.bucket.get !== "function") {
        return json({ error: "upload_ready_object_unverifiable" }, 409);
      }
      const readStore = createEngineeringRunnerR2ObjectStore({
        get: (key) => dependencies.bucket.get!(key),
      });
      const existingBytes = await readStore.readObject(claims.objectKey, claims.sizeBytes);
      if (existingBytes === null) return json({ error: "upload_ready_object_missing" }, 409);
      await verifyEngineeringRunnerArtifactBytes(existingBytes, claims.sha256, claims.sizeBytes);
      if (existingBytes.byteLength !== claims.sizeBytes) {
        return json({ error: "upload_ready_object_size_mismatch" }, 409);
      }
      return json({
        status: "recovered",
        size_bytes: existingBytes.byteLength,
        etag: null,
      }, 200);
    } catch {
      return json({ error: "upload_ready_object_unverified" }, 409);
    }
  }

  let uploaded: { created: true; etag: string } | null = null;
  try {
    const store = createEngineeringRunnerR2UploadStore(dependencies.bucket);
    uploaded = await store.createObject({
      objectKey: claims.objectKey,
      bytes,
      expectedSha256: claims.sha256,
      expectedSizeBytes: claims.sizeBytes,
      contentType: "application/octet-stream",
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "";
    if (reason === "engineering_runner_r2_object_already_exists") {
      // A previous request may have created the immutable object but lost the
      // database finalize race. Recover only after reading and hashing the
      // exact existing object; never overwrite or trust the object key alone.
      if (typeof dependencies.bucket.get !== "function") {
        return json({ error: "upload_object_already_exists" }, 409);
      }
      try {
        const readStore = createEngineeringRunnerR2ObjectStore({
          get: (key) => dependencies.bucket.get!(key),
        });
        const existingBytes = await readStore.readObject(claims.objectKey, claims.sizeBytes);
        if (existingBytes === null) return json({ error: "upload_existing_object_missing" }, 409);
        await verifyEngineeringRunnerArtifactBytes(existingBytes, claims.sha256, claims.sizeBytes);
        if (existingBytes.byteLength !== claims.sizeBytes) {
          return json({ error: "upload_existing_object_size_mismatch" }, 409);
        }
      } catch {
        return json({ error: "upload_existing_object_unverified" }, 409);
      }
    } else if (reason === "engineering_runner_r2_digest_mismatch") {
      return json({ error: "upload_digest_mismatch" }, 400);
    } else {
      return json({ error: "upload_storage_failed" }, 502);
    }
  }

  let finalized = false;
  try {
    finalized = await finalizeEngineeringRunnerArtifact(dependencies.sql, task, claims.attestationId);
  } catch {
    finalized = false;
  }
  if (!finalized) {
    // The immutable object is intentionally left untrusted/pending. The
    // consumer will not read it because the manifest is not ready.
    return json({ error: "upload_finalize_failed" }, 409);
  }
  return json({
    status: uploaded ? "uploaded" : "recovered",
    size_bytes: bytes.byteLength,
    etag: uploaded?.etag ?? null,
  }, uploaded ? 201 : 200);
}
