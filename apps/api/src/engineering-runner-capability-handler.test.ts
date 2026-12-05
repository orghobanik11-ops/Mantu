import { describe, expect, it } from "vitest";
import { handleEngineeringRunnerCapabilityRequest } from "./engineering-runner-capability-handler.js";
import type { LearningSql } from "./engineering-worker.js";

const control = "test-runner-control-secret-at-least-32-bytes";
const upload = "test-upload-hmac-secret-at-least-32-bytes";
const body = {
  runId: "11111111-1111-4111-8111-111111111111",
  taskId: "22222222-2222-4222-8222-222222222222",
  ownerUserId: "33333333-3333-4333-8333-333333333333",
  leaseToken: "44444444-4444-4444-8444-444444444444",
  attestationId: "55555555-5555-4555-8555-555555555555",
  objectKey: "runner-evidence/attestation-555555555555/evidence.json",
  sha256: "a".repeat(64),
  sizeBytes: 128,
};
function sqlSequence(...rows: Record<string, unknown>[][]): LearningSql {
  let index = 0;
  return (async () => rows[index++] ?? []) as unknown as LearningSql;
}
function request(value: unknown, authorization = control) {
  const serialized = JSON.stringify(value);
  return new Request("https://mantu.test/engineering/runner/artifacts/capability", {
    method: "POST",
    headers: {
      authorization: "Bearer " + authorization,
      "content-type": "application/json",
      "content-length": String(new TextEncoder().encode(serialized).byteLength),
    },
    body: serialized,
  });
}

describe("Engineering runner capability endpoint", () => {
  it("issues a single-artifact capability only after manifest reservation", async () => {
    const response = await handleEngineeringRunnerCapabilityRequest(request(body), {
      sql: sqlSequence([{ object_key: body.objectKey, status: "pending" }]),
      uploadHmacSecret: upload,
      runnerControlSecret: control,
      nowSeconds: 1_900_000_000,
    });
    expect(response.status).toBe(201);
    const payload = await response.json() as any;
    expect(payload.object_key).toBe(body.objectKey);
    expect(payload.expires_at).toBe(1_900_000_300);
    expect(typeof payload.token).toBe("string");
  });

  it("rejects unauthenticated callers, extra fields, and invalid leases", async () => {
    const unauthorized = await handleEngineeringRunnerCapabilityRequest(request(body, "wrong"), {
      sql: sqlSequence(), uploadHmacSecret: upload, runnerControlSecret: control,
    });
    expect(unauthorized.status).toBe(401);

    const extra = await handleEngineeringRunnerCapabilityRequest(request({ ...body, admin: true }), {
      sql: sqlSequence(), uploadHmacSecret: upload, runnerControlSecret: control,
    });
    expect(extra.status).toBe(400);

    const stale = await handleEngineeringRunnerCapabilityRequest(request(body), {
      sql: sqlSequence([]), uploadHmacSecret: upload, runnerControlSecret: control,
    });
    expect(stale.status).toBe(409);
  });

  it("fails closed if either signing secret is absent", async () => {
    const noControl = await handleEngineeringRunnerCapabilityRequest(request(body), {
      sql: sqlSequence(), uploadHmacSecret: upload,
    });
    expect(noControl.status).toBe(401);
    const noUpload = await handleEngineeringRunnerCapabilityRequest(request(body), {
      sql: sqlSequence(), runnerControlSecret: control,
    });
    expect(noUpload.status).toBe(503);
  });

  it("cancels a streamed capability body immediately when it exceeds Content-Length", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5));
      },
      cancel() { cancelled = true; },
    });
    const oversized = new Request("https://mantu.test/engineering/runner/artifacts/capability", {
      method: "POST",
      headers: {
        authorization: "Bearer " + control,
        "content-type": "application/json",
        "content-length": "4",
      },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const response = await handleEngineeringRunnerCapabilityRequest(oversized, {
      sql: sqlSequence(), uploadHmacSecret: upload, runnerControlSecret: control,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "capability_request_size_mismatch" });
    expect(cancelled).toBe(true);
  });

  it("cancels a capability body that yields a non-byte chunk", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue("not-json-bytes" as unknown as Uint8Array);
      },
      cancel() { cancelled = true; },
    });
    const serialized = JSON.stringify(body);
    const malformed = new Request("https://mantu.test/engineering/runner/artifacts/capability", {
      method: "POST",
      headers: {
        authorization: "Bearer " + control,
        "content-type": "application/json",
        "content-length": String(new TextEncoder().encode(serialized).byteLength),
      },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const response = await handleEngineeringRunnerCapabilityRequest(malformed, {
      sql: sqlSequence(), uploadHmacSecret: upload, runnerControlSecret: control,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "capability_request_size_mismatch" });
    expect(cancelled).toBe(true);
  });

  it("maps a failed request stream to a bounded client error", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("upstream stream failed"));
      },
    });
    const failed = new Request("https://mantu.test/engineering/runner/artifacts/capability", {
      method: "POST",
      headers: {
        authorization: "Bearer " + control,
        "content-type": "application/json",
        "content-length": "4",
      },
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });
    const response = await handleEngineeringRunnerCapabilityRequest(failed, {
      sql: sqlSequence(), uploadHmacSecret: upload, runnerControlSecret: control,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "capability_request_body_invalid" });
  });

});
