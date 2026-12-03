import { describe, expect, it } from "vitest";
import { calculateEngineeringOutboxRetryDelay, processEngineeringOutbox } from "./engineering-dispatcher.js";

describe("engineering outbox retry policy", () => {
  it("uses bounded exponential backoff", () => {
    expect([1, 2, 3, 4].map(calculateEngineeringOutboxRetryDelay)).toEqual([15, 30, 60, 120]);
    expect(calculateEngineeringOutboxRetryDelay(1)).toBe(15);
    expect(calculateEngineeringOutboxRetryDelay(2)).toBe(30);
    expect(calculateEngineeringOutboxRetryDelay(8)).toBe(1800);
    expect(calculateEngineeringOutboxRetryDelay(100)).toBe(1800);
  });
  it("fails closed when the database or queue binding is missing", async () => {
    await expect(processEngineeringOutbox({})).resolves.toEqual({ sent: 0, deferred: 0 });
    await expect(processEngineeringOutbox({ LEARNING_DATABASE_URL: "postgres://unused" })).resolves.toEqual({ sent: 0, deferred: 0 });
  });
  it("rejects invalid attempt counts", () => {
    expect(() => calculateEngineeringOutboxRetryDelay(0)).toThrow("engineering_dispatch_attempt_invalid");
    expect(() => calculateEngineeringOutboxRetryDelay(1.5)).toThrow("engineering_dispatch_attempt_invalid");
  });
});
