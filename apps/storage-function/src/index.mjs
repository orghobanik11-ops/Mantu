import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { Pool } from "pg";
import { createHash } from "node:crypto";

const BUCKET = "mantu-files";
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_URL_TTL = 600;

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });

const storageConfigured = Boolean(
  process.env.AWS_ACCESS_KEY_ID &&
  process.env.AWS_SECRET_ACCESS_KEY &&
  process.env.AWS_ENDPOINT_URL_S3 &&
  process.env.AWS_REGION
);

const s3 = storageConfigured
  ? new S3Client({
      endpoint: process.env.AWS_ENDPOINT_URL_S3,
      region: process.env.AWS_REGION,
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      },
    })
  : null;

const jwksUrl = process.env.NEON_AUTH_JWKS_URL || "https://ep-calm-moon-bilul6u6.neonauth.c-5.ap-southeast-1.aws.neon.tech/mantu/auth/.well-known/jwks.json";
const JWKS = createRemoteJWKSet(new URL(jwksUrl));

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

function safeFileName(value) {
  return String(value || "upload.bin")
    .replace(/[\\/\u0000-\u001f\u007f]/g, "_")
    .replace(/\.\./g, "_")
    .trim()
    .slice(0, 180) || "upload.bin";
}

function headerFileName(value) {
  return safeFileName(value).replace(/[^\x20-\x7e]/g, "_").replace(/["\\\\]/g, "_");
}

async function identityFrom(request) {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, JWKS);
    if (typeof payload.sub !== "string" || !payload.sub) return null;
    return {
      subject: payload.sub,
      name: typeof payload.name === "string" ? payload.name : null,
      email: typeof payload.email === "string" ? payload.email : null,
    };
  } catch {
    return null;
  }
}

async function appUserId(identity) {
  const rows = await pool.query(
    `insert into public.app_users (auth_subject, display_name)
     values ($1, $2)
     on conflict (auth_subject) do update set updated_at = now()
     returning id`,
    [identity.subject, identity.name || identity.email]
  );
  return rows.rows[0].id;
}

async function requireStorage() {
  if (!s3) throw new Error("storage_not_configured");
}

async function listFiles(userId) {
  const result = await pool.query(
    `select id, file_name, mime_type, size_bytes, checksum, status, created_at
     from public.files
     where user_id = $1
     order by created_at desc
     limit 100`,
    [userId]
  );
  return result.rows;
}

async function uploadFile(request, userId) {
  await requireStorage();
  const form = await request.formData();
  const file = form.get("file");
  if (!file || typeof file.arrayBuffer !== "function" || typeof file.name !== "string") {
    return json({ error: "file_required" }, 400);
  }
  if (file.size <= 0) return json({ error: "empty_file" }, 400);
  if (file.size > MAX_FILE_BYTES) return json({ error: "file_too_large", max_bytes: MAX_FILE_BYTES }, 413);

  const id = crypto.randomUUID();
  const fileName = safeFileName(file.name);
  const mimeType = file.type || "application/octet-stream";
  const storageKey = `${userId}/${id}/${fileName}`;
  const bytes = Buffer.from(await file.arrayBuffer());
  const checksum = createHash("sha256").update(bytes).digest("hex");

  await s3.send(new PutObjectCommand({
    Bucket: BUCKET,
    Key: storageKey,
    Body: bytes,
    ContentLength: bytes.byteLength,
    ContentType: mimeType,
    ContentDisposition: `attachment; filename="${headerFileName(fileName)}"`,
    Metadata: { userId: String(userId), fileId: id, sha256: checksum },
  }));

  try {
    const inserted = await pool.query(
      `insert into public.files
        (id, user_id, file_name, mime_type, size_bytes, storage_key, checksum, status, metadata)
       values ($1, $2, $3, $4, $5, $6, $7, 'uploaded', $8::jsonb)
       returning id, file_name, mime_type, size_bytes, checksum, status, created_at`,
      [id, userId, fileName, mimeType, bytes.byteLength, storageKey, checksum, JSON.stringify({ source: "chat_upload" })]
    );
    return json({ file: inserted.rows[0] }, 201);
  } catch (error) {
    await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: storageKey })).catch(() => undefined);
    throw error;
  }
}

async function downloadFile(userId, fileId) {
  await requireStorage();
  const result = await pool.query(
    `select id, file_name, mime_type, size_bytes, storage_key
     from public.files
     where id = $1 and user_id = $2 and status = 'uploaded'
     limit 1`,
    [fileId, userId]
  );
  if (!result.rows.length) return json({ error: "file_not_found" }, 404);
  const file = result.rows[0];
  const safeName = safeFileName(file.file_name);
  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: file.storage_key,
    ResponseContentDisposition: `attachment; filename="${headerFileName(safeName)}"`,
    ResponseContentType: file.mime_type || "application/octet-stream",
  });
  const url = await getSignedUrl(s3, command, { expiresIn: DOWNLOAD_URL_TTL });
  return json({
    file: { id: file.id, file_name: file.file_name, mime_type: file.mime_type, size_bytes: Number(file.size_bytes) },
    download_url: url,
    expires_in: DOWNLOAD_URL_TTL,
  });
}

async function deleteFile(userId, fileId) {
  await requireStorage();
  const result = await pool.query(
    `select id, storage_key from public.files where id = $1 and user_id = $2 limit 1`,
    [fileId, userId]
  );
  if (!result.rows.length) return json({ error: "file_not_found" }, 404);
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: result.rows[0].storage_key }));
  await pool.query(`delete from public.files where id = $1 and user_id = $2`, [fileId, userId]);
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}



const MAX_ENGINEERING_EVIDENCE_BYTES = 10 * 1024 * 1024;
const ENGINEERING_EVIDENCE_SERVICE_TOKEN = process.env.ENGINEERING_EVIDENCE_SERVICE_TOKEN || "";
const ENGINEERING_EVIDENCE_PATH = "/internal/engineering/runner-evidence";
const SHA256_HEX = /^[a-f0-9]{64}$/i;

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

function validRunnerEvidenceKey(value) {
  return typeof value === "string"
    && /^runner-evidence\/[A-Za-z0-9/._-]{16,480}$/.test(value)
    && !value.includes("..")
    && !value.split("/").some((part) => part === "." || part === "");
}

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

async function handleInternalRunnerEvidence(request) {
  const authorization = request.headers.get("authorization") || "";
  const provided = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!ENGINEERING_EVIDENCE_SERVICE_TOKEN || ENGINEERING_EVIDENCE_SERVICE_TOKEN.length < 32
    || !constantTimeSecretMatch(ENGINEERING_EVIDENCE_SERVICE_TOKEN, provided)) {
    return json({ error: "internal_service_unauthorized" }, 401);
  }
  if (!s3) return json({ error: "storage_not_configured" }, 503);
  const objectKey = request.headers.get("x-object-key") || "";
  if (!validRunnerEvidenceKey(objectKey)) return json({ error: "object_key_invalid" }, 400);

  if (request.method === "PUT") {
    const expectedSize = Number(request.headers.get("x-evidence-size-bytes"));
    const expectedDigest = request.headers.get("x-content-sha256") || "";
    const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType !== "application/octet-stream") return json({ error: "content_type_invalid" }, 415);
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 1 || expectedSize > MAX_ENGINEERING_EVIDENCE_BYTES
      || !SHA256_HEX.test(expectedDigest)) {
      return json({ error: "evidence_metadata_invalid" }, 400);
    }
    const bytes = await readRunnerEvidenceBody(request, expectedSize);
    if (!bytes) return json({ error: "evidence_body_invalid" }, 400);
    const actualDigest = createHash("sha256").update(bytes).digest("hex");
    if (actualDigest !== expectedDigest.toLowerCase()) return json({ error: "evidence_digest_mismatch" }, 400);

    try {
      const existing = await s3.send(new HeadObjectCommand({ Bucket: BUCKET, Key: objectKey }));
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
      const stored = await s3.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: objectKey,
        Body: bytes,
        ContentLength: expectedSize,
        ContentType: "application/octet-stream",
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
      const object = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: objectKey }));
      const expectedSize = Number(object.ContentLength);
      const expectedDigest = String(object.Metadata?.sha256 || "").toLowerCase();
      if (!object.Body || !Number.isSafeInteger(expectedSize) || expectedSize < 1
        || expectedSize > MAX_ENGINEERING_EVIDENCE_BYTES || !SHA256_HEX.test(expectedDigest)) {
        return json({ error: "stored_object_metadata_invalid" }, 502);
      }
      const bytes = await object.Body.transformToByteArray();
      if (bytes.byteLength !== expectedSize
        || createHash("sha256").update(bytes).digest("hex") !== expectedDigest) {
        return json({ error: "stored_object_integrity_failed" }, 502);
      }
      return new Response(bytes, {
        status: 200,
        headers: {
          "content-type": "application/octet-stream",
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

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      let database = "connected";
      let storage = "connected";
      try {
        await pool.query("select 1");
      } catch {
        database = "unavailable";
      }
      if (!s3) {
        storage = "not_configured";
      } else {
        try {
          await s3.send(new HeadBucketCommand({ Bucket: BUCKET }));
        } catch {
          storage = "unavailable";
        }
      }
      const ready = database === "connected" && storage === "connected";
      return json({
        status: ready ? "ok" : "not_ready",
        database,
        storage,
        bucket: BUCKET,
      }, ready ? 200 : 503);
    }

    const identity = await identityFrom(request);
    if (!identity) return json({ error: "unauthorized" }, 401);

    try {
      const userId = await appUserId(identity);
      if (request.method === "GET" && url.pathname === "/files") {
        return json({ files: await listFiles(userId) });
      }
      if (request.method === "POST" && url.pathname === "/files") {
        return await uploadFile(request, userId);
      }
      const downloadMatch = url.pathname.match(/^\/files\/([0-9a-f-]+)\/download$/i);
      if (request.method === "GET" && downloadMatch) {
        return await downloadFile(userId, downloadMatch[1]);
      }
      const fileMatch = url.pathname.match(/^\/files\/([0-9a-f-]+)$/i);
      if (request.method === "DELETE" && fileMatch) {
        return await deleteFile(userId, fileMatch[1]);
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown_error";
      console.error("Mantu file storage request failed", message);
      if (message === "storage_not_configured") {
        return json({ error: "storage_not_configured" }, 503);
      }
      return json({ error: "file_operation_failed" }, 500);
    }
  },
};
