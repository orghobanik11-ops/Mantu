import type { ClaimedEngineeringTask, LearningSql } from "./engineering-worker.js";
import { reserveEngineeringRunnerArtifact } from "./engineering-runner-artifact-manifest.js";
import type { EngineeringRunnerUploadClaims } from "./engineering-runner-upload-auth.js";

const TOKEN_LIFETIME_SECONDS = 5 * 60;

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

/**
 * Reserve an artifact under the task's current lease, then mint a narrowly
 * scoped upload capability. The secret must be a Worker-only secret; never
 * pass it to the isolated runner or persist it in the database.
 */
export async function issueEngineeringRunnerUploadToken(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
  input: Pick<EngineeringRunnerUploadClaims, "attestationId" | "objectKey" | "sha256" | "sizeBytes">,
  secret: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ token: string; expiresAt: number; objectKey: string } | null> {
  if (!secret || secret.length < 32 || !Number.isSafeInteger(nowSeconds)) return null;
  const reservation = await reserveEngineeringRunnerArtifact(
    sql, task, input.attestationId, input.objectKey, input.sha256, input.sizeBytes,
  );
  if (!reservation.reserved || reservation.status !== "pending"
    || reservation.objectKey !== input.objectKey) return null;

  const claims: EngineeringRunnerUploadClaims = {
    v: 1,
    runId: task.run_id,
    taskId: task.task_id,
    ownerUserId: task.owner_user_id,
    leaseToken: task.lease_token,
    attestationId: input.attestationId,
    objectKey: reservation.objectKey,
    sha256: input.sha256.toLowerCase(),
    sizeBytes: input.sizeBytes,
    exp: nowSeconds + TOKEN_LIFETIME_SECONDS,
  };
  const payload = base64Url(new TextEncoder().encode(JSON.stringify(claims)));
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(payload),
  ));
  return { token: payload + "." + base64Url(signature), expiresAt: claims.exp, objectKey: reservation.objectKey };
}
