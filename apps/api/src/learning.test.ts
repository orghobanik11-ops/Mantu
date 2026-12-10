import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabase } from "@mantu/db";
import { handleLearningRequest } from "./learning.js";
import { chat } from "@mantu/ai-router";

vi.mock("@mantu/db", () => ({ createDatabase: vi.fn() }));
vi.mock("@mantu/ai-router", () => ({ chat: vi.fn() }));

const ownerId = "00000000-0000-4000-8000-000000000001";
const assessmentId = "00000000-0000-4000-8000-000000000002";
const questions = [
  { id: "q1", prompt: "One plus one?", options: ["1", "2"], correctOptionIndex: 1, explanation: "1 + 1 = 2." },
  { id: "q2", prompt: "Two plus two?", options: ["3", "4"], correctOptionIndex: 1, explanation: "2 + 2 = 4." },
  { id: "q3", prompt: "Three plus three?", options: ["6", "7"], correctOptionIndex: 0, explanation: "3 + 3 = 6." },
];

describe("Learning Master assessment API", () => {
  const calls: { query: string; values: unknown[] }[] = [];
  let sql: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    calls.length = 0;
    sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select a.id, a.topic_id, a.assessment_type")) return [{
        id: assessmentId, topic_id: "00000000-0000-4000-8000-000000000003",
        assessment_type: "quiz", questions, score: null, mastery_threshold: "0.850",
      }];
      if (query.includes("update learning.assessments")) return [{ id: assessmentId }];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    (sql as any).transaction = vi.fn(async (queries: Array<Promise<unknown>>) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    });
  });

  it("creates curriculum topics and audit record in one atomic statement", async () => {
    const curriculumId = "00000000-0000-4000-8000-000000000082";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("with created as") && query.includes("audit_insert as")) {
        return [{ id: curriculumId, topic_count: 4 }];
      }
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/curricula", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ topic: "PostgreSQL fundamentals", description: "Learn database foundations." }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(201);
    expect(await response!.json()).toMatchObject({ curriculum_id: curriculumId, topic_count: 4, status: "created" });
    const write = calls.find(call => call.query.includes("with created as"));
    expect(write?.query).toContain("insert into learning.curriculum_topics");
    expect(write?.query).toContain("insert into learning.audit_events");
    expect(write?.query).toContain("cross join audit_insert");
    expect(calls.filter(call => call.query.includes("curriculum.created"))).toHaveLength(1);
  });

  it("rejects oversized Learning API request bodies before parsing or database access", async () => {
    const oversized = "x".repeat(256 * 1024 + 1);
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/chat", {
      method: "POST", headers: { "content-type": "application/json" }, body: oversized,
    }), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(413);
    expect(await response!.json()).toMatchObject({ error: "request_body_too_large", max_bytes: 256 * 1024 });
    expect(calls).toHaveLength(0);
  });

  it("keeps the 413 response when an oversized streamed body refuses cancellation", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(256 * 1024 + 1));
      },
      cancel() {
        throw new Error("upstream stream refused cancellation");
      },
    });
    const request = new Request("https://mantu.test/learning/chat", {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit);

    const response = await handleLearningRequest(request,
      { LEARNING_DATABASE_URL: "postgres://learning" },
      { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(413);
    expect(await response!.json()).toMatchObject({ error: "request_body_too_large", max_bytes: 256 * 1024 });
    expect(calls).toHaveLength(0);
  });

  it("creates an owner-scoped engineering run with dependency-aware outbox entries", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("with run_insert as")) return [{
        run_id: "00000000-0000-4000-8000-000000000010",
        task_count: 2,
        ready_task_count: 1,
      }];
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/engineering-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Implement safe worker",
        repository: "orghobanik11-ops/Mantu",
        base_ref: "architecture/two-brain-foundation",
        work_branch: "engineering/safe-worker",
        // Deliberately reverse dependency order: persistence must topologically sort it.
        tasks: [
          { id: "worker", title: "Add worker", instructions: "Implement bounded worker", depends_on: ["schema"] },
          { id: "schema", title: "Add schema", instructions: "Create additive migration", acceptance_criteria: ["Migration is additive"] },
        ],
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    const body = await response!.json() as any;
    expect(response!.status).toBe(201);
    expect(body).toMatchObject({ task_count: 2, ready_task_count: 1, status: "queued", dispatch_status: "outbox_pending" });
    const insert = calls.find(call => call.query.includes("with run_insert as"));
    expect(insert).toBeDefined();
    expect(insert!.query).toContain("learning.engineering_runs");
    expect(insert!.query).toContain("learning.engineering_tasks");
    expect(insert!.query).toContain("learning.engineering_task_outbox");
    const serialized = insert!.values.find(value => typeof value === "string" && value.includes("acceptance_criteria"));
    expect(serialized).toBeDefined();
    const taskData = JSON.parse(String(serialized));
    expect(taskData).toHaveLength(2);
    expect(taskData.map((task: any) => task.title)).toEqual(["Add schema", "Add worker"]);
    expect(taskData[1].depends_on).toEqual([taskData[0].id]);
  });

  it("rejects cyclic engineering plans before writing run records", async () => {
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/engineering-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Invalid plan",
        repository: "orghobanik11-ops/Mantu",
        base_ref: "feature/base",
        work_branch: "feature/work",
        tasks: [
          { id: "a", title: "Task A", instructions: "A", depends_on: ["b"] },
          { id: "b", title: "Task B", instructions: "B", depends_on: ["a"] },
        ],
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(400);
    expect((await response!.json() as any).error).toMatch(/cycle/i);
    expect(calls.some(call => call.query.includes("with run_insert as"))).toBe(false);
  });

  it("rejects engineering plans with invalid task metadata", async () => {
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/engineering-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Invalid task",
        repository: "orghobanik11-ops/Mantu",
        base_ref: "feature/base",
        work_branch: "feature/work",
        tasks: [{ id: "a", title: "", instructions: "Missing title" }],
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(400);
    expect((await response!.json() as any).error).toBe("engineering_task_title_or_instructions_invalid");
    expect(calls.some(call => call.query.includes("with run_insert as"))).toBe(false);
  });

  it("rejects protected branches and malformed repository identifiers", async () => {
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/engineering-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Do not target production",
        repository: "orghobanik11-ops/Mantu",
        base_ref: "feature/base",
        work_branch: "main",
        tasks: [{ id: "a", title: "Task", instructions: "Task instructions" }],
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(400);
    expect((await response!.json() as any).error).toBe("invalid_engineering_run_metadata_or_protected_branch");
    expect(calls.some(call => call.query.includes("with run_insert as"))).toBe(false);
  });

  it("pauses an owned engineering run and records an audit transition", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("engineering_run.paused")) return [{ id: "00000000-0000-4000-8000-000000000010" }];
      return [];
    });
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/engineering-runs/00000000-0000-4000-8000-000000000010/pause",
      { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(200);
    expect(await response!.json()).toMatchObject({ status: "paused" });
    const update = calls.find(call => call.query.includes("engineering_run.paused"));
    expect(update!.query).toContain("owner_user_id = ?");
    expect(update!.query).toContain("status in ('queued','running')");
  });

  it("requeues acknowledged and in-flight outbox rows when resuming queued or retry-wait tasks", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("update learning.engineering_runs") && query.includes("status = 'queued'")) {
        return [{ id: "00000000-0000-4000-8000-000000000010", owner_user_id: ownerId }];
      }
      if (query.includes("engineering_run.resumed")) return [{ dispatch_rows_created: 2, dispatch_rows_exhausted: 1 }];
      return [];
    });
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/engineering-runs/00000000-0000-4000-8000-000000000010/resume",
      { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(200);
    expect(await response!.json()).toMatchObject({ status: "queued", dispatch_rows_created: 2, dispatch_rows_exhausted: 1 });
    const runFence = calls.find(call => call.query.includes("update learning.engineering_runs") && call.query.includes("status = 'queued'"));
    const resume = calls.find(call => call.query.includes("engineering_run.resumed"));
    expect(runFence!.query).toContain("status in ('paused','queued')");
    expect(runFence!.query).not.toContain("learning.engineering_tasks");
    expect(runFence!.query).not.toContain("learning.engineering_task_outbox");
    expect(resume!.query).toContain("r.status = 'queued'");
    expect(resume!.query).toContain("t.status in ('queued','retry_wait')");
    expect(resume!.query).toContain("t.next_run_at");
    expect(resume!.query).toContain("on conflict (idempotency_key) do update");
    expect(resume!.query).toContain("then 'failed' else 'pending' end");
    expect(resume!.query).toContain("engineering_dispatch_attempts_exhausted");
    expect(resume!.query).toContain("status in ('sent','dispatching','failed')");
    expect(resume!.query).toContain("attempts >= 10");
    expect(resume!.query).toContain("lease_expires_at = null");
    expect(resume!.query).toContain("sent_at = case when learning.engineering_task_outbox.attempts >= 10");
    expect(resume!.query).toContain("then learning.engineering_task_outbox.sent_at else null end");
    expect(resume!.query).toContain("greatest(learning.engineering_task_outbox.next_attempt_at, excluded.next_attempt_at)");
    expect(resume!.query).not.toContain("update learning.engineering_runs");
  });

  it("cancels an engineering run, clears leases, and cancels pending outbox entries", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("update learning.engineering_runs") && query.includes("status = 'cancelled'")) {
        return [{ id: "00000000-0000-4000-8000-000000000010" }];
      }
      if (query.includes("engineering_run.cancelled")) return [{ tasks_cancelled: 2 }];
      return [];
    });
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/engineering-runs/00000000-0000-4000-8000-000000000010/cancel",
      { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(200);
    expect(await response!.json()).toMatchObject({ status: "cancelled", tasks_cancelled: 2 });
    const runFence = calls.find(call => call.query.includes("update learning.engineering_runs") && call.query.includes("status = 'cancelled'"));
    const cleanup = calls.find(call => call.query.includes("engineering_run.cancelled"));
    expect(runFence!.query).toContain("status in ('draft','queued','running','paused','blocked','cancelled')");
    expect(runFence!.query).not.toContain("learning.engineering_tasks");
    expect(cleanup!.query).toContain("locked_tasks as materialized");
    expect(cleanup!.query).toContain("for update of task");
    expect(cleanup!.query).toContain("lease_token = null");
    expect(cleanup!.query).toContain("learning.engineering_task_outbox");
    expect(cleanup!.query.indexOf("for update of task")).toBeLessThan(cleanup!.query.indexOf("update learning.engineering_task_outbox"));
    expect(cleanup!.query).not.toContain("learning.engineering_runs");
  });

  it("does not expose assessment answer keys before submission", async () => {
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/assessments"),
      { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(200);
    const query = calls.find(call => call.query.includes("from learning.assessments a"));
    expect(query).toBeDefined();
    expect(query!.query).toContain("case when a.score is not null then a.evaluation->'review' else null end");
    expect(query!.query).toContain("'options', question->'options'");
    expect(query!.query).not.toContain("correctOptionIndex");
    expect(query!.query).toContain("assessment_type = 'quiz'");
  });

  it("grades submitted answers on the server and never accepts a client score", async () => {
    const response = await handleLearningRequest(new Request(
      `https://mantu.test/learning/assessments/${assessmentId}/submit`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          answers: [
            { questionId: "q1", selectedOptionIndex: 1 },
            { questionId: "q2", selectedOptionIndex: 1 },
            { questionId: "q3", selectedOptionIndex: 0 },
          ],
          score: 0,
          passed: false,
        }),
      },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    const body = await response!.json() as any;
    expect(response!.status).toBe(200);
    expect(body).toMatchObject({ score: 100, passed: true, correctCount: 3, totalQuestions: 3, verification_status: "unverified" });
    const update = calls.find(call => call.query.includes("update learning.assessments"));
    expect(update).toBeDefined();
    expect(update!.values).toContain(100);
    expect(update!.query).toContain("score is null");
    expect(body.note).toContain("not practical skill verification");
  });

  it("rejects incomplete or forged answer submissions without writing a grade", async () => {
    const response = await handleLearningRequest(new Request(
      `https://mantu.test/learning/assessments/${assessmentId}/submit`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: [{ questionId: "q1", selectedOptionIndex: 99 }] }) },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    const body = await response!.json() as any;
    expect(response!.status).toBe(400);
    expect(body.error).toBe("assessment_answers_incomplete");
    expect(calls.some(call => call.query.includes("update learning.assessments"))).toBe(false);
  });

  it("does not allow practical assessments to be graded by the MCQ endpoint", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select a.id, a.topic_id, a.assessment_type")) return [{
        id: assessmentId, topic_id: null, assessment_type: "practical", questions: [], score: null, mastery_threshold: "0.850",
      }];
      return [];
    });
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/assessments/" + assessmentId + "/submit",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: [] }) },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(409);
    expect((await response!.json() as any).error).toBe("assessment_type_not_supported");
    expect(calls.some(call => call.query.includes("update learning.assessments"))).toBe(false);
  });

  it("prevents a second attempt from overwriting an existing result", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select a.id, a.topic_id, a.assessment_type")) return [{
        id: assessmentId, topic_id: null, assessment_type: "quiz", questions, score: 100, mastery_threshold: "0.850",
      }];
      return [];
    });
    const response = await handleLearningRequest(new Request(
      `https://mantu.test/learning/assessments/${assessmentId}/submit`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: [] }) },
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(409);
    expect((await response!.json() as any).error).toBe("assessment_already_submitted");
    expect(calls.some(call => call.query.includes("update learning.assessments"))).toBe(false);
  });
});


const practicalChallenge = {
  title: "Implement a safe parser",
  instructions: "Implement the parser and explain the important safety decisions.",
  tasks: [{
    id: "implementation",
    prompt: "Write the parser and a short explanation.",
    expectedArtifact: "Source code and design explanation",
    acceptanceCriteria: ["Reject malformed input", "Include tests for boundary cases"],
  }],
  rubric: [
    { id: "correctness", description: "Correctness and edge-case handling", weight: 60 },
    { id: "reasoning", description: "Quality of design explanation", weight: 40 },
  ],
};
const practicalArtifacts = [{
  taskId: "implementation",
  artifactType: "code",
  artifact: "export function parse(input: string) { if (!input) throw new Error('empty'); return input.trim(); }\n// Boundary tests cover empty strings and whitespace input.",
}];

describe("Learning Master practical assessment API", () => {
  const calls: { query: string; values: unknown[] }[] = [];
  let sql: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    calls.length = 0;
    sql = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      return [];
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    (sql as any).transaction = vi.fn(async (queries: Array<Promise<unknown>>) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    });
    vi.mocked(chat).mockReset();
  });

  it("rejects malformed challenge definitions before inserting a skill", async () => {
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ skill_name: "Parser", description: "Build a parser", challenge: { ...practicalChallenge, rubric: [] } }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(400);
    expect(calls.some(call => call.query.includes("insert into learning.skills"))).toBe(false);
  });

  it("creates an owner-scoped draft skill and practical assessment atomically", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000010";
    const skillId = "00000000-0000-4000-8000-000000000011";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("with skill as")) return [{ assessment_id: assessmentId, skill_id: skillId }];
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ skill_name: "Parser", description: "Build a safe parser", challenge: practicalChallenge }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    const body = await response!.json() as any;
    expect(response!.status).toBe(201);
    expect(body).toMatchObject({ assessment_id: assessmentId, skill_id: skillId, status: "awaiting_submission" });
    const insert = calls.find(call => call.query.includes("with skill as"));
    expect(insert).toBeDefined();
    expect(insert!.query).toContain("learning.skills");
    expect(insert!.query).toContain("learning.assessments");
    expect(insert!.query).toContain("learning.audit_events");
  });

  it("rejects incomplete practical artifacts and leaves the submission open", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000012";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select id, questions, evaluation, score")) return [{
        id: assessmentId, questions: practicalChallenge.tasks,
        evaluation: { title: practicalChallenge.title, instructions: practicalChallenge.instructions, rubric: practicalChallenge.rubric, practical_status: "awaiting_submission" },
        score: null,
      }];
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments/" + assessmentId + "/submit", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ artifacts: [] }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(400);
    expect((await response!.json() as any).reasons).toContain("practical_artifacts_incomplete");
    expect(calls.some(call => call.query.includes("update learning.assessments"))).toBe(false);
  });

  it("stores valid artifacts but explicitly records that sandbox execution did not occur", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000013";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select id, questions, evaluation, score")) return [{
        id: assessmentId, questions: practicalChallenge.tasks,
        evaluation: { title: practicalChallenge.title, instructions: practicalChallenge.instructions, rubric: practicalChallenge.rubric, practical_status: "awaiting_submission" },
        score: null,
      }];
      if (query.includes("with updated as")) return [{ id: assessmentId }];
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments/" + assessmentId + "/submit", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ artifacts: practicalArtifacts }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(200);
    expect(await response!.json()).toMatchObject({ practical_status: "submitted", sandbox_execution: "not_run", artifact_count: 1 });
    const update = calls.find(call => call.query.includes("with updated as"));
    expect(update).toBeDefined();
    expect(update!.query).toContain("sandbox_execution");
  });

  it("requires two actual independent AI providers before a practical review is approval-ready", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000014";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("returning id, questions, answers, evaluation")) return [{
        id: assessmentId, questions: practicalChallenge.tasks, answers: practicalArtifacts,
        evaluation: { title: practicalChallenge.title, instructions: practicalChallenge.instructions, rubric: practicalChallenge.rubric, practical_status: "reviewing", skill_id: "00000000-0000-4000-8000-000000000011" },
      }];
      if (query.includes("with saved as")) return [{ id: assessmentId }];
      return [];
    });
    vi.mocked(chat).mockImplementation(async (env: any, options: any) => ({
      provider: options.provider, model: options.model,
      content: JSON.stringify({ score: 92, evidence: ["The implementation rejects empty input."], majorConcerns: [], limitations: ["Code was not executed in a sandbox."] }),
    } as any));
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments/" + assessmentId + "/review", {
      method: "POST",
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(200);
    const body = await response!.json() as any;
    expect(body).toMatchObject({ reviewCount: 2, independentProviderCount: 2, eligibleForHumanApproval: false, practical_status: "review_needs_revision" });
    expect(vi.mocked(chat)).toHaveBeenCalledTimes(2);
    const claim = calls.find(call => call.query.includes("review_claim_token"));
    const save = calls.find(call => call.query.includes("with saved as"));
    const token = claim?.values.find(value => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value));
    expect(token).toBeDefined();
    expect(save?.query).toContain("evaluation->>'review_claim_token'");
    expect(save?.values).toContain(token);
  });

  it("fails closed when every independent practical reviewer fails", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000025";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("returning id, questions, answers, evaluation")) return [{
        id: assessmentId, questions: practicalChallenge.tasks, answers: practicalArtifacts,
        evaluation: { title: practicalChallenge.title, instructions: practicalChallenge.instructions,
          rubric: practicalChallenge.rubric, practical_status: "reviewing", skill_id: "00000000-0000-4000-8000-000000000011" },
      }];
      if (query.includes("with saved as")) return [{ id: assessmentId }];
      return [];
    });
    vi.mocked(chat).mockRejectedValue(new Error("provider_unavailable"));
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/practical-assessments/" + assessmentId + "/review", { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(200);
    expect(await response!.json()).toMatchObject({
      reviewCount: 0, independentProviderCount: 0, eligibleForHumanApproval: false,
      practical_status: "review_needs_revision", review_failures: 2,
    });
    const save = calls.find(call => call.query.includes("with saved as"));
    expect(save?.query).toContain("evaluation->>'review_claim_token'");
    expect(save?.values.some(value => typeof value === "string" && value.includes("review_needs_revision"))).toBe(true);
    expect(save?.query).toContain("exists (select 1 from saved)");
  });

  it("does not overwrite a practical review after its claim token is superseded", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000024";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("returning id, questions, answers, evaluation")) return [{
        id: assessmentId, questions: practicalChallenge.tasks, answers: practicalArtifacts,
        evaluation: { title: practicalChallenge.title, instructions: practicalChallenge.instructions,
          rubric: practicalChallenge.rubric, practical_status: "reviewing", skill_id: "00000000-0000-4000-8000-000000000011" },
      }];
      if (query.includes("with saved as")) return [];
      return [];
    });
    vi.mocked(chat).mockImplementation(async (_env: any, options: any) => ({
      provider: options.provider, model: options.model,
      content: JSON.stringify({ score: 95, evidence: ["if (!input)"], majorConcerns: [], limitations: [] }),
    } as any));
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/practical-assessments/" + assessmentId + "/review", { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(409);
    expect((await response!.json() as any).error).toBe("practical_review_already_recorded");
    const claim = calls.find(call => call.query.includes("review_claim_token"));
    const save = calls.find(call => call.query.includes("with saved as"));
    const token = claim?.values.find(value => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value));
    expect(token).toBeDefined();
    expect(save?.query).toContain("evaluation->>'review_claim_token'");
    expect(save?.values).toContain(token);
    expect(save?.query).toContain("exists (select 1 from saved)");
  });

  it("prevents concurrent duplicate review requests from calling teachers twice", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000018";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("update learning.assessments") && query.includes("returning id, questions, answers, evaluation")) return [];
      if (query.includes("select id from learning.assessments")) return [{ id: assessmentId }];
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments/" + assessmentId + "/review", {
      method: "POST",
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(409);
    expect((await response!.json() as any).error).toBe("practical_review_already_running_or_not_submitted");
    expect(vi.mocked(chat)).not.toHaveBeenCalled();
  });

  it("makes a grounded two-provider review eligible only for a separate human approval", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000016";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("returning id, questions, answers, evaluation")) return [{
        id: assessmentId, questions: practicalChallenge.tasks, answers: practicalArtifacts,
        evaluation: { title: practicalChallenge.title, instructions: practicalChallenge.instructions, rubric: practicalChallenge.rubric, practical_status: "reviewing", skill_id: "00000000-0000-4000-8000-000000000011" },
      }];
      if (query.includes("with saved as")) return [{ id: assessmentId }];
      return [];
    });
    vi.mocked(chat).mockImplementation(async (env: any, options: any) => ({
      provider: options.provider, model: options.model,
      content: JSON.stringify({ score: 94, evidence: ["if (!input)"], majorConcerns: [], limitations: [] }),
    } as any));
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments/" + assessmentId + "/review", {
      method: "POST",
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    const body = await response!.json() as any;
    expect(response!.status).toBe(200);
    expect(body).toMatchObject({ reviewCount: 2, independentProviderCount: 2, eligibleForHumanApproval: true, practical_status: "review_ready_for_human_approval" });
    expect(calls.some(call => call.query.includes("update learning.skills"))).toBe(true);
  });

  it("records owner approval only after the static-review acknowledgement", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000017";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("with target as")) return [{ id: assessmentId }];
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments/" + assessmentId + "/approve", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ acknowledge_static_review_only: true }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(200);
    expect(await response!.json()).toMatchObject({ skill_status: "approved", approval_basis: "static_artifact_review_only", sandbox_execution: "not_used_for_approval" });
    const update = calls.find(call => call.query.includes("with target as"));
    expect(update?.query).toContain("status = 'approved'");
    expect(update?.query).toContain("learning.audit_events");
  });

  it("requires explicit acknowledgement before static-review-only human approval", async () => {
    const assessmentId = "00000000-0000-4000-8000-000000000015";
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/practical-assessments/" + assessmentId + "/approve", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ acknowledge_static_review_only: false }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(400);
    expect(calls.some(call => call.query.includes("update learning.skills"))).toBe(false);
  });

  it("executes only owner-owned code in a no-network isolate without marking mastery", async () => {
    const executionId = "00000000-0000-4000-8000-000000000021";
    let loaderOptions: any;
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select count(*)::int as count from learning.audit_events")) return [{ count: 0 }];
      if (query.includes("returning id, questions, answers, evaluation")) return [{
        id: executionId, questions: practicalChallenge.tasks, answers: practicalArtifacts,
        evaluation: { practical_status: "submitted", skill_id: "00000000-0000-4000-8000-000000000022",
          runtime_execution: { status: "running" } },
      }];
      if (query.includes("with updated as")) return [{ id: executionId }];
      return [];
    });
    const loader = {
      load(options: any) {
        loaderOptions = options;
        return { getEntrypoint: () => ({ run: async () => ({ success: true, result: 42, logs: ["ok"] }) }) };
      },
    };
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/practical-assessments/" + executionId + "/execute", { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning", LOADER: loader as any },
    { subject: "auth-subject", name: null, email: null });
    const body = await response!.json() as any;
    expect(response!.status).toBe(200);
    expect(body).toMatchObject({ mastery_verified: false, skill_status: "draft", runtime_execution: { status: "completed" } });
    expect(loaderOptions.globalOutbound).toBeNull();
    expect(loaderOptions.limits.cpuMs).toBe(50);
    expect(loaderOptions.modules["guest.js"]).toContain("return input.trim()");
    expect(calls.some(call => call.query.includes("owner_user_id = ?"))).toBe(true);
    expect(calls.some(call => call.query.includes("practical_assessment.executed"))).toBe(true);
    expect(calls.some(call => call.query.includes("practical_assessment.execution_started"))).toBe(true);
    const claim = calls.find(call => call.query.includes("returning id, questions, answers, evaluation"));
    const save = calls.find(call => call.query.includes("with updated as"));
    const token = claim?.values.find(value => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value));
    expect(token).toBeDefined();
    expect(claim?.query).toContain("'claim_token'");
    expect(save?.query).toContain("evaluation->'runtime_execution'->>'claim_token'");
    expect(save?.values).toContain(token);
    expect(claim?.query).toContain("previous_practical_status");
    expect(claim?.query).toContain("'practical_status', 'executing'");
    expect(calls.some(call => call.query.includes("set status = 'tested'"))).toBe(false);
  });

  it("records invalid sandbox artifacts as a fenced execution failure", async () => {
    const executionId = "00000000-0000-4000-8000-000000000023";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select count(*)::int as count from learning.audit_events")) return [{ count: 0 }];
      if (query.includes("returning id, questions, answers, evaluation")) return [{
        id: executionId, questions: [], answers: [{ artifactType: "text", taskId: "task1", content: "not executable" }],
        evaluation: { practical_status: "submitted", skill_id: "00000000-0000-4000-8000-000000000022" },
      }];
      if (query.includes("with saved as") && query.includes("practical_assessment.execution_failed")) return [{ id: executionId }];
      return [];
    });
    const loader = { load: vi.fn() };
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/practical-assessments/" + executionId + "/execute", { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning", LOADER: loader as any },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(400);
    expect(await response!.json()).toMatchObject({ error: "sandbox_artifacts_invalid" });
    expect(loader.load).not.toHaveBeenCalled();
    const failure = calls.find(call => call.query.includes("practical_assessment.execution_failed"));
    expect(failure?.query).toContain("update learning.skills");
    expect(failure?.query).toContain("evaluation->'runtime_execution'->>'claim_token'");
    expect(failure?.values.some(value => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value))).toBe(true);
  });

  it("rejects invalid-artifact results when their execution claim was superseded", async () => {
    const executionId = "00000000-0000-4000-8000-000000000027";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select count(*)::int as count from learning.audit_events")) return [{ count: 0 }];
      if (query.includes("returning id, questions, answers, evaluation")) return [{
        id: executionId, questions: [], answers: [{ artifactType: "text", taskId: "task1", content: "not executable" }],
        evaluation: { practical_status: "submitted", skill_id: "00000000-0000-4000-8000-000000000022" },
      }];
      if (query.includes("practical_assessment.execution_failed")) return [];
      return [];
    });
    const loader = { load: vi.fn() };
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/practical-assessments/" + executionId + "/execute", { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning", LOADER: loader as any },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(409);
    expect(await response!.json()).toMatchObject({ error: "practical_execution_claim_lost" });
    expect(loader.load).not.toHaveBeenCalled();
  });

  it("rejects a runtime failure response when the execution claim was superseded", async () => {
    const executionId = "00000000-0000-4000-8000-000000000026";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select count(*)::int as count from learning.audit_events")) return [{ count: 0 }];
      if (query.includes("returning id, questions, answers, evaluation")) return [{
        id: executionId, questions: [], answers: [{ artifactType: "code", taskId: "task1", artifact: "throw new Error('boom')" }],
        evaluation: { practical_status: "submitted", skill_id: "00000000-0000-4000-8000-000000000022" },
      }];
      if (query.includes("practical_assessment.execution_failed")) return [];
      return [];
    });
    const loader = { load: () => ({ getEntrypoint: () => ({ run: async () => { throw new Error("runtime_boom"); } }) }) };
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/practical-assessments/" + executionId + "/execute", { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning", LOADER: loader as any },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(409);
    expect(await response!.json()).toMatchObject({ error: "practical_execution_claim_lost" });
    const failure = calls.find(call => call.query.includes("practical_assessment.execution_failed"));
    expect(failure?.query).toContain("evaluation->'runtime_execution'->>'claim_token'");
  });

  it("fails closed when the Worker Loader binding is unavailable", async () => {
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/practical-assessments/" + assessmentId + "/execute", { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(503);
    expect((await response!.json() as any).error).toBe("sandbox_loader_not_configured");
    expect(calls.some(call => call.query.includes("update learning.assessments"))).toBe(false);
  });

  it("rate-limits owner execution attempts before claiming an assessment", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select count(*)::int as count from learning.audit_events")) return [{ count: 5 }];
      return [];
    });
    const loader = { load: () => ({ getEntrypoint: () => ({ run: async () => ({ success: true }) }) }) };
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/practical-assessments/" + assessmentId + "/execute", { method: "POST" },
    ), { LEARNING_DATABASE_URL: "postgres://learning", LOADER: loader as any },
    { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(429);
    const claim = calls.find(call => call.query.includes("update learning.assessments"));
    expect(claim?.query).toContain("practical_assessment.execution_started");
    expect(claim?.query).toContain(") < 5");
  });

  it("returns 404 for an engineering run that is not owned by the authenticated user", async () => {
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/engineering-runs/00000000-0000-4000-8000-000000000099",
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(404);
    expect(await response!.json()).toMatchObject({ error: "engineering_run_not_found" });
    const lookup = calls.find(call => call.query.includes("from learning.engineering_runs r"));
    expect(lookup).toBeDefined();
    expect(lookup!.query).toContain("r.owner_user_id = ?");
    expect(lookup!.query).toContain("r.id = ?");
  });

  it("lists only the authenticated owner's engineering runs", async () => {
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/engineering-runs",
    ), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(200);
    expect(await response!.json()).toMatchObject({ runs: [] });
    const lookup = calls.find(call => call.query.includes("from learning.engineering_runs r"));
    expect(lookup).toBeDefined();
    expect(lookup!.query).toContain("where r.owner_user_id = ?");
    expect(lookup!.query).toContain("limit 30");
    expect(lookup!.query).toContain("learning.audit_events");
    expect(lookup!.query).toContain("e.owner_user_id = r.owner_user_id");
    expect(lookup!.query).toContain("learning.engineering_provider_usage");
    expect(lookup!.query).toContain("learning.engineering_reviews");
    expect(lookup!.query).toContain("learning.engineering_runner_artifacts");
    expect(lookup!.query).toContain("learning.engineering_runner_sessions");
    expect(lookup!.query).toContain("has_runner_patch");
  });


  it("rejects non-array engineering dependencies before inserting a run", async () => {
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/engineering-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Reject malformed dependencies",
        repository: "orghobanik11-ops/Mantu",
        base_ref: "feature/base",
        work_branch: "engineering/dependency-validation",
        tasks: [{ id: "task_a", title: "Task A", instructions: "Validate input", depends_on: "task_b" }],
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(400);
    expect(await response!.json()).toMatchObject({ error: "engineering_task_ids_or_dependencies_invalid" });
    expect(calls.some(call => call.query.includes("with run_insert as"))).toBe(false);
  });

  it("rejects unknown engineering dependency IDs before inserting a run", async () => {
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/engineering-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Reject unknown dependencies",
        repository: "orghobanik11-ops/Mantu",
        base_ref: "feature/base",
        work_branch: "engineering/unknown-dependency",
        tasks: [{ id: "task_a", title: "Task A", instructions: "Validate input", depends_on: ["missing_task"] }],
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" }, { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(400);
    expect((await response!.json() as any).error).toMatch(/unknown dependency/i);
    expect(calls.some(call => call.query.includes("with run_insert as"))).toBe(false);
  });


  it("serializes Learning chat rate-limit admission with the user-message insert", async () => {
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      return [];
    });
    const transaction = vi.fn(async (_queries: unknown[]) => [[], []]);
    (sql as any).transaction = transaction;

    const response = await handleLearningRequest(new Request("https://mantu.test/learning/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "Explain concurrency-safe rate limiting." }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(429);
    expect(await response!.json()).toMatchObject({ error: "learning_chat_rate_limited" });
    expect(transaction).toHaveBeenCalledOnce();
    expect(calls.some(call => call.query.includes("pg_advisory_xact_lock"))).toBe(true);
    expect(calls.some(call => call.query.includes("with eligible as materialized")
      && call.query.includes("insert into learning.conversations")
      && call.query.includes("insert into learning.messages"))).toBe(true);
    expect(chat).not.toHaveBeenCalled();
  });

  it("does not allow a stale concurrent knowledge review to overwrite a completed review", async () => {
    const knowledgeId = "00000000-0000-4000-8000-000000000077";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("from learning.knowledge_items") && query.includes("verification_status = 'unverified'")) {
        return [{ id: knowledgeId }];
      }
      if (query.includes("with updated as") && query.includes("update learning.knowledge_items")) return [];
      return [];
    });
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/knowledge/" + knowledgeId + "/review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "reject" }),
      }), { LEARNING_DATABASE_URL: "postgres://learning" },
      { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(409);
    expect(await response!.json()).toMatchObject({ error: "pending_knowledge_item_not_found" });
    const transition = calls.find(call => call.query.includes("with evidence_summary as"));
    expect(transition).toBeDefined();
    expect(transition!.query).toContain("verification_status = 'unverified'");
    expect(transition!.query).toContain("insert into learning.audit_events");
    expect(transition!.query).toContain("from updated");
    expect(calls.filter(call => call.query.includes("insert into learning.audit_events"))).toHaveLength(1);
    expect(calls.filter(call => call.query.includes("with evidence_summary as"))).toHaveLength(1);
  });

  it("does not overwrite a job claimed after an ambiguous queue-send failure", async () => {
    const jobId = "00000000-0000-4000-8000-000000000099";
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("from learning.curriculum_topics")) {
        return [{ id: "00000000-0000-4000-8000-000000000003", title: "Topic", description: "Description" }];
      }
      if (query.includes("insert into learning.jobs")) return [{ id: jobId }];
      if (query.includes("with dispatch_failed as")) return [];
      return [];
    });
    const queue = { send: vi.fn(async () => { throw new Error("ambiguous queue timeout"); }) };
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        topic_id: "00000000-0000-4000-8000-000000000003",
        job_type: "discover",
        idempotency_key: "dispatch-race-test",
        input: { query: "calculus", kinds: ["documentation"], limit: 5 },
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning", LEARNING_QUEUE: queue },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(502);
    const failure = calls.find(call => call.query.includes("with dispatch_failed as"));
    expect(failure).toBeDefined();
    expect(failure!.query).toContain("status = 'queued'");
    expect(failure!.query).toContain("worker_id is null");
    expect(failure!.query).toContain("lease_expires_at is null");
    expect(failure!.query).toContain("from dispatch_failed");
    expect(failure!.query).toContain("learning_job.dispatch_failed");
    expect(queue.send).toHaveBeenCalledOnce();
  });

  it("serializes knowledge evidence admission with the parent item's verification state", async () => {
    const knowledgeId = "00000000-0000-4000-8000-000000000078";
    const evidenceId = "00000000-0000-4000-8000-000000000079";
    const transaction = vi.fn(async (queries: Array<Promise<unknown>>) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    });
    (sql as any).transaction = transaction;
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("for update") && query.includes("learning.knowledge_items")) {
        return [{ id: knowledgeId, verification_status: "unverified" }];
      }
      if (query.includes("insert into learning.evidence_sources")) return [{ id: evidenceId }];
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/evidence", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        knowledge_id: knowledgeId, source_kind: "documentation",
        uri: "https://docs.example.org/reference#section", title: "Reference",
        publisher: "Example Docs", excerpt: "A sufficiently long evidence excerpt that supports the submitted knowledge claim.",
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(201);
    expect(transaction).toHaveBeenCalledOnce();
    const transactionQueries = transaction.mock.calls[0][0] as any[];
    expect(transactionQueries).toHaveLength(2);
    expect(calls.find(call => call.query.includes("for update") && call.query.includes("learning.knowledge_items"))?.query)
      .toContain("verification_status");
    const insertion = calls.find(call => call.query.includes("insert into learning.evidence_sources"));
    expect(insertion?.query).toContain("verification_status = 'unverified'");
    expect(insertion?.query).toContain("existing_source.content_hash");
    expect(insertion?.query).toContain("insert into learning.audit_events");
    expect(insertion?.values).toContain("https://docs.example.org/reference");
    expect(insertion?.values.some(value => typeof value === "string" && value.includes('"original_uri":"https://docs.example.org/reference#section"'))).toBe(true);
    expect(insertion?.values.some(value => typeof value === "string" && value.includes('"content_trust":"untrusted"'))).toBe(true);
  });

  it("holds the knowledge row lock through evidence counting, review transition and audit", async () => {
    const knowledgeId = "00000000-0000-4000-8000-000000000080";
    const transaction = vi.fn(async (queries: Array<Promise<unknown>>) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    });
    (sql as any).transaction = transaction;
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("for update") && query.includes("learning.knowledge_items")) return [{ id: knowledgeId }];
      if (query.includes("with evidence_summary as")) {
        return [{ id: knowledgeId, publishers: 2, evidence_count: 2, uris: 2, distinct_excerpts: 2 }];
      }
      if (query.includes("count(distinct lower(trim(es.publisher)))")) {
        return [{ publishers: 2, uris: 2, distinct_excerpts: 2, evidence_count: 2 }];
      }
      return [];
    });
    const response = await handleLearningRequest(new Request(
      "https://mantu.test/learning/knowledge/" + knowledgeId + "/review", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "corroborate", notes: "Independent sources reviewed." }),
      }), { LEARNING_DATABASE_URL: "postgres://learning" },
      { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(200);
    expect(await response!.json()).toMatchObject({ verification_status: "corroborated", evidence_count: 2, distinct_publishers: 2 });
    expect(transaction).toHaveBeenCalledOnce();
    expect(transaction.mock.calls[0][0]).toHaveLength(3);
    const lock = calls.find(call => call.query.includes("for update") && call.query.includes("learning.knowledge_items"));
    const transition = calls.find(call => call.query.includes("with evidence_summary as"));
    expect(lock).toBeDefined();
    expect(transition?.query).toContain("update learning.knowledge_items");
    expect(transition?.query).toContain("insert into learning.audit_events");
    expect(transition?.query).toContain("verification_status = 'unverified'");
    expect(transition?.query).toContain("distinct_excerpts >= 2");
  });


  it("rejects evidence when the locked knowledge item is already reviewed", async () => {
    const knowledgeId = "00000000-0000-4000-8000-000000000081";
    const transaction = vi.fn(async (queries: Array<Promise<unknown>>) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    });
    (sql as any).transaction = transaction;
    sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join("?");
      calls.push({ query, values });
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("for update") && query.includes("learning.knowledge_items")) {
        return [{ id: knowledgeId, verification_status: "corroborated" }];
      }
      return [];
    });
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/evidence", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        knowledge_id: knowledgeId, source_kind: "documentation",
        uri: "https://docs.example.org/reference", title: "Reference",
        publisher: "Example Docs", excerpt: "A sufficiently long evidence excerpt that supports the submitted knowledge claim.",
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });

    expect(response!.status).toBe(409);
    expect(await response!.json()).toMatchObject({ error: "knowledge_item_not_pending_review" });
    expect(calls.some(call => call.query.includes("insert into learning.evidence_sources"))).toBe(true);
    expect(calls.find(call => call.query.includes("insert into learning.evidence_sources"))?.query)
      .toContain("verification_status = 'unverified'");
  });


describe("engineering run task input boundaries", () => {
  async function submit(tasks: unknown[]) {
    return handleLearningRequest(new Request("https://mantu.test/learning/engineering-runs", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        goal: "Validate task plan", repository: "orghobanik11-ops/Mantu",
        base_ref: "feature/base", work_branch: "feature/work", tasks,
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });
  }
  const task = (id: string, depends_on?: string[]) => ({
    id, title: "Task " + id, instructions: "Implement the task safely.",
    ...(depends_on ? { depends_on } : {}),
  });

  it("rejects task IDs that collide case-insensitively", async () => {
    const response = await submit([task("Build"), task("build")]);
    expect(response!.status).toBe(400);
    expect(calls.some(call => call.query.includes("with run_insert as"))).toBe(false);
  });

  it("rejects duplicate dependency references", async () => {
    const response = await submit([task("base"), task("next", ["base", "BASE"])]);
    expect(response!.status).toBe(400);
  });

  it("rejects self-dependencies before creating the run", async () => {
    const response = await submit([task("loop", ["loop"])]);
    expect(response!.status).toBe(400);
    expect(calls.some(call => call.query.includes("with run_insert as"))).toBe(false);
  });

  it("rejects dependency arrays larger than the task limit", async () => {
    const response = await submit([task("root"), task("dependent", Array.from({ length: 41 }, (_, i) => "d" + i))]);
    expect(response!.status).toBe(400);
  });

  it("rejects control characters in task instructions and acceptance criteria", async () => {
    const badInstructions = await submit([{ ...task("one"), instructions: "safe\u0000forged" }]);
    expect(badInstructions!.status).toBe(400);
    const badCriteria = await submit([{ ...task("two"), acceptance_criteria: ["valid", "bad\u0000value"] }]);
    expect(badCriteria!.status).toBe(400);
  });
});

});

describe("Learning source discovery admission", () => {
  it("rejects malformed discovery requests before creating a job", async () => {
    const calls: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join("?");
      calls.push(query);
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      return [];
    });
    (sql as any).transaction = vi.fn(async (queries: Array<Promise<unknown>>) => Promise.all(queries));
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/jobs", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        topic_id: "00000000-0000-4000-8000-000000000003", job_type: "discover",
        idempotency_key: "invalid-discovery-1", input: { query: "x", kinds: ["documentation"], limit: 5 },
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning", LEARNING_QUEUE: { send: vi.fn() } },
    { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(400);
    expect(await response!.json()).toMatchObject({ error: "invalid_source_discovery_request" });
    expect(calls.some(query => query.includes("insert into learning.jobs"))).toBe(false);
  });

  it("enforces a serialized per-owner daily discovery-job limit", async () => {
    const calls: string[] = [];
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join("?");
      calls.push(query);
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("from learning.curriculum_topics")) {
        return [{ id: "00000000-0000-4000-8000-000000000003", title: "Calculus", description: "Limits" }];
      }
      if (query.includes("select count(*)::int as used")) return [{ used: 10 }];
      if (query.includes("insert into learning.jobs")) return [];
      return [];
    });
    (sql as any).transaction = vi.fn(async (queries: Array<Promise<unknown>>) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const queue = { send: vi.fn() };
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/jobs", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        topic_id: "00000000-0000-4000-8000-000000000003", job_type: "discover",
        idempotency_key: "quota-discovery-1", input: { query: "calculus", kinds: ["documentation"], limit: 5 },
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning", LEARNING_QUEUE: queue },
    { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(429);
    expect(await response!.json()).toMatchObject({ error: "owner_discovery_daily_limit_reached", remaining: 0 });
    expect(queue.send).not.toHaveBeenCalled();
    expect(calls.some(query => query.includes("for update"))).toBe(true);
  });
});

describe("Learning evidence bounds", () => {
  it("rejects evidence beyond the per-knowledge-item limit", async () => {
    const knowledgeId = "00000000-0000-4000-8000-000000000078";
    const evidenceInsert = vi.fn();
    const sql = vi.fn(async (strings: TemplateStringsArray) => {
      const query = strings.join(" ");
      if (query.includes("insert into public.app_users")) return [{ id: ownerId }];
      if (query.includes("select id, verification_status")) return [{ id: knowledgeId, verification_status: "unverified" }];
      if (query.includes("insert into learning.evidence_sources")) { evidenceInsert(); return []; }
      if (query.includes("select count(*)::int as evidence_count")) return [{ evidence_count: 10 }];
      return [];
    });
    (sql as any).transaction = vi.fn(async (queries: Array<Promise<unknown>>) => {
      const results: unknown[] = [];
      for (const query of queries) results.push(await query);
      return results;
    });
    vi.mocked(createDatabase).mockReturnValue({ sql } as any);
    const response = await handleLearningRequest(new Request("https://mantu.test/learning/evidence", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        knowledge_id: knowledgeId, source_kind: "research", uri: "https://research.example.org/paper#abstract",
        title: "Research paper", publisher: "Research Publisher", excerpt: "A grounded evidence excerpt. ".repeat(3),
      }),
    }), { LEARNING_DATABASE_URL: "postgres://learning" },
    { subject: "auth-subject", name: null, email: null });
    expect(response!.status).toBe(409);
    expect(await response!.json()).toMatchObject({ error: "knowledge_evidence_limit_reached", maximum: 10 });
    expect(evidenceInsert).toHaveBeenCalledOnce();
  });
});
