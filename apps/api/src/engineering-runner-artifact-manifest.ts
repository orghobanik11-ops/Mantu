import type { ClaimedEngineeringTask, LearningSql } from "./engineering-worker.js";
import type { EngineeringRunnerArtifactReadRequest, EngineeringRunnerArtifactReader } from "./engineering-runner-artifact.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/i;
const MAX_BYTES = 10 * 1024 * 1024;

export type EngineeringRunnerArtifactReservation = {
  reserved: boolean;
  objectKey: string | null;
  status: "pending" | "ready" | null;
};

/**
 * Reserves the canonical object key before upload. A conflicting retry may
 * reuse the existing key only when the signed digest and byte length match.
 */
export async function reserveEngineeringRunnerArtifact(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
  attestationId: string,
  objectKey: string,
  sha256: string,
  sizeBytes: number,
): Promise<EngineeringRunnerArtifactReservation> {
  if (!UUID.test(attestationId) || !/^runner-evidence\/[A-Za-z0-9/._-]{16,480}$/.test(objectKey)
    || objectKey.includes("..") || objectKey.split("/").some((segment) => segment === "." || segment === "") || !SHA256.test(sha256)
    || !Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_BYTES) {
    throw new Error("engineering_runner_artifact_manifest_input_invalid");
  }

  const inserted = await sql`
    with locked_task as materialized (
      select t.id, t.run_id, t.owner_user_id
      from learning.engineering_tasks t
      where t.id = ${task.task_id}::uuid and t.run_id = ${task.run_id}::uuid
        and t.owner_user_id = ${task.owner_user_id}::uuid
        and t.lease_token = ${task.lease_token}::uuid
        and t.lease_expires_at > clock_timestamp()
        and t.status in ('claimed','implementing','testing','reviewing')
      for update of t
    ),
    live_lease as materialized (
      select t.id, t.run_id, t.owner_user_id
      from locked_task t
      inner join learning.engineering_runs r
        on r.id = t.run_id and r.owner_user_id = t.owner_user_id
      where r.status in ('queued','running')
      for update of r
    )
    insert into learning.engineering_runner_artifacts (
      owner_user_id, run_id, task_id, attestation_id, object_key, sha256, size_bytes
    )
    select l.owner_user_id, l.run_id, l.id, ${attestationId}::uuid,
      ${objectKey}, ${sha256.toLowerCase()}, ${sizeBytes}
    from live_lease l
    on conflict do nothing
    returning object_key, status
  `;
  if (inserted.length === 1) {
    return { reserved: true, objectKey: String(inserted[0].object_key), status: "pending" };
  }

  const existing = await sql`
    select a.object_key, a.sha256, a.size_bytes, a.status
    from learning.engineering_runner_artifacts a
    join learning.engineering_tasks t
      on t.id = a.task_id and t.run_id = a.run_id and t.owner_user_id = a.owner_user_id
    join learning.engineering_runs r
      on r.id = t.run_id and r.owner_user_id = t.owner_user_id
    where a.run_id = ${task.run_id}::uuid
      and a.task_id = ${task.task_id}::uuid
      and a.owner_user_id = ${task.owner_user_id}::uuid
      and a.attestation_id = ${attestationId}::uuid
      and t.lease_token = ${task.lease_token}::uuid
      and t.lease_expires_at > clock_timestamp()
      and t.status in ('claimed','implementing','testing','reviewing')
      and r.status in ('queued','running')
    limit 1
  `;
  if (existing.length !== 1 || String(existing[0].sha256).toLowerCase() !== sha256.toLowerCase()
    || Number(existing[0].size_bytes) !== sizeBytes
    || (existing[0].status !== "pending" && existing[0].status !== "ready")) {
    return { reserved: false, objectKey: null, status: null };
  }
  return {
    reserved: true,
    objectKey: String(existing[0].object_key),
    status: existing[0].status,
  };
}

/** Finalizes only the state bit; object identity, digest, and size are immutable. */
export async function finalizeEngineeringRunnerArtifact(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
  attestationId: string,
): Promise<boolean> {
  if (!UUID.test(attestationId)) throw new Error("engineering_runner_artifact_attestation_invalid");
  const rows = await sql`
    select learning.finalize_engineering_runner_artifact(
      ${task.run_id}::uuid, ${task.task_id}::uuid, ${task.owner_user_id}::uuid,
      ${attestationId}::uuid, ${task.lease_token}::uuid
    ) as finalized
  `;
  return rows.length === 1 && rows[0].finalized === true;
}

export type EngineeringRunnerArtifactObjectStore = {
  /** Must enforce maxBytes while streaming, before buffering an oversized object. */
  readObject(objectKey: string, maxBytes: number): Promise<Uint8Array | ArrayBuffer | null>;
};

/**
 * Creates a reader that resolves only a ready manifest row for the live task
 * lease, then reads its canonical object key from the private object store.
 */
export function createManifestBackedEngineeringRunnerArtifactReader(
  sql: LearningSql,
  objectStore: EngineeringRunnerArtifactObjectStore,
): EngineeringRunnerArtifactReader {
  return {
    async readArtifact(request: EngineeringRunnerArtifactReadRequest) {
      if (!UUID.test(request.runId) || !UUID.test(request.taskId)
        || !UUID.test(request.ownerUserId) || !UUID.test(request.attestationId)
        || !UUID.test(request.leaseToken) || !SHA256.test(request.expectedSha256)) {
        throw new Error("engineering_runner_artifact_read_context_invalid");
      }
      const rows = await sql`
        select a.object_key, a.sha256, a.size_bytes
        from learning.engineering_runner_artifacts a
        join learning.engineering_tasks t
          on t.id = a.task_id and t.run_id = a.run_id and t.owner_user_id = a.owner_user_id
        join learning.engineering_runs r
          on r.id = t.run_id and r.owner_user_id = t.owner_user_id
        where a.run_id = ${request.runId}::uuid
          and a.task_id = ${request.taskId}::uuid
          and a.owner_user_id = ${request.ownerUserId}::uuid
          and a.attestation_id = ${request.attestationId}::uuid
          and a.status = 'ready'
          and a.size_bytes between 1 and ${MAX_BYTES}
          and t.lease_token = ${request.leaseToken}::uuid
          and t.lease_expires_at > clock_timestamp()
          and t.status in ('claimed','implementing','testing','reviewing')
          and r.status in ('queued','running')
        limit 1
      `;
      if (rows.length !== 1) return null;
      if (String(rows[0].sha256).toLowerCase() !== request.expectedSha256.toLowerCase()) {
        throw new Error("engineering_runner_artifact_manifest_digest_mismatch");
      }
      const expectedSize = Number(rows[0].size_bytes);
      if (!Number.isSafeInteger(expectedSize) || expectedSize < 1 || expectedSize > MAX_BYTES) {
        throw new Error("engineering_runner_artifact_manifest_size_invalid");
      }
      // Enforce the manifest's exact byte ceiling while the object store streams,
      // rather than allowing a larger object to consume the global 10 MiB budget.
      const bytes = await objectStore.readObject(String(rows[0].object_key), expectedSize);
      if (bytes === null) return null;
      if (bytes.byteLength !== expectedSize) {
        throw new Error("engineering_runner_artifact_manifest_size_mismatch");
      }
      return bytes;
    },
  };
}
