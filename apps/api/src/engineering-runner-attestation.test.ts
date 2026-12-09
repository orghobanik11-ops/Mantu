import { describe, expect, it } from "vitest";
import {
  verifyEngineeringRunnerAttestation,
  type EngineeringRunnerAttestationPayload,
} from "./engineering-runner-attestation.js";

const expected = {
  runId: "22222222-2222-4222-8222-222222222222",
  taskId: "33333333-3333-4333-8333-333333333333",
  ownerUserId: "11111111-1111-4111-8111-111111111111",
  baseHeadSha: "a".repeat(40),
  patchSha256: "b".repeat(64),
};
const now = Date.parse("2026-12-03T12:00:00.000Z");

function toBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
}

async function signedAttestation(overrides: Partial<EngineeringRunnerAttestationPayload> = {}) {
  const pair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const payload: EngineeringRunnerAttestationPayload = {
    version: 1,
    attestationId: "44444444-4444-4444-8444-444444444444",
    ...expected,
    command: "npm test",
    exitCode: 0,
    evidenceSha256: "c".repeat(64),
    issuedAt: "2026-12-03T11:59:00.000Z",
    expiresAt: "2026-12-03T12:09:00.000Z",
    ...overrides,
  };
  const signature = await crypto.subtle.sign(
    "Ed25519",
    pair.privateKey,
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  return {
    publicKey: toBase64(publicKey),
    value: { payload, signature: toBase64(new Uint8Array(signature)) },
  };
}

describe("Ed25519 engineering runner attestation", () => {
  it("accepts a valid signature bound to the expected task, owner, base, and patch", async () => {
    const fixture = await signedAttestation();
    await expect(verifyEngineeringRunnerAttestation(
      fixture.value, expected, fixture.publicKey, now,
    )).resolves.toEqual({
      attestationId: "44444444-4444-4444-8444-444444444444",
      runId: expected.runId,
      taskId: expected.taskId,
      ownerUserId: expected.ownerUserId,
      baseHeadSha: expected.baseHeadSha,
      patchSha256: expected.patchSha256,
      command: "npm test",
      exitCode: 0,
      evidenceSha256: "c".repeat(64),
      issuedAt: "2026-12-03T11:59:00.000Z",
      expiresAt: "2026-12-03T12:09:00.000Z",
    });
  });

  it("rejects a valid signature replayed against another task context", async () => {
    const fixture = await signedAttestation();
    await expect(verifyEngineeringRunnerAttestation(
      fixture.value, { ...expected, taskId: "55555555-5555-4555-8555-555555555555" },
      fixture.publicKey, now,
    )).rejects.toThrow("engineering_runner_attestation_context_mismatch");
  });

  it("rejects altered payloads and signatures", async () => {
    const fixture = await signedAttestation();
    const altered = {
      ...fixture.value,
      payload: { ...fixture.value.payload, evidenceSha256: "d".repeat(64) },
    };
    await expect(verifyEngineeringRunnerAttestation(
      altered, expected, fixture.publicKey, now,
    )).rejects.toThrow("engineering_runner_attestation_signature_invalid");
  });

  it("rejects expired, overlong, and failed-run attestations", async () => {
    const expired = await signedAttestation({
      issuedAt: "2026-12-03T11:00:00.000Z",
      expiresAt: "2026-12-03T11:10:00.000Z",
    });
    await expect(verifyEngineeringRunnerAttestation(
      expired.value, expected, expired.publicKey, now,
    )).rejects.toThrow("engineering_runner_attestation_expired_or_invalid_time");

    const justExpired = await signedAttestation({
      issuedAt: "2026-12-03T11:50:00.000Z",
      expiresAt: "2026-12-03T11:59:59.999Z",
    });
    await expect(verifyEngineeringRunnerAttestation(
      justExpired.value, expected, justExpired.publicKey, now,
    )).rejects.toThrow("engineering_runner_attestation_expired_or_invalid_time");

    const expiresExactlyNow = await signedAttestation({
      issuedAt: "2026-12-03T11:50:00.000Z",
      expiresAt: "2026-12-03T12:00:00.000Z",
    });
    await expect(verifyEngineeringRunnerAttestation(
      expiresExactlyNow.value, expected, expiresExactlyNow.publicKey, now,
    )).rejects.toThrow("engineering_runner_attestation_expired_or_invalid_time");

    const overlong = await signedAttestation({
      issuedAt: "2026-12-03T11:40:00.000Z",
      expiresAt: "2026-12-03T12:00:00.000Z",
    });
    await expect(verifyEngineeringRunnerAttestation(
      overlong.value, expected, overlong.publicKey, now,
    )).rejects.toThrow("engineering_runner_attestation_expired_or_invalid_time");

    const failed = await signedAttestation({ exitCode: 1 as unknown as 0 });
    await expect(verifyEngineeringRunnerAttestation(
      failed.value, expected, failed.publicKey, now,
    )).rejects.toThrow("engineering_runner_attestation_payload_invalid");
  });

  it("rejects arbitrary commands even when signed by the trusted runner key", async () => {
    const fixture = await signedAttestation({ command: "true" });
    await expect(verifyEngineeringRunnerAttestation(
      fixture.value, expected, fixture.publicKey, now,
    )).rejects.toThrow("engineering_runner_command_not_allowed");
  });

  it("rejects caller-supplied extra payload fields and malformed trust keys", async () => {
    const fixture = await signedAttestation();
    const extended = {
      ...fixture.value,
      payload: { ...fixture.value.payload, trusted: true },
    };
    await expect(verifyEngineeringRunnerAttestation(
      extended, expected, fixture.publicKey, now,
    )).rejects.toThrow("engineering_runner_attestation_payload_invalid");
    await expect(verifyEngineeringRunnerAttestation(
      fixture.value, expected, "not-a-key", now,
    )).rejects.toThrow("engineering_runner_trust_key_invalid");
  });
});
