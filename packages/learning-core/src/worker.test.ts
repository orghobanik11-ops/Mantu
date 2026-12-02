import { describe, expect, it } from "vitest";
import { calculateLearningRetryDelay, createLearningIdempotencyKey, isLearningLeaseExpired } from "./index";

describe("durable learning worker primitives", () => {
  it("creates deterministic idempotency keys and rejects invalid inputs", () => {
    expect(createLearningIdempotencyKey("user-1","topic-2","research",3)).toBe("user-1:topic-2:research:3");
    expect(() => createLearningIdempotencyKey(" ","topic","research",1)).toThrow("invalid_learning_idempotency_parts");
  });
  it("uses bounded exponential retry delays", () => {
    const policy = { maxAttempts: 4, baseDelaySeconds: 10, maxDelaySeconds: 45 };
    expect([1,2,3,4].map(n => calculateLearningRetryDelay(n,policy))).toEqual([10,20,40,45]);
    expect(calculateLearningRetryDelay(5,policy)).toBe(0);
    expect(() => calculateLearningRetryDelay(0,policy)).toThrow("invalid_learning_retry_policy");
  });
  it("detects expired or malformed worker leases", () => {
    expect(isLearningLeaseExpired({workerId:"w",expiresAt:"2020-01-01T00:00:00Z"})).toBe(true);
    expect(isLearningLeaseExpired({workerId:"w",expiresAt:"not-a-date"})).toBe(true);
    expect(isLearningLeaseExpired({workerId:"w",expiresAt:"2099-01-01T00:00:00Z"})).toBe(false);
  });
});
