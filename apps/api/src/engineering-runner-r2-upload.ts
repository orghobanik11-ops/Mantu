import { MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES } from "./engineering-runner-artifact.js";

type EngineeringR2PutResult = { etag?: string } | null;
export type EngineeringRunnerR2WritableBucket = {
  put(
    key: string,
    value: Uint8Array,
    options: { onlyIf: { etagDoesNotMatch: "*" }; httpMetadata?: { contentType: string } },
  ): Promise<EngineeringR2PutResult>;
};

const SHA256 = /^[a-f0-9]{64}$/i;

function isCanonicalEvidenceKey(key: string): boolean {
  return typeof key === "string"
    && key.startsWith("runner-evidence/")
    && /^runner-evidence\/[A-Za-z0-9/._-]{16,480}$/.test(key)
    && !key.includes("..")
    && !key.split("/").some((segment) => segment === "." || segment === "");
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const owned = new Uint8Array(bytes.byteLength);
  owned.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", owned.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Worker-side immutable upload adapter. The runner must not receive the R2
 * binding: it submits bytes to a separately authenticated upload boundary.
 * Conditional create prevents an existing object from being overwritten.
 */
export function createEngineeringRunnerR2UploadStore(
  bucket: EngineeringRunnerR2WritableBucket,
) {
  return {
    async createObject(input: {
      objectKey: string;
      bytes: Uint8Array;
      expectedSha256: string;
      expectedSizeBytes: number;
      contentType?: string;
    }): Promise<{ created: true; etag: string }> {
      if (!isCanonicalEvidenceKey(input.objectKey)) {
        throw new Error("engineering_runner_r2_object_key_invalid");
      }
      if (!(input.bytes instanceof Uint8Array)
        || !Number.isSafeInteger(input.expectedSizeBytes)
        || input.expectedSizeBytes < 1
        || input.expectedSizeBytes > MAX_ENGINEERING_RUNNER_ARTIFACT_BYTES
        || input.bytes.byteLength !== input.expectedSizeBytes) {
        throw new Error("engineering_runner_r2_size_invalid");
      }
      if (!SHA256.test(input.expectedSha256)) {
        throw new Error("engineering_runner_r2_digest_invalid");
      }
      const actualDigest = await sha256Hex(input.bytes);
      if (actualDigest !== input.expectedSha256.toLowerCase()) {
        throw new Error("engineering_runner_r2_digest_mismatch");
      }

      const bytes = new Uint8Array(input.bytes.byteLength);
      bytes.set(input.bytes);
      const result = await bucket.put(input.objectKey, bytes, {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: {
          contentType: input.contentType && /^[\w.+-]+\/[\w.+-]+$/.test(input.contentType)
            ? input.contentType : "application/octet-stream",
        },
      });
      if (!result) throw new Error("engineering_runner_r2_object_already_exists");
      if (typeof result.etag !== "string" || result.etag.length === 0) {
        throw new Error("engineering_runner_r2_etag_missing");
      }
      return { created: true, etag: result.etag };
    },
  };
}
