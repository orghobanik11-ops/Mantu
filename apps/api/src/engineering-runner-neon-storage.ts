import type { EngineeringRunnerR2WritableBucket } from "./engineering-runner-r2-upload.js";

const MAX_BYTES = 10 * 1024 * 1024;

function validKey(key: string): boolean {
  return typeof key === "string"
    && (key.startsWith("runner-evidence/") || key.startsWith("runner-patches/"))
    && /^runner-(?:evidence|patches)\/[A-Za-z0-9/._-]{16,480}$/.test(key)
    && !key.includes("..")
    && !key.split("/").some((segment) => segment === "." || segment === "");
}

export function createEngineeringRunnerNeonBucket(input: {
  functionUrl: string;
  serviceToken: string;
  fetcher?: typeof fetch;
}): EngineeringRunnerR2WritableBucket & {
  get(key: string): Promise<{ body: ReadableStream<Uint8Array> | null } | null>;
} {
  const base = new URL(input.functionUrl);
  if (base.protocol !== "https:" || !input.serviceToken || input.serviceToken.length < 32) {
    throw new Error("engineering_runner_neon_storage_configuration_invalid");
  }
  const fetcher = input.fetcher ?? fetch;
  const endpoint = new URL("/internal/engineering/runner-objects", base);

  return {
    async put(key, value, options) {
      if (!validKey(key)) throw new Error("engineering_runner_neon_object_key_invalid");
      if (!(value instanceof Uint8Array) || value.byteLength < 1 || value.byteLength > MAX_BYTES) {
        throw new Error("engineering_runner_neon_object_size_invalid");
      }
      if (options?.onlyIf?.etagDoesNotMatch !== "*") {
        throw new Error("engineering_runner_neon_immutable_create_required");
      }
      const ownedBytes = new Uint8Array(value.byteLength);
      ownedBytes.set(value);
      const digest = await crypto.subtle.digest("SHA-256", ownedBytes.buffer);
      const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const response = await fetcher(endpoint, {
        method: "PUT",
        headers: {
          authorization: "Bearer " + input.serviceToken,
          "content-type": options.httpMetadata?.contentType ?? "application/octet-stream",
          "x-evidence-size-bytes": String(value.byteLength),
          "x-object-key": key,
          "x-content-sha256": sha256,
        },
        body: ownedBytes.buffer,
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 409) return null;
      if (!response.ok) throw new Error("engineering_runner_neon_object_put_failed");
      const etag = response.headers.get("etag") ?? response.headers.get("x-content-sha256") ?? sha256;
      return { etag };
    },
    async get(key) {
      if (!validKey(key)) throw new Error("engineering_runner_neon_object_key_invalid");
      const response = await fetcher(endpoint, {
        method: "GET",
        headers: {
          authorization: "Bearer " + input.serviceToken,
          "x-object-key": key,
        },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("engineering_runner_neon_object_get_failed");
      if (!response.body) throw new Error("engineering_runner_neon_object_body_missing");
      return { body: response.body };
    },
  };
}
