import type { ModelToolCall, ModelToolDefinition } from "@mantu/ai-router";
import {
  authorizeAgentTool,
  validateAgentManifest,
  validateToolPermissionPolicy,
  type ToolPermissionPolicy,
  type ToolRisk,
} from "@mantu/orchestrator";
import { createWorkflowApproval } from "./workflow-approvals.js";
import { createWorkflowHandoff, markWorkflowHandoffDispatched } from "./workflow-handoffs.js";
import { createDatabase } from "@mantu/db";

type ToolSql = ReturnType<typeof createDatabase>["sql"];
type ToolQueue = { send(body: unknown, options?: { contentType?: "json" }): Promise<unknown> };

type RuntimeToolDefinition = ModelToolDefinition & { risk: ToolRisk };

const TOOL_CATALOG: RuntimeToolDefinition[] = [
  {
    name: "memory.search",
    description: "Search the authenticated owner's saved memories. Use this to recall relevant project facts or preferences.",
    risk: "safe",
    parameters: {
      type: "object",
      properties: { query: { type: "string", minLength: 2, maxLength: 200 }, limit: { type: "integer", minimum: 1, maximum: 8 } },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "memory.save",
    description: "Save a concise, useful memory for the authenticated owner. Never save secrets or credentials.",
    risk: "moderate",
    parameters: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["general", "preference", "project", "study", "goal"] },
        content: { type: "string", minLength: 3, maxLength: 2000 },
        importance: { type: "number", minimum: 0.1, maximum: 1 },
      },
      required: ["category", "content"],
      additionalProperties: false,
    },
  },
  {
    name: "workflow.handoff",
    description: "Delegate a focused subtask to another enabled specialist agent of a different type. Never target your own current agent type. Resume this task with the specialist result.",
    risk: "moderate",
    parameters: {
      type: "object",
      properties: {
        target_agent_type: { type: "string", pattern: "^[a-z][a-z0-9_]{1,63}$" },
        prompt: { type: "string", minLength: 5, maxLength: 4000 },
        context: { type: "object", description: "Optional additional handoff context object.", additionalProperties: true },
        evidence_refs: {
          type: "array", maxItems: 50, uniqueItems: true,
          items: { type: "string", minLength: 1, maxLength: 200, pattern: "^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$" },
        },
      },
      required: ["target_agent_type", "prompt"],
      additionalProperties: false,
    },
  },
];

const DEFAULT_TOOL_IDS = ["memory.search", "memory.save", "workflow.handoff"];

function canonicalToolArgs(value: unknown, depth = 0): string {
  if (depth > 8) throw new Error("workflow_tool_arguments_too_deep");
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) {
    if (value.length > 100) throw new Error("workflow_tool_arguments_too_large");
    return `[${value.map(item => canonicalToolArgs(item, depth + 1)).join(",")}]`;
  }
  if (!value || typeof value !== "object") throw new Error("workflow_tool_arguments_invalid");
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length > 100) throw new Error("workflow_tool_arguments_too_large");
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalToolArgs(item, depth + 1)}`).join(",")}}`;
}
export async function workflowToolIdempotencyKey(taskId: string, toolId: string, args: Record<string, unknown>) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalToolArgs({ toolId, args })));
  const hash = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
  return `toolcall:${taskId}:${hash}`;
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try { const parsed = JSON.parse(value); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; }
    catch { return {}; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function workflowToolPolicy(agentConfig: unknown, agentType: string): ToolPermissionPolicy {
  const config = asObject(agentConfig);
  const manifestValue = config.manifest ?? config.agentManifest;
  let manifestTools: string[] | null = null;
  if (manifestValue) {
    validateAgentManifest(manifestValue);
    manifestTools = (manifestValue as { allowedTools: string[] }).allowedTools;
  }
  const policyValue = config.toolPolicy ?? config.tool_policy;
  let policy: ToolPermissionPolicy;
  if (policyValue) {
    validateToolPermissionPolicy(policyValue);
    policy = policyValue as ToolPermissionPolicy;
  } else {
    policy = {
      allowedTools: manifestTools ?? (agentType === "reviewer" ? ["memory.search"] : DEFAULT_TOOL_IDS),
      maxRisk: "moderate",
    };
  }
  if (manifestTools) policy = { ...policy, allowedTools: policy.allowedTools.filter(tool => manifestTools!.includes(tool)) };
  validateToolPermissionPolicy(policy);
  return policy;
}

export function workflowToolApprovalRequired(agentConfig: unknown, agentType: string, toolName: string): boolean {
  const definition = TOOL_CATALOG.find(tool => tool.name === toolName);
  if (!definition || (agentType === "reviewer" && definition.risk !== "safe")) return false;
  try {
    const decision = authorizeAgentTool(workflowToolPolicy(agentConfig, agentType), definition.name, definition.risk);
    return decision.allowed && definition.risk !== "safe" && (decision.requiresApproval || definition.risk === "moderate");
  } catch {
    return false;
  }
}

export function availableWorkflowTools(agentConfig: unknown, agentType: string): ModelToolDefinition[] {
  try {
    const policy = workflowToolPolicy(agentConfig, agentType);
    return TOOL_CATALOG.filter(tool => (agentType !== "reviewer" || tool.risk === "safe") && authorizeAgentTool(policy, tool.name, tool.risk).allowed)
      .map(({ name, description, parameters }) => {
        if (name !== "workflow.handoff") return { name, description, parameters };
        const schema = parameters as Record<string, unknown>;
        const properties = schema.properties as Record<string, unknown>;
        const target = properties.target_agent_type as Record<string, unknown>;
        return {
          name,
          description: `${description} Your current agent type is "${agentType}"; choose a different enabled specialist type.`,
          parameters: {
            ...schema,
            properties: {
              ...properties,
              target_agent_type: {
                ...target,
                description: `Must differ from the current agent type "${agentType}".`,
              },
            },
          },
        };
      });
  } catch {
    return [];
  }
}

function validArgs(call: ModelToolCall, toolName: string): Record<string, unknown> {
  if (!call.arguments || typeof call.arguments !== "object" || Array.isArray(call.arguments)) {
    throw new Error("workflow_tool_arguments_invalid");
  }
  const args = call.arguments as Record<string, unknown>;
  const allowedKeys: Record<string, string[]> = {
    "memory.search": ["query", "limit"],
    "memory.save": ["category", "content", "importance"],
    "workflow.handoff": ["target_agent_type", "prompt", "context", "evidence_refs"],
  };
  if (Object.keys(args).some(key => !allowedKeys[toolName]?.includes(key))) throw new Error("workflow_tool_arguments_invalid");
  if (toolName === "memory.search" && (typeof args.query !== "string" || args.query.trim().length < 2 || args.query.length > 200
    || (args.limit !== undefined && (!Number.isInteger(args.limit) || Number(args.limit) < 1 || Number(args.limit) > 8)))) {
    throw new Error("memory_search_arguments_invalid");
  }
  if (toolName === "memory.save" && (
    !["general", "preference", "project", "study", "goal"].includes(String(args.category))
    || typeof args.content !== "string" || args.content.trim().length < 3 || args.content.length > 2000
    || (args.importance !== undefined && (typeof args.importance !== "number" || args.importance < 0.1 || args.importance > 1))
    || /(?:api[_-]?key|password|secret|token)\s*[:=]|\bBearer\s+[A-Za-z0-9._-]{16,}|\b(?:sk-[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{25,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,})/i.test(String(args.content))
  )) throw new Error("memory_save_arguments_invalid");
  if (toolName === "workflow.handoff" && (
    typeof args.target_agent_type !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(args.target_agent_type)
    || typeof args.prompt !== "string" || args.prompt.trim().length < 5 || args.prompt.length > 4000
    || (args.context !== undefined && (() => {
      let parsedContext: unknown = args.context;
      if (typeof parsedContext === "string") {
        if (parsedContext.length > 8_000) return true;
        try { parsedContext = JSON.parse(parsedContext); } catch { return true; }
      }
      if (!parsedContext || typeof parsedContext !== "object" || Array.isArray(parsedContext)) return true;
      try {
        return new TextEncoder().encode(canonicalToolArgs(parsedContext)).byteLength > 8_000;
      } catch {
        return true;
      }
    })())
    || (args.evidence_refs !== undefined && (!Array.isArray(args.evidence_refs) || args.evidence_refs.length > 50
      || args.evidence_refs.some(ref => typeof ref !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(ref))
      || new Set(args.evidence_refs).size !== args.evidence_refs.length))
  )) throw new Error("workflow_handoff_arguments_invalid");
  if (toolName === "workflow.handoff" && typeof args.context === "string") {
    args.context = JSON.parse(args.context);
  }
  return args;
}

export type WorkflowToolContext = {
  sql: ToolSql;
  ownerUserId: string;
  workflowRunId: string;
  taskId: string;
  leaseToken: string;
  agentType: string;
  agentConfig: unknown;
  queue: ToolQueue;
};

export type WorkflowToolResult = { content: string; pause: boolean; reason?: "approval" | "handoff" };

export async function executeWorkflowToolCall(
  context: WorkflowToolContext,
  call: ModelToolCall,
): Promise<WorkflowToolResult> {
  const definition = TOOL_CATALOG.find(tool => tool.name === call.name);
  if (!definition) return { content: JSON.stringify({ error: "tool_not_registered" }), pause: false };
  let policy: ToolPermissionPolicy;
  try { policy = workflowToolPolicy(context.agentConfig, context.agentType); }
  catch { return { content: JSON.stringify({ error: "tool_policy_invalid" }), pause: false }; }
  if (context.agentType === "reviewer" && definition.risk !== "safe") return { content: JSON.stringify({ error: "reviewer_tools_read_only" }), pause: false };
  const decision = authorizeAgentTool(policy, definition.name, definition.risk);
  if (!decision.allowed) return { content: JSON.stringify({ error: decision.reason }), pause: false };
  let args: Record<string, unknown>;
  try { args = validArgs(call, definition.name); }
  catch (error) { return { content: JSON.stringify({ error: error instanceof Error ? error.message : "tool_arguments_invalid" }), pause: false }; }
  if (definition.name === "workflow.handoff" && args.target_agent_type === context.agentType) {
    return {
      content: JSON.stringify({ error: "workflow_handoff_self_target_invalid", current_agent_type: context.agentType }),
      pause: false,
    };
  }
  const idempotencyKey = await workflowToolIdempotencyKey(context.taskId, definition.name, args);

  if (workflowToolApprovalRequired(context.agentConfig, context.agentType, definition.name)) {
    const summary = definition.name === "memory.save"
      ? `Save a memory in category ${String(args.category)}: ${String(args.content).slice(0, 850)}${String(args.content).length > 850 ? "…" : ""}`
      : definition.name === "workflow.handoff"
        ? `Delegate to ${String(args.target_agent_type)}: ${String(args.prompt).slice(0, 850)}${String(args.prompt).length > 850 ? "…" : ""}`
        : `Execute ${definition.name}`;
    const approval = await createWorkflowApproval(context.sql, {
      ownerUserId: context.ownerUserId, workflowRunId: context.workflowRunId, taskId: context.taskId,
      leaseToken: context.leaseToken,
      toolId: definition.name, risk: definition.risk as "moderate" | "high" | "critical",
      actionSummary: summary, actionPayload: args,
      idempotencyKey,
      ttlMs: 10 * 60_000,
    });
    if (approval.status !== "approved") {
      return {
        content: JSON.stringify({ status: approval.status, approval_id: approval.id, message: "This action did not receive owner approval." }),
        pause: true,
        reason: "approval",
      };
    }
  }

  if (definition.name === "memory.search") {
    const query = String(args.query).trim().replace(/[\\%_]/g, "\\$&");
    const limit = Number(args.limit ?? 5);
    const rows = await context.sql`
      select id, category, content, importance, source, created_at
      from public.memories
      where user_id = ${context.ownerUserId}::uuid and content ilike ${"%" + query + "%"} escape '\\'
      order by importance desc, created_at desc
      limit ${limit}
    `;
    return { content: JSON.stringify({ matches: rows }), pause: false };
  }

  if (definition.name === "memory.save") {
    const rows = await context.sql`
      with eligible as materialized (
        select task.id
        from public.agent_tasks task
        inner join public.workflow_runs workflow on workflow.id = task.workflow_run_id
        where task.id = ${context.taskId}::uuid
          and task.workflow_run_id = ${context.workflowRunId}::uuid
          and task.lease_token = ${context.leaseToken}::uuid
          and task.lease_expires_at > now()
          and task.status in ('running','reviewing')
          and workflow.user_id = ${context.ownerUserId}::uuid
          and workflow.status = 'running'
          and workflow.deadline_at > now()
        for update of task, workflow
      ), inserted as (
        insert into public.memories (user_id, category, content, source, importance, source_idempotency_key)
        select
          ${context.ownerUserId}::uuid, ${String(args.category)}, ${String(args.content).trim()},
          'assistant', ${Number(args.importance ?? 0.7)}, ${idempotencyKey}
        where exists (select 1 from eligible)
        on conflict (user_id, source_idempotency_key) where source_idempotency_key is not null do nothing
        returning id, category, importance, created_at
      ), exact_retry as (
        select id, category, importance, created_at
        from public.memories
        where user_id = ${context.ownerUserId}::uuid
          and source_idempotency_key = ${idempotencyKey}
          and exists (select 1 from eligible)
      )
      select id, category, importance, created_at from inserted
      union all
      select id, category, importance, created_at from exact_retry
      limit 1
    `;
    if (!rows.length) throw new Error("workflow_tool_task_lease_lost");
    return { content: JSON.stringify({ saved: true, memory: rows[0] }), pause: false };
  }

  if (definition.name === "workflow.handoff") {
    const handoff = await createWorkflowHandoff(context.sql, {
      ownerUserId: context.ownerUserId, workflowRunId: context.workflowRunId,
      sourceTaskId: context.taskId, sourceLeaseToken: context.leaseToken,
      sourceAgentType: context.agentType, targetAgentType: String(args.target_agent_type),
      idempotencyKey,
      payload: { prompt: String(args.prompt), ...(args.context ? { context: args.context } : {}), evidence_refs: Array.isArray(args.evidence_refs) ? args.evidence_refs : [] },
    });
    if (handoff.status === "completed") {
      return {
        content: JSON.stringify({ status: "handoff_completed", handoff_id: handoff.id, result: handoff.result }),
        pause: false,
      };
    }
    if (handoff.status === "failed" || handoff.status === "expired") {
      return {
        content: JSON.stringify({ error: "handoff_not_reusable", status: handoff.status }),
        pause: false,
      };
    }
    try {
      await context.queue.send({ workflow_run_id: context.workflowRunId, task_id: handoff.targetTaskId }, { contentType: "json" });
      await markWorkflowHandoffDispatched(context.sql, {
        ownerUserId: context.ownerUserId, handoffId: handoff.id, delivery: "target",
      });
    } catch {
      // Scheduled handoff delivery recovery retries the target queue message.
    }
    return {
      content: JSON.stringify({ status: "handoff_started", handoff_id: handoff.id, target_task_id: handoff.targetTaskId }),
      pause: true,
      reason: "handoff",
    };
  }

  return { content: JSON.stringify({ error: "tool_not_implemented" }), pause: false };
}
