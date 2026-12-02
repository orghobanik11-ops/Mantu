import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "./index";
import { checkDatabase } from "@mantu/db";
import { providerStatus } from "@mantu/ai-router";

vi.mock("@mantu/db", () => ({
  createDatabase: vi.fn(),
  checkDatabase: vi.fn(),
}));
vi.mock("@mantu/ai-router", () => ({
  chat: vi.fn(),
  providerStatus: vi.fn(),
  verifyProviderKeys: vi.fn(),
}));
vi.mock("@mantu/orchestrator", () => ({
  assessTask: vi.fn(),
  masterBrainSystemPrompt: vi.fn(() => "Master Brain"),
  specialistAgentTypes: vi.fn(() => []),
}));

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

describe("Mantu Worker readiness", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ status: "ok", database: "connected", storage: "connected" }), { status: 200 })));
    vi.mocked(checkDatabase).mockResolvedValue({ database: "mantu", role: "mantu_app" } as any);
    vi.mocked(providerStatus).mockReturnValue(providerCounts as any);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reports ready only when both Neon databases, both Queue bindings, KV, and Neon Object Storage are connected", async () => {
    const env = {
      DATABASE_URL: "postgres://private-value",
      LEARNING_DATABASE_URL: "postgres://learning-private-value",
      NEON_FILES_FUNCTION_URL: "https://files.test/",
      TASK_QUEUE: { send: vi.fn() },
      LEARNING_QUEUE: { send: vi.fn() },
      KEY_HEALTH: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
      GEMINI_API_KEY1: "never-return-this",
    };
    const response = await worker.fetch(new Request("https://mantu.test/ready"), env as any);
    const body = await response.json() as any;

    expect(response.status).toBe(200);
    expect(body.status).toBe("ready");
    expect(body.database).toBe("connected");
    expect(body.file_storage).toBe("connected");
    expect(body.learning_database).toBe("connected");
    expect(body.bindings).toEqual({
      task_queue: "configured",
      learning_queue: "configured",
      learning_database: "configured",
      provider_health_kv: "configured",
      file_storage_function: "configured",
    });
    expect(body.provider_key_counts.total).toBe(11);
    expect(JSON.stringify(body)).not.toContain("private-value");
    expect(JSON.stringify(body)).not.toContain("learning-private-value");
    expect(JSON.stringify(body)).not.toContain("never-return-this");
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
    expect(response.status).toBe(503);
    expect(body.learning_database).toBe("not_configured");
    expect(body.bindings.learning_database).toBe("not_configured");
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

  it("protects Learning Master data routes before touching the database", async () => {
    const response = await worker.fetch(new Request("https://mantu.test/learning/curricula"), {
      DATABASE_URL: "postgres://private-value",
    } as any);
    const body = await response.json() as any;

    expect(response.status).toBe(401);
    expect(body.error).toBe("unauthorized");
  });

});
