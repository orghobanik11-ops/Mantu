export type EngineeringDispatchGateInput = {
  enabled: boolean;
  consumerWired: boolean;
  queueConfigured: boolean;
};

/**
 * Prevents outbox publication until a real queue consumer is connected.
 * A feature flag alone must never create an unprocessable engineering backlog.
 */
export function isEngineeringDispatchAllowed(input: EngineeringDispatchGateInput): boolean {
  return input.enabled && input.consumerWired && input.queueConfigured;
}

export function engineeringDispatchGateStatus(input: EngineeringDispatchGateInput):
  "disabled" | "blocked_consumer_not_wired" | "blocked_queue_missing" | "enabled" {
  if (!input.enabled) return "disabled";
  if (!input.consumerWired) return "blocked_consumer_not_wired";
  if (!input.queueConfigured) return "blocked_queue_missing";
  return "enabled";
}
