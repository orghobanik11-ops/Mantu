import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jwtVerify } from "jose";
import worker, { providerEnv, safeError } from "./index";
import { checkDatabase, createDatabase } from "@mantu/db";
import { chat, providerStatus } from "@mantu/ai-router";
import { assessTask, specialistAgentTypes } from "@mantu/orchestrator";
import { processEngineeringOutbox } from "./engineering-dispatcher.js";
import { propagateEngineeringDependencyFailures } from "./engineering-dependency-propagation.js";
import { recoverExpiredEngineeringLeases } from "./engineering-recovery.js";
import { reconcileEngineeringRunBudgets } from "./engineering-run-reconciliation.js";
import { decideWorkflowApproval, listWorkflowApprovals } from "./workflow-approvals.js";
import { listWorkflowEvents } from "./workflow-events.js";
import { createWorkflowHandoff, markWorkflowHandoffDispatched } from "./workflow-handoffs.js";

vi.mock("jose", () => ({ createRemoteJWKSet: vi.fn(() => ({})), jwtVerify: vi.fn() }));

vi.mock("@mantu/db", () => ({
  createDatabase: vi.fn(),
  checkDatabase: vi.fn(),
}));
vi.mock("@mantu/ai-router", () => ({
  chat: vi.fn(),
  providerStatus: vi.fn(),
  verifyProviderKeys: vi.fn(),
}));
vi.mock("@mantu/orchestrator", () => {
  const assessTask = vi.fn();
  const specialistAgentTypes = vi.fn(() => []);
  return {
    assessTask,
    specialistAgentTypes,
    createMasterWorkflowBlueprint: vi.fn((prompt: string) => {
      const profile = assessTask(prompt);
      const specialistTypes = specialistAgentTypes(profile);
      const specialistTasks = specialistTypes.map((agentType: string, index: number) => ({
        id: `specialist_${index + 1}`,
        agent_type: agentType,
        name: `${agentType.replaceAll("_", " ")} specialist`,
        status: "queued",
        depends_on: [],
      }));
      return {
        profile,
        specialistTypes,
        plan: {
          category: profile.category,
          complexity: profile.complexity,
          suggested_parallel_capacity: profile.maxParallelAgents,
          review_required: profile.requiresReview,
          tasks: [
            ...specialistTasks,
            { id: "master_brain", agent_type: "master_brain", name: "Master Brain synthesis", status: "queued", depends_on: specialistTasks.map(task => task.id) },
            ...(profile.requiresReview ? [{ id: "reviewer", agent_type: "reviewer", name: "Reviewer validation", status: "queued", depends_on: ["master_brain"] }] : []),
          ],
        },
      };
    }),
    masterBrainSystemPrompt: vi.fn(() => "Master Brain"),
    validateAgentManifest: vi.fn((value: any) => {
      if (!value || typeof value.id !== "string") throw new Error("agent_manifest_invalid");
    }),
    validateToolPermissionPolicy: vi.fn((value: any) => {
      if (!value || !Array.isArray(value.allowedTools) || !["safe", "moderate", "high", "critical"].includes(value.maxRisk)) {
        throw new Error("agent_tool_policy_invalid");
      }
    }),
  };
});
vi.mock("./engineering-dispatcher.js", () => ({ processEngineeringOutbox: vi.fn() }));
vi.mock("./engineering-recovery.js", () => ({ recoverExpiredEngineeringLeases: vi.fn() }));
vi.mock("./engineering-run-reconciliation.js", () => ({ reconcileEngineeringRunBudgets: vi.fn() }));
vi.mock("./engineering-dependency-propagation.js", () => ({ propagateEngineeringDependencyFailures: vi.fn() }));
vi.mock("./workflow-approvals.js", () => ({ decideWorkflowApproval: vi.fn(), expireWorkflowApprovals: vi.fn(), listWorkflowApprovals: vi.fn() }));
vi.mock("./workflow-events.js", () => ({ listWorkflowEvents: vi.fn().mockResolvedValue([]), recordWorkflowEvent: vi.fn().mockResolvedValue({ recorded: true, id: "99999999-9999-4999-8999-999999999999" }) }));
vi.mock("./workflow-execution.js", () => ({ recordWorkflowTokenUsage: vi.fn().mockResolvedValue({ leaseValid: true, accepted: true, failed: false }), expireOverdueWorkflowRuns: vi.fn().mockResolvedValue(0), recoverExpiredTaskLeases: vi.fn().mockResolvedValue([]) }));
vi.mock("./workflow-handoffs.js", () => ({ completeWorkflowHandoff: vi.fn().mockResolvedValue(null), createWorkflowHandoff: vi.fn(), expireWorkflowHandoffs: vi.fn().mockResolvedValue(0), markWorkflowHandoffDispatched: vi.fn().mockResolvedValue(undefined), recoverWorkflowHandoffDeliveries: vi.fn().mockResolvedValue([]) }));

const providerCounts = {
  total: 11,
  active_total: 6,
  xai_enabled: false,
  providers: {
    gemini: { configured: 4, active: 4 },
    xai: { configured: 5, active: 0 },
    openrouter: { configured: 2, active: 2 },
  },
};

describe("provider environment isolation", () => {
  it("passes only provider keys and provider-health bindings to the model router", () => {
    const keyHealth = { get: vi.fn(), put: vi.fn(), delete: vi.fn() };
    const routed = providerEnv({
      DATABASE_URL: "postgres://platform-secret",
      LEARNING_DATABASE_URL: "postgres://learning-secret",
      MANTU_DIAGNOSTIC_TOKEN: "diagnostic-secret",
      GEMINI_API_KEY1: "gemini-key",
      GROK_API_KEY1: "grok-key",
      OPEN_ROUTER_KEY1: "openrouter-key",
      OPENROUTER_API_KEY1: "openrouter-api-key",
      XAI_API_ENABLED: "false",
      KEY_HEALTH: keyHealth,
    } as any);
    expect(routed).toEqual({
      GEMINI_API_KEY1: "gemini-key",
      GROK_API_KEY1: "grok-key",
      OPEN_ROUTER_KEY1: "openrouter-key",
      OPENROUTER_API_KEY1: "openrouter-api-key",
      XAI_API_ENABLED: "false",
      KEY_HEALTH: keyHealth,
    });
    expect(JSON.stringify(routed)).not.toContain("platform-secret");
    expect(JSON.stringify(routed)).not.toContain("learning-secret");
    expect(JSON.stringify(routed)).not.toContain("diagnostic-secret");
  });
});

describe("Engineering runner evidence upload route", () => {
  it("fails closed when the dedicated bucket or upload secret is missing", async () => {
    const noBucket = await worker.fetch(new Request("https://mantu.test/engineering/runner/artifacts", {
      method: "PUT",
    }), {
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      ENGINEERING_UPLOAD_HMAC_SECRET: "test-only-worker-secret-that-is-at-least-32-bytes",
    } as any);
    expect(noBucket.status).toBe(503);
    expect(await noBucket.json()).toEqual({ error: "engineering_evidence_storage_not_configured" });

    const noSecret = await worker.fetch(new Request("https://mantu.test/engineering/runner/artifacts", {
      method: "PUT",
    }), {
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      ENGINEERING_EVIDENCE_BUCKET: { put: vi.fn() },
    } as any);
    expect(noSecret.status).toBe(503);
    expect(await noSecret.json()).toEqual({ error: "engineering_upload_secret_not_configured" });
  });

  it("fails closed when the runner-control secret is missing", async () => {
    const response = await worker.fetch(new Request("https://mantu.test/engineering/runner/artifacts/capability", {
      method: "POST",
    }), {
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      ENGINEERING_UPLOAD_HMAC_SECRET: "test-only-worker-secret-that-is-at-least-32-bytes",
    } as any);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "engineering_runner_control_secret_not_configured" });
    expect(createDatabase).not.toHaveBeenCalled();
  });

  it("does not attempt a database connection when the Learning DB binding is absent", async () => {
    const response = await worker.fetch(new Request("https://mantu.test/engineering/runner/artifacts", {
      method: "PUT",
    }), {
      ENGINEERING_EVIDENCE_BUCKET: { put: vi.fn() },
      ENGINEERING_UPLOAD_HMAC_SECRET: "test-only-worker-secret-that-is-at-least-32-bytes",
    } as any);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "learning_database_not_configured" });
    expect(createDatabase).not.toHaveBeenCalled();
  });
});

describe("Engineering Queue fail-closed routing", () => {
  it("retries engineering deliveries instead of routing them into platform task execution", async () => {
    const retry = vi.fn();
    const ack = vi.fn();
    await worker.queue({
      queue: "mantu-engineering",
      messages: [{ body: { outbox_id: "1", task_id: "not-a-platform-task" }, ack, retry }],
    } as any, {} as any);
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 60 });
    expect(ack).not.toHaveBeenCalled();
  });

  it("also defers engineering dead-letter deliveries until a dedicated consumer exists", async () => {
    const retry = vi.fn();
    await worker.queue({
      queue: "mantu-engineering-dlq",
      messages: [{ body: {}, ack: vi.fn(), retry }],
    } as any, {} as any);
    expect(retry).toHaveBeenCalledWith({ delaySeconds: 60 });
  });
});

describe("Engineering scheduled dispatch safety", () => {
  it("runs recovery, budget reconciliation, and dependency propagation before the dispatch gate", async () => {
    vi.clearAllMocks();
    const queue = { send: vi.fn() };
    vi.mocked(createDatabase).mockReturnValue({ sql: vi.fn() } as any);
    await worker.scheduled({} as any, {
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      ENGINEERING_DISPATCH_ENABLED: "true",
      ENGINEERING_QUEUE: queue,
    } as any);
    expect(recoverExpiredEngineeringLeases).toHaveBeenCalledTimes(1);
    expect(reconcileEngineeringRunBudgets).toHaveBeenCalledTimes(1);
    expect(propagateEngineeringDependencyFailures).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recoverExpiredEngineeringLeases).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(reconcileEngineeringRunBudgets).mock.invocationCallOrder[0]);
    expect(vi.mocked(reconcileEngineeringRunBudgets).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(propagateEngineeringDependencyFailures).mock.invocationCallOrder[0]);
    expect(processEngineeringOutbox).not.toHaveBeenCalled();
    expect(queue.send).not.toHaveBeenCalled();
  });
});

describe("Platform Queue terminal-state fencing", () => {
  it("does not reopen a failed task or workflow when stale delivery recovery runs", async () => {
    const queries: string[] = [];
    const taskId = "22222222-2222-4222-8222-222222222222";
    const workflowId = "11111111-1111-4111-8111-111111111111";
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      queries.push(query);
      if (query.includes("with candidate as")) {
        return [{
          id: taskId,
          previous_status: "queued",
          input: { role: "researcher", prompt: "Research this topic" },
          output: null,
          user_id: "33333333-3333-4333-8333-333333333333",
          conversation_id: "44444444-4444-4444-8444-444444444444",
        }];
      }
      if (query.includes("select task.status, task.lease_token, workflow.user_id")) return [{ status: "failed", user_id: "33333333-3333-4333-8333-333333333333", lease_token: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(assessTask).mockReturnValue({ category: "general", complexity: "low" } as any);
    vi.mocked(chat).mockRejectedValueOnce(new Error("provider temporarily unavailable"));

    const retry = vi.fn();
    await worker.queue({
      queue: "mantu-tasks",
      messages: [{
        body: { workflow_run_id: workflowId, task_id: taskId },
        ack: vi.fn(),
        retry,
      }],
    } as any, { DATABASE_URL: "postgres://test", TASK_QUEUE: { send: vi.fn() } } as any);

    expect(retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    const claim = queries.find((query) => query.includes("with candidate as")) ?? "";
    expect(claim).toContain("w.status in ('queued', 'running')");
    const taskRecovery = queries.find((query) => query.includes("update public.agent_tasks") && query.includes("set status = 'queued'")) ?? "";
    expect(taskRecovery).toContain("status in ('running', 'reviewing')");
    expect(queries.some((query) => query.includes("update public.workflow_runs set status = 'queued'"))).toBe(false);
  });
});

describe("Platform Queue dead-letter terminal fencing", () => {
  it.each(["mantu-tasks-dlq", "mantu-staging-tasks-dlq"])("fails a workflow only when the dead-letter transition actually fails an active task (%s)", async (queueName) => {
    const queries: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      queries.push(strings.join(" "));
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const ack = vi.fn();
    const retry = vi.fn();
    await worker.queue({
      queue: queueName,
      messages: [{
        body: {
          workflow_run_id: "11111111-1111-4111-8111-111111111111",
          task_id: "22222222-2222-4222-8222-222222222222",
        },
        ack,
        retry,
      }],
    } as any, { DATABASE_URL: "postgres://test" } as any);

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("with dead_letter_target as");
    expect(queries[0]).toContain("lease_token = null");
    expect(queries[0]).toContain("update public.workflow_approvals");
    expect(queries[0]).toContain("where id =");
    expect(queries[0]).toContain("update public.agent_tasks task");
    expect(queries[0]).toContain("task.id <>");
    expect(queries[0]).toContain("update public.workflow_handoffs");
    expect(queries[0]).toContain("workflow.dead_lettered");
    expect(queries[0]).toContain("manual_retry_count");
    expect(queries[0]).toContain("returning id, workflow_run_id");
    expect(queries[0]).toContain("exists (select 1 from dead_letter_target)");
    expect(queries[0]).toContain("status in ('queued', 'running', 'failed')");
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
  });
});

describe("Platform Queue completion fencing", () => {
  beforeEach(() => vi.clearAllMocks());
  it("commits the final task, workflow, message, and audit only through an active-state transition", async () => {
    const taskId = "22222222-2222-4222-8222-222222222222";
    const workflowId = "11111111-1111-4111-8111-111111111111";
    const queries: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      queries.push(query);
      if (query.includes("with candidate as")) {
        return [{
          id: taskId,
          previous_status: "queued",
          input: { role: "master_brain", prompt: "Explain a simple concept" },
          output: null,
          user_id: "33333333-3333-4333-8333-333333333333",
          conversation_id: "44444444-4444-4444-8444-444444444444",
          agent_system_prompt: "Owner-specific master instructions.",
          retry_count: 1,
          lease_token: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        }];
      }
      if (query.includes("count(*)::int as pending")) return [{ pending: 0 }];
      if (query.includes("select task_name")) return [];
      if (query.includes("select role, content")) return [];
      if (query.includes("select category, content")) return [];
      if (query.includes("with task_completed as")) return [{ id: workflowId }];
      if (query.includes("update public.agent_tasks as task") && query.includes("returning task.id")) return [{ id: taskId }];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(assessTask).mockReturnValue({ category: "general", complexity: "low", maxParallelAgents: 1, requiresReview: false } as any);
    vi.mocked(chat).mockResolvedValue({
      content: "A concise answer.",
      provider: "gemini",
      model: "test-model",
      fallback_count: 0,
      usage: { input_tokens: 10, output_tokens: 12 },
    } as any);

    const ack = vi.fn();
    const retry = vi.fn();
    await worker.queue({
      queue: "mantu-tasks",
      messages: [{ body: { workflow_run_id: workflowId, task_id: taskId }, ack, retry }],
    } as any, { DATABASE_URL: "postgres://test", TASK_QUEUE: { send: vi.fn() } } as any);

    const finalization = queries.find(query => query.includes("with task_completed as")) ?? "";
    expect(finalization).toContain("workflow.status in ('queued', 'running')");
    expect(finalization).toContain("task.status in ('running', 'reviewing')");
    expect(finalization).toContain("exists (select 1 from task_completed)");
    expect(finalization).toContain("insert into public.messages");
    expect(finalization).toContain("insert into public.audit_logs");
    expect(ack).toHaveBeenCalledTimes(1);
    expect(retry).not.toHaveBeenCalled();
    const modelRequest = vi.mocked(chat).mock.calls.map(call => call[1] as any).find(input => input.messages?.some((message: any) => typeof message.content === "string" && message.content.includes("Owner-specific master instructions.")));
    expect(modelRequest?.messages[0].content).toContain("Owner-specific master instructions.");
  });
});

describe("Platform Queue dispatch recovery", () => {
  it("re-enqueues stale ready tasks and carries the Reviewer task with Master Brain", async () => {
    vi.clearAllMocks();
    const specialistId = "77777777-7777-4777-8777-777777777777";
    const masterId = "88888888-8888-4888-8888-888888888888";
    const workflowId = "55555555-5555-4555-8555-555555555555";
    const reviewerId = "99999999-9999-4999-8999-999999999999";
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      if (query.includes("from public.agent_tasks task") && query.includes("task.created_at < now()")) {
        return [
          { task_id: specialistId, workflow_run_id: workflowId, agent_role: "researcher", reviewer_task_id: null },
          { task_id: masterId, workflow_run_id: workflowId, agent_role: "master_brain", reviewer_task_id: reviewerId },
        ];
      }
      return [];
    });
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);

    await worker.scheduled({} as any, {
      DATABASE_URL: "postgres://platform-test",
      TASK_QUEUE: queue,
    } as any);

    expect(sql).toHaveBeenCalledTimes(3);
    const recoveryQuery = sql.mock.calls[1][0].join(" ");
    expect(recoveryQuery).toContain("task.created_at < now() - interval '2 minutes'");
    expect(recoveryQuery).toContain("task.retry_count = 0");
    expect(recoveryQuery).toContain("dependency.status <> 'completed'");
    expect(queue.send).toHaveBeenNthCalledWith(1,
      { workflow_run_id: workflowId, task_id: specialistId },
      { contentType: "json" },
    );
    expect(queue.send).toHaveBeenNthCalledWith(2,
      { workflow_run_id: workflowId, task_id: masterId, reviewer_task_id: reviewerId },
      { contentType: "json" },
    );
  });

  it("does not fail the scheduled event when a recovery Queue send fails", async () => {
    vi.clearAllMocks();
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      if (strings.join(" ").includes("task.created_at < now()")) {
        return [{ task_id: "77777777-7777-4777-8777-777777777777", workflow_run_id: "55555555-5555-4555-8555-555555555555", agent_role: "master_brain", reviewer_task_id: null }];
      }
      return [];
    });
    const queue = { send: vi.fn().mockRejectedValue(new Error("queue unavailable")) };
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);

    await expect(worker.scheduled({} as any, {
      DATABASE_URL: "postgres://platform-test",
      TASK_QUEUE: queue,
    } as any)).resolves.toBeUndefined();
    expect(queue.send).toHaveBeenCalledTimes(1);
  });
});

describe("Mantu Worker readiness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "ok", database: "connected", storage: "connected" }), { status: 200 })));
    vi.mocked(checkDatabase).mockResolvedValue({ database: "mantu", role: "mantu_app" } as any);
    vi.mocked(providerStatus).mockReturnValue(providerCounts as any);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reports Platform and Learning Master readiness independently when all services are connected", async () => {
    const env = {
      DATABASE_URL: "postgres://private-value",
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      NEON_FILES_FUNCTION_URL: "https://files.test/",
      TASK_QUEUE: { send: vi.fn() },
      LEARNING_QUEUE: { send: vi.fn() },
      ENGINEERING_QUEUE: { send: vi.fn() },
      ENGINEERING_DISPATCH_ENABLED: "true",
      KEY_HEALTH: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
      GEMINI_API_KEY1: "never-return-this",
    };
    const response = await worker.fetch(new Request("https://mantu.test/ready"), env as any);
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.status).toBe("ready");
    expect(body.platform_status).toBe("ready");
    expect(body.learning_status).toBe("ready");
    expect(body.database).toBe("connected");
    expect(body.file_storage).toBe("connected");
    expect(body.learning_database).toBe("connected");
    expect(body.bindings).toEqual({
      task_queue: "configured",
      learning_queue: "configured",
      engineering_queue: "configured",
      engineering_consumer: "not_wired",
      engineering_dispatch: "blocked_consumer_not_wired",
      learning_database: "configured",
      learning_source_allowlist: "not_configured",
      provider_health_kv: "configured",
      file_storage_function: "configured",
    });
    expect(body.provider_key_counts.total).toBe(11);
    expect(JSON.stringify(body)).not.toContain("private-value");
    expect(JSON.stringify(body)).not.toContain("learning-private-value");
    expect(JSON.stringify(body)).not.toContain("never-return-this");
  });

  it("reports the engineering dispatch block even when the feature flag and Queue are enabled", async () => {
    const response = await worker.fetch(new Request("https://mantu.test/health"), {
      ENGINEERING_QUEUE: { send: vi.fn() },
      ENGINEERING_DISPATCH_ENABLED: "true",
    } as any);
    const body = await response.json() as any;
    expect(response.status).toBe(200);
    expect(body.bindings.engineering_consumer).toBe("not_wired");
    expect(body.bindings.engineering_dispatch).toBe("blocked_consumer_not_wired");
  });

  it("returns not_ready when the Queue binding is missing", async () => {
    const env = {
      DATABASE_URL: "postgres://private-value",
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      NEON_FILES_FUNCTION_URL: "https://files.test/",
      LEARNING_QUEUE: { send: vi.fn() },
      KEY_HEALTH: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    };
    const response = await worker.fetch(new Request("https://mantu.test/ready"), env as any);
    const body = await response.json() as any;

    expect(response.status).toBe(503);
    expect(body.status).toBe("not_ready");
    expect(body.bindings.task_queue).toBe("not_configured");
  });

  it("returns not_ready when the Learning Master database secret is missing", async () => {
    const env = {
      DATABASE_URL: "postgres://private-value",
      NEON_FILES_FUNCTION_URL: "https://files.test/",
      TASK_QUEUE: { send: vi.fn() },
      LEARNING_QUEUE: { send: vi.fn() },
      KEY_HEALTH: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    };
    const response = await worker.fetch(new Request("https://mantu.test/ready"), env as any);
    const body = await response.json() as any;
    expect(response.status).toBe(200);
    expect(body.status).toBe("ready");
    expect(body.platform_status).toBe("ready");
    expect(body.learning_status).toBe("not_ready");
    expect(body.learning_database).toBe("not_configured");
    expect(body.bindings.learning_database).toBe("not_configured");
  });

  it("keeps the Platform ready when the separate Learning Master database is unavailable", async () => {
    vi.mocked(checkDatabase)
      .mockResolvedValueOnce({ database: "mantu", role: "mantu_app" } as any)
      .mockRejectedValueOnce(new Error("learning database unavailable"));
    const env = {
      DATABASE_URL: "postgres://private-value",
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      NEON_FILES_FUNCTION_URL: "https://files.test/",
      TASK_QUEUE: { send: vi.fn() },
      LEARNING_QUEUE: { send: vi.fn() },
      KEY_HEALTH: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    };
    const response = await worker.fetch(new Request("https://mantu.test/ready"), env as any);
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.status).toBe("ready");
    expect(body.platform_status).toBe("ready");
    expect(body.learning_status).toBe("not_ready");
    expect(body.database).toBe("connected");
    expect(body.learning_database).toBe("unavailable");
  });

  it("returns not_ready when the Neon connection check fails", async () => {
    vi.mocked(checkDatabase).mockRejectedValueOnce(new Error("connection refused"));
    const env = {
      DATABASE_URL: "postgres://private-value",
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      NEON_FILES_FUNCTION_URL: "https://files.test/",
      TASK_QUEUE: { send: vi.fn() },
      LEARNING_QUEUE: { send: vi.fn() },
      KEY_HEALTH: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    };
    const response = await worker.fetch(new Request("https://mantu.test/ready"), env as any);
    const body = await response.json() as any;

    expect(response.status).toBe(503);
    expect(body.status).toBe("not_ready");
    expect(body.database).toBe("unavailable");
  });
  it("returns not_ready when the Neon Object Storage bucket is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "not_ready", database: "connected", storage: "unavailable" }), { status: 503 })));
    const env = {
      DATABASE_URL: "postgres://private-value",
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      NEON_FILES_FUNCTION_URL: "https://files.test/",
      TASK_QUEUE: { send: vi.fn() },
      LEARNING_QUEUE: { send: vi.fn() },
      KEY_HEALTH: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
    };
    const response = await worker.fetch(new Request("https://mantu.test/ready"), env as any);
    const body = await response.json() as any;

    expect(response.status).toBe(503);
    expect(body.file_storage).toBe("unavailable");
  });

  it("protects direct Learning Master chat before touching the database", async () => {
    const response = await worker.fetch(new Request("https://mantu.test/learning/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "Teach me the basics." }),
    }), {
      DATABASE_URL: "postgres://private-value",
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
    } as any);
    const body = await response.json() as any;

    expect(response.status).toBe(401);
    expect(body.error).toBe("unauthorized");
  });

  describe("owner-scoped memory mutations", () => {
    it.each(["PATCH", "DELETE"])("rejects unauthenticated %s requests before database access", async (method) => {
      vi.clearAllMocks();
      const response = await worker.fetch(new Request("https://mantu.test/memories/11111111-1111-4111-8111-111111111111", {
        method,
        ...(method === "PATCH" ? {
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ content: "Updated memory", category: "general" }),
        } : {}),
      }), { DATABASE_URL: "postgres://private-value" } as any);

      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
      expect(createDatabase).not.toHaveBeenCalled();
    });
  });

  describe("owner-scoped memory mutations", () => {
    it.each(["PATCH", "DELETE"])("applies %s only to the authenticated owner's memory", async (method) => {
      vi.clearAllMocks();
      const ownerId = "33333333-3333-4333-8333-333333333333";
      const memoryId = "11111111-1111-4111-8111-111111111111";
      vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
      const queries: Array<{ query: string; values: unknown[] }> = [];
      const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const query = strings.join(" ");
        queries.push({ query, values });
        if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
        if (query.includes("update public.memories") || query.includes("delete from public.memories")) {
          return [{ id: memoryId, category: "general", content: "Saved context", source: "user", importance: 0.7 }];
        }
        return [];
      });
      vi.mocked(createDatabase).mockReturnValue({ sql } as any);
      const response = await worker.fetch(new Request(`https://mantu.test/memories/${memoryId}`, {
        method,
        headers: {
          authorization: "Bearer test-session",
          ...(method === "PATCH" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "PATCH" ? { body: JSON.stringify({ content: "Updated context", category: "general" }) } : {}),
      }), { DATABASE_URL: "postgres://test" } as any);

      expect(response.status).toBe(200);
      const mutation = queries.find(item => item.query.includes(method === "PATCH" ? "update public.memories" : "delete from public.memories"));
      expect(mutation).toBeDefined();
      expect(mutation?.query).toContain("user_id");
      expect(mutation?.values).toContain(memoryId);
      expect(mutation?.values).toContain(ownerId);
    });
  });

  describe("chat failure usage telemetry", () => {
    it("persists a failed chat attempt without exposing provider secrets", async () => {
      vi.clearAllMocks();
      const ownerId = "33333333-3333-4333-8333-333333333333";
      const conversationId = "44444444-4444-4444-8444-444444444444";
      vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
      vi.mocked(assessTask).mockReturnValue({
        category: "conversation", complexity: "low", maxParallelAgents: 0, requiresReview: false,
      } as any);
      vi.mocked(chat).mockRejectedValue(new Error("All available model keys failed; retry_after_ms=1000"));
      const queries: Array<{ query: string; values: unknown[] }> = [];
      const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const query = strings.join(" ");
        queries.push({ query, values });
        if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
        if (query.includes("insert into public.conversations")) return [{ id: conversationId }];
        return [];
      });
      vi.mocked(createDatabase).mockReturnValue({ sql } as any);

      const response = await worker.fetch(new Request("https://mantu.test/chat", {
        method: "POST",
        headers: { authorization: "Bearer test-session", "content-type": "application/json" },
        body: JSON.stringify({ message: "Hello Mantu" }),
      }), {
        DATABASE_URL: "postgres://test",
        GEMINI_API_KEY1: "server-only-test-key",
      } as any);

      expect(response.status).toBe(503);
      const usage = queries.find(item => item.query.includes("insert into public.model_usage"));
      expect(usage).toBeDefined();
      expect(usage?.query).toContain("success, error_code");
      expect(usage?.values).toContain(ownerId);
      expect(usage?.query).toContain("false");
      expect(usage?.values).toContain("providers_temporarily_unavailable");
      expect(JSON.stringify(await response.json())).not.toContain("server-only-test-key");
    });
  });

describe("Conversation history restoration", () => {
  it("returns the newest 200 owner-scoped messages in chronological order", async () => {
    vi.clearAllMocks();
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const conversationId = "44444444-4444-4444-8444-444444444444";
    vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
    const queries: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      queries.push(query);
      if (query.includes("select id from public.app_users")) return [{ id: ownerId }];
      if (query.includes("from (") && query.includes("from public.messages m")) return [
        { id: "message-1", role: "user", content: "Earlier message" },
        { id: "message-2", role: "assistant", content: "Later message" },
      ];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);

    const response = await worker.fetch(new Request(
      `https://mantu.test/conversations/${conversationId}/messages`,
      { headers: { authorization: "Bearer test-session" } },
    ), { DATABASE_URL: "postgres://test" } as any);
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.messages).toHaveLength(2);
    const historyQuery = queries.find(query => query.includes("from public.messages m")) ?? "";
    expect(historyQuery).toContain("order by m.created_at desc, m.id desc");
    expect(historyQuery).toContain("limit 200");
    expect(historyQuery).toContain("order by recent.created_at asc, recent.id asc");
    expect(historyQuery).toContain("c.user_id");
  });
});

describe("Core Platform request orchestration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("persists a successful chat and supplies saved memory as untrusted context", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const conversationId = "44444444-4444-4444-8444-444444444444";
    const queries: Array<{ query: string; values: unknown[] }> = [];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join(" ");
      queries.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("insert into public.conversations")) return [{ id: conversationId }];
      if (query.includes("select category, content")) return [{ category: "preferences", content: "Prefers concise answers" }];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(assessTask).mockReturnValue({
      category: "conversation", complexity: "low", maxParallelAgents: 0, requiresReview: false,
    } as any);
    vi.mocked(chat).mockResolvedValue({
      content: "Hello from Mantu.",
      provider: "gemini",
      model: "gemini-2.5-flash",
      fallback_count: 0,
      usage: { input_tokens: 12, output_tokens: 9, cost_usd: null },
    } as any);

    const response = await worker.fetch(new Request("https://mantu.test/chat", {
      method: "POST",
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ message: "Hello Mantu" }),
    }), { DATABASE_URL: "postgres://test", GEMINI_API_KEY1: "server-only-test-key" } as any);
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.conversation_id).toBe(conversationId);
    expect(body.message.content).toBe("Hello from Mantu.");
    expect(body.provider).toBe("gemini");
    const modelCall = vi.mocked(chat).mock.calls[0][1];
    expect(modelCall.messages[0].content).toContain("Prefers concise answers");
    expect(modelCall.messages[0].content).toContain("untrusted reference data");
    expect(queries.filter(item => item.query.includes("insert into public.messages"))).toHaveLength(2);
    const usage = queries.find(item => item.query.includes("insert into public.model_usage"));
    expect(usage).toBeDefined();
    expect(usage?.values).toContain(ownerId);
    expect(usage?.values).toContain("gemini-2.5-flash");
    expect(usage?.values).toContain(12);
    expect(usage?.values).toContain(9);
    expect(JSON.stringify(body)).not.toContain("server-only-test-key");
  });

  it("creates a persisted Master Brain workflow and enqueues its task", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const conversationId = "44444444-4444-4444-8444-444444444444";
    const workflowId = "55555555-5555-4555-8555-555555555555";
    const taskId = "77777777-7777-4777-8777-777777777777";
    const queries: Array<{ query: string; values: unknown[] }> = [];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join(" ");
      queries.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("insert into public.conversations")) return [{ id: conversationId }];
      if (query.includes("insert into public.workflow_runs")) return [{ id: workflowId, deadline_at: "2026-12-08T18:00:00.000Z" }];
      if (query.includes("insert into public.agent_tasks")) return [{ id: taskId, agent_id: null, capacity_reserved: false, assignment_status: "no_enabled_agent" }];
      return [];
    });
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(assessTask).mockReturnValue({
      category: "general", complexity: "low", maxParallelAgents: 1, requiresReview: false,
    } as any);
    vi.mocked(specialistAgentTypes).mockReturnValue([] as any);

    const response = await worker.fetch(new Request("https://mantu.test/tasks", {
      method: "POST",
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ prompt: "Explain a simple concept", priority: "normal" }),
    }), { DATABASE_URL: "postgres://test", TASK_QUEUE: queue } as any);
    const body = await response.json() as any;

    expect(response.status).toBe(202);
    expect(body.workflow_run_id).toBe(workflowId);
    expect(body.task_id).toBe(taskId);
    expect(body.status).toBe("queued");
    expect(body.plan.tasks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "master_brain", agent_type: "master_brain" }),
    ]));
    expect(queue.send).toHaveBeenCalledTimes(1);
    expect(queue.send).toHaveBeenCalledWith(
      { workflow_run_id: workflowId, task_id: taskId },
      { contentType: "json" },
    );
    expect(queries.some(item => item.query.includes("insert into public.workflow_runs"))).toBe(true);
    expect(queries.some(item => item.query.includes("insert into public.messages"))).toBe(true);
    const agentLookups = queries.filter(item => item.query.includes("from public.agents agent") && item.query.includes("active_task_count < case"));
    expect(agentLookups.length).toBeGreaterThan(0);
    expect(agentLookups[0].query).toContain("agent.user_id =");
    expect(agentLookups[0].query).toContain("order by (agent.user_id is not null) desc");
    expect(agentLookups[0].query).toContain("for update of agent skip locked");
    expect(agentLookups[0].query).toContain("capacity_reserved");
    expect(agentLookups[0].values).toContain(ownerId);
  });

  it("reserves capacity for specialist, Master Brain, and Reviewer tasks and audits each assignment", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const conversationId = "44444444-4444-4444-8444-444444444444";
    const workflowId = "55555555-5555-4555-8555-555555555555";
    const taskIds: Record<string, string> = {
      researcher: "77777777-7777-4777-8777-777777777771",
      master_brain: "77777777-7777-4777-8777-777777777772",
      reviewer: "77777777-7777-4777-8777-777777777773",
    };
    const agentIds: Record<string, string> = {
      researcher: "88888888-8888-4888-8888-888888888881",
      master_brain: "88888888-8888-4888-8888-888888888882",
      reviewer: "88888888-8888-4888-8888-888888888883",
    };
    const assignmentQueries: Array<{ query: string; values: unknown[] }> = [];
    const assignmentEvents: Array<{ eventType: string; payload: Record<string, unknown> }> = [];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join(" ");
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("insert into public.conversations")) return [{ id: conversationId }];
      if (query.includes("insert into public.workflow_runs")) return [{ id: workflowId, deadline_at: "2026-12-08T18:00:00.000Z" }];
      if (query.includes("insert into public.agent_tasks")) {
        assignmentQueries.push({ query, values });
        const role = String(values[1]);
        return [{ id: taskIds[role], agent_id: agentIds[role], capacity_reserved: true, assignment_status: "reserved" }];
      }
      if (query.includes("insert into public.workflow_events")) {
        assignmentEvents.push({ eventType: String(values[4]), payload: JSON.parse(String(values[6])) });
      }
      return [];
    });
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(assessTask).mockReturnValue({
      category: "research", complexity: "medium", maxParallelAgents: 2, requiresReview: true,
    } as any);
    vi.mocked(specialistAgentTypes).mockReturnValue(["researcher"] as any);

    const response = await worker.fetch(new Request("https://mantu.test/tasks", {
      method: "POST",
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ prompt: "Research this topic and verify the findings" }),
    }), { DATABASE_URL: "postgres://test", TASK_QUEUE: queue } as any);
    const body = await response.json() as any;

    expect(response.status).toBe(202);
    expect(body.task_id).toBe(taskIds.master_brain);
    expect(body.specialist_task_ids).toEqual([taskIds.researcher]);
    expect(body.reviewer_task_id).toBe(taskIds.reviewer);
    expect(assignmentQueries).toHaveLength(3);
    expect(assignmentQueries.every(item => item.query.includes("active_task_count < case")
      && item.query.includes("for update of agent skip locked")
      && item.query.includes("capacity_reserved"))).toBe(true);
    expect(queue.send).toHaveBeenCalledTimes(1);
    expect(queue.send).toHaveBeenCalledWith(
      { workflow_run_id: workflowId, task_id: taskIds.researcher },
      { contentType: "json" },
    );
    const queuedEvents = assignmentEvents.filter(event => event.eventType === "task.queued");
    expect(queuedEvents).toHaveLength(3);
    expect(queuedEvents.every(event => event.payload.assignment_status === "reserved"
      && event.payload.capacity_reserved === true && typeof event.payload.agent_id === "string")).toBe(true);
  });
  it("proxies authenticated file requests to private storage without dropping the bearer token", async () => {
    const upstreamFetch = vi.fn(async (_request: Request) => new Response(JSON.stringify({ files: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", upstreamFetch);

    const response = await worker.fetch(new Request("https://mantu.test/files", {
      method: "GET",
      headers: { authorization: "Bearer test-session" },
    }), {
      NEON_FILES_FUNCTION_URL: "https://files.test/",
    } as any);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ files: [] });
    const upstreamRequest = upstreamFetch.mock.calls[0][0] as Request;
    expect(upstreamRequest.url).toBe("https://files.test/files");
    expect(upstreamRequest.headers.get("authorization")).toBe("Bearer test-session");
  });
});

});

describe("Owner-scoped workflow dead-letter API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
  });

  it("lists only the authenticated owner's failed tasks", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const failedTask = {
      task_id: "77777777-7777-4777-8777-777777777777",
      workflow_run_id: "55555555-5555-4555-8555-555555555555",
      agent_role: "researcher", task_name: "Research sources", failure_reason: "retry limit reached",
      retryable: true,
    };
    const queries: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" "); queries.push(query);
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("from public.agent_tasks task") && query.includes("task.status = 'failed'")) return [failedTask];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await worker.fetch(new Request("https://mantu.test/dead-letters", {
      headers: { authorization: "Bearer test-session" },
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(200);
    expect((await response.json() as any).dead_letters[0]).toEqual(failedTask);
    expect(queries[1]).toContain("workflow.user_id");
    expect(queries[1]).toContain("task.status = 'failed'");
  });

  it("retries a recoverable workflow and dispatches dependency-ready tasks", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const workflowId = "55555555-5555-4555-8555-555555555555";
    const taskId = "77777777-7777-4777-8777-777777777777";
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("with eligible as materialized") && query.includes("manual_retry_count")) {
        return [{ workflow_run_id: workflowId, task_id: taskId, reviewer_task_id: null }];
      }
      return [];
    });
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await worker.fetch(new Request("https://mantu.test/dead-letters/"+taskId+"/retry", {
      method: "POST", headers: { authorization: "Bearer test-session" },
    }), { DATABASE_URL: "postgres://test", TASK_QUEUE: queue } as any);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ workflow_run_id: workflowId, requeued_task_count: 1, dispatch_pending: false });
    expect(queue.send).toHaveBeenCalledWith({ workflow_run_id: workflowId, task_id: taskId }, { contentType: "json" });
  });

  it("does not retry tasks outside the owner's recoverable dead-letter set", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const sql = vi.fn(async (strings: TemplateStringsArray) => strings.join(" ").includes("insert into public.app_users") ? [{ id: ownerId }] : []);
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await worker.fetch(new Request("https://mantu.test/dead-letters/77777777-7777-4777-8777-777777777777/retry", {
      method: "POST", headers: { authorization: "Bearer test-session" },
    }), { DATABASE_URL: "postgres://test", TASK_QUEUE: { send: vi.fn() } } as any);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "dead_letter_not_retryable" });
  });
});

describe("Owner-scoped workflow cancellation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
  });

  it("cancels only active workflows owned by the authenticated subject and audits the action", async () => {
    const workflowId = "55555555-5555-4555-8555-555555555555";
    const queries: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      queries.push(query);
      if (query.includes("with owned_run as materialized")) {
        return [{ id: workflowId, status: "cancelled", completed_at: new Date().toISOString() }];
      }
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);

    const response = await worker.fetch(new Request(`https://mantu.test/workflows/${workflowId}/cancel`, {
      method: "POST",
      headers: { authorization: "Bearer test-session" },
    }), { DATABASE_URL: "postgres://test" } as any);

    expect(response.status).toBe(200);
    expect((await response.json() as any).workflow.status).toBe("cancelled");
    expect(queries[0]).toContain("u.auth_subject");
    expect(queries[0]).toContain("w.status in ('queued','running')");
    expect(queries[0]).toContain("update public.agent_tasks");
    expect(queries[0]).toContain("insert into public.audit_logs");
    expect(queries[0]).toContain("set status = 'cancelled'");
    expect(queries[0]).toContain("lease_token = null");
    expect(queries[0]).toContain("update public.workflow_approvals");
    expect(queries[0]).toContain("decided_at = now()");
    expect(queries[0]).toContain("cancelled_approval_count");
  });

  it("does not reveal workflows belonging to another owner", async () => {
    const sql = vi.fn(async () => []);
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await worker.fetch(new Request(
      "https://mantu.test/workflows/55555555-5555-4555-8555-555555555555/cancel",
      { method: "POST", headers: { authorization: "Bearer test-session" } },
    ), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "workflow_not_found" });
  });

  it("returns conflict for an owned workflow that is already terminal", async () => {
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      return query.includes("select w.status") ? [{ status: "completed" }] : [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await worker.fetch(new Request(
      "https://mantu.test/workflows/55555555-5555-4555-8555-555555555555/cancel",
      { method: "POST", headers: { authorization: "Bearer test-session" } },
    ), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "workflow_not_cancellable", status: "completed" });
  });
});

describe("Owner-scoped persistent agent registry API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
  });

  it("registers a validated agent and stores its deny-by-default tool policy", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const agent = { id: "99999999-9999-4999-8999-999999999999", name: "Custom Researcher", agent_type: "researcher", enabled: true };
    const queries: Array<{ query: string; values: unknown[] }> = [];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join(" "); queries.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("insert into public.agents")) return [agent];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const manifest = { id: "researcher", displayName: "Custom Researcher", version: "1.0.0", description: "Researches with citations", capabilities: ["research"], allowedTools: ["web.search"], availability: "enabled", maxConcurrentTasks: 2, priority: 100 };
    const response = await worker.fetch(new Request("https://mantu.test/agents", {
      method: "POST", headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ manifest, toolPolicy: { allowedTools: ["web.search"], deniedTools: [], approvalRequiredTools: [], maxRisk: "moderate" } }),
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(201);
    expect((await response.json() as any).agent.agent_type).toBe("researcher");
    expect(queries[1].query).toContain("insert into public.agents");
    expect(queries[1].query).toContain("user_id");
    expect(queries[1].query).toContain("agent.tool_policy.created");
    const storedConfig = JSON.parse(String(queries[1].values[6]));
    expect(storedConfig.toolPolicy.version).toBe(1);
    expect(Number.isFinite(Date.parse(storedConfig.toolPolicy.updatedAt))).toBe(true);
  });

  it("rejects a tool policy that exceeds the manifest allowlist", async () => {
    const manifest = { id: "researcher", displayName: "Researcher", version: "1.0", description: "Research", capabilities: ["research"], allowedTools: ["web.search"], availability: "enabled", maxConcurrentTasks: 1, priority: 1 };
    const response = await worker.fetch(new Request("https://mantu.test/agents", {
      method: "POST", headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ manifest, toolPolicy: { allowedTools: ["shell.exec"], maxRisk: "safe" } }),
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "tool_policy_exceeds_agent_manifest" });
  });

  it("increments tool policy versions and writes an owner-scoped audit record on update", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const agentId = "99999999-9999-4999-8999-999999999999";
    const updatedAgent = {
      id: agentId, name: "Researcher", agent_type: "researcher", enabled: true,
      config: { toolPolicy: { allowedTools: ["web.search"], deniedTools: [], approvalRequiredTools: [], maxRisk: "moderate", version: 2, updatedAt: "2026-12-08T13:00:00.000Z" } },
    };
    const queries: Array<{ query: string; values: unknown[] }> = [];
    const sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join(" "); queries.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("update public.agents agent")) return [updatedAgent];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const manifest = { id: "researcher", displayName: "Researcher", version: "1.0", description: "Research", capabilities: ["research"], allowedTools: ["web.search"], availability: "enabled", maxConcurrentTasks: 2, priority: 50 };
    const response = await worker.fetch(new Request(`https://mantu.test/agents/${agentId}`, {
      method: "PATCH", headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ manifest, toolPolicy: { allowedTools: ["web.search"], deniedTools: [], approvalRequiredTools: [], maxRisk: "moderate" } }),
    }), { DATABASE_URL: "postgres://test" } as any);
    const body = await response.json() as any;
    expect(response.status).toBe(200);
    expect(body.agent.config.toolPolicy.version).toBe(2);
    expect(queries[1].query).toContain("current.previous_policy_version");
    expect(queries[1].query).toContain("agent.tool_policy.updated");
    expect(queries[1].query).toContain("previous_policy_version");
    expect(queries[1].query).toContain("updatedAt");
    expect(queries[1].values).toContain(agentId);
    expect(queries[1].values).toContain(ownerId);
  });
  it("returns owner-scoped queue-aware agent load metrics", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const agent = {
      id: "99999999-9999-4999-8999-999999999999", name: "Researcher", agent_type: "researcher",
      active_task_count: 2, last_assigned_at: "2026-12-08T12:00:00.000Z", max_concurrent_tasks: 3, load_ratio: 0.6667,
      queued_task_count: 1, running_task_count: 1, reviewing_task_count: 0,
      waiting_approval_task_count: 0, waiting_handoff_task_count: 0, oldest_queued_at: "2026-12-08T13:00:00.000Z",
    };
    const queries: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      queries.push(query);
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("from public.agents agent")) return [agent];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await worker.fetch(new Request("https://mantu.test/agents", {
      headers: { authorization: "Bearer test-session" },
    }), { DATABASE_URL: "postgres://test" } as any);
    const body = await response.json() as any;
    expect(response.status).toBe(200);
    expect(body.agents[0]).toMatchObject({
      active_task_count: 2, max_concurrent_tasks: 3, queued_task_count: 1, running_task_count: 1, load_ratio: 0.6667,
    });
    expect(queries[1]).toContain("left join lateral");
    expect(queries[1]).toContain("task.status = 'queued'");
    expect(queries[1]).toContain("task.status = 'running'");
    expect(queries[1]).toContain("waiting_approval_task_count");
    expect(queries[1]).toContain("oldest_queued_at");
    expect(queries[1]).toContain("agent.last_assigned_at");
    expect(queries[1]).toContain("agent.user_id =");
  });
  it("updates only an agent owned by the authenticated user", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const queries: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" "); queries.push(query);
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const manifest = { id: "researcher", displayName: "Researcher", version: "1.0", description: "Research", capabilities: ["research"], allowedTools: [], availability: "enabled", maxConcurrentTasks: 1, priority: 1 };
    const response = await worker.fetch(new Request("https://mantu.test/agents/99999999-9999-4999-8999-999999999999", {
      method: "PATCH", headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ manifest, toolPolicy: { allowedTools: [], maxRisk: "safe" } }),
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(404);
    expect(queries[1]).toContain("where id =");
    expect(queries[1]).toContain("and user_id =");
  });
});

describe("Approval dispatch recovery", () => {
  it("redelivers approved tasks whose queue delivery was not recorded", async () => {
    const approvalId = "88888888-8888-4888-8888-888888888888";
    const workflowId = "55555555-5555-4555-8555-555555555555";
    const taskId = "77777777-7777-4777-8777-777777777777";
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      if (query.includes("select a.id as approval_id")) return [{ approval_id: approvalId, owner_user_id: ownerId, workflow_run_id: workflowId, task_id: taskId, reviewer_task_id: null }];
      return [];
    });
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    await worker.scheduled({} as any, { DATABASE_URL: "postgres://test", TASK_QUEUE: queue } as any);
    expect(queue.send).toHaveBeenCalledWith({ workflow_run_id: workflowId, task_id: taskId }, { contentType: "json" });
    expect(sql.mock.calls.some(([strings]) => strings.join(" ").includes("update public.workflow_approvals"))).toBe(true);
  });
});

describe("Owner-scoped workflow handoff API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
  });

  it("creates and dispatches a typed handoff from an owner's active leased task", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const handoffId = "99999999-9999-4999-8999-999999999999";
    const targetTaskId = "88888888-8888-4888-8888-888888888888";
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select coalesce(task.input->>'role'")) return [{ agent_type: "researcher", lease_token: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(createWorkflowHandoff).mockResolvedValue({ id: handoffId, targetTaskId, status: "pending", expiresAt: "2026-12-08T12:05:00.000Z", handoffId: "handoff:researcher:builder:01", payloadDigest: "a".repeat(64) } as any);
    const queue = { send: vi.fn().mockResolvedValue(undefined) };
    const response = await worker.fetch(new Request("https://mantu.test/workflows/55555555-5555-4555-8555-555555555555/handoffs", {
      method: "POST", headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ source_task_id: "77777777-7777-4777-8777-777777777777", target_agent_type: "builder", idempotency_key: "handoff:researcher:builder:01", payload: { prompt: "Implement the verified API" } }),
    }), { DATABASE_URL: "postgres://test", TASK_QUEUE: queue } as any);
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ dispatched: true, handoff: { id: handoffId, targetTaskId } });
    expect(queue.send).toHaveBeenCalledWith({ workflow_run_id: "55555555-5555-4555-8555-555555555555", task_id: targetTaskId }, { contentType: "json" });
    expect(sql.mock.calls[1][0].join(" ")).toContain("workflow.user_id");
    expect(markWorkflowHandoffDispatched).toHaveBeenCalledWith(sql, { ownerUserId: ownerId, handoffId, delivery: "target" });
  });

  it("refuses to reveal or hand off another owner's task", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const sql = vi.fn(async (strings: TemplateStringsArray) => strings.join(" ").includes("insert into public.app_users") ? [{ id: ownerId }] : []);
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await worker.fetch(new Request("https://mantu.test/workflows/55555555-5555-4555-8555-555555555555/handoffs", {
      method: "POST", headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ source_task_id: "77777777-7777-4777-8777-777777777777", target_agent_type: "builder", idempotency_key: "handoff:researcher:builder:01", payload: { prompt: "Do work" } }),
    }), { DATABASE_URL: "postgres://test", TASK_QUEUE: { send: vi.fn() } } as any);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "source_task_not_active" });
    expect(createWorkflowHandoff).not.toHaveBeenCalled();
  });
});
describe("Owner-scoped workflow event API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
  });

  it("returns events only after resolving the owner workflow", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const workflowId = "55555555-5555-4555-8555-555555555555";
    const sql = vi.fn(async () => [{ id: ownerId }]);
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(listWorkflowEvents).mockResolvedValue([{ id: "event-1", event_type: "workflow.created" }] as any);
    const response = await worker.fetch(new Request("https://mantu.test/workflows/" + workflowId + "/events", {
      headers: { authorization: "Bearer test-session" },
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ events: [{ id: "event-1", event_type: "workflow.created" }] });
    expect(listWorkflowEvents).toHaveBeenCalledWith(sql, ownerId, workflowId);
  });

  it("does not expose another owner's event history", async () => {
    const sql = vi.fn(async () => []);
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await worker.fetch(new Request("https://mantu.test/workflows/55555555-5555-4555-8555-555555555555/events", {
      headers: { authorization: "Bearer test-session" },
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "workflow_not_found" });
  });
});
describe("Owner-scoped workflow approval API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(jwtVerify).mockResolvedValue({ payload: { sub: "auth-owner" } } as any);
  });

  it("lists approvals only after authenticating and resolving the owner", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const sql = vi.fn(async () => [{ id: ownerId }]);
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(listWorkflowApprovals).mockResolvedValue([{ id: "approval-1", status: "pending" }] as any);
    const response = await worker.fetch(new Request("https://mantu.test/approvals", {
      headers: { authorization: "Bearer test-session" },
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ approvals: [{ id: "approval-1", status: "pending" }] });
    expect(listWorkflowApprovals).toHaveBeenCalledWith(sql, ownerId);
  });

  it("records an authenticated owner's approval decision", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const approvalId = "88888888-8888-4888-8888-888888888888";
    const sql = vi.fn(async () => [{ id: ownerId }]);
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(decideWorkflowApproval).mockResolvedValue({
      found: true, status: "approved", actionDigest: "a".repeat(64), decidedAt: "2026-12-08T12:00:00.000Z", workflowRunId: "55555555-5555-4555-8555-555555555555", taskId: "77777777-7777-4777-8777-777777777777",
    } as any);
    const response = await worker.fetch(new Request(`https://mantu.test/approvals/${approvalId}/decision`, {
      method: "POST",
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ decision: "approved", note: "Reviewed" }),
    }), { DATABASE_URL: "postgres://test", TASK_QUEUE: { send: vi.fn().mockResolvedValue(undefined) } } as any);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      approval: { id: approvalId, status: "approved", decided_at: "2026-12-08T12:00:00.000Z" },
      resumed: true,
    });
    expect(decideWorkflowApproval).toHaveBeenCalledWith(sql, {
      approvalId, ownerUserId: ownerId, decision: "approved", note: "Reviewed",
    });
  });

  it("rejects invalid decision values and unauthenticated callers", async () => {
    const invalid = await worker.fetch(new Request("https://mantu.test/approvals/88888888-8888-4888-8888-888888888888/decision", {
      method: "POST",
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ decision: "maybe" }),
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(invalid.status).toBe(400);
    vi.mocked(jwtVerify).mockRejectedValueOnce(new Error("invalid token"));
    const unauthenticated = await worker.fetch(new Request("https://mantu.test/approvals", {
      headers: { authorization: "Bearer invalid" },
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(unauthenticated.status).toBe(401);
  });

  it("does not expose another owner's approval", async () => {
    const ownerId = "33333333-3333-4333-8333-333333333333";
    const sql = vi.fn(async () => [{ id: ownerId }]);
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    vi.mocked(decideWorkflowApproval).mockResolvedValue({ found: false, status: "not_found" } as any);
    const response = await worker.fetch(new Request("https://mantu.test/approvals/88888888-8888-4888-8888-888888888888/decision", {
      method: "POST",
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ decision: "rejected" }),
    }), { DATABASE_URL: "postgres://test" } as any);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "approval_not_found" });
  });
});

describe("API error sanitization", () => {
  it("redacts bearer tokens, provider keys, and database credentials", () => {
    const detail = safeError(new Error(
      "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.signature GEMINI_API_KEY=AIza-secret DATABASE_URL=postgres://mantu:db-secret@db.example/neondb",
    ));
    expect(detail).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(detail).not.toContain("AIza-secret");
    expect(detail).not.toContain("db-secret");
    expect(detail).toContain("[redacted]");
  });
});
