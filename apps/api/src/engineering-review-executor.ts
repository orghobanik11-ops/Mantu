import { chat, type RouterEnv } from "@mantu/ai-router";
import type { EngineeringExecutionContext } from "./engineering-consumer.js";
import type { EngineeringReviewEvidence } from "./engineering-review-gate.js";
import { requestEngineeringIndependentReviews } from "./engineering-review-provider.js";

type ReviewerChat = typeof chat;

/**
 * Runs both independent reviewers through the lease-aware consumer context.
 * Provider usage is durably metered before each response is accepted, and
 * each review is persisted only under the current lease with matching usage.
 */
export async function executeAndPersistEngineeringReviews(
  context: EngineeringExecutionContext,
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
      if (!await context.renewLease()) return { recorded: false };
      const result = await context.recordUsage(usage);
      return { recorded: result.recorded };
    },
    callModel,
  );
  const persisted = [];
  for (const review of reviews) {
    if (!await context.renewLease()) {
      throw new Error("engineering_reviewer_lease_renewal_failed");
    }
    const result = await context.persistReview(baseHeadSha, review);
    if (!result.recorded || !result.reviewId) {
      throw new Error("engineering_reviewer_record_persistence_failed");
    }
    persisted.push({ provider: review.provider, reviewId: result.reviewId });
  }
  return { reviews, persisted };
}
