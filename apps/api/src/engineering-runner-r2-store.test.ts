import { describe, expect, it, vi } from "vitest";
import { createEngineeringRunnerR2ObjectStore } from "./engineering-runner-r2-store.js";

const key = "runner-evidence/attestation-555555555555/log.txt";

function streamOf(...chunks: Uint8Array[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

describe("Engineering runner R2 object-store adapter", () => {
  it("reads a canonical evidence object and returns its exact bytes", async () => {
    const bucket = { get: vi.fn(async () => ({ body: streamOf(
      new TextEncoder().encode("runner "),
      new TextEncoder().encode("evidence"),
    ) })) };
    const store = createEngineeringRunnerR2ObjectStore(bucket);
    await expect(store.readObject(key, 64))
      .resolves.toEqual(new TextEncoder().encode("runner evidence"));
    expect(bucket.get).toHaveBeenCalledWith(key);
  });

  it("accepts an object whose size is exactly the configured limit", async () => {
    const expected = new Uint8Array([1, 2, 3, 4]);
    const store = createEngineeringRunnerR2ObjectStore({ get: async () => ({ body: streamOf(expected) }) });
    await expect(store.readObject(key, expected.byteLength)).resolves.toEqual(expected);
  });
  it("returns null for a missing object", async () => {
    const store = createEngineeringRunnerR2ObjectStore({ get: async () => null });
    await expect(store.readObject(key, 64)).resolves.toBeNull();
  });

  it("rejects traversal keys and invalid limits before storage access", async () => {
    const bucket = { get: vi.fn(async () => ({ body: streamOf(new Uint8Array([1])) })) };
    const store = createEngineeringRunnerR2ObjectStore(bucket);
    await expect(store.readObject("runner-evidence/../secret", 64))
      .rejects.toThrow("engineering_runner_r2_object_key_invalid");
    await expect(store.readObject(key, 10 * 1024 * 1024 + 1))
      .rejects.toThrow("engineering_runner_r2_limit_invalid");
    expect(bucket.get).not.toHaveBeenCalled();
  });

  it("cancels an oversized stream before buffering the complete object", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(5));
        controller.enqueue(new Uint8Array(5));
      },
      cancel() { cancelled = true; },
    });
    const store = createEngineeringRunnerR2ObjectStore({ get: async () => ({ body }) });
    await expect(store.readObject(key, 8))
      .rejects.toThrow("engineering_runner_r2_object_too_large");
    expect(cancelled).toBe(true);
  });

  it("cancels an object stream that yields a non-byte chunk", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue("not-bytes" as unknown as Uint8Array);
      },
      cancel() { cancelled = true; },
    });
    const store = createEngineeringRunnerR2ObjectStore({ get: async () => ({ body }) });
    await expect(store.readObject(key, 64))
      .rejects.toThrow("engineering_runner_r2_chunk_invalid");
    expect(cancelled).toBe(true);
  });

  it("preserves the size-limit error when stream cancellation itself fails", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(9)); },
      cancel() { throw new Error("cancel transport failed"); },
    });
    const store = createEngineeringRunnerR2ObjectStore({ get: async () => ({ body }) });
    await expect(store.readObject(key, 8)).rejects.toThrow("engineering_runner_r2_object_too_large");
  });

  it("preserves the original object read error when cancellation is unavailable", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error("source stream failed")); },
      cancel() { throw new Error("cancel transport failed"); },
    });
    const store = createEngineeringRunnerR2ObjectStore({ get: async () => ({ body }) });
    await expect(store.readObject(key, 64)).rejects.toThrow("source stream failed");
  });
  it("rejects an object without a readable body", async () => {
    const store = createEngineeringRunnerR2ObjectStore({ get: async () => ({ body: null }) });
    await expect(store.readObject(key, 64))
      .rejects.toThrow("engineering_runner_r2_body_missing");
  });
});
