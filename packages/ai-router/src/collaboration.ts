import { chat, type ChatMessage, type ProviderName, type RouterEnv } from "./index";

export type CollaborationRole = {
  id: string;
  provider: ProviderName;
  instruction: string;
};

export type CollaborationRequest = {
  task: string;
  roles: CollaborationRole[];
  reviewerProvider?: ProviderName;
  maxTokens?: number;
};

export type CollaborationAgentResult = {
  id: string;
  provider: ProviderName;
  status: "completed" | "failed";
  content?: string;
  model?: string;
  requestId?: string;
  usage?: { inputTokens: number; outputTokens: number; costUsd: number | null };
  error?: string;
};

export type CollaborationResult = {
  status: "completed" | "partial" | "failed";
  agents: CollaborationAgentResult[];
  review: { provider: ProviderName; status: "completed" | "failed"; content?: string; model?: string; requestId?: string; usage?: { inputTokens: number; outputTokens: number; costUsd: number | null }; error?: string };
  synthesis?: string;
};

/**
 * Runs bounded, independent provider agents, then sends their outputs to a
 * separate reviewer. Provider keys remain inside RouterEnv and are never
 * returned. xAI remains opt-in through XAI_API_ENABLED in the shared router.
 */
export async function runMultiProviderCollaboration(
  env: RouterEnv,
  request: CollaborationRequest,
): Promise<CollaborationResult> {
  if (!request || typeof request.task !== "string" || !request.task.trim() || request.task.length > 12_000) {
    throw new Error("collaboration_task_invalid");
  }
  if (!Array.isArray(request.roles) || request.roles.length < 2 || request.roles.length > 3) {
    throw new Error("collaboration_requires_two_or_three_roles");
  }
  const ids = new Set<string>();
  for (const role of request.roles) {
    if (!role || !/^[a-z][a-z0-9_-]{1,39}$/.test(role.id) || ids.has(role.id) ||
      !["gemini", "xai", "openrouter"].includes(role.provider) ||
      typeof role.instruction !== "string" || !role.instruction.trim() || role.instruction.length > 2_000) {
      throw new Error("collaboration_role_invalid");
    }
    ids.add(role.id);
  }
  if (request.maxTokens !== undefined && (!Number.isSafeInteger(request.maxTokens) || request.maxTokens < 64 || request.maxTokens > 8_192)) {
    throw new Error("collaboration_token_limit_invalid");
  }

  const agents = await Promise.all(request.roles.map(async (role: CollaborationRole): Promise<CollaborationAgentResult> => {
    const messages: ChatMessage[] = [
      { role: "system", content: `You are an independent Mantu development specialist. ${role.instruction} Work only from the task; state assumptions and risks. Do not claim to edit files or run tests. Return concise actionable findings.` },
      { role: "user", content: request.task },
    ];
    try {
      const result = await chat(env, { provider: role.provider, messages, max_tokens: request.maxTokens ?? 1_200 });
      return {
        id: role.id, provider: role.provider, status: "completed", content: result.content,
        model: result.model, requestId: result.request_id,
        usage: { inputTokens: result.usage.input_tokens, outputTokens: result.usage.output_tokens, costUsd: result.usage.cost_usd },
      };
    } catch {
      return { id: role.id, provider: role.provider, status: "failed", error: "provider_request_failed" };
    }
  }));

  const completed = agents.filter((agent): agent is CollaborationAgentResult & { content: string } =>
    agent.status === "completed" && typeof agent.content === "string" && !!agent.content.trim());
  if (!completed.length) {
    return {
      status: "failed", agents,
      review: { provider: request.reviewerProvider ?? "gemini", status: "failed", error: "no_agent_results_to_review" },
    };
  }

  const reviewerProvider = request.reviewerProvider ?? "openrouter";
  const evidence = completed.map(agent => `### ${agent.id} (${agent.provider})\n${agent.content}`).join("\n\n");
  let review: CollaborationResult["review"];
  try {
    const reviewed = await chat(env, {
      provider: reviewerProvider,
      messages: [
        { role: "system", content: "You are Mantu's independent engineering reviewer. Compare the specialist findings, identify contradictions, security and reliability risks, missing evidence, and the safest next implementation steps. Do not claim tests or code changes occurred. Return the final consolidated implementation guidance." },
        { role: "user", content: `Original task:\n${request.task}\n\nSpecialist findings:\n${evidence}\n\nReturn a concise final synthesis with: decision, agreement, disagreements, risks, recommended implementation, and validation checklist.` },
      ],
      max_tokens: request.maxTokens ?? 1_500,
    });
    review = {
      provider: reviewerProvider, status: "completed", content: reviewed.content,
      model: reviewed.model, requestId: reviewed.request_id,
      usage: { inputTokens: reviewed.usage.input_tokens, outputTokens: reviewed.usage.output_tokens, costUsd: reviewed.usage.cost_usd },
    };
  } catch {
    review = { provider: reviewerProvider, status: "failed", error: "review_request_failed" };
  }

  return {
    status: agents.every(agent => agent.status === "completed") && review.status === "completed" ? "completed" : "partial",
    agents,
    review,
    ...(review.status === "completed" && review.content ? { synthesis: review.content } : {}),
  };
}
