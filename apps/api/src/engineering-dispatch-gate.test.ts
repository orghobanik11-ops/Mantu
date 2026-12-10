import { describe, expect, it } from "vitest";
import { engineeringDispatchGateStatus, isEngineeringDispatchAllowed } from "./engineering-dispatch-gate.js";

describe("engineering dispatch safety gate", () => {
  it("never dispatches when the consumer is not wired, even if the flag and queue are enabled", () => {
    const input = { enabled: true, consumerWired: false, queueConfigured: true };
    expect(isEngineeringDispatchAllowed(input)).toBe(false);
    expect(engineeringDispatchGateStatus(input)).toBe("blocked_consumer_not_wired");
  });

  it("requires the feature flag, a wired consumer, and a configured queue", () => {
    expect(isEngineeringDispatchAllowed({ enabled: false, consumerWired: true, queueConfigured: true })).toBe(false);
    expect(isEngineeringDispatchAllowed({ enabled: true, consumerWired: true, queueConfigured: false })).toBe(false);
    expect(isEngineeringDispatchAllowed({ enabled: true, consumerWired: true, queueConfigured: true })).toBe(true);
  });

  it("blocks dispatch when the consumer is wired but explicitly disabled", () => {
    const input = { enabled: true, consumerWired: true, consumerEnabled: false, queueConfigured: true };
    expect(isEngineeringDispatchAllowed(input)).toBe(false);
    expect(engineeringDispatchGateStatus(input)).toBe("blocked_consumer_disabled");
  });

  it("reports why dispatch is unavailable", () => {
    expect(engineeringDispatchGateStatus({ enabled: false, consumerWired: true, queueConfigured: true })).toBe("disabled");
    expect(engineeringDispatchGateStatus({ enabled: true, consumerWired: true, queueConfigured: false })).toBe("blocked_queue_missing");
    expect(engineeringDispatchGateStatus({ enabled: true, consumerWired: true, queueConfigured: true })).toBe("enabled");
  });
});
