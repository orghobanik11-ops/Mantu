import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { Pool } from "pg";
import { createHash } from "node:crypto";
import { handleInternalRunnerEvidence } from "./engineering-evidence.mjs";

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



export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/internal/engineering/runner-evidence") {
      return handleInternalRunnerEvidence(request, {
        s3,
        serviceToken: process.env.ENGINEERING_EVIDENCE_SERVICE_TOKEN || "",
        bucket: BUCKET,
      });
    }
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
