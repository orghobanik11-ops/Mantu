import { MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES } from "./engineering-runner-artifact.js";

type EngineeringR2ObjectBody = {
  body: ReadableStream<Uint8Array> | null;
};

export type EngineeringRunnerR2Bucket = {
  get(key: string): Promise<EngineeringR2ObjectBody | null>;
};

function isCanonicalEvidenceKey(key: string): boolean {
  return key.startsWith("runner-evidence/")
    && /^runner-evidence\/[A-Za-z0-9/._-]{16,480}$/.test(key)
    && !key.includes("..")
    && !key.split("/").some((segment) => segment === "." || segment === "");
}

/**
 * Worker-side, read-only R2 adapter. It accepts only canonical evidence keys
 * and enforces the byte ceiling while streaming, before allocating the full
 * object. Keep the bucket binding and its credentials out of the runner.
 */
export function createEngineeringRunnerR2ObjectStore(
  bucket: EngineeringRunnerR2Bucket,
) {
  return {
    async readObject(objectKey: string, maxBytes: number): Promise<Uint8Array | null> {
      if (!isCanonicalEvidenceKey(objectKey)) {
        throw new Error("engineering_runner_r2_object_key_invalid");
      }
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1
        || maxBytes > MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES) {
        throw new Error("engineering_runner_r2_limit_invalid");
      }

      const object = await bucket.get(objectKey);
      if (!object) return null;
      if (!object.body) throw new Error("engineering_runner_r2_body_missing");

      const reader = object.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      let cancelled = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!(value instanceof Uint8Array)) {
            throw new Error("engineering_runner_r2_chunk_invalid");
          }
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            cancelled = true;
            try {
              await reader.cancel("engineering_runner_r2_object_too_large");
            } catch {
              // Preserve the size-limit violation if stream cancellation fails.
            }
            throw new Error("engineering_runner_r2_object_too_large");
          }
          if (value.byteLength > 0) chunks.push(value);
        }
      } catch (error) {
        // Stop the underlying object stream on malformed chunks or read errors;
        // never leave an untrusted object body consuming resources in the Worker.
        if (!cancelled) {
          try {
            cancelled = true;
            await reader.cancel("engineering_runner_r2_object_read_failed");
          } catch {
            // Preserve the original read/validation failure.
          }
        }
        throw error;
      } finally {
        reader.releaseLock();
      }

      if (totalBytes === 0) return new Uint8Array();
      const result = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        result.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return result;
    },
  };
}
