import type { ClaimedEngineeringTask, LearningSql } from "./engineering-worker.js";
import { validateEngineeringPatchSet, type EngineeringPatch } from "./engineering-patch-policy.js";
import { computeEngineeringPatchSha256 } from "./engineering-review-gate.js";

export const MAX_ENGINEERING_RUNNER_PATCH_BYTES = 512 * 1024;

export type EngineeringRunnerObjectStore = {
  put(
    key: string,
    value: Uint8Array,
    options: { onlyIf: { etagDoesNotMatch: "*" }; httpMetadata: { contentType: string } },
  ): Promise<{ etag?: string } | null>;
  get(key: string): Promise<{ body: ReadableStream<Uint8Array> | null } | null>;
};

export type EngineeringRunnerPatchCheckpoint = {
  baseHeadSha: string;
  patchSha256: string;
  patchObjectSha256: string;
  patchObjectKey: string;
  patchCount: number;
  changedFiles: string[];
  createdAt: string;
};

const SHA40 = /^[a-f0-9]{40}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const owned = new Uint8Array(bytes.byteLength);
  owned.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", owned.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function readBoundedObject(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error("engineering_runner_patch_object_invalid");
      total += value.byteLength;
      if (total > MAX_ENGINEERING_RUNNER_PATCH_BYTES) {
        await reader.cancel("engineering_runner_patch_too_large").catch(() => undefined);
        throw new Error("engineering_runner_patch_too_large");
      }
      if (value.byteLength) chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export function validateEngineeringRunnerPatchCheckpoint(value: unknown): EngineeringRunnerPatchCheckpoint {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("engineering_runner_patch_checkpoint_invalid");
  }
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.baseHeadSha !== "string" || !SHA40.test(candidate.baseHeadSha)
    || typeof candidate.patchSha256 !== "string" || !SHA256.test(candidate.patchSha256)
    || typeof candidate.patchObjectSha256 !== "string" || !SHA256.test(candidate.patchObjectSha256)
    || typeof candidate.patchObjectKey !== "string"
    || !/^runner-patches\/[A-Za-z0-9/._-]{16,480}$/.test(candidate.patchObjectKey)
    || candidate.patchObjectKey.includes("..")
    || candidate.patchObjectKey.split("/").some((segment) => segment === "." || segment === "")
    || !Number.isSafeInteger(candidate.patchCount) || Number(candidate.patchCount) < 1 || Number(candidate.patchCount) > 20
    || !Array.isArray(candidate.changedFiles) || candidate.changedFiles.length !== candidate.patchCount
    || candidate.changedFiles.some((file) => typeof file !== "string" || file.length < 1 || file.length > 400)
    || typeof candidate.createdAt !== "string" || !Number.isFinite(Date.parse(candidate.createdAt))) {
    throw new Error("engineering_runner_patch_checkpoint_invalid");
  }
  return {
    baseHeadSha: candidate.baseHeadSha.toLowerCase(),
    patchSha256: candidate.patchSha256.toLowerCase(),
    patchObjectSha256: candidate.patchObjectSha256.toLowerCase(),
    patchObjectKey: candidate.patchObjectKey,
    patchCount: Number(candidate.patchCount),
    changedFiles: candidate.changedFiles as string[],
    createdAt: candidate.createdAt,
  };
}

export async function persistEngineeringRunnerPatchCheckpoint(
  sql: LearningSql,
  task: ClaimedEngineeringTask,
  baseHeadSha: string,
  patches: unknown,
  bucket: EngineeringRunnerObjectStore,
  nowMs = Date.now(),
): Promise<EngineeringRunnerPatchCheckpoint> {
  if (!task || !UUID.test(task.task_id) || !UUID.test(task.run_id)
    || !UUID.test(task.owner_user_id) || !UUID.test(task.lease_token)
    || !SHA40.test(baseHeadSha) || !Number.isFinite(nowMs)) {
    throw new Error("engineering_runner_patch_identity_invalid");
  }
  const validated = validateEngineeringPatchSet(patches) as EngineeringPatch[];
  const bytes = new TextEncoder().encode(JSON.stringify(validated));
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_ENGINEERING_RUNNER_PATCH_BYTES) {
    throw new Error("engineering_runner_patch_too_large");
  }
  const patchObjectSha256 = await sha256Hex(bytes);
  const patchSha256 = await computeEngineeringPatchSha256(validated, baseHeadSha);
  const patchObjectKey = `runner-patches/${task.run_id}/${task.task_id}/${patchObjectSha256}.json`;
  const checkpoint: EngineeringRunnerPatchCheckpoint = {
    baseHeadSha: baseHeadSha.toLowerCase(),
    patchSha256,
    patchObjectSha256,
    patchObjectKey,
    patchCount: validated.length,
    changedFiles: validated.map((patch) => patch.path),
    createdAt: new Date(nowMs).toISOString(),
  };

  const stored = await bucket.put(patchObjectKey, bytes, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "application/json" },
  });
  if (stored === null) {
    const existing = await readEngineeringRunnerPatch(bucket, checkpoint);
    if (await sha256Hex(existing.bytes) !== patchObjectSha256) {
      throw new Error("engineering_runner_patch_object_conflict");
    }
  }

  const rows = await sql`
    UPDATE learning.engineering_tasks
    SET checkpoint = jsonb_set(COALESCE(checkpoint, '{}'::jsonb), '{runnerPatch}', ${JSON.stringify(checkpoint)}::jsonb, true),
        updated_at = now()
    WHERE id = ${task.task_id}
      AND run_id = ${task.run_id}
      AND owner_user_id = ${task.owner_user_id}
      AND lease_token = ${task.lease_token}
      AND lease_expires_at > now()
      AND status IN ('implementing', 'testing')
      AND EXISTS (
        SELECT 1 FROM learning.engineering_runs r
        WHERE r.id = ${task.run_id}
          AND r.owner_user_id = ${task.owner_user_id}
          AND r.status = 'running'
      )
    RETURNING id
  `;
  if (!rows.length) throw new Error("engineering_runner_patch_checkpoint_lease_invalid");
  return checkpoint;
}

export async function readEngineeringRunnerPatch(
  bucket: EngineeringRunnerObjectStore,
  value: unknown,
): Promise<{ checkpoint: EngineeringRunnerPatchCheckpoint; patches: EngineeringPatch[]; bytes: Uint8Array }> {
  const checkpoint = validateEngineeringRunnerPatchCheckpoint(value);
  const object = await bucket.get(checkpoint.patchObjectKey);
  if (!object?.body) throw new Error("engineering_runner_patch_object_missing");
  const bytes = await readBoundedObject(object.body);
  const objectDigest = await sha256Hex(bytes);
  if (objectDigest !== checkpoint.patchObjectSha256) throw new Error("engineering_runner_patch_object_digest_mismatch");
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("engineering_runner_patch_json_invalid");
  }
  const patches = validateEngineeringPatchSet(parsed) as EngineeringPatch[];
  if (patches.length !== checkpoint.patchCount
    || patches.some((patch, index) => patch.path !== checkpoint.changedFiles[index])) {
    throw new Error("engineering_runner_patch_manifest_mismatch");
  }
  const canonicalPatchSha256 = await computeEngineeringPatchSha256(patches, checkpoint.baseHeadSha);
  if (canonicalPatchSha256 !== checkpoint.patchSha256) {
    throw new Error("engineering_runner_patch_canonical_digest_mismatch");
  }
  return { checkpoint, patches, bytes };
}


/** Loads the immutable patch checkpoint only for the current live implementation lease. */
export async function loadEngineeringRunnerPatchCheckpoint(
  sql: LearningSql,
  task: ClaimedEngineeringTask,
): Promise<EngineeringRunnerPatchCheckpoint> {
  if (!task || !UUID.test(task.task_id) || !UUID.test(task.run_id)
    || !UUID.test(task.owner_user_id) || !UUID.test(task.lease_token)) {
    throw new Error("engineering_runner_patch_identity_invalid");
  }
  const rows = await sql`
    SELECT t.checkpoint->'runnerPatch' AS runner_patch
    FROM learning.engineering_tasks t
    INNER JOIN learning.engineering_runs r
      ON r.id = t.run_id AND r.owner_user_id = t.owner_user_id
    WHERE t.id = ${task.task_id}::uuid
      AND t.run_id = ${task.run_id}::uuid
      AND t.owner_user_id = ${task.owner_user_id}::uuid
      AND t.lease_token = ${task.lease_token}::uuid
      AND t.lease_expires_at > clock_timestamp()
      AND t.status IN ('implementing', 'testing', 'reviewing')
      AND r.status = 'running'
    LIMIT 1
  `;
  if (rows.length !== 1 || !rows[0].runner_patch) {
    throw new Error("engineering_runner_patch_checkpoint_not_found");
  }
  return validateEngineeringRunnerPatchCheckpoint(rows[0].runner_patch);
}
