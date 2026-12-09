import { describe, expect, it, vi } from "vitest";

async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
import { createEngineeringRunnerNeonBucket } from "./engineering-runner-neon-storage.js";

const key = "runner-evidence/attestation-555555555555/evidence.json";
const bytes = new TextEncoder().encode("immutable evidence");
const token = "test-only-service-token-with-more-than-32-bytes";

describe("Engineering runner Neon object-storage adapter", () => {
  it("sends a digest-bound immutable upload to the private Neon Function", async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Response(null, {
      status: 201,
      headers: { etag: "neon-etag" },
    }));
    const bucket = createEngineeringRunnerNeonBucket({
      functionUrl: "https://files.example.test/",
      serviceToken: token,
      fetcher,
    });
    const result = await bucket.put(key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/octet-stream" },
    });
    expect(result).toEqual({ etag: "neon-etag" });
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toBe("https://files.example.test/internal/engineering/runner-evidence");
    expect(init?.method).toBe("PUT");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + token);
    expect(new Headers(init?.headers).get("x-object-key")).toBe(key);
    expect(new Headers(init?.headers).get("x-content-sha256")).toBe(
      "762eae78c6f230f3e1ebea889e8e57ef06b80a5cf3a062e19a6dd569dbe772f9",
    );
  });

  it("maps an existing immutable object to a conditional-create conflict", async () => {
    const bucket = createEngineeringRunnerNeonBucket({
      functionUrl: "https://files.example.test",
      serviceToken: token,
      fetcher: async () => new Response(null, { status: 409 }),
    });
    await expect(bucket.put(key, bytes, { onlyIf: { etagDoesNotMatch: "*" } })).resolves.toBeNull();
  });

  it("streams reads and maps missing objects to null", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(bytes); controller.close(); },
    });
    const fetcher = vi.fn(async () => new Response(body, { status: 200 }));
    const bucket = createEngineeringRunnerNeonBucket({
      functionUrl: "https://files.example.test",
      serviceToken: token,
      fetcher,
    });
    const object = await bucket.get(key);
    expect(object?.body).toBe(body);
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get("x-object-key")).toBe(key);

    const missing = createEngineeringRunnerNeonBucket({
      functionUrl: "https://files.example.test",
      serviceToken: token,
      fetcher: async () => new Response(null, { status: 404 }),
    });
    await expect(missing.get(key)).resolves.toBeNull();
  });

  it("rejects invalid keys and missing service configuration before network access", async () => {
    const fetcher = vi.fn();
    const bucket = createEngineeringRunnerNeonBucket({
      functionUrl: "https://files.example.test",
      serviceToken: token,
      fetcher,
    });
    await expect(bucket.get("runner-evidence/../private")).rejects.toThrow("object_key_invalid");
    expect(fetcher).not.toHaveBeenCalled();
    expect(() => createEngineeringRunnerNeonBucket({
      functionUrl: "http://files.example.test",
      serviceToken: token,
      fetcher,
    })).toThrow("configuration_invalid");
  });

  it("stores immutable JSON patch objects through the runner object gateway", async () => {
    const bytes = new TextEncoder().encode("{\"patches\":[]}");
    const digest = await sha256Hex(bytes);
    const key = `runner-patches/22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333/${digest}.json`;
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 201, headers: { etag: "patch-etag" } }));
    const bucket = createEngineeringRunnerNeonBucket({
      functionUrl: "https://files.example.test",
      serviceToken: "test-only-internal-service-token-with-32-bytes",
      fetcher,
    });
    const result = await bucket.put(key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json" },
    });
    expect(result).toEqual({ etag: "patch-etag" });
    const [url, init] = fetcher.mock.calls[0];
    expect(String(url)).toBe("https://files.example.test/internal/engineering/runner-objects");
    expect(new Headers(init?.headers).get("content-type")).toBe("application/json");
    expect(new Headers(init?.headers).get("x-object-key")).toBe(key);
  });

});
