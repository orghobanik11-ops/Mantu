import { describe, expect, it, vi } from "vitest";
import { loadEngineeringReviewsForCommit, persistEngineeringReview } from "./engineering-review-store.js";

const task = {
  task_id: "33333333-3333-4333-8333-333333333333",
  run_id: "22222222-2222-4222-8222-222222222222",
  owner_user_id: "11111111-1111-4111-8111-111111111111",
  lease_token: "44444444-4444-4444-8444-444444444444",
};
const review = {
  reviewerId: "gemini:abc123",
  provider: "gemini" as const,
  modelId: "gemini-review",
  requestId: "req-1",
  verdict: "approve" as const,
  acceptanceCriteriaCovered: true,
  patchSha256: "a".repeat(64),
  testEvidence: [{ runId: "run-1", command: "npm test", exitCode: 0, evidenceSha256: "b".repeat(64) }],
  findings: [{ severity: "low" as const, resolved: true, summary: "Minor note" }],
  unsupportedClaims: [],
};
const base = "c".repeat(40);
function mockSql(rows: unknown[][]) { return vi.fn(async () => rows.shift() ?? []) as any; }

describe("durable engineering reviewer persistence", () => {
  it("persists only under a live lease with a matching metered provider request", async () => {
    const sql = mockSql([[{ id: "review-id", recorded: true }]]);
    await expect(persistEngineeringReview(sql, task as any, base, review as any))
      .resolves.toEqual({ recorded: true, reviewId: "review-id" });
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("engineering_provider_usage");
    expect(query).toContain("lease_expires_at > clock_timestamp()");
    expect(query).toContain("r.status in ('queued','running')");
    expect(query).toContain("locked_task as materialized");
    expect(query).toContain("for update of t");
    expect(query).toContain("for update of r");
    expect(query).toContain("r.status in ('queued','running')");
    expect(query.indexOf("for update of t")).toBeLessThan(query.indexOf("for update of r"));
    expect(query).toContain("on conflict do nothing");
    expect(query).toContain("response_sha256");
  });

  it("loads durable reviews under the same explicit task-first lease lock order", async () => {
    const sql = mockSql([[
      { reviewerId: "gemini:reviewer", provider: "gemini", modelId: "gemini-review", requestId: "req-g", verdict: "approve" },
      { reviewerId: "openrouter:reviewer", provider: "openrouter", modelId: "or-review", requestId: "req-or", verdict: "approve" },
    ]]);
    await expect(loadEngineeringReviewsForCommit(sql, task as any, base, review.patchSha256))
      .resolves.toHaveLength(2);
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("locked_task as materialized");
    expect(query).toContain("for update of t");
    expect(query).toContain("for update of r");
    expect(query.indexOf("for update of t")).toBeLessThan(query.indexOf("for update of r"));
  });

  it("returns false when lease or metered usage is missing", async () => {
    await expect(persistEngineeringReview(mockSql([[]]), task as any, base, review as any))
      .resolves.toEqual({ recorded: false, reviewId: null });
  });

  it("accepts exact retries but query binds response digest for identity", async () => {
    const sql = mockSql([[{ id: "existing-review", recorded: true }]]);
    await expect(persistEngineeringReview(sql, task as any, base, review as any))
      .resolves.toEqual({ recorded: true, reviewId: "existing-review" });
    const query = (sql.mock.calls[0][0] as TemplateStringsArray).join(" ");
    expect(query).toContain("exact_retry");
    expect(query).toContain("r.response_sha256 =");
    expect(query).toContain("r.base_head_sha =");
  });

  it("rejects invalid base, digest, and oversized review payloads before database access", async () => {
    const sql = mockSql([]);
    await expect(persistEngineeringReview(sql, task as any, "bad", review as any))
      .rejects.toThrow("engineering_review_base_head_invalid");
    await expect(persistEngineeringReview(sql, task as any, base, { ...review, patchSha256: "bad" } as any))
      .rejects.toThrow("engineering_review_patch_digest_invalid");
    await expect(persistEngineeringReview(sql, task as any, base, {
      ...review, findings: Array.from({ length: 51 }, () => ({ severity: "low", resolved: true, summary: "x" })),
    } as any)).rejects.toThrow("engineering_review_payload_invalid");
    expect(sql).not.toHaveBeenCalled();
  });
});
