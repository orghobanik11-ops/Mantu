import type { EngineeringIndependentReview } from "./engineering-review-gate.js";
import type { ClaimedEngineeringTask, LearningSql } from "./engineering-worker.js";

export type PersistEngineeringReviewResult = { recorded: boolean; reviewId: string | null };

/**
 * Persists a reviewer result only when its provider usage is already durable
 * and the caller still owns the unexpired task lease. Exact retries are
 * idempotent; conflicting retries fail closed.
 */
export async function persistEngineeringReview(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
  baseHeadSha: string,
  review: EngineeringIndependentReview,
): Promise<PersistEngineeringReviewResult> {
  if (!/^[a-f0-9]{40}$/i.test(baseHeadSha)) throw new Error("engineering_review_base_head_invalid");
  if (!/^[a-f0-9]{64}$/i.test(review.patchSha256)) throw new Error("engineering_review_patch_digest_invalid");
  if (!["gemini", "xai", "openrouter"].includes(review.provider)) throw new Error("engineering_review_provider_invalid");
  if (!review.reviewerId.trim() || review.reviewerId.length > 128
    || /[\u0000-\u001f\u007f]/.test(review.reviewerId)
    || !review.modelId.trim() || review.modelId.length > 160
    || /[\u0000-\u001f\u007f]/.test(review.modelId)
    || typeof review.requestId !== "string" || !review.requestId.trim() || review.requestId.length > 200
    || /[\u0000-\u001f\u007f]/.test(review.requestId)) {
    throw new Error("engineering_review_identity_invalid");
  }
  if ((review.verdict !== "approve" && review.verdict !== "revise" && review.verdict !== "block")
    || typeof review.acceptanceCriteriaCovered !== "boolean"
    || !Array.isArray(review.testEvidence) || review.testEvidence.length === 0 || review.testEvidence.length > 50
    || !review.testEvidence.every((item) => item && typeof item.runId === "string"
      && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(item.runId)
      && typeof item.command === "string" && !!item.command.trim() && item.command.length <= 500
      && !/[\u0000-\u001f\u007f]/.test(item.command) && item.exitCode === 0
      && /^[a-f0-9]{64}$/i.test(item.evidenceSha256))
    || !Array.isArray(review.findings) || review.findings.length > 50
    || !review.findings.every((item) => item && ["info", "low", "major", "critical"].includes(item.severity)
      && typeof item.resolved === "boolean" && typeof item.summary === "string"
      && !!item.summary.trim() && item.summary.length <= 1000
      && !/[\u0000-\u001f\u007f]/.test(item.summary))
    || !Array.isArray(review.unsupportedClaims) || review.unsupportedClaims.length > 50
    || !review.unsupportedClaims.every((claim) => typeof claim === "string"
      && !!claim.trim() && claim.length <= 500 && !/[\u0000-\u001f\u007f]/.test(claim))) {
    throw new Error("engineering_review_payload_invalid");
  }
  const payload = {
    verdict: review.verdict,
    acceptanceCriteriaCovered: review.acceptanceCriteriaCovered,
    findings: review.findings,
    unsupportedClaims: review.unsupportedClaims,
    testEvidence: review.testEvidence,
  };
  const serialized = JSON.stringify(payload);
  if (serialized.length > 30_000) throw new Error("engineering_review_payload_too_large");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
  const responseSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const findings = JSON.stringify(review.findings);
  const claims = JSON.stringify(review.unsupportedClaims);
  const evidence = JSON.stringify(review.testEvidence);

  const rows = await sql`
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
    ),
    metered as (
      select u.run_id, u.owner_user_id, u.task_id
      from learning.engineering_provider_usage u
      inner join live_lease l on l.run_id = u.run_id
        and l.owner_user_id = u.owner_user_id and l.id = u.task_id
      where u.provider = ${review.provider} and u.model_id = ${review.modelId}
        and u.request_id = ${review.requestId}
    ),
    inserted as (
      insert into learning.engineering_reviews (
        owner_user_id, run_id, task_id, provider, model_id, request_id,
        reviewer_id, base_head_sha, patch_sha256, verdict,
        acceptance_criteria_covered, findings, unsupported_claims,
        test_evidence, response_sha256
      )
      select l.owner_user_id, l.run_id, l.id, ${review.provider}, ${review.modelId},
        ${review.requestId}, ${review.reviewerId}, ${baseHeadSha.toLowerCase()},
        ${review.patchSha256.toLowerCase()}, ${review.verdict},
        ${review.acceptanceCriteriaCovered}, ${findings}::jsonb,
        ${claims}::jsonb, ${evidence}::jsonb, ${responseSha256}
      from live_lease l
      inner join metered m on m.run_id = l.run_id and m.owner_user_id = l.owner_user_id and m.task_id = l.id
      on conflict do nothing
      returning id
    ),
    exact_retry as (
      select r.id
      from live_lease l
      inner join learning.engineering_reviews r
        on r.task_id = l.id and r.run_id = l.run_id and r.owner_user_id = l.owner_user_id
      inner join metered m on m.run_id = r.run_id and m.task_id = r.task_id
      where r.provider = ${review.provider} and r.model_id = ${review.modelId}
        and r.request_id = ${review.requestId} and r.reviewer_id = ${review.reviewerId}
        and r.base_head_sha = ${baseHeadSha.toLowerCase()}
        and r.patch_sha256 = ${review.patchSha256.toLowerCase()}
        and r.response_sha256 = ${responseSha256}
    )
    select id, true as recorded from inserted
    union all
    select id, true as recorded from exact_retry
    limit 1
  `;
  if (!rows.length) return { recorded: false, reviewId: null };
  return { recorded: rows[0].recorded === true, reviewId: String(rows[0].id) };
}


/** Loads only the two durable review records for this exact task/base/patch under its live lease. */
export async function loadEngineeringReviewsForCommit(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
  baseHeadSha: string,
  patchSha256: string,
): Promise<EngineeringIndependentReview[]> {
  if (!/^[a-f0-9]{40}$/i.test(baseHeadSha)
    || !/^[a-f0-9]{64}$/i.test(patchSha256)) {
    throw new Error("engineering_review_commit_context_invalid");
  }
  const rows = await sql`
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
    select
      r.reviewer_id as "reviewerId",
      r.provider,
      r.model_id as "modelId",
      r.request_id as "requestId",
      r.verdict,
      r.acceptance_criteria_covered as "acceptanceCriteriaCovered",
      r.patch_sha256 as "patchSha256",
      r.test_evidence as "testEvidence",
      r.findings,
      r.unsupported_claims as "unsupportedClaims"
    from live_lease l
    inner join learning.engineering_reviews r
      on r.task_id = l.id and r.run_id = l.run_id and r.owner_user_id = l.owner_user_id
    where r.base_head_sha = ${baseHeadSha.toLowerCase()}
      and r.patch_sha256 = ${patchSha256.toLowerCase()}
    order by r.provider, r.reviewer_id
    limit 3
  `;
  if (rows.length !== 2) throw new Error("engineering_durable_independent_reviews_missing");
  return rows as unknown as EngineeringIndependentReview[];
}
