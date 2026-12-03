import { chat, type RouterEnv } from "@mantu/ai-router";
import type { EngineeringReviewEvidence } from "./engineering-review-gate.js";
import { requestEngineeringIndependentReviews } from "./engineering-review-provider.js";
import { persistEngineeringReview } from "./engineering-review-store.js";
import {
  recordEngineeringProviderUsage,
  type ClaimedEngineeringTask,
  type LearningSql,
} from "./engineering-worker.js";

type ReviewerChat = typeof chat;

/**
 * Runs both independent reviewers, durably meters each provider response,
 * then stores both review records under the same active task lease.
 * No review result is returned unless its durable write is confirmed.
 */
export async function executeAndPersistEngineeringReviews(
  sql: LearningSql,
  task: Pick<ClaimedEngineeringTask, "task_id" | "run_id" | "owner_user_id" | "lease_token">,
  env: RouterEnv,
  patches: unknown,
  baseHeadSha: string,
  acceptanceCriteria: readonly string[],
  trustedTestEvidence: readonly EngineeringReviewEvidence[],
  callModel: ReviewerChat = chat,
) {
  const reviews = await requestEngineeringIndependentReviews(
    env,
    patches,
    baseHeadSha,
    acceptanceCriteria,
    trustedTestEvidence,
    async (usage) => {
      const result = await recordEngineeringProviderUsage(sql, task, usage);
      return { recorded: result.recorded };
    },
    callModel,
  );
  const persisted = [];
  for (const review of reviews) {
    const result = await persistEngineeringReview(sql, task, baseHeadSha, review);
    if (!result.recorded || !result.reviewId) {
      throw new Error("engineering_reviewer_record_persistence_failed");
    }
    persisted.push({ provider: review.provider, reviewId: result.reviewId });
  }
  return { reviews, persisted };
}
