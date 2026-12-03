import { describe, expect, it } from "vitest";
import { calculateEngineeringOutboxRetryDelay } from "./engineering-dispatcher.js";

describe("engineering outbox retry policy", () => {
  it("uses bounded exponential backoff", () => {
    expect([1, 2, 3, 4].map(calculateEngineeringOutboxRetryDelay)).toEqual([15, 30, 60, 120]);
    expect(calculateEngineeringOutboxRetryDelay(1)).toBe(15);
    expect(calculateEngineeringOutboxRetryDelay(2)).toBe(30);
    expect(calculateEngineeringOutboxRetryDelay(8)).toBe(1920 > 1800 ? 1800 : 1920);
    expect(calculateEngineeringOutboxRetryDelay(100)).toBe(1800);
  });
  it("rejects invalid attempt counts", () => {
    expect(() => calculateEngineeringOutboxRetryDelay(0)).toThrow("engineering_dispatch_attempt_invalid");
    expect(() => calculateEngineeringOutboxRetryDelay(1.5)).toThrow("engineering_dispatch_attempt_invalid");
  });
});
