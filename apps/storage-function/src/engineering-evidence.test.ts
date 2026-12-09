import { describe, expect, it, vi } from "vitest";
import { handleInternalRunnerEvidence, validEngineeringRunnerObjectKey, validRunnerEvidenceKey } from "./engineering-evidence.mjs";

const serviceToken = "test-only-internal-service-token-with-32-bytes";
const objectKey = "runner-evidence/attestation-555555555555/evidence.json";
const bytes = new TextEncoder().encode("immutable evidence");
const sha256 = "762eae78c6f230f3e1ebea889e8e57ef06b80a5cf3a062e19a6dd569dbe772f9";

function request(method: string, body?: Uint8Array, headers: Record<string, string> = {}) {
  return new Request("https://files.test/internal/engineering/runner-objects", {
    method,
    headers: {
      authorization: "Bearer " + serviceToken,
      "x-object-key": objectKey,
      ...headers,
    },
    body: body ? new Uint8Array(body) : undefined,
  });
}

function s3Mock(send: (command: any) => Promise<any>) {
  return { send: vi.fn(send) };
}

describe("Neon private runner evidence gateway", () => {
  it("rejects missing or incorrect service tokens before touching storage", async () => {
    const s3 = s3Mock(async () => ({}));
    const response = await handleInternalRunnerEvidence(new Request("https://files.test/internal/engineering/runner-objects", {
      method: "GET",
      headers: { "x-object-key": objectKey },
    }), { s3, serviceToken, bucket: "mantu-files" });
    expect(response.status).toBe(401);
    expect(s3.send).not.toHaveBeenCalled();
  });

  it("writes only a size- and digest-verified object after confirming no existing key", async () => {
    const s3 = s3Mock(async (command) => {
      if (command.constructor.name === "HeadObjectCommand") {
        const error: any = new Error("missing");
        error.name = "NotFound";
        error.$metadata = { httpStatusCode: 404 };
        throw error;
      }
      if (command.constructor.name === "PutObjectCommand") return { ETag: "stored-etag" };
      throw new Error("unexpected_command");
    });
    const response = await handleInternalRunnerEvidence(request("PUT", bytes, {
      "content-type": "application/octet-stream",
      "x-evidence-size-bytes": String(bytes.byteLength),
      "x-content-sha256": sha256,
    }), { s3, serviceToken, bucket: "mantu-files" });
    expect(response.status).toBe(201);
    expect(response.headers.get("etag")).toBe("stored-etag");
    expect(s3.send).toHaveBeenCalledTimes(2);
    const put = s3.send.mock.calls[1][0];
    expect(put.input).toMatchObject({
      Bucket: "mantu-files",
      Key: objectKey,
      ContentLength: bytes.byteLength,
      Metadata: { sha256 },
    });
  });

  it("rejects digest and length mismatch before any S3 write", async () => {
    const s3 = s3Mock(async () => {
      throw new Error("storage_should_not_be_touched");
    });
    const response = await handleInternalRunnerEvidence(request("PUT", bytes, {
      "content-type": "application/octet-stream",
      "x-evidence-size-bytes": String(bytes.byteLength + 1),
      "x-content-sha256": "a".repeat(64),
    }), { s3, serviceToken, bucket: "mantu-files" });
    expect(response.status).toBe(400);
    expect(s3.send).not.toHaveBeenCalled();
  });

  it("refuses to overwrite an existing key even when its content differs", async () => {
    const s3 = s3Mock(async () => ({ ContentLength: bytes.byteLength, Metadata: { sha256: "b".repeat(64) } }));
    const response = await handleInternalRunnerEvidence(request("PUT", bytes, {
      "content-type": "application/octet-stream",
      "x-evidence-size-bytes": String(bytes.byteLength),
      "x-content-sha256": sha256,
    }), { s3, serviceToken, bucket: "mantu-files" });
    expect(response.status).toBe(409);
    expect(s3.send).toHaveBeenCalledOnce();
  });

  it("returns only bytes whose stored size and SHA-256 metadata verify", async () => {
    const body = { transformToByteArray: async () => bytes };
    const s3 = s3Mock(async () => ({
      ContentLength: bytes.byteLength,
      Metadata: { sha256 },
      Body: body,
      ETag: "stored-etag",
    }));
    const response = await handleInternalRunnerEvidence(request("GET"), { s3, serviceToken, bucket: "mantu-files" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-content-sha256")).toBe(sha256);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it("maps a missing object to 404 and rejects traversal keys", async () => {
    const missingS3 = s3Mock(async () => {
      const error: any = new Error("missing");
      error.name = "NoSuchKey";
      error.$metadata = { httpStatusCode: 404 };
      throw error;
    });
    const missing = await handleInternalRunnerEvidence(request("GET"), {
      s3: missingS3, serviceToken, bucket: "mantu-files",
    });
    expect(missing.status).toBe(404);
    expect(validRunnerEvidenceKey("runner-evidence/../secret")).toBe(false);
    expect(validEngineeringRunnerObjectKey("runner-patches/22222222-2222-4222-8222-222222222222/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json")).toBe(true);
    expect(validEngineeringRunnerObjectKey("runner-patches/../../secret.json")).toBe(false);
    expect(validEngineeringRunnerObjectKey("runner-patches/22222222-2222-4222-8222-222222222222/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.json")).toBe(true);
    expect(validEngineeringRunnerObjectKey("runner-patches/../../secret.json")).toBe(false);
  });

  it("rejects patch object keys that do not contain the uploaded digest", async () => {
    const { createHash } = await import("node:crypto");
    const patchBytes = new TextEncoder().encode("{\"patches\":[]}"); 
    const patchSha = createHash("sha256").update(patchBytes).digest("hex");
    const wrongKey = `runner-patches/22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333/${"a".repeat(64)}.json`;
    const s3 = s3Mock(async () => { throw new Error("storage_should_not_be_touched"); });
    const response = await handleInternalRunnerEvidence(request("PUT", patchBytes, {
      "x-object-key": wrongKey,
      "content-type": "application/json",
      "x-evidence-size-bytes": String(patchBytes.byteLength),
      "x-content-sha256": patchSha,
    }), { s3, serviceToken, bucket: "mantu-files" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "patch_object_key_digest_mismatch" });
    expect(s3.send).not.toHaveBeenCalled();
  });

});
