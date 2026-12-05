import { describe, expect, it } from "vitest";
import { verifyEngineeringRunnerUploadToken } from "./engineering-runner-upload-auth.js";

const secret = "test-only-worker-secret-that-is-at-least-32-bytes";
const claims = {
  v: 1,
  runId: "11111111-1111-4111-8111-111111111111",
  taskId: "22222222-2222-4222-8222-222222222222",
  ownerUserId: "33333333-3333-4333-8333-333333333333",
  leaseToken: "44444444-4444-4444-8444-444444444444",
  attestationId: "55555555-5555-4555-8555-555555555555",
  objectKey: "runner-evidence/attestation-555555555555/evidence.json",
  sha256: "a".repeat(64),
  sizeBytes: 128,
  exp: 1_900_000_100,
};

function b64url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\\+/g, "-").replace(/\\//g, "_");
}
async function sign(value: unknown, signingSecret = secret) {
  const payload = b64url(new TextEncoder().encode(JSON.stringify(value)));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(signingSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)));
  return payload + "." + b64url(signature);
}

describe("Engineering runner upload capability verification", () => {
  it("accepts a valid signed token with narrowly scoped claims", async () => {
    const token = await sign(claims);
    await expect(verifyEngineeringRunnerUploadToken(token, secret, 1_900_000_000))
      .resolves.toEqual(claims);
  });

  it("rejects tampering, a wrong secret, and malformed tokens", async () => {
    const token = await sign(claims);
    const [payload, signature] = token.split(".");
    await expect(verifyEngineeringRunnerUploadToken(payload + "." + b64url(new Uint8Array(32).fill(1)), secret, 1_900_000_000))
      .resolves.toBeNull();
    await expect(verifyEngineeringRunnerUploadToken(token, "different-secret-that-is-at-least-32-bytes", 1_900_000_000))
      .resolves.toBeNull();
    await expect(verifyEngineeringRunnerUploadToken("not-a-token", secret, 1_900_000_000))
      .resolves.toBeNull();
    expect(signature).toBeTruthy();
  });

  it("rejects expired, overlong, oversized, and traversal capabilities", async () => {
    for (const invalid of [
      { ...claims, exp: 1_899_999_000 },
      { ...claims, exp: 1_900_001_000 },
      { ...claims, sizeBytes: 10 * 1024 * 1024 + 1 },
      { ...claims, objectKey: "runner-evidence/../secret-object-key" },
    ]) {
      const token = await sign(invalid);
      await expect(verifyEngineeringRunnerUploadToken(token, secret, 1_900_000_000))
        .resolves.toBeNull();
    }
  });

  it("rejects unknown claim fields and missing worker secret", async () => {
    const token = await sign({ ...claims, role: "admin" });
    await expect(verifyEngineeringRunnerUploadToken(token, secret, 1_900_000_000))
      .resolves.toBeNull();
    await expect(verifyEngineeringRunnerUploadToken(token, undefined, 1_900_000_000))
      .resolves.toBeNull();
  });
});
