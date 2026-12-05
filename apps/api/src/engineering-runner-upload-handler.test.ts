import { describe, expect, it, vi } from "vitest";
import { handleEngineeringRunnerUpload } from "./engineering-runner-upload-handler.js";
import type { LearningSql } from "./engineering-worker.js";

const secret = "test-only-worker-secret-that-is-at-least-32-bytes";
const claims = {
  v: 1,
  runId: "11111111-1111-4111-8111-111111111111",
  taskId: "22222222-2222-4222-8222-222222222222",
  ownerUserId: "33333333-3333-4333-8333-333333333333",
  leaseToken: "44444444-4444-4444-8444-444444444444",
  attestationId: "55555555-5555-4555-8555-555555555555",
  objectKey: "runner-evidence/attestation-555555555555/evidence.json",
  sha256: "",
  sizeBytes: 4,
  exp: 1_900_000_100,
};
const bytes = new TextEncoder().encode("test");

async function tokenFor(value: typeof claims) {
  const hex = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)))
    .map((n) => n.toString(16).padStart(2, "0")).join("");
  const payload = { ...value, sha256: value.sha256 || hex };
  const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(payload))))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(encoded)));
  const sig = btoa(String.fromCharCode(...signature)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  return { token: encoded + "." + sig, digest: hex };
}

function mockSql(results: Record<string, unknown>[][]): LearningSql {
  let index = 0;
  return (async () => results[index++] ?? []) as unknown as LearningSql;
}
function request(token: string, body = bytes) {
  return new Request("https://mantu.test/engineering/runner/artifacts", {
    method: "PUT",
    headers: { authorization: "Bearer " + token, "content-length": String(body.byteLength), "content-type": "application/octet-stream" },
    body,
  });
}

describe("Engineering runner authenticated evidence upload", () => {
  it("uploads only after lease-bound manifest reservation and finalization", async () => {
    const signed = await tokenFor(claims);
    const bucket = { put: vi.fn(async (_key: string, _bytes: Uint8Array, _options: { onlyIf: { etagDoesNotMatch: "*" }; httpMetadata?: { contentType: string } }) => ({ etag: "test-etag" })) };
    const sql = mockSql([
      [{ object_key: claims.objectKey, status: "pending" }],
      [{ finalized: true }],
    ]);
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql, bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(201);
    expect(bucket.put).toHaveBeenCalledOnce();
    expect(bucket.put.mock.calls[0][0]).toBe(claims.objectKey);
    expect(bucket.put.mock.calls[0][2].onlyIf.etagDoesNotMatch).toBe("*");
  });

  it("rejects non-binary uploads before database or storage access", async () => {
    const signed = await tokenFor(claims);
    const bucket = { put: vi.fn() };
    const invalid = new Request("https://mantu.test/engineering/runner/artifacts", {
      method: "PUT",
      headers: {
        authorization: "Bearer " + signed.token,
        "content-length": String(bytes.byteLength),
        "content-type": "application/json",
      },
      body: bytes,
    });
    const sql = mockSql([]);
    const response = await handleEngineeringRunnerUpload(invalid, {
      sql, bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(415);
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("stops a streamed body as soon as it exceeds the signed byte limit", async () => {
    const signed = await tokenFor(claims);
    const bucket = { put: vi.fn(async () => ({ etag: "unused" })) };
    const oversizedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
        controller.close();
      },
    });
    const oversizedRequest = new Request("https://mantu.test/engineering/runner/artifacts", {
      method: "PUT",
      headers: {
        authorization: "Bearer " + signed.token,
        "content-length": String(claims.sizeBytes),
        "content-type": "application/octet-stream",
      },
      body: oversizedBody,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const response = await handleEngineeringRunnerUpload(oversizedRequest, {
      sql: mockSql([[{ object_key: claims.objectKey, status: "pending" }]]),
      bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "upload_body_size_mismatch" });
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("rejects missing capability and invalid lease/manifest without touching storage", async () => {
    const bucket = { put: vi.fn() };
    const missing = await handleEngineeringRunnerUpload(new Request("https://mantu.test/engineering/runner/artifacts", {
      method: "PUT", body: bytes,
    }), { sql: mockSql([]), bucket, hmacSecret: secret });
    expect(missing.status).toBe(401);

    const signed = await tokenFor(claims);
    const blocked = await handleEngineeringRunnerUpload(request(signed.token), {
      sql: mockSql([[]]), bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(blocked.status).toBe(409);
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("rejects length mismatch and digest mismatch before object creation", async () => {
    const signed = await tokenFor(claims);
    const bucket = { put: vi.fn(async () => ({ etag: "unused" })) };
    const sql = mockSql([[{ object_key: claims.objectKey, status: "pending" }]]);
    const wrongLength = await handleEngineeringRunnerUpload(request(signed.token, new TextEncoder().encode("no")), {
      sql, bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(wrongLength.status).toBe(400);
    expect(bucket.put).not.toHaveBeenCalled();

    const signedWrongDigest = await tokenFor({ ...claims, sha256: "b".repeat(64) });
    const sql2 = mockSql([[{ object_key: claims.objectKey, status: "pending" }]]);
    const wrongDigest = await handleEngineeringRunnerUpload(request(signedWrongDigest.token), {
      sql: sql2, bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(wrongDigest.status).toBe(400);
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("recovers a prior immutable upload only after verifying the stored bytes", async () => {
    const signed = await tokenFor(claims);
    const bucket = {
      put: vi.fn(async () => null),
      get: vi.fn(async () => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      })),
    };
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql: mockSql([
        [{ object_key: claims.objectKey, status: "pending" }],
        [{ finalized: true }],
      ]),
      bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "recovered", size_bytes: bytes.byteLength, etag: null,
    });
    expect(bucket.put).toHaveBeenCalledOnce();
    expect(bucket.get).toHaveBeenCalledWith(claims.objectKey);
  });

  it("does not finalize an existing immutable object with a different digest", async () => {
    const signed = await tokenFor(claims);
    const bucket = {
      put: vi.fn(async () => null),
      get: vi.fn(async () => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("evil"));
            controller.close();
          },
        }),
      })),
    };
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql: mockSql([[{ object_key: claims.objectKey, status: "pending" }]]),
      bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "upload_existing_object_unverified" });
    expect(bucket.get).toHaveBeenCalledOnce();
  });

  it("leaves an uploaded object untrusted if database finalization fails", async () => {
    const signed = await tokenFor(claims);
    const bucket = { put: vi.fn(async () => ({ etag: "test-etag" })) };
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql: mockSql([
        [{ object_key: claims.objectKey, status: "pending" }],
        [{ finalized: false }],
      ]),
      bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(409);
    expect(bucket.put).toHaveBeenCalledOnce();
  });

  it("fails closed when immutable-object recovery has no read capability", async () => {
    const signed = await tokenFor(claims);
    const bucket = { put: vi.fn(async () => null) };
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql: mockSql([[{ object_key: claims.objectKey, status: "pending" }]]),
      bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "upload_object_already_exists" });
  });

  it("does not finalize when the immutable object is missing during recovery", async () => {
    const signed = await tokenFor(claims);
    const bucket = {
      put: vi.fn(async () => null),
      get: vi.fn(async () => null),
    };
    const sql = mockSql([[{ object_key: claims.objectKey, status: "pending" }]]);
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql, bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "upload_existing_object_missing" });
    expect(bucket.get).toHaveBeenCalledOnce();
  });

  it("rejects oversized stored objects during bounded recovery reads", async () => {
    const signed = await tokenFor(claims);
    const bucket = {
      put: vi.fn(async () => null),
      get: vi.fn(async () => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(claims.sizeBytes + 1));
            controller.close();
          },
        }),
      })),
    };
    const sql = mockSql([[{ object_key: claims.objectKey, status: "pending" }]]);
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql, bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "upload_existing_object_unverified" });
  });

  it("keeps a verified recovered object pending when database finalization fails", async () => {
    const signed = await tokenFor(claims);
    const bucket = {
      put: vi.fn(async () => null),
      get: vi.fn(async () => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      })),
    };
    const sql = mockSql([
      [{ object_key: claims.objectKey, status: "pending" }],
      [{ finalized: false }],
    ]);
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql, bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "upload_finalize_failed" });
    expect(bucket.get).toHaveBeenCalledOnce();
  });


  it("returns an idempotent success for a ready manifest after rechecking both copies", async () => {
    const signed = await tokenFor(claims);
    const bucket = {
      put: vi.fn(),
      get: vi.fn(async () => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      })),
    };
    const sql = mockSql([[], [{ object_key: claims.objectKey, sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", size_bytes: claims.sizeBytes, status: "ready" }]]);
    const response = await handleEngineeringRunnerUpload(request(signed.token), {
      sql, bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "recovered", size_bytes: bytes.byteLength, etag: null,
    });
    expect(bucket.put).not.toHaveBeenCalled();
    expect(bucket.get).toHaveBeenCalledOnce();
  });

  it("rejects a changed retry body for an already-ready manifest", async () => {
    const signed = await tokenFor(claims);
    const bucket = {
      put: vi.fn(),
      get: vi.fn(async () => ({
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      })),
    };
    const response = await handleEngineeringRunnerUpload(
      request(signed.token, new TextEncoder().encode("evil")),
      {
        sql: mockSql([[], [{ object_key: claims.objectKey, sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", size_bytes: claims.sizeBytes, status: "ready" }]]),
        bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
      },
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "upload_ready_object_unverified" });
    expect(bucket.put).not.toHaveBeenCalled();
  });


  it("maps a failed upload request stream to a bounded client error", async () => {
    const signed = await tokenFor(claims);
    const bodyStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("upstream upload stream failed"));
      },
    });
    const failed = new Request("https://mantu.test/engineering/runner/artifacts", {
      method: "PUT",
      headers: {
        authorization: "Bearer " + signed.token,
        "content-length": String(claims.sizeBytes),
        "content-type": "application/octet-stream",
      },
      body: bodyStream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const bucket = { put: vi.fn() };
    const response = await handleEngineeringRunnerUpload(failed, {
      sql: mockSql([[{ object_key: claims.objectKey, status: "pending" }]]),
      bucket, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "upload_body_invalid" });
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it("cancels an upload stream that yields a non-byte chunk", async () => {
    const signed = await tokenFor(claims);
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue("not-bytes" as unknown as Uint8Array);
      },
      cancel() { cancelled = true; },
    });
    const invalidRequest = new Request("https://mantu.test/engineering/runner/artifacts", {
      method: "PUT",
      headers: {
        authorization: "Bearer " + signed.token,
        "content-length": String(claims.sizeBytes),
        "content-type": "application/octet-stream",
      },
      body,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const response = await handleEngineeringRunnerUpload(invalidRequest, {
      sql: mockSql([[{ object_key: claims.objectKey, status: "pending" }]]),
      bucket: { put: vi.fn() }, hmacSecret: secret, nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "upload_body_invalid" });
    expect(cancelled).toBe(true);
  });

});
