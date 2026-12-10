import { describe, expect, it } from "vitest";
import { signEngineeringRunnerAttestation } from "./engineering-runner-attestation-sign.js";
import { verifyEngineeringRunnerAttestation, type EngineeringRunnerAttestationPayload } from "./engineering-runner-attestation.js";

const payload: EngineeringRunnerAttestationPayload = {
  version: 1,
  attestationId: "11111111-1111-4111-8111-111111111111",
  runId: "22222222-2222-4222-8222-222222222222",
  taskId: "33333333-3333-4333-8333-333333333333",
  ownerUserId: "44444444-4444-4444-8444-444444444444",
  baseHeadSha: "a".repeat(40),
  patchSha256: "b".repeat(64),
  command: "npm test",
  exitCode: 0,
  evidenceSha256: "c".repeat(64),
  issuedAt: "2026-12-09T12:00:00.000Z",
  expiresAt: "2026-12-09T12:10:00.000Z",
};

async function keys() {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const privateDer = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const publicRaw = await crypto.subtle.exportKey("raw", pair.publicKey);
  return {
    privateKey: Buffer.from(privateDer).toString("base64"),
    publicKey: Buffer.from(publicRaw).toString("base64"),
  };
}

describe("Worker-side engineering runner attestation signer", () => {
  it("signs the canonical payload and verifies against the matching public key", async () => {
    const keyPair = await keys();
    const signed = await signEngineeringRunnerAttestation(payload, keyPair.privateKey, Date.parse(payload.issuedAt) + 1);
    const verified = await verifyEngineeringRunnerAttestation(signed, {
      runId: payload.runId,
      taskId: payload.taskId,
      ownerUserId: payload.ownerUserId,
      baseHeadSha: payload.baseHeadSha,
      patchSha256: payload.patchSha256,
    }, keyPair.publicKey, Date.parse(payload.issuedAt) + 1);
    expect(verified.evidenceSha256).toBe(payload.evidenceSha256);
    expect(verified.command).toBe("npm test");
  });

  it("rejects tampered payloads and malformed signing keys", async () => {
    const keyPair = await keys();
    const signed = await signEngineeringRunnerAttestation(payload, keyPair.privateKey, Date.parse(payload.issuedAt) + 1);
    const tampered = { ...signed, payload: { ...signed.payload, evidenceSha256: "d".repeat(64) } };
    await expect(verifyEngineeringRunnerAttestation(tampered, {
      runId: payload.runId,
      taskId: payload.taskId,
      ownerUserId: payload.ownerUserId,
      baseHeadSha: payload.baseHeadSha,
      patchSha256: payload.patchSha256,
    }, keyPair.publicKey, Date.parse(payload.issuedAt) + 1)).rejects.toThrow("signature_invalid");
    await expect(signEngineeringRunnerAttestation(payload, "not-base64!")).rejects.toThrow("signing_key_invalid");
  });

  it("rejects invalid evidence command and expiry windows before signing", async () => {
    const keyPair = await keys();
    await expect(signEngineeringRunnerAttestation({ ...payload, command: "echo unsafe" }, keyPair.privateKey, Date.parse(payload.issuedAt) + 1))
      .rejects.toThrow("attestation_payload_invalid");
    await expect(signEngineeringRunnerAttestation({
      ...payload,
      expiresAt: "2026-12-09T12:30:00.000Z",
    }, keyPair.privateKey, Date.parse(payload.issuedAt) + 1)).rejects.toThrow("attestation_time_invalid");
  });
});
